import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException,
  Inject
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager } from 'typeorm';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { summarizeDistribution } from './distribution-plan-result';
import { assertCodingResourceCreation, assertCodingResourceMutation } from '../shared/coding-ownership.policy';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { JobDefinition } from '../../entities/job-definition.entity';
import { JobDefinitionRefreshPreviewDto } from '../../../../../../../api-dto/coding/job-refresh.dto';
import {
  lockWorkspaceTestResultsMutationInTransaction, tryWithWorkspaceTestResultsMutationTransaction, withWorkspaceTestResultsMutationTransaction
} from '../shared/workspace-test-results-lock.util';
import { buildJobDefinitionRefreshPreview } from './job-definition-refresh-preview';
import { CodingJobWorkspaceBusyException } from './coding-job-workspace-busy.exception';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { CodingJobAccessService } from './coding-job-access.service';
import { CodingJobAggregationService } from './coding-job-aggregation.service';
import { CodingJobMutationService } from './coding-job-mutation.service';
import { CodingJobQueryService } from './coding-job-query.service';
import { CodingJobResponsesService } from './coding-job-responses.service';
import { DERIVED_VARIABLE_READER, type DerivedVariableReader } from '../workspace/derived-variable-reader.token';
import { toUppercaseVariableSetMap } from './variable-coverage.util';
import { countDistributionCasesInResponses } from './distribution-case-groups';
import { calculateDistributionPlan, calculateDistributionUsage } from './distribution-plan';
import {
  deduplicateVariableReferences, distributionItems, prepareDistribution
} from './distribution-request';
import {
  isSafeKey, DistributionPreviewRequest, DistributionSummary,
  DistributionPlanRequest, DistributionVariableUsageRequest,
  DistributionVariableUsageBatchRequest, DistributionVariableUsageByStatus, DistributionVariableUsageContext,
  DistributionPlan, JobDefinitionExistingTaskRow, DistributionCreatedJob, DistributedCodingJobsResult,
  DistributedCodingJobsTransactionHook, RefreshDistributedCodingJobsTransactionHook,
  JobDefinitionRefreshCodingJobsResult, SlimResponse, InternalCreateCodingJobDto
} from './coding-job.types';

@Injectable()
export class CodingJobDistributionService {
  private readonly logger = new Logger(CodingJobDistributionService.name);

  constructor(
    @InjectRepository(CodingJob)
    private readonly codingJobRepository: Repository<CodingJob>,
    @InjectRepository(CodingJobUnit)
    private readonly codingJobUnitRepository: Repository<CodingJobUnit>,
    private readonly connection: DataSource,
    @Inject(DERIVED_VARIABLE_READER) private readonly derivedVariableReader: DerivedVariableReader,
    private readonly access: CodingJobAccessService,
    private readonly aggregation: CodingJobAggregationService,
    private readonly mutation: CodingJobMutationService,
    private readonly query: CodingJobQueryService,
    private readonly responses: CodingJobResponsesService
  ) {}

  async previewJobDefinitionRefresh(
    workspaceId: number,
    request: DistributionPlanRequest
  ): Promise<JobDefinitionRefreshPreviewDto> {
    const jobDefinitionId = Number(request.jobDefinitionId);
    if (!Number.isInteger(jobDefinitionId) || jobDefinitionId < 1) {
      throw new BadRequestException('A valid job definition id is required.');
    }

    await this.access.assertDeriveErrorManualCodingEnabled(workspaceId, request);

    const [plan, existingRows, jobsRow, hasCodingWork] = await Promise.all([
      this.buildDistributionPlan(workspaceId, request),
      this.getJobDefinitionExistingTaskRows(workspaceId, jobDefinitionId),
      this.getJobDefinitionJobCounts(workspaceId, jobDefinitionId),
      this.jobDefinitionHasAnyCodingWork(workspaceId, jobDefinitionId)
    ]);

    return buildJobDefinitionRefreshPreview(
      jobDefinitionId,
      plan.plannedCases,
      existingRows,
      jobsRow,
      hasCodingWork
    );
  }

