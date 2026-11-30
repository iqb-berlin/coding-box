import {
  Inject, Injectable, Logger, OnApplicationBootstrap, ServiceUnavailableException
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { mapJobStateToStatus, extractJobResult } from '../jobs/bull-job-result.util';
import { requireJobId } from '../../../job-queue/job-queue.util';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingStatistics } from '../shared';
import { CacheService } from '../../../cache/cache.service';
import {
  STATISTICS_IGNORED_STATUSES,
  statusStringToNumber
} from '../../utils/response-status-converter';
import { JobQueueService } from '../../../job-queue/job-queue.service';

import {
  normalizeExclusionBookletId,
  normalizeExclusionUnitId,
  WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';

import { WORKSPACE_FILE_METADATA_READER, type WorkspaceFileMetadataReader } from '../workspace/workspace-file-metadata-reader.token';
import { isExportWorkerProcess } from '../../../export-worker/export-worker-role';
import {
  CODING_STATISTICS_CACHE_VERSIONS,
  getCodingStatisticsCacheKey,
  getCodingStatisticsGenerationKey,
  getLegacyCodingStatisticsCacheKeys,
  type CodingStatisticsVersion
} from './coding-statistics-cache-key.util';
import {
  getCodingIncompleteVariablesCacheKeys,
  getCodingIncompleteVariablesCacheVersionKey
} from './coding-incomplete-variables-cache-key.util';
import { getEffectiveCodingStatusExpression } from '../../utils/effective-coding-status-expression.util';
import {
  FleissKappaResult,
  InterraterReliabilityCalculator,
  KappaPairInput,
  KappaVariableSummary,
  RawKappaResult
} from './interrater-reliability.calculator';

type CodingStatusCount = { statusValue: string | number; isDerived: boolean | string; count: string };

export type KappaCalculationResult = RawKappaResult;
export type { FleissKappaResult, KappaVariableSummary };

@Injectable()
export class CodingStatisticsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CodingStatisticsService.name);
  private readonly CACHE_TTL_SECONDS = 600;
  private readonly STATISTICS_PRELOAD_CONCURRENCY = 2;
  private readonly statisticsJobRequests =
    new Map<string, Promise<{ jobId: string; message: string }>>();

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    private cacheService: CacheService,
    private jobQueueService: JobQueueService,
    @Inject(WorkspaceExclusionService)
    private workspaceExclusionService: WorkspaceExclusionService,
    @Inject(WORKSPACE_FILE_METADATA_READER)
    private workspaceFilesService: WorkspaceFileMetadataReader
  ) { }

  async onApplicationBootstrap(): Promise<void> {
    if (isExportWorkerProcess()) {
      this.logger.log('Skipping coding statistics preload in export worker');
      return;
    }

    this.logger.log('Application bootstrap: Loading coding statistics for all workspaces...');
    try {
      const workspaceIds = await this.getWorkspaceIdsWithResponses();
      this.logger.log(`Found ${workspaceIds.length} workspaces with responses, preloading statistics...`);

      await this.preloadStatisticsForWorkspaces(workspaceIds);
      this.logger.log('Finished preloading coding statistics for all workspaces');
    } catch (error) {
      this.logger.error(`Error during application bootstrap: ${getErrorMessage(error)}`);
    }
  }

  private async preloadStatisticsForWorkspaces(workspaceIds: number[]): Promise<void> {
    const workerCount = Math.min(
      this.STATISTICS_PRELOAD_CONCURRENCY,
      workspaceIds.length
    );
    let nextIndex = 0;

    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIndex < workspaceIds.length) {
        const workspaceId = workspaceIds[nextIndex];
        nextIndex += 1;
        try {
          await this.getCodingStatistics(workspaceId);
        } catch (error) {
          this.logger.error(
            `Failed to preload statistics for workspace ${workspaceId}: ${getErrorMessage(error)}`
          );
        }
      }
    });

    await Promise.allSettled(workers);
  }

  private async getWorkspaceIdsWithResponses(): Promise<number[]> {
    const codedStatuses = [statusStringToNumber('NOT_REACHED') || 1, statusStringToNumber('DISPLAYED') || 2, statusStringToNumber('VALUE_CHANGED') || 3];
    const result: { workspace_id: number | string }[] = await this.responseRepository.query(`
      SELECT DISTINCT person.workspace_id
      FROM response
      INNER JOIN unit ON response.unitid = unit.id
      INNER JOIN booklet ON unit.bookletid = booklet.id
      INNER JOIN persons person ON booklet.personid = person.id
      WHERE response.status = ANY($1)
        AND person.consider = $2
    `, [codedStatuses, true]);

    return result.map(row => Number(row.workspace_id)).filter(id => !Number.isNaN(id));
  }

  async getCodingStatistics(workspace_id: number, version: CodingStatisticsVersion = 'v1', skipCache: boolean = false): Promise<CodingStatistics> {
    this.logger.log(`Getting coding statistics for workspace ${workspace_id} (version: ${version})${skipCache ? ' (skipping cache)' : ''}`);

    const cacheKey = getCodingStatisticsCacheKey(workspace_id, version);
    if (!skipCache) {
      const cachedResult = await this.cacheService.get<CodingStatistics>(cacheKey);
      if (cachedResult) {
        this.logger.log(`Returning cached statistics for workspace ${workspace_id}`);
        return this.normalizeStatistics(cachedResult);
      }
    }

    // Capture the generation before reading the metadata and responses used by this calculation.
    const generationKey = getCodingStatisticsGenerationKey(workspace_id);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const generation = await this.cacheService.get<number>(generationKey);
      const result = await this.calculateCodingStatistics(workspace_id, version);
      try {
        if (await this.cacheService.publishIfMarkerMatches(cacheKey, result, this.CACHE_TTL_SECONDS, {
          key: generationKey, value: generation
        })) return result;
      } catch (error) {
        this.logger.warn(`Could not cache coding statistics for workspace ${workspace_id}: ${getErrorMessage(error)}`);
        return result;
      }
    }
    throw new ServiceUnavailableException('Coding statistics changed repeatedly during calculation. Please retry.');
  }

  private async calculateCodingStatistics(workspace_id: number, version: CodingStatisticsVersion): Promise<CodingStatistics> {
    try {
      const [unitVariables, derivedVariables] = await Promise.all([
        this.getUnitVariables(workspace_id),
        this.getDerivedVariables(workspace_id)
      ]);

      const { globalIgnoredUnits, ignoredBooklets, testletIgnoredUnits } = await this.workspaceExclusionService.resolveExclusionsForQueries(workspace_id);
      const globalIgnoredSet = new Set(globalIgnoredUnits);

      const unitsWithVariables = Object.keys(unitVariables).filter(u => !globalIgnoredSet.has(u.toUpperCase()));
      const validVariablePairKeys = unitsWithVariables.flatMap(unitName => unitVariables[unitName].map(
        variableId => this.toVariablePairKey(unitName, variableId)
      ));
      const validVariablePairKeySet = new Set(validVariablePairKeys);
      const derivedVariablePairKeys = this.getDerivedVariablePairKeys(derivedVariables, globalIgnoredSet, validVariablePairKeySet);

      if (validVariablePairKeys.length === 0) {
        this.logger.log(`No units with variables found for workspace ${workspace_id}`);
        return this.summarizeStatusCounts([], derivedVariablePairKeys.length);
      }

      this.logger.log(
        `Filtering coding statistics to ${validVariablePairKeys.length} unit-variable pairs ` +
        `from ${unitsWithVariables.length} units (${derivedVariablePairKeys.length} derived pairs)`
      );

      const codedStatuses = [statusStringToNumber('NOT_REACHED') || 1, statusStringToNumber('DISPLAYED') || 2, statusStringToNumber('VALUE_CHANGED') || 3];

      const statusColumn = getEffectiveCodingStatusExpression(version);
      let whereCondition = `(${statusColumn}) IS NOT NULL`;

      const variablePairExpression = "(unit.name || E'\\u001F' || response.variableid)";
      const derivedExpression = 'CASE WHEN response.is_autocoder_generated = TRUE THEN true ELSE false END';
      const normalizedUnitExpression = "REGEXP_REPLACE(UPPER(unit.name), '\\.XML$', '', 'i')";

      let paramIndex = 5;
      const queryParams: (number | string | number[] | string[] | boolean)[] = [
        codedStatuses,
        workspace_id,
        true,
        validVariablePairKeys
      ];

      whereCondition += ` AND (${statusColumn}) <> ALL($${paramIndex}::smallint[])`;
      queryParams.push(STATISTICS_IGNORED_STATUSES);
      paramIndex += 1;

      if (globalIgnoredUnits.length > 0) {
        whereCondition += ` AND ${normalizedUnitExpression} != ALL($${paramIndex})`;
        queryParams.push(globalIgnoredUnits.map(normalizeExclusionUnitId));
        paramIndex += 1;
      }

      if (ignoredBooklets.length > 0) {
        whereCondition += ` AND UPPER(bookletinfo.name) != ALL($${paramIndex})`;
        queryParams.push(ignoredBooklets.map(normalizeExclusionBookletId));
        paramIndex += 1;
      }

      if (testletIgnoredUnits.length > 0) {
        const conditions = testletIgnoredUnits.map(t => {
          const condition = `NOT (UPPER(bookletinfo.name) = $${paramIndex} AND ${normalizedUnitExpression} = $${paramIndex + 1})`;
          queryParams.push(normalizeExclusionBookletId(t.bookletId), normalizeExclusionUnitId(t.unitId));
          paramIndex += 2;
          return condition;
        }).join(' AND ');
        whereCondition += ` AND (${conditions})`;
      }

      if (this.hasUnambiguousVariablePairKeys(validVariablePairKeys)) {
        whereCondition += ` AND unit.name = ANY($${paramIndex}::text[])`;
        queryParams.push(unitsWithVariables);
      }

      const statusCountResults: CodingStatusCount[] = await this.responseRepository.query(`
        SELECT
          ${statusColumn} as "statusValue",
          ${derivedExpression} as "isDerived",
          COUNT(response.id) as count
        FROM response
        INNER JOIN unit ON response.unitid = unit.id
        INNER JOIN booklet ON unit.bookletid = booklet.id
        INNER JOIN bookletinfo ON booklet.infoid = bookletinfo.id
        INNER JOIN persons person ON booklet.personid = person.id
        WHERE response.status = ANY($1)
          AND ${whereCondition}
          AND person.workspace_id = $2
          AND person.consider = $3
          AND ${variablePairExpression} = ANY($4::text[])
        GROUP BY ${statusColumn}, ${derivedExpression}
      `, queryParams);

      const statistics = this.summarizeStatusCounts(statusCountResults, derivedVariablePairKeys.length);
      this.logger.log(
        `Computed coding statistics for workspace ${workspace_id}: ${statistics.totalResponses} total coded responses ` +
        `(${statistics.baseResponseCount} base, ${statistics.derivedResponseCount} derived) ` +
        `from ${unitsWithVariables.length} units, ${Object.keys(statistics.statusCounts).length} different status types`
      );

      return statistics;
    } catch (error) {
      this.logger.error(`Error getting coding statistics: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  private summarizeStatusCounts(statusCountResults: CodingStatusCount[], derivedVariableCount: number): CodingStatistics {
    const statistics: CodingStatistics & Required<Pick<CodingStatistics, 'baseResponseCount' | 'derivedResponseCount' | 'derivedStatusCounts'>> = {
      totalResponses: 0,
      baseResponseCount: 0,
      derivedResponseCount: 0,
      derivedVariableCount,
      derivedStatusCounts: {},
      statusCounts: {}
    };
    statusCountResults.forEach(result => {
      const count = parseInt(result.count, 10);
      const validCount = Number.isNaN(count) ? 0 : count;
      const statusValue = String(result.statusValue);
      statistics.statusCounts[statusValue] = (statistics.statusCounts[statusValue] || 0) + validCount;
      if (result.isDerived === true || result.isDerived === 'true') {
        statistics.derivedResponseCount += validCount;
        statistics.derivedStatusCounts[statusValue] = (statistics.derivedStatusCounts[statusValue] || 0) + validCount;
      } else {
        statistics.baseResponseCount += validCount;
      }
      statistics.totalResponses += validCount;
      this.logger.debug(`Coded status ${result.statusValue}: ${validCount} responses`);
    });
    return statistics;
  }

  private async getUnitVariables(workspace_id: number): Promise<Record<string, string[]>> {
    const unitVariableMap = await this.workspaceFilesService.getUnitVariableMap(workspace_id);
    return this.mapToRecord(unitVariableMap);
  }

  private async getDerivedVariables(workspace_id: number): Promise<Record<string, string[]>> {
    const derivedVariableMap = await this.workspaceFilesService.getDerivedVariableMap(workspace_id);
    return this.mapToRecord(derivedVariableMap);
  }

  private mapToRecord(variableMap: Map<string, Set<string>>): Record<string, string[]> {
    const result: Record<string, string[]> = {};
    variableMap.forEach((variables, unitName) => {
      result[unitName] = Array.from(variables);
    });
    return result;
  }

  private toVariablePairKey(unitName: string, variableId: string): string {
    return `${unitName}\u001F${variableId}`;
  }

  // Expose unit names to the planner only when the original pair keys have a
  // unique split. Separator-bearing legacy names must keep their old semantics.
  private hasUnambiguousVariablePairKeys(keys: string[]): boolean {
    return keys.every(key => key.indexOf('\u001F') === key.lastIndexOf('\u001F'));
  }

  private getDerivedVariablePairKeys(
    derivedVariables: Record<string, string[]>, ignoredUnits: Set<string>, validPairKeys: Set<string>
  ): string[] {
    return Object.entries(derivedVariables)
      .filter(([unitName]) => !ignoredUnits.has(unitName.toUpperCase()))
      .flatMap(([unitName, variableIds]) => variableIds.map(variableId => this.toVariablePairKey(unitName, variableId)))
      .filter(pairKey => validPairKeys.has(pairKey));
  }

  private normalizeStatistics(statistics: CodingStatistics): CodingStatistics {
    return {
      totalResponses: statistics.totalResponses || 0,
      baseResponseCount: statistics.baseResponseCount || 0,
      derivedResponseCount: statistics.derivedResponseCount || 0,
      derivedVariableCount: statistics.derivedVariableCount || 0,
      derivedStatusCounts: statistics.derivedStatusCounts || {},
      statusCounts: statistics.statusCounts || {}
    };
  }

  async invalidateCache(workspace_id: number, version?: CodingStatisticsVersion): Promise<boolean> {
    const generation = await this.cacheService.incr(getCodingStatisticsGenerationKey(workspace_id));
    const versions = version ? [version] : CODING_STATISTICS_CACHE_VERSIONS;
    const keys = versions.flatMap(v => [
      getCodingStatisticsCacheKey(workspace_id, v),
      ...getLegacyCodingStatisticsCacheKeys(workspace_id, v)
    ]);
    const deletions = await Promise.all(keys.map(key => this.cacheService.delete(key)));
    return generation > 0 && deletions.every(Boolean);
  }

  async invalidateIncompleteVariablesCache(workspace_id: number): Promise<boolean> {
    const version = await this.cacheService.incr(
      getCodingIncompleteVariablesCacheVersionKey(workspace_id)
    );
    const deletions = await Promise.all(
      getCodingIncompleteVariablesCacheKeys(workspace_id)
        .map(cacheKey => this.cacheService.delete(cacheKey))
    );
    return version > 0 && deletions.every(Boolean);
  }

  async refreshStatistics(workspace_id: number, version: CodingStatisticsVersion = 'v1'): Promise<CodingStatistics> {
    this.logger.log(`Refreshing coding statistics for workspace ${workspace_id}`);
    return this.getCodingStatistics(workspace_id, version, true); // skipCache = true
  }

  async getJobStatus(
    jobId: string,
    workspaceId: number
  ): Promise<{
    status:
      | 'pending'
      | 'processing'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'paused';
    progress: number;
    result?: CodingStatistics;
    error?: string;
  } | null> {
    try {
      let bullJob = await this.jobQueueService.getWorkspaceJob(workspaceId, 'test-person-coding', jobId);

      if (!bullJob) {
        bullJob = await this.jobQueueService.getWorkspaceJob(workspaceId, 'coding-statistics', jobId);
      }

      if (bullJob) {
        const state = await bullJob.getState();
        const progress = (bullJob.progress) || 0;

        const status = mapJobStateToStatus(state);
        const { result, error } =
          extractJobResult(bullJob, state);

        return {
          status,
          progress: typeof progress === 'number' ? progress : 0,
          result: result as CodingStatistics,
          error
        };
      }

      return null;
    } catch (error) {
      this.logger.error(
        `Error getting job status: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return null;
    }
  }

  async getCodingStatisticsJobStatus(
    jobId: string,
    workspaceId: number
  ): Promise<{
    status:
      | 'pending'
      | 'processing'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'paused';
    progress: number;
    result?: CodingStatistics;
    error?: string;
  } | null> {
    try {
      const bullJob = await this.jobQueueService.getWorkspaceJob(workspaceId, 'coding-statistics', jobId);
      if (!bullJob) {
        return null;
      }

      const state = await bullJob.getState();
      const progress = (bullJob.progress) || 0;
      const status = mapJobStateToStatus(state);
      const { result, error } =
        extractJobResult(bullJob, state);

      return {
        status,
        progress: typeof progress === 'number' ? progress : 0,
        result: result as CodingStatistics,
        error
      };
    } catch (error) {
      this.logger.error(
        `Error getting coding statistics job status: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw error;
    }
  }

  async createCodingStatisticsJob(
    workspaceId: number,
    version: CodingStatisticsVersion = 'v1'
  ): Promise<{ jobId: string; message: string }> {
    const generation = (await this.cacheService.get<number>(getCodingStatisticsGenerationKey(workspaceId))) ?? 0;
    const requestKey = `${workspaceId}:${version}:${generation}`;
    const inFlightRequest = this.statisticsJobRequests.get(requestKey);
    if (inFlightRequest) {
      return inFlightRequest;
    }

    const request = this.createCodingStatisticsJobInternal(workspaceId, version, generation)
      .finally(() => {
        if (this.statisticsJobRequests.get(requestKey) === request) {
          this.statisticsJobRequests.delete(requestKey);
        }
      });
    this.statisticsJobRequests.set(requestKey, request);
    return request;
  }

  private async createCodingStatisticsJobInternal(
    workspaceId: number,
    version: CodingStatisticsVersion,
    generation: number
  ): Promise<{ jobId: string; message: string }> {
    try {
      const cacheKey = getCodingStatisticsCacheKey(workspaceId, version);
      const cachedResult = await this.cacheService.get<CodingStatistics>(
        cacheKey
      );
      if (cachedResult) {
        this.logger.log(
          `Cached coding statistics exist for workspace ${workspaceId} (version: ${version}), returning empty jobId to use cache`
        );
        return { jobId: '', message: 'Using cached coding statistics' };
      }

      await this.jobQueueService.assertNoDependencyConflicts('coding-statistics', workspaceId);

      const activeJob = await this.jobQueueService.getActiveCodingStatisticsJob(workspaceId, version, generation);
      if (activeJob) {
        this.logger.log(
          `Reusing active coding statistics job ${activeJob.id} for workspace ${workspaceId} (version: ${version})`
        );
        return {
          jobId: requireJobId(activeJob),
          message: 'Using active coding statistics job'
        };
      }

      await this.cacheService.delete(cacheKey);

      this.logger.log(
        `No cached coding statistics for workspace ${workspaceId} (version: ${version}), creating job to recalculate`
      );

      const job = await this.jobQueueService.addCodingStatisticsJob(workspaceId, version, undefined, generation);
      this.logger.log(
        `Created coding statistics job ${job.id} for workspace ${workspaceId}`
      );
      return {
        jobId: requireJobId(job),
        message: 'Created coding statistics job - no cache available'
      };
    } catch (error) {
      this.logger.error(
        `Error creating coding statistics job: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw error;
    }
  }

  async cancelJob(
    jobId: string,
    workspaceId: number
  ): Promise<{ success: boolean; message: string }> {
    try {
      const bullJob = await this.jobQueueService.getWorkspaceJob(workspaceId, 'test-person-coding', jobId);
      if (!bullJob) {
        return { success: false, message: `Job with ID ${jobId} not found` };
      }

      const state = await bullJob.getState();
      if (state === 'completed' || state === 'failed') {
        return {
          success: false,
          message: `Job with ID ${jobId} cannot be cancelled because it is already ${state}`
        };
      }

      if (state === 'active') {
        return {
          success: false,
          message: `Job with ID ${jobId} is currently being processed and cannot be cancelled. Please wait for it to complete or use pause instead.`
        };
      }

      const result = await this.jobQueueService.cancelTestPersonCodingJob(
        jobId, workspaceId
      );
      if (result) {
        this.logger.log(`Job ${jobId} has been cancelled successfully`);
        return {
          success: true,
          message: `Job ${jobId} has been cancelled successfully`
        };
      }
      return { success: false, message: `Failed to cancel job ${jobId}` };
    } catch (error) {
      this.logger.error(`Error cancelling job: ${getErrorMessage(error)}`, getErrorStack(error));
      return {
        success: false,
        message: `Error cancelling job: ${getErrorMessage(error)}`
      };
    }
  }

  async deleteJob(
    jobId: string,
    workspaceId: number
  ): Promise<{ success: boolean; message: string }> {
    try {
      const bullJob = await this.jobQueueService.getWorkspaceJob(workspaceId, 'test-person-coding', jobId);
      if (!bullJob) {
        return { success: false, message: `Job with ID ${jobId} not found` };
      }

      const result = await this.jobQueueService.deleteTestPersonCodingJob(
        jobId, workspaceId
      );
      if (result) {
        this.logger.log(`Job ${jobId} has been deleted successfully`);
        return {
          success: true,
          message: `Job ${jobId} has been deleted successfully`
        };
      }
      return { success: false, message: `Failed to delete job ${jobId}` };
    } catch (error) {
      this.logger.error(`Error deleting job: ${getErrorMessage(error)}`, getErrorStack(error));
      return {
        success: false,
        message: `Error deleting job: ${getErrorMessage(error)}`
      };
    }
  }

  /**
   * Calculate Cohen's Kappa for inter-rater agreement between coders
   * @param coderPairs Array of coder pairs with their coding data
   * @param level Calculation level: 'code' for code-level kappa, 'score' for score-level kappa
   * @returns Cohen's Kappa coefficient and related statistics
   */
  calculateCohensKappa(
    coderPairs: KappaPairInput[],
    level: 'code' | 'score' = 'code'
  ): KappaCalculationResult[] {
    return InterraterReliabilityCalculator.calculatePairwise(coderPairs, level);
  }

  roundKappaCalculationResult(result: KappaCalculationResult): KappaCalculationResult {
    return InterraterReliabilityCalculator.toPublicResult(result);
  }

  /**
   * Calculate Fleiss' Kappa as implemented by irr::kappam.fleiss(exact = FALSE).
   * Incomplete cases are omitted listwise, matching the R reference implementation.
   */
  calculateFleissKappa(ratings: Array<Array<number | null>>): FleissKappaResult {
    return InterraterReliabilityCalculator.calculateFleiss(ratings);
  }

  calculateKappaVariableSummary(
    kappaResults: Array<{
      kappa: number | null;
      brennanPredigerKappa?: number | null;
      agreement: number;
      validPairs: number;
    }>,
    weightedMean = false
  ): KappaVariableSummary {
    return InterraterReliabilityCalculator.summarize(
      kappaResults.map(result => ({
        ...result,
        brennanPredigerKappa: result.brennanPredigerKappa ?? null
      })),
      weightedMean
    );
  }
}
