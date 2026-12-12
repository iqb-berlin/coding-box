import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  EntityManager,
  IsNull,
  QueryRunner,
  Repository
} from 'typeorm';
import { manualMissingIdsByIssueOptionId } from '../../../../../../../api-dto/coding/manual-missing';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { JournalService } from '../shared/journal.service';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJobService, ResponseMatchingFlag } from './coding-job.service';
import { CodingStatisticsService } from './coding-statistics.service';
import { CodingAnalysisService } from './coding-analysis.service';
import {
  buildAggregationGroups,
  getAggregationVariableKey
} from './aggregation-metrics.util';
import {
  formatCodingTestPerson,
  generateCodingProgressKey
} from './coding-progress-key.util';
import { CodingFreshnessService } from './coding-freshness.service';
import {
  lockWorkspaceTestResultsMutationInTransaction,
  withWorkspaceTestResultsMutationPoolSlot,
  withWorkspaceTestResultsMutationLock
} from '../shared/workspace-test-results-lock.util';
import { CodingValidationService } from './coding-validation.service';
import { MissingsProfilesService } from './missings-profiles.service';
import { getNonCodingIssueReviewJobSqlCondition } from './coding-job-type.util';
import { EmptyResponseSelectionService } from './empty-response-selection.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { loadAggregationCandidates, loadAggregationSources } from './coding-result-aggregation';
import type { CodingJob } from '../../entities/coding-job.entity';
import type { SaveCodingProgressDto } from '../../../admin/coding-job/dto/save-coding-progress.dto';

interface CodingResultPlan {
  directResponseIds: number[];
  responsesToUpdate: PendingResponseUpdate[];
  skippedReviewCount: number;
  skippedAlreadyCodedCount: number;
  overwrittenExistingCount: number;
}

export interface ApplyCodingResultsOptions {
  overwriteExisting?: boolean;
  actorUserId?: number;
}

export interface ApplyCodingResultsResult {
  success: boolean;
  updatedResponsesCount: number;
  skippedReviewCount: number;
  skippedAlreadyCodedCount: number;
  overwrittenExistingCount: number;
  messageKey: string;
  messageParams?: Record<string, unknown>;
}

interface ExistingV2State {
  status: number | null;
  code: number | null;
  score: number | null;
}

interface PendingResponseUpdate {
  responseId: number;
  code_v2: number | null;
  score_v2: number | null;
  status_v2: number;
  protectExistingV2?: boolean;
}

export { buildAggregationUnitNameQuery } from './coding-result-aggregation';