  private async getJobDefinitionExistingTaskRows(
    workspaceId: number,
    jobDefinitionId: number,
    manager?: EntityManager
  ): Promise<JobDefinitionExistingTaskRow[]> {
    const repository = manager ?
      manager.getRepository(CodingJobUnit) :
      this.codingJobUnitRepository;
    const itemKeyExpression =
      "CASE WHEN cju.variable_bundle_id IS NOT NULL THEN CONCAT('bundle:', cju.variable_bundle_id) ELSE CONCAT(cju.unit_name, '::', cju.variable_id) END";
    const query = repository
      .createQueryBuilder('cju')
      .select('cju.response_id', 'responseId')
      .addSelect(itemKeyExpression, 'itemKey')
      .addSelect('coding_job_coder.user_id', 'coderId')
      .addSelect('COUNT(cju.id)', 'taskCount')
      .innerJoin('cju.coding_job', 'coding_job')
      .innerJoin('coding_job.codingJobCoders', 'coding_job_coder')
      .where('coding_job.workspace_id = :workspaceId', { workspaceId })
      .andWhere('coding_job.job_definition_id = :jobDefinitionId', {
        jobDefinitionId
      })
      .andWhere('coding_job.training_id IS NULL')
      .groupBy('cju.response_id')
      .addGroupBy(itemKeyExpression)
      .addGroupBy('coding_job_coder.user_id');
    this.query.applyNonCodingIssueReviewJobFilter(
      query,
      'coding_job',
      'jobDefinitionExistingTasksReviewJobType'
    );

    await this.query.applyCodingJobUnitExclusions(
      query,
      workspaceId,
      'jobDefinitionExistingTasks'
    );
    const rows = await query.getRawMany<{
      responseId: string | number;
      itemKey: string;
      coderId: string | number;
      taskCount: string | number;
    }>();
    return rows
      .map(row => ({
        responseId: Number(row.responseId),
        itemKey: row.itemKey,
        coderId: Number(row.coderId),
        taskCount: Number(row.taskCount)
      }))
      .filter(
        row => Number.isFinite(row.responseId) &&
          Number.isFinite(row.coderId) &&
          Number.isFinite(row.taskCount) &&
          isSafeKey(row.itemKey)
      );
  }

  private async getJobDefinitionJobCounts(
    workspaceId: number,
    jobDefinitionId: number,
    manager?: EntityManager
  ): Promise<{ existingJobsCount: number; staleJobsCount: number }> {
    const repository = manager ?
      manager.getRepository(CodingJob) :
      this.codingJobRepository;
    const queryBuilder = repository
      .createQueryBuilder('coding_job')
      .select('COUNT(coding_job.id)', 'existingJobsCount')
      .addSelect(
        "COUNT(CASE WHEN coding_job.freshness_status <> 'current' THEN 1 END)",
        'staleJobsCount'
      )
      .where('coding_job.workspace_id = :workspaceId', { workspaceId })
      .andWhere('coding_job.job_definition_id = :jobDefinitionId', {
        jobDefinitionId
      });
    this.query.applyNonCodingIssueReviewJobFilter(
      queryBuilder,
      'coding_job',
      'jobDefinitionJobCountsReviewJobType'
    );
    const rawRow = await queryBuilder.getRawOne<{
      existingJobsCount?: string | number;
      staleJobsCount?: string | number;
    }>();

    return {
      existingJobsCount: Number(rawRow?.existingJobsCount || 0),
      staleJobsCount: Number(rawRow?.staleJobsCount || 0)
    };
  }

