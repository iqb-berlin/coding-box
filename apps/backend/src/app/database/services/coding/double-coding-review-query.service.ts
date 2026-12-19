import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, SelectQueryBuilder } from 'typeorm';
import { manualMissingIdsByIssueOptionId } from '../../../../../../../api-dto/coding/manual-missing';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { JobDefinition } from '../../entities/job-definition.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import { DoubleCodingReviewDecision } from '../../entities/double-coding-review-decision.entity';
import { CodingStatisticsService } from './coding-statistics.service';
import { getCodingReviewCapabilities } from '../shared/coding-ownership.policy';
import {
  applyResolvedExclusionsToQuery,
  isExcludedByResolvedExclusions,
  WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';
import { MissingsProfilesService, ResolvedMissingValue } from './missings-profiles.service';
import {
  applyNonCodingIssueReviewJobFilter,
  isCodingIssueReviewJobType
} from './coding-job-type.util';
import {
  AppliedReviewResult, newReviewGroup, reviewCoderResult, ReviewGroup
} from './double-coding-review-row';
import { CodingJobService } from './coding-job.service';
import {
  DoubleCodedManagerDecisionDto,
  DoubleCodedReviewCodeDto,
  DoubleCodedReviewQuery,
  DoubleCodedReviewResponseDto
} from '../../../../../../../api-dto/coding/double-coded-review.dto';
import { CoderResultIndex, toNullableNumber } from './double-coding-result';
import {
  type JobDefinitionBundleScope, getJobDefinitionBundleScope, getDedupedReviewResultsSql, getJobDefinitionScopeClause,
  hasScopeFilters, isIncludedByScope
} from './double-coding-review-scope';
import type { KappaCalculationLevel } from './cohens-kappa.types';
import { loadKappaVariables, type KappaVariable } from './kappa-variable-query';
import { summarizeWorkspaceKappa, type WorkspaceKappaSummary, WorkspaceKappaPairs } from './workspace-kappa';

type DoubleCodedReviewFilters = DoubleCodedReviewQuery & {
  includeRelations?: boolean;
};

type ReviewScope = {
  workspaceId: number;
  filters: DoubleCodedReviewFilters;
  exclusions: Awaited<ReturnType<WorkspaceExclusionService['resolveExclusionsForQueries']>>;
  bundles: JobDefinitionBundleScope;
};

@Injectable()
export class DoubleCodingReviewQueryService {
  private readonly logger = new Logger(DoubleCodingReviewQueryService.name);

  constructor(
    @InjectRepository(CodingJobUnit)
    private codingJobUnitRepository: Repository<CodingJobUnit>,
    @InjectRepository(JobDefinition)
    private jobDefinitionRepository: Repository<JobDefinition>,
    @InjectRepository(VariableBundle)
    private variableBundleRepository: Repository<VariableBundle>,
    private codingStatisticsService: CodingStatisticsService,
    private workspaceExclusionService: WorkspaceExclusionService,
    private codingJobService: CodingJobService,
    private missingsProfilesService: MissingsProfilesService,
    @InjectRepository(DoubleCodingReviewDecision)
    private reviewDecisionRepository: Repository<DoubleCodingReviewDecision>
  ) { }

  private async resolveManualMissingForReview(
    workspaceId: number,
    unit: CodingJobUnit,
    cache: Map<string, Promise<ResolvedMissingValue>>
  ): Promise<{ code: number | null; score: number | null }> {
    const missingId = manualMissingIdsByIssueOptionId.get(unit.code ?? 0) ??
      manualMissingIdsByIssueOptionId.get(unit.coding_issue_option ?? 0);
    if (!missingId) {
      return {
        code: unit.code,
        score: unit.score
      };
    }

    const profileId = unit.coding_job?.missings_profile_id ?? null;
    const missing = await this.getCachedReviewMissing(
      workspaceId,
      profileId,
      missingId,
      cache
    );

    return {
      code: missing.code,
      score: missing.score
    };
  }

  private async getGeneralReviewCodes(
    workspaceId: number,
    unit: CodingJobUnit,
    cache: Map<string, Promise<ResolvedMissingValue>>
  ): Promise<DoubleCodedReviewCodeDto[]> {
    const labels = { mir: '(mir) Ungültig (Spaßantwort)', mci: '(mci) Technische Probleme' };
    const definitions = Array.from(manualMissingIdsByIssueOptionId, ([code, missingId]) => ({
      code, missingId, label: labels[missingId]
    }));
    const profileId = unit.coding_job?.missings_profile_id ?? null;

    return Promise.all(definitions.map(async definition => {
      const missing = await this.getCachedReviewMissing(
        workspaceId,
        profileId,
        definition.missingId,
        cache
      );

      return {
        code: definition.code,
        label: definition.label,
        score: missing.score,
        source: 'general' as const
      };
    }));
  }

  private getCachedReviewMissing(
    workspaceId: number,
    profileId: number | null,
    missingId: string,
    cache: Map<string, Promise<ResolvedMissingValue>>
  ): Promise<ResolvedMissingValue> {
    const cacheKey = `${profileId ?? 'default'}:${missingId}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = this.missingsProfilesService.getMissingByIdForProfileOrDefault(
      workspaceId,
      profileId,
      missingId
    ).catch(error => {
      cache.delete(cacheKey);
      throw error;
    });
    cache.set(cacheKey, pending);
    return pending;
  }

  async getDoubleCodedVariablesForReview(
    workspaceId: number,
    filters: DoubleCodedReviewFilters = {},
    actorUserId?: number
  ): Promise<DoubleCodedReviewResponseDto> {
    const result = await this.getDoubleCodedReviewData(workspaceId, filters);
    const capabilities = await getCodingReviewCapabilities(
      this.codingJobUnitRepository.manager,
      workspaceId,
      result.data.map(group => group.responseId),
      actorUserId
    );
    return {
      ...result,
      canApplyResults: capabilities.canApplyResults,
      data: result.data.map(group => ({
        ...group,
        canEditDraft: capabilities.canEditDraft.get(group.responseId) === true
      }))
    };
  }

  // Statistics reuse the read query without requiring UI-specific mutation capabilities.
  private async getDoubleCodedReviewData(
    workspaceId: number,
    filters: DoubleCodedReviewFilters = {}
  ): Promise<DoubleCodedReviewResponseDto> {
    const {
      page = 1, limit = 50, sortBy = 'unitVariable', sortDirection = 'asc',
      onlyConflicts = false, agreementFilter, resolvedFilter, jobDefinitionIds, coderTrainingIds, includeRelations = true
    } = filters;
    try {
      this.logger.log(
        `Getting double-coded variables for review in workspace ${workspaceId} (onlyConflicts=${onlyConflicts}, agreementFilter=${agreementFilter}, resolvedFilter=${resolvedFilter}, jobDefinitionFilters=${jobDefinitionIds?.length || 0}, trainingFilters=${coderTrainingIds?.length || 0})`
      );
      const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
      const scopedJobDefinitionBundleScope = await getJobDefinitionBundleScope(
        this.jobDefinitionRepository, this.variableBundleRepository, workspaceId, jobDefinitionIds
      );
      const scope = {
        workspaceId, filters, exclusions, bundles: scopedJobDefinitionBundleScope
      };
      const query = this.buildReviewQuery(scope);
      const [sql, params] = query.getQueryAndParameters();
      const countResult = await this.codingJobUnitRepository.query(
        `SELECT COUNT(*) as "total" FROM (${sql}) "subquery"`,
        params
      );

      const total = parseInt(countResult[0]?.total || '0', 10);

      if (total === 0) {
        return {
          data: [],
          total: 0,
          page,
          limit
        };
      }

      const orderDirection = sortDirection === 'desc' ? 'DESC' : 'ASC';
      if (sortBy === 'personInfo') {
        query
          .orderBy("MIN(LOWER(COALESCE(cju.person_login, p.login, '')))", orderDirection)
          .addOrderBy("MIN(LOWER(COALESCE(cju.person_code, p.code, '')))", orderDirection)
          .addOrderBy("MIN(LOWER(COALESCE(cju.booklet_name, '')))", orderDirection)
          .addOrderBy("MIN(LOWER(COALESCE(cju.unit_name, u.name, '')))", orderDirection)
          .addOrderBy("MIN(LOWER(COALESCE(cju.variable_id, resp.variableid, '')))", orderDirection);
      } else {
        query
          .orderBy("MIN(LOWER(COALESCE(cju.unit_name, u.name, '')))", orderDirection)
          .addOrderBy("MIN(LOWER(COALESCE(cju.variable_id, resp.variableid, '')))", orderDirection)
          .addOrderBy("MIN(LOWER(COALESCE(cju.person_login, p.login, '')))", orderDirection);
      }
      query.addOrderBy('cju.response_id', 'ASC');
      query.offset((page - 1) * limit).limit(limit);
      const paginatedRawResults = await query.getRawMany();
      const paginatedResponseIds = paginatedRawResults.map(row => row.responseId);

      // Store raw status info to map it back after relation fetch
      const statusMap = new Map<number, number>();
      paginatedRawResults.forEach(row => {
        statusMap.set(row.responseId, row.responseStatus);
      });

      const codingJobUnits = await this.codingJobUnitRepository.find({
        where: { response_id: In(paginatedResponseIds) },
        relations: {
          coding_job: { training: true, codingJobVariableBundles: true, codingJobCoders: { user: true } },
          ...(includeRelations && { response: { unit: { booklet: { person: true } } } })
        }
      });

      const scopedUnits = codingJobUnits.filter(unit => this.includesReviewUnit(unit, scope));
      const data = await this.assembleReviewRows(workspaceId, scopedUnits, paginatedResponseIds, statusMap);
      this.logger.log(
        `Found ${total} double-coded variables for review in workspace ${workspaceId}, returning page ${page} with ${data.length} items`
      );

      return {
        data: data.map(group => ({
          ...group,
          coderResults: group.coderResults.map(result => ({
            ...result,
            codedAt: this.toIsoString(result.codedAt)
          }))
        })),
        total,
        page,
        limit
      };
    } catch (error) {
      this.logger.error(
        `Error getting double-coded variables for review: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        'Could not get double-coded variables for review. Please check the database connection.'
      );
    }
  }

  private buildReviewQuery(scope: ReviewScope) {
    const {
      workspaceId, filters, exclusions, bundles
    } = scope;
    const {
      jobDefinitionIds, coderTrainingIds, excludeTrainings = false, search, coderId
    } = filters;
    const query = this.codingJobUnitRepository
      .createQueryBuilder('cju')
      .leftJoin('cju.coding_job', 'cj')
      .innerJoin(
        subQuery => subQuery
          .select('single_cjc.coding_job_id', 'coding_job_id')
          .addSelect('MIN(single_cjc.user_id)', 'user_id')
          .from(CodingJobCoder, 'single_cjc')
          .groupBy('single_cjc.coding_job_id')
          .having('COUNT(DISTINCT single_cjc.user_id) = 1'),
        'review_coder',
        'review_coder.coding_job_id = cj.id'
      )
      .leftJoin('cju.response', 'resp')
      .leftJoin('resp.unit', 'u')
      .leftJoin('u.booklet', 'b')
      .leftJoin('b.person', 'p')
      .select('cju.response_id', 'responseId')
      .addSelect('COUNT(DISTINCT cju.coding_job_id)', 'jobCount')
      .addSelect('resp.status_v2', 'responseStatus')
      .where('cj.workspace_id = :workspaceId', { workspaceId })
      .groupBy('cju.response_id')
      .addGroupBy('resp.status_v2')
      .having('COUNT(DISTINCT review_coder.user_id) > 1'); // Multiple single-coder decisions for this response
    applyNonCodingIssueReviewJobFilter(
      query,
      'cj',
      'reviewBaseReviewJobType'
    );
    applyResolvedExclusionsToQuery(query, exclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name',
      parameterPrefix: 'doubleCodedReview'
    });
    const resultsSql = getDedupedReviewResultsSql(bundles.bundleIds, jobDefinitionIds, coderTrainingIds, excludeTrainings);
    this.applyReviewStatusFilters(query, filters, resultsSql);
    if (excludeTrainings) query.andWhere('cj.training_id IS NULL');
    this.applyReviewScope(query, scope, false);
    if (search && search.trim() !== '') {
      const searchPattern = `%${search.trim().toLowerCase()}%`;
      query.andWhere(
        '(LOWER(u.name) LIKE :searchPattern OR LOWER(resp.variableid) LIKE :searchPattern OR LOWER(p.login) LIKE :searchPattern OR LOWER(p.code) LIKE :searchPattern OR LOWER(p.group) LIKE :searchPattern)',
        { searchPattern }
      );
    }

    if (coderId) {
      // Filter by responses where the specific coder is involved
      query.andWhere(subQuery => {
        const sub = subQuery
          .subQuery()
          .select('cju2.response_id')
          .from(CodingJobUnit, 'cju2')
          .innerJoin('cju2.coding_job', 'cj2')
          .innerJoin(CodingJobCoder, 'cjc2', 'cjc2.coding_job_id = cj2.id')
          .where('cj2.workspace_id = :workspaceId', { workspaceId })
          .andWhere('cjc2.user_id = :coderId', { coderId })
          .andWhere(`(
            SELECT COUNT(DISTINCT cjc2_distinct.user_id)
            FROM coding_job_coder cjc2_distinct
            WHERE cjc2_distinct.coding_job_id = cj2.id
          ) = 1`);

        if (excludeTrainings) {
          sub.andWhere('cj2.training_id IS NULL');
        }

        this.applyReviewScope(sub, scope, true);
        return `cju.response_id IN ${sub.getQuery()}`;
      });
    }
    return query;
  }

  private applyReviewScope(query: SelectQueryBuilder<CodingJobUnit>, scope: ReviewScope, coderFilter: boolean) {
    const { jobDefinitionIds, coderTrainingIds } = scope.filters;
    if (!hasScopeFilters(jobDefinitionIds, coderTrainingIds)) return;

    const job = coderFilter ? 'cj2' : 'cj';
    const unit = coderFilter ? 'cju2' : 'cju';
    const definitions = coderFilter ? 'coderFilterJobDefinitionIds' : 'jobDefinitionIds';
    const bundles = coderFilter ? 'coderFilterJobDefinitionBundleIds' : 'jobDefinitionBundleIds';
    const trainings = coderFilter ? 'coderFilterTrainingIds' : 'coderTrainingIds';
    const clauses: string[] = [];
    const params: Record<string, number[]> = {};
    if (jobDefinitionIds?.length) {
      clauses.push(getJobDefinitionScopeClause(job, unit, definitions, bundles, scope.bundles.bundleIds));
      params[definitions] = jobDefinitionIds;
      if (scope.bundles.bundleIds.length) params[bundles] = scope.bundles.bundleIds;
    }
    if (coderTrainingIds?.length) {
      clauses.push(`${job}.training_id IN (:...${trainings})`);
      params[trainings] = coderTrainingIds;
    }
    query.andWhere(`(${clauses.join(' OR ')})`, params);
  }

  private applyReviewStatusFilters(
    query: SelectQueryBuilder<CodingJobUnit>, filters: DoubleCodedReviewFilters, dedupedReviewResultsSql: string
  ) {
    const {
      agreementFilter, resolvedFilter, onlyConflicts, statusFilter
    } = filters;
    if (agreementFilter === 'differ') {
      // Conflict: at least two coding decisions are available and code or score differs.
      query.andHaving(`(SELECT COUNT(*) FROM (${dedupedReviewResultsSql}) deduped_review_results WHERE deduped_review_results.code IS NOT NULL) > 1`);
      query.andHaving(`(SELECT COUNT(DISTINCT deduped_review_results.signature) FROM (${dedupedReviewResultsSql}) deduped_review_results) > 1`);
    } else if (agreementFilter === 'match') {
      // Match: no differing non-null coding decisions.
      query.andHaving(`(SELECT COUNT(DISTINCT deduped_review_results.signature) FROM (${dedupedReviewResultsSql}) deduped_review_results) <= 1`);
    } else if (onlyConflicts) {
      // Legacy behavior for older clients that still use onlyConflicts.
      query.andHaving(`(SELECT COUNT(*) FROM (${dedupedReviewResultsSql}) deduped_review_results WHERE deduped_review_results.code IS NOT NULL) > 1`);
      query.andHaving(`(SELECT COUNT(DISTINCT deduped_review_results.signature) FROM (${dedupedReviewResultsSql}) deduped_review_results) > 1`);
    }

    // Applied Status Filter Logic
    const completeStatus = statusStringToNumber('CODING_COMPLETE');
    if (resolvedFilter === 'resolved') {
      query.andWhere('resp.status_v2 = :completeStatus', { completeStatus });
    } else if (resolvedFilter === 'unresolved') {
      query.andWhere('(resp.status_v2 IS NULL OR resp.status_v2 != :completeStatus)', { completeStatus });
    } else if (onlyConflicts && !agreementFilter && !resolvedFilter) {
      // Legacy behavior: older onlyConflicts clients hide resolved items by default.
      query.andWhere('(resp.status_v2 IS NULL OR resp.status_v2 != :completeStatus)', { completeStatus });
    }
    if (statusFilter === 'done') {
      query.andHaving(`(SELECT COUNT(*) FROM (${dedupedReviewResultsSql}) deduped_review_results WHERE deduped_review_results.code IS NOT NULL) = (SELECT COUNT(*) FROM (${dedupedReviewResultsSql}) deduped_review_results)`);
    } else if (statusFilter === 'pending') {
      query.andHaving(`(SELECT COUNT(*) FROM (${dedupedReviewResultsSql}) deduped_review_results WHERE deduped_review_results.code IS NOT NULL) < (SELECT COUNT(*) FROM (${dedupedReviewResultsSql}) deduped_review_results)`);
    }
  }

  private includesReviewUnit(unit: CodingJobUnit, scope: ReviewScope): boolean {
    const { workspaceId, exclusions, bundles: scopedJobDefinitionBundleScope } = scope;
    const { excludeTrainings, jobDefinitionIds, coderTrainingIds } = scope.filters;
    // Ignore orphaned coding_job_unit rows from deleted jobs.
    if (!unit.coding_job) {
      return false;
    }

    // Keep result assembly aligned with the workspace-scoped base query.
    if (unit.coding_job.workspace_id !== workspaceId) {
      return false;
    }

    if (this.getDistinctCodingJobCoders(unit.coding_job.codingJobCoders || []).length !== 1) {
      return false;
    }

    if (excludeTrainings && unit.coding_job.training_id) {
      return false;
    }

    const codingJobBundleIds = new Set(
      (unit.coding_job.codingJobVariableBundles || [])
        .map(bundle => Number(bundle.variable_bundle_id))
        .filter(bundleId => Number.isFinite(bundleId))
    );
    if (unit.variable_bundle_id !== null && unit.variable_bundle_id !== undefined) {
      codingJobBundleIds.add(unit.variable_bundle_id);
    }
    if (!isIncludedByScope(
      unit.coding_job.job_definition_id,
      unit.coding_job.training_id,
      jobDefinitionIds,
      coderTrainingIds,
      Array.from(codingJobBundleIds),
      scopedJobDefinitionBundleScope,
      unit.unit_name,
      unit.variable_id
    )) {
      return false;
    }

    if (isExcludedByResolvedExclusions(exclusions, unit.booklet_name, unit.unit_name)) {
      return false;
    }

    return true;
  }

  private async assembleReviewRows(
    workspaceId: number, scopedCodingJobUnits: CodingJobUnit[], paginatedResponseIds: number[], statusMap: Map<number, number>
  ) {
    const finalCodingJobUnits = scopedCodingJobUnits.filter(unit => (
      !isCodingIssueReviewJobType(unit.coding_job?.job_type)
    ));
    const codingIssueReviewUnits = scopedCodingJobUnits.filter(unit => (
      isCodingIssueReviewJobType(unit.coding_job?.job_type)
    ));

    const manualMissingCache = new Map<string, Promise<ResolvedMissingValue>>();
    const responseGroups = await this.groupCoderResults(workspaceId, finalCodingJobUnits, statusMap, manualMissingCache);
    for (const unit of codingIssueReviewUnits) {
      const group = responseGroups.get(unit.response_id);
      if (!group?.isResolved || group.appliedComment || !unit.notes?.trim()) {
        continue;
      }

      const resolvedCodeAndScore = await this.resolveManualMissingForReview(
        workspaceId,
        unit,
        manualMissingCache
      );
      if (this.isAppliedResolvedResult(group, resolvedCodeAndScore)) {
        group.appliedComment = unit.notes.trim();
      }
    }

    const responseOrder = new Map(
      paginatedResponseIds.map((responseId, index) => [responseId, index])
    );
    const data = Array.from(responseGroups.values())
      .filter(group => group.coderResults.length > 1)
      .sort((a, b) => (
        (responseOrder.get(a.responseId) ?? Number.MAX_SAFE_INTEGER) -
        (responseOrder.get(b.responseId) ?? Number.MAX_SAFE_INTEGER)
      ));

    const representativeUnitByResponseId = new Map<number, CodingJobUnit>();
    finalCodingJobUnits.forEach(unit => {
      const current = representativeUnitByResponseId.get(unit.response_id);
      if (responseGroups.has(unit.response_id) && (!current || unit.id < current.id)) {
        representativeUnitByResponseId.set(unit.response_id, unit);
      }
    });
    const representativeUnits = [...representativeUnitByResponseId.values()];
    const selectableCodesByUnit = typeof this.codingJobService.getSelectableReviewCodesForUnits === 'function' ?
      await this.codingJobService.getSelectableReviewCodesForUnits(representativeUnits, workspaceId) :
      new Map<CodingJobUnit, Array<{ code: number; label: string; score: number | null }>>();
    await Promise.all(data.map(async group => {
      const representativeUnit = representativeUnitByResponseId.get(group.responseId);
      if (representativeUnit) {
        group.sourceUnitId = representativeUnit.id;
      }
      const schemaCodes = representativeUnit ? selectableCodesByUnit.get(representativeUnit) || [] : [];
      const generalCodes = representativeUnit ?
        await this.getGeneralReviewCodes(workspaceId, representativeUnit, manualMissingCache) :
        [];
      group.availableCodes = [
        ...schemaCodes.map(code => ({ ...code, source: 'schema' as const })),
        ...generalCodes
      ];
    }));
    await this.attachManagerDecisions(workspaceId, data);
    return data;
  }

  private async groupCoderResults(
    workspaceId: number, finalCodingJobUnits: CodingJobUnit[], statusMap: Map<number, number>,
    manualMissingCache: Map<string, Promise<ResolvedMissingValue>>
  ) {
    const responseGroups = new Map<number, ReviewGroup>();
    const completeStatus = statusStringToNumber('CODING_COMPLETE');
    const coderResults = new CoderResultIndex();
    for (const unit of finalCodingJobUnits) {
      const responseId = unit.response_id;

      if (!responseGroups.has(responseId)) {
        const resolved = statusMap.get(responseId) === completeStatus;
        responseGroups.set(responseId, newReviewGroup(unit, resolved, this.getAppliedReviewResult(resolved, unit.response)));
      }

      const group = responseGroups.get(responseId)!;
      if (group.isResolved && unit.supervisor_comment && !group.appliedComment) {
        group.appliedComment = unit.supervisor_comment;
      }

      const coder = this.getDistinctCodingJobCoders(unit.coding_job?.codingJobCoders || [])[0];
      if (coder) {
        const resolvedCodeAndScore = await this.resolveManualMissingForReview(
          workspaceId,
          unit,
          manualMissingCache
        );
        if (group.isResolved && this.isAppliedRawResult(group, unit)) {
          group.appliedCode = resolvedCodeAndScore.code;
          group.appliedScore = resolvedCodeAndScore.score;
        }
        coderResults.add(group.coderResults, reviewCoderResult(unit, coder, resolvedCodeAndScore));
      }
    }
    return responseGroups;
  }

  private async attachManagerDecisions(
    workspaceId: number,
    groups: Array<{
      responseId: number;
      isResolved: boolean;
      appliedCode: number | null;
      appliedScore: number | null;
      appliedComment: string | null;
      managerDrafts: DoubleCodedManagerDecisionDto[];
      managerHistory: DoubleCodedManagerDecisionDto[];
    }>
  ): Promise<void> {
    if (groups.length === 0) {
      groups.forEach(group => this.addLegacyManagerHistory(group));
      return;
    }

    const responseIds = groups.map(group => group.responseId);
    const decisions = await this.reviewDecisionRepository.find({
      where: {
        workspace_id: workspaceId,
        response_id: In(responseIds)
      },
      order: {
        created_at: 'ASC',
        id: 'ASC'
      }
    });
    const decisionsByResponseId = new Map<number, DoubleCodingReviewDecision[]>();
    decisions.forEach(decision => {
      const responseDecisions = decisionsByResponseId.get(decision.response_id) || [];
      responseDecisions.push(decision);
      decisionsByResponseId.set(decision.response_id, responseDecisions);
    });

    groups.forEach(group => {
      const responseDecisions = decisionsByResponseId.get(group.responseId) || [];
      group.managerDrafts = responseDecisions
        .filter(decision => decision.state === 'draft')
        .map(decision => this.toManagerDecisionDto(decision));
      group.managerHistory = responseDecisions
        .filter(decision => decision.state !== 'draft')
        .map(decision => this.toManagerDecisionDto(decision));
      const appliedDecision = group.managerHistory.find(
        decision => decision.state === 'applied'
      );
      if (group.isResolved && appliedDecision) {
        group.appliedCode = appliedDecision.effectiveCode;
        group.appliedScore = appliedDecision.score;
        group.appliedComment = appliedDecision.comment;
      }
      this.addLegacyManagerHistory(group);
    });
  }

  private addLegacyManagerHistory(group: {
    responseId: number;
    isResolved: boolean;
    appliedCode: number | null;
    appliedScore: number | null;
    appliedComment: string | null;
    managerHistory: DoubleCodedManagerDecisionDto[];
  }): void {
    if (!group.isResolved || group.managerHistory.some(decision => decision.state === 'applied')) {
      return;
    }

    group.managerHistory.push({
      id: null,
      responseId: group.responseId,
      managerUserId: null,
      managerKey: null,
      managerName: 'Manager unbekannt',
      state: 'applied',
      effectiveCode: group.appliedCode,
      selectedCode: null,
      score: group.appliedScore,
      comment: group.appliedComment,
      createdAt: null,
      updatedAt: null,
      finalizedAt: null,
      legacy: true
    });
  }

  private toManagerDecisionDto(decision: DoubleCodingReviewDecision): DoubleCodedManagerDecisionDto {
    return {
      id: decision.id,
      responseId: decision.response_id,
      managerUserId: decision.manager_user_id,
      managerKey: decision.manager_key,
      managerName: decision.manager_name,
      state: decision.state,
      effectiveCode: toNullableNumber(decision.effective_code),
      selectedCode: toNullableNumber(decision.selected_code),
      score: toNullableNumber(decision.score),
      comment: decision.comment,
      createdAt: this.toIsoString(decision.created_at),
      updatedAt: this.toIsoString(decision.updated_at),
      finalizedAt: this.toIsoString(decision.finalized_at),
      legacy: false
    };
  }

  private toIsoString(value: Date | string): string;
  private toIsoString(value: Date | string | null): string | null;
  private toIsoString(value: Date | string | null): string | null {
    if (value === null) {
      return null;
    }
    return value instanceof Date ? value.toISOString() : value;
  }

  async getCodedVariablesForKappa(
    workspaceId: number,
    excludeTrainings: boolean = true,
    jobDefinitionIds: number[] = [],
    coderTrainingIds: number[] = [],
    coderIds: number[] = [],
    calculationLevel: KappaCalculationLevel = 'code',
    filters: { unitName?: string; variableId?: string } = {}
  ): Promise<KappaVariable[]> {
    const scopedJobDefinitionBundleScope = await getJobDefinitionBundleScope(
      this.jobDefinitionRepository, this.variableBundleRepository, workspaceId, jobDefinitionIds
    );
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    return loadKappaVariables(this.codingJobUnitRepository, this.missingsProfilesService, {
      workspaceId,
      excludeTrainings,
      jobDefinitionIds,
      coderTrainingIds,
      coderIds,
      calculationLevel,
      filters,
      exclusions,
      scopedJobDefinitionBundleScope
    });
  }

  private getDistinctCodingJobCoders(coders: CodingJobCoder[]): CodingJobCoder[] {
    const coderById = new Map<number, CodingJobCoder>();
    coders.forEach(coder => {
      if (!coderById.has(coder.user_id)) {
        coderById.set(coder.user_id, coder);
      }
    });

    return Array.from(coderById.values());
  }

  private getAppliedReviewResult(
    isResolved: boolean,
    response?: Pick<ResponseEntity, 'code_v2' | 'score_v2'> | null
  ): AppliedReviewResult {
    if (!isResolved) {
      return {
        appliedCode: null,
        appliedScore: null,
        appliedComment: null
      };
    }

    return {
      appliedCode: toNullableNumber(response?.code_v2),
      appliedScore: toNullableNumber(response?.score_v2),
      appliedComment: null
    };
  }

  private isAppliedRawResult(
    appliedResult: AppliedReviewResult,
    unit: Pick<CodingJobUnit, 'code' | 'score'>
  ): boolean {
    return appliedResult.appliedCode !== null &&
      appliedResult.appliedCode === toNullableNumber(unit.code) &&
      appliedResult.appliedScore === toNullableNumber(unit.score);
  }

  private isAppliedResolvedResult(
    appliedResult: AppliedReviewResult,
    resolvedResult: { code: number | null; score: number | null }
  ): boolean {
    return appliedResult.appliedCode !== null &&
      appliedResult.appliedCode === resolvedResult.code &&
      appliedResult.appliedScore === resolvedResult.score;
  }

  private async collectWorkspacePairs(
    workspaceId: number, coderIds: number[], filters: DoubleCodedReviewFilters
  ): Promise<WorkspaceKappaPairs> {
    const pairs = new WorkspaceKappaPairs(coderIds);
    if (coderIds.length === 1) return pairs;
    const limit = 1000;
    let total = 0;
    let page = 1;
    do {
      const result = await this.getDoubleCodedReviewData(workspaceId, {
        ...filters, page, limit, onlyConflicts: false, includeRelations: false
      });
      if (page === 1) total = result.total;
      if (!result.data.length) break;
      result.data.forEach(item => pairs.add(item));
      page += 1;
    } while ((page - 1) * limit < total);
    return pairs;
  }

  async getWorkspaceCohensKappaSummary(
    workspaceId: number,
    weightedMean: boolean = true,
    excludeTrainings: boolean = true,
    jobDefinitionIds: number[] = [],
    coderTrainingIds: number[] = [],
    coderIds: number[] = []
  ): Promise<WorkspaceKappaSummary> {
    try {
      this.logger.log(
        `Calculating workspace-wide Cohen's Kappa for double-coded incomplete variables in workspace ${workspaceId}${excludeTrainings ? ' (excluding trainings)' : ''}`
      );

      const pairs = await this.collectWorkspacePairs(workspaceId, coderIds, {
        excludeTrainings, jobDefinitionIds, coderTrainingIds
      });
      const result = summarizeWorkspaceKappa(pairs, weightedMean, this.codingStatisticsService);
      const {
        totalCoderPairs, variablesIncluded, codersIncluded, averageKappa
      } = result.workspaceSummary;
      this.logger.log(
        `Calculated workspace-wide Cohen's Kappa: ${totalCoderPairs} coder pairs, ${variablesIncluded} variables, ${codersIncluded} coders, average kappa: ${averageKappa}`
      );
      return result;
    } catch (error) {
      this.logger.error(
        `Error calculating workspace-wide Cohen's Kappa: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        "Could not calculate workspace-wide Cohen's Kappa. Please check the database connection."
      );
    }
  }
}