@Injectable()
export class CodingResultsService {
  private readonly logger = new Logger(CodingResultsService.name);

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    private codingStatisticsService: CodingStatisticsService,
    private codingJobService: CodingJobService,
    private codingValidationService: CodingValidationService,
    private codingAnalysisService: CodingAnalysisService,
    private missingsProfilesService: MissingsProfilesService,
    private emptyResponseSelectionService: EmptyResponseSelectionService,
    private workspaceExclusionService: WorkspaceExclusionService,
    @Optional()
    private codingFreshnessService?: CodingFreshnessService
  ) { }

  async applyCodingResults(
    workspaceId: number,
    codingJobId: number,
    options: ApplyCodingResultsOptions = {}
  ): Promise<ApplyCodingResultsResult> {
    return withWorkspaceTestResultsMutationPoolSlot(this.responseRepository.manager.dataSource,
      () => this.applyCodingResultsInPool(workspaceId, codingJobId, options));
  }

  private async applyCodingResultsInPool(
    workspaceId: number,
    codingJobId: number,
    options: ApplyCodingResultsOptions
  ): Promise<ApplyCodingResultsResult> {
    this.logger.log(`Applying coding results for coding job ${codingJobId} in workspace ${workspaceId}`);
    const overwriteExisting = options.overwriteExisting === true;
    const completedStatus = statusStringToNumber('CODING_COMPLETE');

    // Check if coding job is completed before allowing application
    const codingJob = await this.codingJobService.getCodingJobById(codingJobId);
    const initialFreshnessBlocker = this.getFreshnessApplyBlocker(codingJob);
    if (initialFreshnessBlocker) {
      return initialFreshnessBlocker;
    }

    if (codingJob.training_id !== null && codingJob.training_id !== undefined) {
      return {
        success: false,
        updatedResponsesCount: 0,
        skippedReviewCount: 0,
        skippedAlreadyCodedCount: 0,
        overwrittenExistingCount: 0,
        messageKey: 'coding-results.apply.error.training-job',
        messageParams: { jobId: codingJobId }
      };
    }

    if (!['completed', 'review'].includes(codingJob.status)) {
      return {
        success: false,
        updatedResponsesCount: 0,
        skippedReviewCount: 0,
        skippedAlreadyCodedCount: 0,
        overwrittenExistingCount: 0,
        messageKey: 'coding-results.apply.error.not-completed',
        messageParams: { status: codingJob.status }
      };
    }

    try {
      const plan = await this.prepareCodingResults(workspaceId, codingJobId, codingJob, overwriteExisting, completedStatus);
      if ('success' in plan) return plan;
      return await this.saveCodingResults(workspaceId, codingJobId, options, plan);
    } catch (error) {
      this.logger.error(`Error applying coding results: ${getErrorMessage(error)}`, getErrorStack(error));
      throw new Error(`Fehler beim Anwenden der Kodierungsergebnisse: ${getErrorMessage(error)}`);
    }
  }

  private async prepareCodingResults(
    workspaceId: number, codingJobId: number, codingJob: CodingJob, overwriteExisting: boolean, completedStatus: number
  ): Promise<CodingResultPlan | ApplyCodingResultsResult> {
    const codingJobUnits = await this.codingJobService.getCodingJobUnits(codingJobId);
    const codingProgress = await this.codingJobService.getCodingProgress(codingJobId);
    const directResponseIds = Array.from(new Set(codingJobUnits.map(unit => unit.responseId)));
    const existingV2StateByResponseId = await this.getExistingV2StateByResponseId(directResponseIds);
    const resolvedIssueReviewResponseIds = new Set(
      await this.codingJobService.getResolvedCodingIssueReviewResponseIds(codingJobId)
    );
    const openIssueReviewResponseIds = new Set(
      await this.codingJobService.getOpenCodingIssueReviewResponseIds(codingJobId)
    );
    const getProgressKeyForUnit = (unit: typeof codingJobUnits[number]) => {
      const testPerson = formatCodingTestPerson({
        login: unit.personLogin,
        code: unit.personCode,
        group: unit.personGroup || undefined,
        booklet: unit.bookletName
      });

      return generateCodingProgressKey(testPerson, unit.unitName, unit.variableId);
    };
    const unitRequiresIssueReview = (unit: typeof codingJobUnits[number]) => (
      openIssueReviewResponseIds.has(unit.responseId) ||
      this.requiresCodingIssueReview(codingProgress[getProgressKeyForUnit(unit)])
    );
    const reviewResponseIds = new Set(codingJobUnits
      .filter(unitRequiresIssueReview)
      .map(unit => unit.responseId));
    const conflictCheckResponseIds = directResponseIds.filter(responseId => (
      !reviewResponseIds.has(responseId) &&
      !resolvedIssueReviewResponseIds.has(responseId)
    ));

    const doubleCodingConflicts = await this.getDoubleCodingConflicts(
      workspaceId,
      codingJob,
      conflictCheckResponseIds
    );
    const blockingDoubleCodingConflicts = doubleCodingConflicts.filter(conflict => (
      conflict.statusV2 !== completedStatus || overwriteExisting
    ));

    if (blockingDoubleCodingConflicts.length > 0) {
      return {
        success: false,
        updatedResponsesCount: 0,
        skippedReviewCount: 0,
        skippedAlreadyCodedCount: 0,
        overwrittenExistingCount: 0,
        messageKey: 'coding-results.apply.error.double-coding-conflicts-present',
        messageParams: { count: blockingDoubleCodingConflicts.length }
      };
    }

    const plan: CodingResultPlan = {
      directResponseIds, responsesToUpdate: [], skippedReviewCount: 0, skippedAlreadyCodedCount: 0, overwrittenExistingCount: 0
    };
    for (const unit of codingJobUnits) {
      const progressKey = getProgressKeyForUnit(unit);
      const progress = codingProgress[progressKey];

      if (unitRequiresIssueReview(unit)) {
        plan.skippedReviewCount += 1;
        continue;
      }

      const existingV2State = existingV2StateByResponseId.get(unit.responseId);
      if (this.hasExistingV2Value(existingV2State)) {
        if (!overwriteExisting) {
          plan.skippedAlreadyCodedCount += 1;
          continue;
        }
        plan.overwrittenExistingCount += 1;
      }

      plan.responsesToUpdate.push(await this.prepareResponseUpdate(workspaceId, codingJob, unit.responseId, progress));
    }
    await this.addAggregatedResponses(workspaceId, codingJob, plan, reviewResponseIds, overwriteExisting);
    return plan;
  }

  private async prepareResponseUpdate(
    workspaceId: number, codingJob: CodingJob, responseId: number, progress?: SaveCodingProgressDto['selectedCode']
  ): Promise<PendingResponseUpdate> {
    const complete = statusStringToNumber('CODING_COMPLETE');
    const incomplete = statusStringToNumber('CODING_INCOMPLETE');
    if (!progress || (progress.id === undefined && progress.score === undefined)) {
      return {
        responseId, code_v2: null, score_v2: null, status_v2: incomplete
      };
    }
    if (typeof progress.id !== 'number') {
      return {
        responseId, code_v2: null, score_v2: progress.score ?? null, status_v2: complete
      };
    }

    let code: number | null = progress.id >= 0 ? progress.id : null;
    let score = progress.score ?? null;
    const missingId = manualMissingIdsByIssueOptionId.get(progress.id);
    if (missingId || progress.id < 0) {
      const missing = missingId ?
        await this.missingsProfilesService.getMissingByIdForProfileOrDefault(workspaceId, codingJob.missings_profile_id, missingId) :
        await this.missingsProfilesService.getMissingByCodeForProfileOrDefault(workspaceId, codingJob.missings_profile_id, progress.id);
      code = missing.code;
      score = missing.score;
    }
    return {
      responseId, code_v2: code, score_v2: score, status_v2: code === null || code === undefined ? incomplete : complete
    };
  }

  private async addAggregatedResponses(
    workspaceId: number, codingJob: CodingJob, plan: CodingResultPlan, reviewResponseIds: Set<number>, overwriteExisting: boolean
  ): Promise<void> {
    const { responsesToUpdate } = plan;
    const { aggregationEnabled, aggregationThreshold, responseMatchingFlags: matchingFlags } =
      await this.codingJobService.getAggregationSettingsForCodingJob(codingJob);
    if (!aggregationEnabled || aggregationThreshold === null || matchingFlags.includes(ResponseMatchingFlag.NO_AGGREGATION)) return;
    const derivedVariableMap = await this.codingJobService.getDerivedVariableMapForAggregation(workspaceId);
    // Collect the response IDs that are already being updated (avoid double-adding)
    const alreadyUpdatedIds = new Set([
      ...responsesToUpdate.map(r => r.responseId),
      ...reviewResponseIds
    ]);

    // Only propagate results for CODING_COMPLETE responses with a real code
    const completedUpdates = responsesToUpdate.filter(
      r => r.status_v2 === statusStringToNumber('CODING_COMPLETE') && r.code_v2 !== null
    );
    const codedResponseIds = completedUpdates.map(r => r.responseId);
    if (!codedResponseIds.length) return;
    const { codedResponses, unitNamesByVariable, exclusions } = await loadAggregationSources(
      this.responseRepository, this.workspaceExclusionService, workspaceId, codedResponseIds
    );
    for (const codedResponse of codedResponses) {
      const update = completedUpdates.find(u => u.responseId === codedResponse.id);
      if (!update) continue;

      const unitName = codedResponse.unit?.name;
      const variableId = codedResponse.variableid;

      if (!unitName || !variableId) continue;

      const unitNames = Array.from(
        unitNamesByVariable.get(getAggregationVariableKey(
          unitName,
          variableId
        )) || [unitName]
      );

      const candidates = await loadAggregationCandidates(this.responseRepository, workspaceId, unitNames, variableId, exclusions);
      const groups = buildAggregationGroups(
        candidates.map(candidate => ({
          responseId: candidate.id,
          unitName: candidate.unit?.name || unitName,
          variableId: candidate.variableid,
          value: candidate.value,
          statusV2: candidate.status_v2,
          codeV2: candidate.code_v2,
          scoreV2: candidate.score_v2
        })),
        matchingFlags,
        aggregationThreshold,
        derivedVariableMap
      );
      const aggregationGroup = groups.find(group => (
        group.responses.some(candidate => candidate.responseId === codedResponse.id)
      ));

      if (!aggregationGroup || aggregationGroup.responses.length < aggregationThreshold) {
        continue;
      }

      for (const candidate of aggregationGroup.responses) {
        if (alreadyUpdatedIds.has(candidate.responseId)) continue;

        if (this.hasExistingV2Value({
          status: candidate.statusV2 ?? null,
          code: candidate.codeV2 ?? null,
          score: candidate.scoreV2 ?? null
        })) {
          if (!overwriteExisting) {
            plan.skippedAlreadyCodedCount += 1;
            alreadyUpdatedIds.add(candidate.responseId);
            continue;
          }
          plan.overwrittenExistingCount += 1;
        }

        responsesToUpdate.push({
          responseId: candidate.responseId,
          code_v2: update.code_v2,
          score_v2: update.score_v2,
          status_v2: update.status_v2,
          protectExistingV2: !overwriteExisting
        });
        alreadyUpdatedIds.add(candidate.responseId);
      }
    }
  }

  private async writeResponseBatches(manager: EntityManager, responsesToUpdate: PendingResponseUpdate[]) {
    let skippedAlreadyCodedCount = 0;
    const batchSize = 500;
    let totalUpdated = 0;
    const updatedResponseIds: number[] = [];

    for (let i = 0; i < responsesToUpdate.length; i += batchSize) {
      const batch = responsesToUpdate.slice(i, i + batchSize);

      const updateResults = await Promise.all(batch.map(async responseUpdate => ({
        responseUpdate,
        result: await manager.update(
          ResponseEntity,
          responseUpdate.protectExistingV2 ?
            {
              id: responseUpdate.responseId,
              status_v2: IsNull(),
              code_v2: IsNull(),
              score_v2: IsNull()
            } :
            responseUpdate.responseId,
          {
            code_v2: responseUpdate.code_v2,
            score_v2: responseUpdate.score_v2,
            status_v2: responseUpdate.status_v2,
            autocoder_invalidated_version: null
          }
        )
      })));

      const protectedUpdatesSkipped = updateResults.filter(({ responseUpdate, result }) => (
        responseUpdate.protectExistingV2 && result.affected === 0
      )).length;
      skippedAlreadyCodedCount += protectedUpdatesSkipped;

      const updatedBatch = updateResults.filter(({ responseUpdate, result }) => (
        !responseUpdate.protectExistingV2 || result.affected !== 0
      ));
      updatedResponseIds.push(...updatedBatch.map(({ responseUpdate }) => (
        responseUpdate.responseId
      )));
      totalUpdated += updatedBatch.length;

      this.logger.log(`Updated batch of ${updatedBatch.length} responses (${totalUpdated}/${responsesToUpdate.length})`);
    }
    return { totalUpdated, updatedResponseIds, skippedAlreadyCodedCount };
  }

  private async saveCodingResults(
    workspaceId: number, codingJobId: number, options: ApplyCodingResultsOptions, plan: CodingResultPlan
  ): Promise<ApplyCodingResultsResult> {
    const {
      responsesToUpdate, directResponseIds, skippedReviewCount, overwrittenExistingCount
    } = plan;
    let { skippedAlreadyCodedCount } = plan;
    const emptyResult: ApplyCodingResultsResult = {
      success: true,
      updatedResponsesCount: 0,
      skippedReviewCount,
      skippedAlreadyCodedCount,
      overwrittenExistingCount,
      messageKey: 'coding-results.apply.success.no-responses'
    };
    if (!responsesToUpdate.length && skippedReviewCount) return emptyResult;

    const queryRunner = this.responseRepository.manager.dataSource.createQueryRunner();
    await queryRunner.connect();
    let result: ApplyCodingResultsResult;
    try {
      await queryRunner.startTransaction('READ COMMITTED');
      try {
        const freshnessBlocker = await this.getFreshnessApplyBlockerInTransaction(
          workspaceId,
          codingJobId,
          queryRunner.manager
        );
        if (freshnessBlocker) {
          await queryRunner.rollbackTransaction();
          return freshnessBlocker;
        }

        const batch = await this.writeResponseBatches(queryRunner.manager, responsesToUpdate);
        const { totalUpdated, updatedResponseIds } = batch;
        skippedAlreadyCodedCount += batch.skippedAlreadyCodedCount;
        const freshnessResponseIds = skippedReviewCount === 0 ?
          Array.from(new Set([
            ...directResponseIds,
            ...updatedResponseIds
          ])) :
          Array.from(new Set(updatedResponseIds));

        await this.markManualFreshnessCurrent(
          workspaceId,
          freshnessResponseIds,
          codingJobId,
          queryRunner.manager
        );

        if (skippedReviewCount === 0) {
          await this.codingJobService.markCodingJobResultsApplied(
            codingJobId,
            workspaceId,
            queryRunner.manager
          );
        }

        await this.recordAppliedResults(queryRunner.manager, workspaceId, codingJobId, options, {
          updatedResponsesCount: totalUpdated, skippedReviewCount, skippedAlreadyCodedCount, overwrittenExistingCount
        });
        await queryRunner.commitTransaction();

        result = responsesToUpdate.length ? {
          success: true,
          updatedResponsesCount: totalUpdated,
          skippedReviewCount,
          skippedAlreadyCodedCount,
          overwrittenExistingCount,
          messageKey: 'coding-results.apply.success.bulk',
          messageParams: {
            count: totalUpdated,
            skipped: skippedReviewCount,
            skippedAlreadyCoded: skippedAlreadyCodedCount,
            overwrittenExisting: overwrittenExistingCount
          }
        } : emptyResult;
      } catch (error) {
        await queryRunner.rollbackTransaction();
        throw error;
      }
    } finally {
      await queryRunner.release();
    }

    // Cache operations run only after a successful commit and outside rollback handling.
    await this.invalidateIncompleteVariablesCache(workspaceId);
    await this.codingStatisticsService.invalidateCache(workspaceId);
    await this.codingAnalysisService.invalidateCache(workspaceId);
    return result;
  }

  private recordAppliedResults(manager: EntityManager, workspaceId: number, codingJobId: number,
                               options: ApplyCodingResultsOptions, counts: Record<string, number>) {
    return JournalService.recordEventInTransaction(manager, {
      workspaceId,
      actorUserId: options.actorUserId,
      actorType: options.actorUserId ? 'user' : 'system',
      eventType: 'CODING_RESULTS_APPLIED',
      entityType: 'coding-job',
      entityId: codingJobId,
      result: 'success',
      summary: 'Coding results applied',
      details: { ...counts, overwriteExisting: options.overwriteExisting === true }
    });
  }

  private async markManualFreshnessCurrent(
    workspaceId: number,
    responseIds: number[],
    codingJobId: number,
    manager?: EntityManager
  ): Promise<void> {
    if (!this.codingFreshnessService) {
      return;
    }

    await this.codingFreshnessService.markManualCodingCurrent(
      workspaceId,
      responseIds,
      { codingJobId, manager }
    );
  }

  private requiresCodingIssueReview(progress?: { id?: unknown; codingIssueOption?: unknown } | null): boolean {
    return progress?.id === -1 ||
      progress?.id === -2 ||
      progress?.codingIssueOption === -1 ||
      progress?.codingIssueOption === -2;
  }

  private async getFreshnessApplyBlockerInTransaction(
    workspaceId: number,
    codingJobId: number,
    manager: EntityManager
  ): Promise<ApplyCodingResultsResult | null> {
    await lockWorkspaceTestResultsMutationInTransaction(manager, workspaceId);
    const codingJob = await this.codingJobService.getCodingJobByIdForWorkspace(
      codingJobId,
      workspaceId,
      manager
    );
    return this.getFreshnessApplyBlocker(codingJob);
  }

  private getFreshnessApplyBlocker(codingJob: {
    freshness_status?: string | null;
    freshness_affected_units?: number | null;
    freshness_affected_responses?: number | null;
  }): ApplyCodingResultsResult | null {
    if (codingJob.freshness_status !== 'stale_source') {
      return null;
    }

    return {
      success: false,
      updatedResponsesCount: 0,
      skippedReviewCount: 0,
      skippedAlreadyCodedCount: 0,
      overwrittenExistingCount: 0,
      messageKey: 'coding-results.apply.error.freshness-review-required',
      messageParams: {
        status: codingJob.freshness_status,
        affectedUnits: codingJob.freshness_affected_units || 0,
        affectedResponses: codingJob.freshness_affected_responses || 0
      }
    };
  }

  private async invalidateIncompleteVariablesCache(workspaceId: number): Promise<void> {
    await this.codingValidationService.invalidateIncompleteVariablesCache(workspaceId);
    this.logger.log(`Invalidated manual coding variables cache for workspace ${workspaceId}`);
  }

  private hasExistingV2Value(state: ExistingV2State | undefined): boolean {
    return state !== undefined &&
      (
        state.status !== null ||
        state.code !== null ||
        state.score !== null
      );
  }

  private async getExistingV2StateByResponseId(responseIds: number[]): Promise<Map<number, ExistingV2State>> {
    if (responseIds.length === 0) {
      return new Map();
    }

    const rows = await this.responseRepository.manager.query(
      `
        SELECT
          id,
          status_v2 as "statusV2",
          code_v2 as "codeV2",
          score_v2 as "scoreV2"
        FROM response
        WHERE id = ANY($1::int[])
      `,
      [responseIds]
    );

    return new Map(rows.map((row: Record<string, unknown>) => [
      Number(row.id),
      {
        status: row.statusV2 === null || row.statusV2 === undefined ? null : Number(row.statusV2),
        code: row.codeV2 === null || row.codeV2 === undefined ? null : Number(row.codeV2),
        score: row.scoreV2 === null || row.scoreV2 === undefined ? null : Number(row.scoreV2)
      }
    ]));
  }

  private async getDoubleCodingConflicts(
    workspaceId: number,
    codingJob: {
      training_id?: number | null;
      job_definition_id?: number | null;
    },
    responseIds: number[]
  ): Promise<Array<{ responseId: number; statusV2: number | null }>> {
    if (responseIds.length === 0) {
      return [];
    }

    const scopeClauses = ['cj.workspace_id = $1'];
    const params: unknown[] = [workspaceId, responseIds];

    if (codingJob.training_id !== null && codingJob.training_id !== undefined) {
      params.push(codingJob.training_id);
      scopeClauses.push(`cj.training_id = $${params.length}`);
    } else {
      scopeClauses.push('cj.training_id IS NULL');
      scopeClauses.push(getNonCodingIssueReviewJobSqlCondition('cj'));

      if (codingJob.job_definition_id !== null && codingJob.job_definition_id !== undefined) {
        params.push(codingJob.job_definition_id);
        scopeClauses.push(`cj.job_definition_id = $${params.length}`);
      } else {
        scopeClauses.push('cj.job_definition_id IS NULL');
      }
    }

    const rows = await this.responseRepository.manager.query(
      `
        SELECT
          cju.response_id as "responseId",
          MAX(resp.status_v2) as "statusV2"
        FROM coding_job_unit cju
        INNER JOIN coding_job cj ON cj.id = cju.coding_job_id
        INNER JOIN response resp ON resp.id = cju.response_id
        WHERE cju.response_id = ANY($2::int[])
          AND cju.code IS NOT NULL
          AND ${scopeClauses.join(' AND ')}
        GROUP BY cju.response_id
        HAVING COUNT(DISTINCT cju.coding_job_id) > 1
           AND COUNT(cju.code) > 1
           AND COUNT(DISTINCT (
             cju.code::text || ':' || COALESCE(cju.score::text, 'NULL')
           )) > 1
      `,
      params
    );

    return rows.map((row: Record<string, unknown>) => ({
      responseId: Number(row.responseId),
      statusV2: row.statusV2 === null || row.statusV2 === undefined ? null : Number(row.statusV2)
    }));
  }

  /**
   * Apply coding to all empty responses in a workspace
   * Sets status_v2 = CODING_COMPLETE and resolves MIR code/score from the default missings profile.
   * Only updates responses where value is null or empty and status_v2 is not already set
   */
  async applyEmptyResponseCoding(workspaceId: number): Promise<{
    success: boolean;
    updatedCount: number;
    message: string;
  }> {
    this.logger.log(`Applying empty response coding for workspace ${workspaceId}`);

    try {
      const result = await withWorkspaceTestResultsMutationLock(
        this.responseRepository.manager.dataSource,
        workspaceId,
        queryRunner => this.applyEmptyResponseCodingLocked(
          workspaceId,
          queryRunner
        )
      );

      if (result.updatedCount > 0) {
        await this.invalidateIncompleteVariablesCache(workspaceId);
        await this.codingStatisticsService.invalidateCache(workspaceId);
        await this.codingAnalysisService.invalidateCache(workspaceId);
      }

      return result;
    } catch (error) {
      this.logger.error(
        `Error applying empty response coding: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return {
        success: false,
        updatedCount: 0,
        message: `Fehler: ${getErrorMessage(error)}`
      };
    }
  }

  private async applyEmptyResponseCodingLocked(
    workspaceId: number,
    queryRunner: QueryRunner
  ): Promise<{
    success: boolean;
    updatedCount: number;
    message: string;
  }> {
    await queryRunner.startTransaction('READ COMMITTED');

    try {
      const responseRepository =
        queryRunner.manager.getRepository(ResponseEntity);
      const emptyResponseContext =
        await this.emptyResponseSelectionService.createContext(
          workspaceId,
          queryRunner.manager
        );

      // Find all empty responses that don't have v2 coding yet
      // Only target unit responses (status_v1 = CODING_INCOMPLETE)
      const emptyResponseCandidateQuery = responseRepository
        .createQueryBuilder('response')
        .leftJoinAndSelect('response.unit', 'unit')
        .leftJoin('unit.booklet', 'booklet')
        .leftJoin('booklet.person', 'person')
        .where('person.workspace_id = :workspaceId', { workspaceId })
        .andWhere('person.consider = :consider', { consider: true })
        .andWhere('response.status_v1 IN (:...statuses)', {
          statuses: [
            statusStringToNumber('CODING_INCOMPLETE'),
            statusStringToNumber('INTENDED_INCOMPLETE')
          ]
        })
        .andWhere('response.status_v2 IS NULL');

      emptyResponseCandidateQuery.andWhere(new Brackets(candidateQuery => {
        candidateQuery.where(
          '(response.value IS NULL OR TRIM(BOTH :whitespaces FROM response.value) = :emptyString OR response.value = :emptyArrayString)',
          {
            whitespaces: ' \r\n\t',
            emptyString: '',
            emptyArrayString: '[]'
          }
        );

        let derivedUnitIndex = 0;
        emptyResponseContext.derivedVariableMap.forEach((variableIds, unitName) => {
          if (variableIds.size === 0) {
            return;
          }

          candidateQuery.orWhere(
            `(UPPER(unit.name) = :derivedUnit${derivedUnitIndex} AND response.variableid IN (:...derivedVariables${derivedUnitIndex}))`,
            {
              [`derivedUnit${derivedUnitIndex}`]: unitName.toUpperCase(),
              [`derivedVariables${derivedUnitIndex}`]: Array.from(variableIds)
            }
          );
          derivedUnitIndex += 1;
        });
      }));

      const emptyResponseCandidates =
        await emptyResponseCandidateQuery.getMany();
      const emptyResponses =
        await this.emptyResponseSelectionService.filterEffectivelyEmptyResponses(
          emptyResponseCandidates,
          emptyResponseContext,
          queryRunner.manager
        );

      if (emptyResponses.length === 0) {
        await queryRunner.commitTransaction();
        return {
          success: true,
          updatedCount: 0,
          message: 'Keine leeren Antworten zum Kodieren gefunden'
        };
      }

      this.logger.log(`Found ${emptyResponses.length} empty responses to code`);
      const emptyResponseMissing = await this.missingsProfilesService.getMissingByIdForProfileOrDefault(
        workspaceId,
        null,
        'mir',
        queryRunner.manager
      );

      const batchSize = 500;
      let totalUpdated = 0;

      for (let i = 0; i < emptyResponses.length; i += batchSize) {
        const batch = emptyResponses.slice(i, i + batchSize);

        const updatePromises = batch.map(response => queryRunner.manager.update(
          ResponseEntity,
          response.id,
          {
            code_v2: emptyResponseMissing.code,
            score_v2: emptyResponseMissing.score,
            status_v2: statusStringToNumber('CODING_COMPLETE'), // 5
            autocoder_invalidated_version: null
          }
        ));

        await Promise.all(updatePromises);
        totalUpdated += batch.length;

        this.logger.log(
          `Updated batch of ${batch.length} empty responses (${totalUpdated}/${emptyResponses.length})`
        );
      }

      await queryRunner.commitTransaction();

      this.logger.log(`Successfully applied coding to ${totalUpdated} empty responses`);

      return {
        success: true,
        updatedCount: totalUpdated,
        message: `${totalUpdated} leere Antworten erfolgreich kodiert`
      };
    } catch (error) {
      if (queryRunner.isTransactionActive) {
        await queryRunner.rollbackTransaction();
      }
      this.logger.error(
        `Error updating empty responses: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        `Fehler beim Kodieren der leeren Antworten: ${getErrorMessage(error)}`
      );
    }
  }
}