  private async jobDefinitionHasCodingWork(
    workspaceId: number,
    jobDefinitionId: number,
    manager?: EntityManager,
    applyExclusions = true
  ): Promise<boolean> {
    const repository = manager ?
      manager.getRepository(CodingJobUnit) :
      this.codingJobUnitRepository;
    const query = repository
      .createQueryBuilder('cju')
      .innerJoin('cju.coding_job', 'coding_job')
      .where('coding_job.workspace_id = :workspaceId', { workspaceId })
      .andWhere('coding_job.job_definition_id = :jobDefinitionId', {
        jobDefinitionId
      })
      .andWhere('coding_job.training_id IS NULL')
      .andWhere(
        `(cju.code IS NOT NULL
          OR cju.score IS NOT NULL
          OR cju.is_open = true
          OR cju.notes IS NOT NULL
          OR cju.supervisor_comment IS NOT NULL
          OR cju.coding_issue_option IS NOT NULL)`
      );
    this.query.applyNonCodingIssueReviewJobFilter(
      query,
      'coding_job',
      'jobDefinitionCodingWorkReviewJobType'
    );

    if (applyExclusions) {
      await this.query.applyCodingJobUnitExclusions(
        query,
        workspaceId,
        'jobDefinitionCodingWork'
      );
    }
    return (await query.getCount()) > 0;
  }

  private async jobDefinitionHasAnyCodingWork(
    workspaceId: number,
    jobDefinitionId: number,
    manager?: EntityManager
  ): Promise<boolean> {
    return this.jobDefinitionHasCodingWork(
      workspaceId,
      jobDefinitionId,
      manager,
      false
    );
  }

  private async lockCodingJobUnitsForDefinition(
    manager: EntityManager,
    workspaceId: number,
    jobDefinitionId: number
  ): Promise<void> {
    const query = manager
      .getRepository(CodingJobUnit)
      .createQueryBuilder('cju')
      .select('cju.id', 'id')
      .innerJoin('cju.coding_job', 'coding_job')
      .where('coding_job.workspace_id = :workspaceId', { workspaceId })
      .andWhere('coding_job.job_definition_id = :jobDefinitionId', {
        jobDefinitionId
      })
      .andWhere('coding_job.training_id IS NULL')
      .setLock('pessimistic_write');
    this.query.applyNonCodingIssueReviewJobFilter(
      query,
      'coding_job',
      'lockCodingJobUnitsReviewJobType'
    );
    await query.getRawMany();
  }

  private async assertApprovedJobDefinitionHasNoCreatedJobs(
    manager: EntityManager,
    workspaceId: number,
    jobDefinitionId?: number
  ): Promise<void> {
    if (jobDefinitionId === undefined || jobDefinitionId === null) {
      return;
    }

    const normalizedJobDefinitionId =
      await this.assertApprovedJobDefinitionCanBeUsed(
        manager,
        workspaceId,
        jobDefinitionId
      );

    const existingJobsCount = await manager.getRepository(CodingJob).count({
      where: {
        workspace_id: workspaceId,
        job_definition_id: normalizedJobDefinitionId
      }
    });

    if (existingJobsCount > 0) {
      throw new BadRequestException(
        `Coding jobs already exist for job definition ${normalizedJobDefinitionId}`
      );
    }
  }

  private async assertApprovedJobDefinitionCanBeUsed(
    manager: EntityManager,
    workspaceId: number,
    jobDefinitionId: number
  ): Promise<number> {
    const normalizedJobDefinitionId = Number(jobDefinitionId);

    if (!Number.isFinite(normalizedJobDefinitionId)) {
      throw new BadRequestException('Invalid job definition id');
    }

    const jobDefinition = await manager
      .getRepository(JobDefinition)
      .createQueryBuilder('job_definition')
      .setLock('pessimistic_write')
      .where('job_definition.id = :jobDefinitionId', {
        jobDefinitionId: normalizedJobDefinitionId
      })
      .andWhere('job_definition.workspace_id = :workspaceId', { workspaceId })
      .getOne();

    if (!jobDefinition) {
      throw new NotFoundException(
        `Job definition with ID ${normalizedJobDefinitionId} not found`
      );
    }

    if (jobDefinition.status !== 'approved') {
      throw new BadRequestException(
        'Only approved job definitions can be used to create coding jobs'
      );
    }

    return normalizedJobDefinitionId;
  }

  private addCompletedResponsesToAssignedSets(
    responses: SlimResponse[],
    assignedResponseIdSets: Set<number>[]
  ): void {
    const completedStatus = statusStringToNumber('CODING_COMPLETE');
    responses
      .filter(response => response.statusV2 === completedStatus)
      .forEach(response => {
        assignedResponseIdSets.forEach(assignedResponseIds => {
          assignedResponseIds.add(response.id);
        });
      });
  }

  private async buildDistributionPlan(
    workspaceId: number,
    request: DistributionPlanRequest,
    manager?: EntityManager
  ): Promise<DistributionPlan> {
    const prepared = prepareDistribution(workspaceId, request);
    const { coders, items, variables: allVariables } = prepared;
    await this.access.assertCodersCanCodeInWorkspace(
      coders.map(coder => coder.id),
      workspaceId,
      manager
    );

    if (items.length === 0) {
      return {
        distribution: {},
        distributionByCoderId: {},
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        warnings: [],
        jobsToCreate: [],
        plannedCases: [],
        pairDistribution: {},
        tasksPerCoder: {},
        coderWeights: {}
      };
    }

    const matchingFlags = await this.aggregation.getResponseMatchingMode(
      workspaceId,
      manager
    );
    const aggregationThreshold = await this.aggregation.getAggregationThreshold(
      workspaceId,
      manager
    );
    const derivedVariableMap =
      await this.derivedVariableReader.getDerivedVariableMap(workspaceId);
    const derivedVariableSets =
      toUppercaseVariableSetMap(derivedVariableMap);
    const allResponses = await this.responses.getSlimResponsesForVariableCoverage(
      workspaceId,
      allVariables,
      matchingFlags,
      aggregationThreshold,
      derivedVariableMap,
      manager
    );
    const assignedResponseIds = await this.responses.getAssignedResponseIdsForVariables(
      workspaceId,
      allVariables,
      request.jobDefinitionId,
      manager
    );
    this.addCompletedResponsesToAssignedSets(allResponses, [
      assignedResponseIds
    ]);

    return calculateDistributionPlan(prepared, {
      matchingFlags, aggregationThreshold, derivedVariableSets, allResponses, assignedResponseIds
    });
  }

  async calculateDistributionVariableUsage(
    workspaceId: number,
    request: DistributionVariableUsageRequest
  ): Promise<Map<string, number>> {
    const context = await this.createDistributionVariableUsageContext(
      workspaceId,
      [request]
    );
    return this.getTotalVariableUsageByVariable(
      calculateDistributionUsage(
        workspaceId,
        request,
        context
      )
    );
  }

  async calculateDistributionVariableUsageBatch(
    workspaceId: number,
    requests: DistributionVariableUsageBatchRequest[]
  ): Promise<Map<string | number, Map<string, number>>> {
    const usageByRequestKey = new Map<string | number, Map<string, number>>();

    if (requests.length === 0) {
      return usageByRequestKey;
    }

    const context = await this.createDistributionVariableUsageContext(
      workspaceId,
      requests
    );
    requests.forEach(request => {
      usageByRequestKey.set(
        request.key,
        this.getTotalVariableUsageByVariable(
          calculateDistributionUsage(
            workspaceId,
            request,
            context
          )
        )
      );
    });

    return usageByRequestKey;
  }

  async calculateDistributionVariableUsageByStatusBatch(
    workspaceId: number,
    requests: DistributionVariableUsageBatchRequest[]
  ): Promise<Map<string | number, Map<string, DistributionVariableUsageByStatus>>> {
    const usageByRequestKey = new Map<string | number, Map<string, DistributionVariableUsageByStatus>>();

    if (requests.length === 0) {
      return usageByRequestKey;
    }

    const context = await this.createDistributionVariableUsageContext(
      workspaceId,
      requests
    );
    requests.forEach(request => {
      usageByRequestKey.set(
        request.key,
        calculateDistributionUsage(
          workspaceId,
          request,
          context
        )
      );
    });

    return usageByRequestKey;
  }

  private async createDistributionVariableUsageContext(
    workspaceId: number,
    requests: DistributionVariableUsageRequest[]
  ): Promise<DistributionVariableUsageContext> {
    const allVariables = deduplicateVariableReferences(
      requests.flatMap(distributionItems).flatMap(item => item.itemVariables)
    );

    if (allVariables.length === 0) {
      return {
        matchingFlags: [],
        aggregationThreshold: null,
        derivedVariableSets: new Map(),
        allResponses: [],
        assignedResponseIds: new Set(),
        assignedResponseIdsByExcludedJobDefinitionId: new Map()
      };
    }

    const excludedJobDefinitionIds = Array.from(
      new Set(
        requests
          .map(request => Number(request.excludeJobDefinitionId))
          .filter(jobDefinitionId => (
            Number.isInteger(jobDefinitionId) &&
            jobDefinitionId > 0
          ))
      )
    );
    const [
      matchingFlags,
      aggregationThreshold,
      derivedVariableMap
    ] = await Promise.all([
      this.aggregation.getResponseMatchingMode(workspaceId),
      this.aggregation.getAggregationThreshold(workspaceId),
      this.derivedVariableReader.getDerivedVariableMap(workspaceId)
    ]);
    const [
      allResponses,
      assignedResponseIds,
      assignedResponseIdsByExcludedJobDefinitionIdEntries
    ] = await Promise.all([
      this.responses.getSlimResponsesForVariableCoverage(
        workspaceId,
        allVariables,
        matchingFlags,
        aggregationThreshold,
        derivedVariableMap
      ),
      this.responses.getAssignedResponseIdsForVariables(workspaceId, allVariables),
      Promise.all(
        excludedJobDefinitionIds.map(async jobDefinitionId => [
          jobDefinitionId,
          await this.responses.getAssignedResponseIdsForVariables(
            workspaceId,
            allVariables,
            jobDefinitionId
          )
        ] as const)
      )
    ]);
    this.addCompletedResponsesToAssignedSets(allResponses, [
      assignedResponseIds,
      ...assignedResponseIdsByExcludedJobDefinitionIdEntries.map(([, ids]) => ids)
    ]);

    return {
      matchingFlags,
      aggregationThreshold,
      derivedVariableSets: toUppercaseVariableSetMap(derivedVariableMap),
      allResponses,
      assignedResponseIds,
      assignedResponseIdsByExcludedJobDefinitionId: new Map(
        assignedResponseIdsByExcludedJobDefinitionIdEntries
      )
    };
  }

  private getTotalVariableUsageByVariable(
    usageByStatus: Map<string, DistributionVariableUsageByStatus>
  ): Map<string, number> {
    return new Map(
      Array.from(usageByStatus.entries()).map(([variableKey, usage]) => [
        variableKey,
        usage.total
      ])
    );
  }

  async calculateDistribution(
    workspaceId: number,
    request: DistributionPreviewRequest
  ): Promise<DistributionSummary> {
    await this.access.assertDeriveErrorManualCodingEnabled(workspaceId, request);
    return summarizeDistribution(await this.buildDistributionPlan(workspaceId, request));
  }

  async refreshDistributedCodingJobs(
    workspaceId: number,
    request: DistributionPlanRequest,
    afterRefreshInTransaction?: RefreshDistributedCodingJobsTransactionHook,
    actorUserId?: number
  ): Promise<JobDefinitionRefreshCodingJobsResult> {
    const jobDefinitionId = Number(request.jobDefinitionId);
    if (!Number.isInteger(jobDefinitionId) || jobDefinitionId < 1) {
      throw new BadRequestException('A valid job definition id is required.');
    }

    const result = await withWorkspaceTestResultsMutationTransaction(this.connection, async manager => {
      await lockWorkspaceTestResultsMutationInTransaction(manager, workspaceId);
      const definition = await assertCodingResourceMutation(manager, workspaceId, 'definition', jobDefinitionId, actorUserId);
      const ownedRequest = { ...request, creatorUserId: definition.creatorUserId };
      const affectedJobs = await manager.find(CodingJob, { where: { workspace_id: workspaceId, job_definition_id: jobDefinitionId } });
      for (const job of affectedJobs) await assertCodingResourceMutation(manager, workspaceId, 'job', job.id, actorUserId);
      await this.access.assertDeriveErrorManualCodingEnabled(
        workspaceId,
        request,
        manager
      );
      await this.assertApprovedJobDefinitionCanBeUsed(
        manager,
        workspaceId,
        jobDefinitionId
      );
      await this.lockCodingJobUnitsForDefinition(
        manager,
        workspaceId,
        jobDefinitionId
      );

      const [existingRows, jobsRow, hasCodingWork] = await Promise.all([
        this.getJobDefinitionExistingTaskRows(
          workspaceId,
          jobDefinitionId,
          manager
        ),
        this.getJobDefinitionJobCounts(workspaceId, jobDefinitionId, manager),
        this.jobDefinitionHasAnyCodingWork(
          workspaceId,
          jobDefinitionId,
          manager
        )
      ]);

      const transactionPlan = await this.buildDistributionPlan(
        workspaceId,
        request,
        manager
      );
      const preview = buildJobDefinitionRefreshPreview(
        jobDefinitionId,
        transactionPlan.plannedCases,
        existingRows,
        jobsRow,
        hasCodingWork
      );

      if (!preview.canApply) {
        throw new BadRequestException(
          preview.blockingReason || 'Job definition refresh cannot be applied.'
        );
      }

      if (preview.existingJobsCount > 0) {
        await this.mutation.deleteCodingJobsByDefinitionInManager(
          manager,
          workspaceId,
          jobDefinitionId
        );
        for (const job of affectedJobs) {
          await this.mutation.recordJobEvent(manager, workspaceId, job.id, 'CODING_JOB_DELETED', actorUserId);
        }
      }

      const createdJobs = await this.createDistributedCodingJobsFromPlanInManager(
        workspaceId, ownedRequest, transactionPlan, manager, actorUserId
      );
      const refreshed = {
        ...this.buildDistributedCodingJobsResult(transactionPlan, createdJobs),
        preview
      };
      await afterRefreshInTransaction?.(manager, refreshed);
      return refreshed;
    });

    await this.mutation.invalidateIncompleteVariablesCache(workspaceId);
    return result;
  }

  private async createDistributedCodingJobsFromPlanInManager(
    workspaceId: number,
    request: DistributionPlanRequest,
    plan: DistributionPlan,
    manager: EntityManager,
    actorUserId?: number
  ): Promise<DistributionCreatedJob[]> {
    const createdJobs: DistributionCreatedJob[] = [];

    for (const { item, coder, unitSubset } of plan.jobsToCreate) {
      const jobName =
        item.type === 'bundle' ?
          `Job ${item.itemLabel} (${coder.name})` :
          `Job ${item.item.unitName} - ${item.item.variableId} (${coder.name})`;
      const createCodingJobDto: InternalCreateCodingJobDto = {
        creatorUserId: request.creatorUserId ?? null,
        name: jobName,
        assignedCoders: [coder.id],
        caseOrderingMode: item.itemCaseOrderingMode,
        jobDefinitionId: request.jobDefinitionId,
        showScore: request.showScore,
        allowComments: request.allowComments,
        suppressGeneralInstructions: request.suppressGeneralInstructions,
        missings_profile_id: request.missingsProfileId,
        ...(item.type === 'bundle' ?
          { variableBundleIds: [item.item.id] } :
          { variables: item.itemVariables })
      };
      const codingJob = await this.mutation.createCodingJobWithUnitSubsetInManager(
        workspaceId,
        createCodingJobDto,
        unitSubset,
        manager,
        actorUserId
      );

      createdJobs.push({
        itemKey: item.itemKey,
        coderId: coder.id,
        coderName: coder.name,
        variable:
          item.type === 'bundle' ?
            { unitName: item.itemLabel, variableId: '' } :
            {
              unitName: item.item.unitName,
              variableId: item.item.variableId
            },
        jobId: codingJob.id,
        jobName,
        caseCount: countDistributionCasesInResponses(
          item,
          unitSubset
        )
      });
    }

    return createdJobs;
  }

  private buildDistributedCodingJobsResult(
    plan: DistributionPlan,
    createdJobs: DistributionCreatedJob[]
  ): DistributedCodingJobsResult {
    return {
      success: true,
      jobsCreated: createdJobs.length,
      message: `Created ${createdJobs.length} distributed coding jobs`,
      ...summarizeDistribution(plan),
      jobs: createdJobs
    };
  }

  async createDistributedCodingJobs(
    workspaceId: number,
    request: DistributionPlanRequest,
    afterCreateInTransaction?: DistributedCodingJobsTransactionHook,
    actorUserId?: number
  ): Promise<DistributedCodingJobsResult> {
    await assertCodingResourceCreation(this.codingJobRepository.manager, workspaceId, actorUserId);
    if (request.jobDefinitionId) {
      await assertCodingResourceMutation(this.codingJobRepository.manager, workspaceId, 'definition', request.jobDefinitionId, actorUserId);
    }
    this.logger.log(`Creating distributed coding jobs for workspace ${workspaceId}`);

    const createdJobs: DistributionCreatedJob[] = [];

    try {
      await this.access.assertDeriveErrorManualCodingEnabled(workspaceId, request);
      const plan = await this.buildDistributionPlan(workspaceId, request);

      if (
        plan.jobsToCreate.length > 0 ||
        request.jobDefinitionId !== undefined
      ) {
        const attempt = await tryWithWorkspaceTestResultsMutationTransaction(this.connection, workspaceId, async manager => {
          const creatorUserId = request.jobDefinitionId ?
            (await assertCodingResourceMutation(manager, workspaceId, 'definition', request.jobDefinitionId, actorUserId)).creatorUserId :
            await assertCodingResourceCreation(manager, workspaceId, actorUserId);
          const ownedRequest = { ...request, creatorUserId };
          await this.assertApprovedJobDefinitionHasNoCreatedJobs(
            manager,
            workspaceId,
            request.jobDefinitionId
          );

          createdJobs.push(
            ...(await this.createDistributedCodingJobsFromPlanInManager(
              workspaceId,
              ownedRequest,
              plan,
              manager,
              actorUserId
            ))
          );

          if (afterCreateInTransaction) {
            await afterCreateInTransaction(
              manager,
              this.buildDistributedCodingJobsResult(plan, createdJobs)
            );
          }
        });
        if (!attempt.acquired) throw new CodingJobWorkspaceBusyException();
      }

      this.logger.log(`Successfully created ${createdJobs.length} distributed coding jobs`);
      await this.mutation.invalidateIncompleteVariablesCache(workspaceId);

      return this.buildDistributedCodingJobsResult(plan, createdJobs);
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof CodingJobWorkspaceBusyException) throw error;
      this.logger.error(
        `Error creating distributed coding jobs: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return {
        success: false,
        jobsCreated: 0,
        message: `Failed to create distributed jobs: ${getErrorMessage(error)}`,
        distribution: {},
        distributionByCoderId: {},
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        warnings: [],
        pairDistribution: {},
        tasksPerCoder: {},
        coderWeights: {},
        jobs: []
      };
    }
  }
}
