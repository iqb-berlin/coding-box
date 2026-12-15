import {
  Injectable, NotFoundException, BadRequestException
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository, In } from 'typeorm';
import { lockWorkspaceTestResultsMutationInTransaction, withWorkspaceTestResultsMutationTransaction } from '../shared/workspace-test-results-lock.util';
import { assertCodingResourceCreation, assertCodingResourceMutation } from '../shared/coding-ownership.policy';
import {
  JobDefinition,
  JobDefinitionDistributionSnapshotSource,
  JobDefinitionVariable,
  JobDefinitionVariableBundle,
  CaseOrderingMode
} from '../../entities/job-definition.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import User from '../../entities/user.entity';
import {
  CodingJobService,
  DistributionVariableUsageByStatus
} from '../coding/coding-job.service';
import { CodingValidationService } from '../coding/coding-validation.service';
import { MissingsProfilesService } from '../coding/missings-profiles.service';
import { CreateJobDefinitionDto } from '../../../admin/coding-job/dto/create-job-definition.dto';
import { UpdateJobDefinitionDto } from '../../../admin/coding-job/dto/update-job-definition.dto';
import { ApproveJobDefinitionDto } from '../../../admin/coding-job/dto/approve-job-definition.dto';
import {
  JobDefinitionRefreshApplyResultDto,
  JobDefinitionRefreshPreviewDto
} from '../../../../../../../api-dto/coding/job-refresh.dto';
import {
  DistributionResultForSnapshot,
  buildDistributionSnapshot,
  getSnapshotCoderIds,
  writeDistributionCsv
} from './job-definition-snapshot';
import {
  PlannedVariableUsageBatchRequest,
  DefinitionDistributionRequest,
  makeVariableKey,
  buildDistributionVariableSelection,
  createDistributionSeed,
  getDefinitionDistributionSeed,
  buildPlannedVariableUsageBatchRequest,
  buildDefinitionUsageRequest,
  definitionsForPlanning,
  mergeSavedBundleVariableOptions,
  toOptionalNumber,
  buildDistributionRequest
} from './job-definition-distribution';
import {
  ResolvedCoderAssignments,
  getStoredCoderAssignments,
  resolveCoderAssignments
} from './job-definition-coders';
import {
  findVariableConflicts, getDeriveErrorVariableKeysFromUsageRequests, getAvailableCasesForConflict
} from './job-definition-conflicts';
import { JournalService } from '../shared/journal.service';

type HydratedJobDefinitionVariableBundle = JobDefinitionVariableBundle & {
  description?: string;
  createdAt?: Date;
  updatedAt?: Date;
  variables?: JobDefinitionVariable[];
};

type GetJobDefinitionsOptions = {
  includePlannedUsage?: boolean;
};

export type JobDefinitionWithCreatedJobsCount = JobDefinition & {
  createdJobsCount: number;
  created_jobs_count: number;
  blockingCreatedJobsCount: number;
  blocking_created_jobs_count: number;
  openCreatedJobsCount: number;
  open_created_jobs_count: number;
  plannedVariableUsage: Record<string, number>;
  planned_variable_usage: Record<string, number>;
  plannedVariableUsageByStatus: Record<string, DistributionVariableUsageByStatus>;
  planned_variable_usage_by_status: Record<string, DistributionVariableUsageByStatus>;
};

interface JobDefinitionValidationState {
  status?: JobDefinition['status'];
  assignedVariables?: JobDefinitionVariable[];
  assignedVariableBundles?: JobDefinitionVariableBundle[];
  assignedCoders?: number[];
  durationSeconds?: number;
  maxCodingCases?: number | null;
  doubleCodingAbsolute?: number;
  doubleCodingPercentage?: number;
  caseOrderingMode?: CaseOrderingMode;
}

type ExistingJobBoundUpdateField =
  | 'status'
  | 'assignedVariables'
  | 'assignedVariableBundles'
  | 'assignedCoders'
  | 'assignedCoderConfigs'
  | 'missingsProfileId'
  | 'maxCodingCases'
  | 'doubleCodingAbsolute'
  | 'doubleCodingPercentage'
  | 'caseOrderingMode';

const DISTRIBUTION_RELEVANT_UPDATE_FIELDS = new Set<ExistingJobBoundUpdateField>([
  'assignedVariables',
  'assignedVariableBundles',
  'maxCodingCases',
  'caseOrderingMode'
]);

interface PreparedJobDefinitionUpdate {
  existingDefinition: JobDefinition;
  updatedDefinition: JobDefinition;
  nextState: JobDefinitionValidationState;
  nextCoderAssignments: ResolvedCoderAssignments;
  nextMissingsProfileId: number | undefined;
  distributionSeed: string;
  createdJobsCount: number;
  changedExistingJobBoundFields: ExistingJobBoundUpdateField[];
}

interface PrepareJobDefinitionUpdateOptions {
  manager?: EntityManager;
  ignoreMissingValidationAvailabilityForExistingVariables?: boolean;
}

interface VariableConflictCheckRequest {
  jobDefinitionId?: number;
  assignedVariables: JobDefinitionVariable[];
  assignedVariableBundles: JobDefinitionVariableBundle[];
  maxCodingCases?: number | null;
  caseOrderingMode?: CaseOrderingMode;
  distributionSeed?: string;
  excludeJobDefinitionId?: number;
  requireAssignedBundles?: boolean;
  ignoreMissingValidationAvailabilityForVariableKeys?: Set<string>;
}

@Injectable()
export class JobDefinitionService {
  constructor(
    @InjectRepository(JobDefinition)
    private jobDefinitionRepository: Repository<JobDefinition>,
    @InjectRepository(VariableBundle)
    private variableBundleRepository: Repository<VariableBundle>,
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    private codingJobService: CodingJobService,
    private codingValidationService: CodingValidationService,
    private missingsProfilesService: MissingsProfilesService
  ) { }

  private async checkVariableConflicts(
    workspaceId: number,
    request: VariableConflictCheckRequest
  ): Promise<string[]> {
    const hydratedAssignedBundles = await this.hydrateVariableBundles(
      request.assignedVariableBundles,
      request.requireAssignedBundles
    );
    const existingDefinitions = await this.jobDefinitionRepository.find({
      where: { workspace_id: workspaceId }
    });
    const existingDefinitionIds = existingDefinitions
      .map(definition => definition.id)
      .filter((definitionId): definitionId is number => definitionId !== undefined);
    const createdJobsCountByDefinitionId = await this.codingJobService.getCodingJobCountsByDefinitionIds(
      workspaceId,
      existingDefinitionIds
    );

    const requestedUsageKey = 'requested';
    const requestedUsageRequest = buildPlannedVariableUsageBatchRequest(
      requestedUsageKey,
      {
        id: request.jobDefinitionId,
        assigned_variables: request.assignedVariables || [],
        assigned_variable_bundles: hydratedAssignedBundles,
        max_coding_cases: request.maxCodingCases,
        case_ordering_mode: request.caseOrderingMode,
        distribution_seed: request.distributionSeed
      }
    );
    if (request.excludeJobDefinitionId !== undefined) {
      requestedUsageRequest.excludeJobDefinitionId = request.excludeJobDefinitionId;
    }
    const remaining = definitionsForPlanning(
      existingDefinitions, createdJobsCountByDefinitionId, request.excludeJobDefinitionId
    );
    const bundles = await this.loadBundleIndex(remaining.flatMap(definition => definition.assigned_variable_bundles ?? []));
    const existingUsageRequests = remaining.map(definition => buildDefinitionUsageRequest({
      ...definition,
      assigned_variable_bundles: this.resolveBundleVariables(definition.assigned_variable_bundles ?? [], bundles)
    }));
    const requestedDeriveErrorVariableKeys = getDeriveErrorVariableKeysFromUsageRequests([
      requestedUsageRequest
    ]);
    const incompleteVariables = await this.codingValidationService.getCodingIncompleteVariables(
      workspaceId,
      undefined,
      undefined,
      requestedDeriveErrorVariableKeys.size > 0,
      request.excludeJobDefinitionId
    );
    const availableCasesByVariable = new Map(
      incompleteVariables.map(variable => {
        const variableKey = makeVariableKey(variable.unitName, variable.variableId);
        return [
          variableKey,
          getAvailableCasesForConflict(
            variable,
            requestedDeriveErrorVariableKeys.has(variableKey)
          )
        ];
      })
    );
    const availableUsageKey = 'available';
    const availableUsageRequest: PlannedVariableUsageBatchRequest | undefined =
      typeof requestedUsageRequest.maxCodingCases === 'number' &&
      requestedUsageRequest.maxCodingCases > 0 ?
        {
          ...requestedUsageRequest,
          key: availableUsageKey,
          maxCodingCases: null
        } :
        undefined;
    const usageRequests = availableUsageRequest ?
      [requestedUsageRequest, ...existingUsageRequests, availableUsageRequest] :
      [requestedUsageRequest, ...existingUsageRequests];
    const usageByRequestKey = await this.codingJobService.calculateDistributionVariableUsageByStatusBatch(
      workspaceId,
      usageRequests
    );
    return findVariableConflicts({
      usageByRequestKey,
      requestedUsageKey,
      availableUsageKey: availableUsageRequest?.key,
      existingUsageRequests,
      requestedDeriveErrorVariableKeys,
      availableCasesByVariable,
      ignoreMissingValidationAvailabilityForVariableKeys: request.ignoreMissingValidationAvailabilityForVariableKeys
    });
  }

  private async getDistributionVariableKeysForDefinition(
    jobDefinition: JobDefinition
  ): Promise<Set<string>> {
    const hydratedBundles = await this.hydrateVariableBundles(
      jobDefinition.assigned_variable_bundles || []
    );
    const variableSelection = buildDistributionVariableSelection(
      jobDefinition.assigned_variables || [],
      hydratedBundles
    );

    return new Set([
      ...variableSelection.selectedVariables.map(
        variable => makeVariableKey(variable.unitName, variable.variableId)
      ),
      ...variableSelection.selectedVariableBundles.flatMap(bundle => (
        bundle.variables.map(
          variable => makeVariableKey(variable.unitName, variable.variableId)
        )
      ))
    ]);
  }

  private async loadBundleIndex(assigned: JobDefinitionVariableBundle[], manager?: EntityManager): Promise<Map<number, VariableBundle>> {
    const ids = new Set(assigned.map(bundle => bundle.id));
    if (!ids.size) return new Map();
    const bundles = await (manager?.getRepository(VariableBundle) || this.variableBundleRepository).find({
      where: { id: In([...ids]) }
    });
    return new Map(bundles.map(bundle => [bundle.id, bundle]));
  }

  private async hydrateVariableBundles(
    assignedVariableBundles: JobDefinitionVariableBundle[] = [],
    requireAllBundles = false
  ): Promise<JobDefinitionVariableBundle[]> {
    const variableBundlesById = await this.loadBundleIndex(assignedVariableBundles);
    if (requireAllBundles) {
      const missingBundleIds = assignedVariableBundles.map(bundle => bundle.id).filter(id => !variableBundlesById.has(id));
      if (missingBundleIds.length > 0) {
        throw new BadRequestException(
          `Unknown variable bundle IDs: ${missingBundleIds.join(', ')}`
        );
      }
    }

    return this.resolveBundleVariables(assignedVariableBundles, variableBundlesById);
  }

  private resolveBundleVariables(
    assignedVariableBundles: JobDefinitionVariableBundle[],
    variableBundlesById: ReadonlyMap<number, VariableBundle>
  ): JobDefinitionVariableBundle[] {
    return assignedVariableBundles.map(bundle => ({
      ...bundle,
      variables: mergeSavedBundleVariableOptions(
        variableBundlesById.get(bundle.id)?.variables || [],
        bundle.variables || []
      )
    }));
  }

  private async assertAssignedVariableBundlesExist(
    assignedVariableBundles?: JobDefinitionVariableBundle[]
  ): Promise<void> {
    await this.hydrateVariableBundles(assignedVariableBundles, true);
  }

  private async hydrateAssignedVariableBundles(definitions: JobDefinition[], manager?: EntityManager): Promise<void> {
    const byId = await this.loadBundleIndex(
      definitions.flatMap(definition => definition.assigned_variable_bundles ?? []), manager
    );
    for (const definition of definitions) {
      const assigned = definition.assigned_variable_bundles;
      if (!assigned?.length) continue;
      const modes = new Map(assigned.map(bundle => [bundle.id, bundle.caseOrderingMode]));
      const hydrated: HydratedJobDefinitionVariableBundle[] = [];
      for (const saved of assigned) {
        const bundle = byId.get(saved.id);
        if (!bundle) continue;
        hydrated.push({
          id: bundle.id,
          name: bundle.name,
          description: bundle.description,
          createdAt: bundle.created_at,
          updatedAt: bundle.updated_at,
          variables: mergeSavedBundleVariableOptions(bundle.variables || [], saved.variables || []),
          caseOrderingMode: modes.get(bundle.id)
        });
      }
      definition.assigned_variable_bundles = hydrated;
    }
  }

  private validateDefinitionState(definition: JobDefinitionValidationState): void {
    const assignedVariables = definition.assignedVariables || [];
    const assignedVariableBundles = definition.assignedVariableBundles || [];
    const assignedCoders = definition.assignedCoders || [];

    if (assignedVariables.length === 0 && assignedVariableBundles.length === 0) {
      throw new BadRequestException('At least one variable or variable bundle must be assigned.');
    }

    if (assignedCoders.length === 0) {
      throw new BadRequestException('At least one coder must be assigned.');
    }

    this.validatePositiveNumber(definition.durationSeconds, 'durationSeconds', 1);
    this.validatePositiveNumber(definition.maxCodingCases, 'maxCodingCases', 1);
    this.validatePositiveNumber(definition.doubleCodingAbsolute, 'doubleCodingAbsolute', 0);
    this.validatePositiveNumber(definition.doubleCodingPercentage, 'doubleCodingPercentage', 0, 100);

    if (
      (definition.doubleCodingAbsolute || 0) > 0 &&
      (definition.doubleCodingPercentage || 0) > 0
    ) {
      throw new BadRequestException(
        'Use either doubleCodingAbsolute or doubleCodingPercentage, not both.'
      );
    }

    if (
      ((definition.doubleCodingAbsolute || 0) > 0 ||
        Number(definition.doubleCodingPercentage || 0) > 0) &&
      assignedCoders.length < 2
    ) {
      throw new BadRequestException(
        'Double coding requires at least two assigned coders.'
      );
    }

    if (
      definition.caseOrderingMode !== undefined &&
      !['continuous', 'alternating'].includes(definition.caseOrderingMode)
    ) {
      throw new BadRequestException('caseOrderingMode must be either continuous or alternating.');
    }

    assignedVariableBundles.forEach(bundle => {
      if (
        bundle.caseOrderingMode !== undefined &&
        !['continuous', 'alternating'].includes(bundle.caseOrderingMode)
      ) {
        throw new BadRequestException(
          `Invalid case ordering mode for variable bundle ${bundle.id}.`
        );
      }
    });
  }

  private validatePositiveNumber(
    value: unknown,
    fieldName: string,
    min: number,
    max?: number
  ): void {
    if (value === undefined || value === null) {
      return;
    }

    const numberValue = Number(value);

    if (Number.isNaN(numberValue)) {
      throw new BadRequestException(`${fieldName} must be a number.`);
    }

    if (numberValue < min) {
      throw new BadRequestException(`${fieldName} must be greater than or equal to ${min}.`);
    }

    if (max !== undefined && numberValue > max) {
      throw new BadRequestException(`${fieldName} must be less than or equal to ${max}.`);
    }
  }

  private validateStatusTransition(
    currentStatus: JobDefinition['status'],
    nextStatus?: JobDefinition['status']
  ): void {
    if (!nextStatus || currentStatus === nextStatus) {
      return;
    }

    const allowedTransitions = new Set([
      'draft->pending_review',
      'draft->approved',
      'pending_review->draft',
      'pending_review->approved',
      'approved->draft'
    ]);

    const transition = `${currentStatus}->${nextStatus}`;

    if (!allowedTransitions.has(transition)) {
      throw new BadRequestException(
        `Invalid status transition from ${currentStatus} to ${nextStatus}`
      );
    }
  }

  private async appendDistributionSnapshot(
    jobDefinitionId: number,
    source: JobDefinitionDistributionSnapshotSource,
    request: DefinitionDistributionRequest,
    result: DistributionResultForSnapshot,
    manager?: EntityManager
  ): Promise<void> {
    const repository = manager?.getRepository(JobDefinition) || this.jobDefinitionRepository;
    const jobDefinition = await repository.findOne({
      where: { id: jobDefinitionId }
    });

    if (!jobDefinition) {
      throw new NotFoundException(`Job definition with ID ${jobDefinitionId} not found`);
    }

    const snapshots = Array.isArray(jobDefinition.distribution_snapshots) ?
      jobDefinition.distribution_snapshots :
      [];
    jobDefinition.distribution_snapshots = [
      ...snapshots,
      buildDistributionSnapshot(source, request, result)
    ];

    await repository.save(jobDefinition);
  }

  async createJobDefinition(createDto: CreateJobDefinitionDto, workspaceId: number,
                            actorUserId?: number): Promise<JobDefinition> {
    return withWorkspaceTestResultsMutationTransaction(this.jobDefinitionRepository.manager, async transactionManager => {
      await lockWorkspaceTestResultsMutationInTransaction(transactionManager, workspaceId);
      const repository = transactionManager.getRepository(JobDefinition);

      const creatorUserId = await assertCodingResourceCreation(transactionManager, workspaceId, actorUserId);
      const coderAssignments = resolveCoderAssignments(createDto);
      const distributionSeed = createDto.distributionSeed || createDistributionSeed(workspaceId);
      const missingsProfileId = await this.missingsProfilesService.resolveMissingsProfileId(
        workspaceId,
        createDto.missingsProfileId,
        transactionManager
      );

      await this.codingJobService.assertDeriveErrorManualCodingEnabled(
        workspaceId,
        {
          selectedVariables: createDto.assignedVariables || [],
          selectedVariableBundles: createDto.assignedVariableBundles || []
        }
      );

      this.validateDefinitionState({
        status: createDto.status ?? 'draft',
        assignedVariables: createDto.assignedVariables,
        assignedVariableBundles: createDto.assignedVariableBundles,
        assignedCoders: coderAssignments.assignedCoders,
        durationSeconds: createDto.durationSeconds,
        maxCodingCases: createDto.maxCodingCases,
        doubleCodingAbsolute: createDto.doubleCodingAbsolute,
        doubleCodingPercentage: createDto.doubleCodingPercentage,
        caseOrderingMode: createDto.caseOrderingMode
      });
      await this.codingJobService.assertCodersCanCodeInWorkspace(
        coderAssignments.assignedCoders,
        workspaceId,
        transactionManager
      );

      const conflicts = await this.checkVariableConflicts(
        workspaceId,
        {
          assignedVariables: createDto.assignedVariables || [],
          assignedVariableBundles: createDto.assignedVariableBundles || [],
          maxCodingCases: createDto.maxCodingCases,
          caseOrderingMode: createDto.caseOrderingMode,
          distributionSeed,
          requireAssignedBundles: true
        }
      );

      if (conflicts.length > 0) {
        throw new BadRequestException(
          `The following variables have no remaining cases for this job definition: ${conflicts.join(', ')}`
        );
      }

      const jobDefinition = repository.create({
        workspace_id: workspaceId,
        creatorUserId,
        name: createDto.name,
        description: createDto.description ?? null,
        status: createDto.status ?? 'draft',
        assigned_variables: createDto.assignedVariables,
        assigned_variable_bundles: this.toStoredAssignedVariableBundles(
          createDto.assignedVariableBundles
        ),
        assigned_coders: coderAssignments.assignedCoders,
        assigned_coder_configs: coderAssignments.assignedCoderConfigs,
        missings_profile_id: missingsProfileId,
        distribution_seed: distributionSeed,
        duration_seconds: createDto.durationSeconds,
        max_coding_cases: createDto.maxCodingCases,
        double_coding_absolute: createDto.doubleCodingAbsolute,
        double_coding_percentage: createDto.doubleCodingPercentage,
        case_ordering_mode: createDto.caseOrderingMode,
        show_score: createDto.showScore ?? false,
        allow_comments: createDto.allowComments ?? true,
        suppress_general_instructions: createDto.suppressGeneralInstructions ?? false
      });

      const saved = await repository.save(jobDefinition);
      await this.recordDefinitionEvent(transactionManager, workspaceId, saved.id, 'JOB_DEFINITION_CREATED', actorUserId);
      return saved;
    });
  }

  async getJobDefinition(id: number, workspaceId: number, manager?: EntityManager): Promise<JobDefinition> {
    const jobDefinition = await (manager?.getRepository(JobDefinition) || this.jobDefinitionRepository).findOne({
      where: {
        id,
        workspace_id: workspaceId
      }
    });

    if (!jobDefinition) {
      throw new NotFoundException(`Job definition with ID ${id} not found`);
    }

    await this.hydrateAssignedVariableBundles([jobDefinition], manager);

    return jobDefinition;
  }

  async exportDistributionSnapshotAsCsv(
    jobDefinitionId: number,
    workspaceId: number
  ): Promise<string> {
    const jobDefinition = await this.getJobDefinition(jobDefinitionId, workspaceId);
    const snapshots = Array.isArray(jobDefinition.distribution_snapshots) ?
      jobDefinition.distribution_snapshots :
      [];
    const snapshot = snapshots[snapshots.length - 1];

    if (!snapshot) {
      throw new BadRequestException(
        'No stored distribution snapshot is available for this job definition'
      );
    }

    const coderIds = getSnapshotCoderIds(snapshot);
    const coderNamesById = await this.getCoderNamesById(coderIds);
    return writeDistributionCsv(jobDefinition, snapshot, coderIds, coderNamesById);
  }

  private async getCoderNamesById(coderIds: number[]): Promise<Map<number, string>> {
    if (coderIds.length === 0) {
      return new Map();
    }

    const users = await this.usersRepository.find({ where: { id: In(coderIds) } });
    return new Map(users.map(user => [user.id, user.username]));
  }

  private async attachCreatedJobsCounts(
    definitions: JobDefinition[],
    options: GetJobDefinitionsOptions = {}
  ): Promise<JobDefinitionWithCreatedJobsCount[]> {
    const definitionsByWorkspaceId = new Map<number, JobDefinition[]>();

    definitions.forEach(definition => {
      if (definition.id === undefined || definition.workspace_id === undefined) {
        return;
      }

      const workspaceDefinitions = definitionsByWorkspaceId.get(definition.workspace_id) || [];
      workspaceDefinitions.push(definition);
      definitionsByWorkspaceId.set(definition.workspace_id, workspaceDefinitions);
    });

    const counts = new Map<JobDefinition, {
      created: number;
      blocking: number;
      usage?: Map<string, DistributionVariableUsageByStatus>;
    }>();
    await Promise.all(Array.from(definitionsByWorkspaceId, async ([workspaceId, group]) => {
      const ids = group.map(definition => definition.id);
      const [created, blocking] = await Promise.all([
        this.codingJobService.getCodingJobCountsByDefinitionIds(workspaceId, ids),
        this.codingJobService.getBlockingCodingJobCountsByDefinitionIds(workspaceId, ids)
      ]);
      const requests = options.includePlannedUsage ?
        definitionsForPlanning(group, created).map(buildDefinitionUsageRequest) :
        [];
      const planned = requests.length ?
        await this.codingJobService.calculateDistributionVariableUsageByStatusBatch(workspaceId, requests) :
        undefined;
      group.forEach(definition => {
        counts.set(definition, {
          created: created.get(definition.id) ?? 0,
          blocking: blocking.get(definition.id) ?? 0,
          usage: planned?.get(definition.id)
        });
      });
    }));

    // Both naming conventions are part of the list response.
    return definitions.map(definition => {
      const summary = counts.get(definition);
      const created = summary?.created ?? 0;
      const blocking = summary?.blocking ?? 0;
      const usage = summary?.usage ?? new Map<string, DistributionVariableUsageByStatus>();
      const byStatus = Object.fromEntries(usage);
      const totals = Object.fromEntries(Array.from(usage, ([key, value]) => [key, value.total]));
      return Object.assign(definition, {
        createdJobsCount: created,
        created_jobs_count: created,
        blockingCreatedJobsCount: blocking,
        blocking_created_jobs_count: blocking,
        openCreatedJobsCount: blocking,
        open_created_jobs_count: blocking,
        plannedVariableUsage: totals,
        planned_variable_usage: totals,
        plannedVariableUsageByStatus: byStatus,
        planned_variable_usage_by_status: byStatus
      });
    });
  }

  async getJobDefinitions(
    workspaceId?: number,
    options: GetJobDefinitionsOptions = {}
  ): Promise<JobDefinitionWithCreatedJobsCount[]> {
    const whereClause = workspaceId ? {
      workspace_id: workspaceId
    } : {};

    const definitions = await this.jobDefinitionRepository.find({
      where: whereClause,
      order: { created_at: 'DESC' }
    });

    await this.hydrateAssignedVariableBundles(definitions);

    return this.attachCreatedJobsCounts(definitions, options);
  }

  private async assertJobDefinitionHasNoBlockingCreatedJobs(jobDefinition: JobDefinition): Promise<void> {
    const countsByDefinitionId = await this.codingJobService.getBlockingCodingJobCountsByDefinitionIds(
      jobDefinition.workspace_id,
      [jobDefinition.id]
    );
    const blockingCreatedJobsCount = countsByDefinitionId.get(jobDefinition.id) || 0;

    if (blockingCreatedJobsCount > 0) {
      throw new BadRequestException(
        `Cannot delete job definition ${jobDefinition.id} because ${blockingCreatedJobsCount} coding jobs still block deletion`
      );
    }
  }

  private toStoredAssignedVariableBundles(
    bundles?: JobDefinitionVariableBundle[]
  ): JobDefinitionVariableBundle[] {
    return (bundles || []).map(bundle => {
      const variablesWithOptions = (bundle.variables || [])
        .filter(variable => variable.includeDeriveError === true)
        .map(variable => this.normalizeVariableForSave(variable));

      return {
        id: bundle.id,
        name: bundle.name,
        caseOrderingMode: bundle.caseOrderingMode,
        ...(variablesWithOptions.length > 0 ? { variables: variablesWithOptions } : {})
      };
    });
  }

  private normalizeVariablesForComparison(
    variables?: JobDefinitionVariable[]
  ): JobDefinitionVariable[] {
    return (variables || []).map(variable => ({
      unitName: variable.unitName,
      variableId: variable.variableId,
      ...(variable.includeDeriveError === true ?
        { includeDeriveError: true } :
        {})
    })).sort((left, right) => `${left.unitName}::${left.variableId}`
      .localeCompare(`${right.unitName}::${right.variableId}`));
  }

  private normalizeBundlesForComparison(
    bundles?: JobDefinitionVariableBundle[]
  ): {
    id: number;
    caseOrderingMode?: CaseOrderingMode;
    variables: JobDefinitionVariable[];
  }[] {
    return (bundles || [])
      .map(bundle => ({
        id: Number(bundle.id),
        caseOrderingMode: bundle.caseOrderingMode,
        variables: this.normalizeVariablesForComparison(
          (bundle.variables || []).filter(variable => variable.includeDeriveError === true)
        )
      }))
      .sort((left, right) => left.id - right.id);
  }

  private getVariableSelectionKey(variable: JobDefinitionVariable): string {
    return `${variable.unitName}::${variable.variableId}`;
  }

  private normalizeVariableForSave(
    variable: JobDefinitionVariable
  ): JobDefinitionVariable {
    return {
      unitName: variable.unitName,
      variableId: variable.variableId,
      ...(variable.includeDeriveError === true ?
        { includeDeriveError: true } :
        {})
    };
  }

  private haveSameVariableSelection(
    currentVariables?: JobDefinitionVariable[],
    proposedVariables?: JobDefinitionVariable[]
  ): boolean {
    const currentKeys = (currentVariables || [])
      .map(variable => this.getVariableSelectionKey(variable))
      .sort((left, right) => left.localeCompare(right));
    const proposedKeys = (proposedVariables || [])
      .map(variable => this.getVariableSelectionKey(variable))
      .sort((left, right) => left.localeCompare(right));

    return this.valuesDiffer(currentKeys, proposedKeys) === false;
  }

  private getAssignedVariablesForSave(
    currentVariables?: JobDefinitionVariable[],
    proposedVariables?: JobDefinitionVariable[]
  ): JobDefinitionVariable[] {
    if (!this.haveSameVariableSelection(currentVariables, proposedVariables)) {
      return (proposedVariables || []).map(variable => this.normalizeVariableForSave(variable));
    }

    const proposedByKey = new Map(
      (proposedVariables || []).map(variable => [
        this.getVariableSelectionKey(variable),
        this.normalizeVariableForSave(variable)
      ])
    );

    return (currentVariables || []).map(currentVariable => {
      const key = this.getVariableSelectionKey(currentVariable);
      return proposedByKey.get(key) ||
        this.normalizeVariableForSave(currentVariable);
    });
  }

  private haveSameBundleSelection(
    currentBundles?: JobDefinitionVariableBundle[],
    proposedBundles?: JobDefinitionVariableBundle[]
  ): boolean {
    const currentIds = (currentBundles || [])
      .map(bundle => Number(bundle.id))
      .sort((left, right) => left - right);
    const proposedIds = (proposedBundles || [])
      .map(bundle => Number(bundle.id))
      .sort((left, right) => left - right);

    return this.valuesDiffer(currentIds, proposedIds) === false;
  }

  private getAssignedVariableBundlesForSave(
    currentBundles?: JobDefinitionVariableBundle[],
    proposedBundles?: JobDefinitionVariableBundle[]
  ): JobDefinitionVariableBundle[] {
    if (!this.haveSameBundleSelection(currentBundles, proposedBundles)) {
      return this.toStoredAssignedVariableBundles(proposedBundles);
    }

    const proposedById = new Map(
      (proposedBundles || []).map(bundle => [Number(bundle.id), bundle])
    );

    return (currentBundles || []).map(currentBundle => {
      const proposedBundle = proposedById.get(Number(currentBundle.id));
      return this.toStoredAssignedVariableBundles([
        proposedBundle ?
          {
            ...currentBundle,
            ...proposedBundle,
            name: proposedBundle.name || currentBundle.name,
            variables: proposedBundle.variables ?? currentBundle.variables
          } :
          currentBundle
      ])[0];
    });
  }

  private valuesDiffer(first: unknown, second: unknown): boolean {
    return JSON.stringify(first) !== JSON.stringify(second);
  }

  private doubleCodingValue(value: unknown): number {
    return Number(toOptionalNumber(value) || 0);
  }

  private async getCreatedJobsCount(jobDefinition: JobDefinition): Promise<number> {
    const countsByDefinitionId = await this.codingJobService.getCodingJobCountsByDefinitionIds(
      jobDefinition.workspace_id,
      [jobDefinition.id]
    );
    return countsByDefinitionId.get(jobDefinition.id) || 0;
  }

  private hasDistributionRelevantChanges(fields: ExistingJobBoundUpdateField[]): boolean {
    return fields.some(field => DISTRIBUTION_RELEVANT_UPDATE_FIELDS.has(field));
  }

  private collectExistingJobBoundChanges(
    jobDefinition: JobDefinition,
    updateDto: UpdateJobDefinitionDto,
    nextCoderAssignments: ResolvedCoderAssignments,
    currentMissingsProfileId: number | undefined,
    nextMissingsProfileId: number | undefined
  ): ExistingJobBoundUpdateField[] {
    const changedFields: ExistingJobBoundUpdateField[] = [];

    if (
      updateDto.status !== undefined &&
      updateDto.status !== jobDefinition.status
    ) {
      changedFields.push('status');
    }

    if (
      updateDto.assignedVariables !== undefined &&
      this.valuesDiffer(
        this.normalizeVariablesForComparison(jobDefinition.assigned_variables),
        this.normalizeVariablesForComparison(updateDto.assignedVariables)
      )
    ) {
      changedFields.push('assignedVariables');
    }

    if (
      updateDto.assignedVariableBundles !== undefined &&
      this.valuesDiffer(
        this.normalizeBundlesForComparison(jobDefinition.assigned_variable_bundles),
        this.normalizeBundlesForComparison(updateDto.assignedVariableBundles)
      )
    ) {
      changedFields.push('assignedVariableBundles');
    }

    if (
      (updateDto.assignedCoders !== undefined ||
        updateDto.assignedCoderConfigs !== undefined) &&
      this.valuesDiffer(
        getStoredCoderAssignments(jobDefinition).assignedCoders,
        nextCoderAssignments.assignedCoders
      )
    ) {
      changedFields.push('assignedCoders');
    }

    if (
      updateDto.assignedCoderConfigs !== undefined &&
      this.valuesDiffer(
        getStoredCoderAssignments(jobDefinition).assignedCoderConfigs,
        nextCoderAssignments.assignedCoderConfigs
      )
    ) {
      changedFields.push('assignedCoderConfigs');
    }

    if (
      updateDto.missingsProfileId !== undefined &&
      currentMissingsProfileId !== nextMissingsProfileId
    ) {
      changedFields.push('missingsProfileId');
    }

    if (
      updateDto.maxCodingCases !== undefined &&
      toOptionalNumber(updateDto.maxCodingCases) !==
        toOptionalNumber(jobDefinition.max_coding_cases)
    ) {
      changedFields.push('maxCodingCases');
    }

    if (
      updateDto.doubleCodingAbsolute !== undefined &&
      this.doubleCodingValue(updateDto.doubleCodingAbsolute) !==
        this.doubleCodingValue(jobDefinition.double_coding_absolute)
    ) {
      changedFields.push('doubleCodingAbsolute');
    }

    if (
      updateDto.doubleCodingPercentage !== undefined &&
      this.doubleCodingValue(updateDto.doubleCodingPercentage) !==
        this.doubleCodingValue(jobDefinition.double_coding_percentage)
    ) {
      changedFields.push('doubleCodingPercentage');
    }

    if (
      updateDto.caseOrderingMode !== undefined &&
      updateDto.caseOrderingMode !== jobDefinition.case_ordering_mode
    ) {
      changedFields.push('caseOrderingMode');
    }

    return changedFields;
  }

  private buildUpdatedDefinitionForSave(
    jobDefinition: JobDefinition,
    updateDto: UpdateJobDefinitionDto,
    nextState: JobDefinitionValidationState,
    nextCoderAssignments: ResolvedCoderAssignments,
    nextMissingsProfileId: number | undefined
  ): JobDefinition {
    const updatedDefinition = {
      ...jobDefinition,
      assigned_variable_bundles: this.toStoredAssignedVariableBundles(
        nextState.assignedVariableBundles
      )
    } as JobDefinition;

    if (updateDto.name !== undefined) {
      updatedDefinition.name = updateDto.name;
    }
    if (updateDto.description !== undefined) {
      updatedDefinition.description = updateDto.description;
    }

    if (updateDto.status !== undefined) {
      updatedDefinition.status = updateDto.status;
    }
    if (updateDto.assignedVariables !== undefined) {
      updatedDefinition.assigned_variables = nextState.assignedVariables;
    }
    if (updateDto.assignedVariableBundles !== undefined) {
      updatedDefinition.assigned_variable_bundles =
        this.toStoredAssignedVariableBundles(nextState.assignedVariableBundles);
    }
    if (
      updateDto.assignedCoders !== undefined ||
      updateDto.assignedCoderConfigs !== undefined
    ) {
      updatedDefinition.assigned_coders = nextCoderAssignments.assignedCoders;
      updatedDefinition.assigned_coder_configs =
        nextCoderAssignments.assignedCoderConfigs;
    }
    if (updateDto.durationSeconds !== undefined) {
      updatedDefinition.duration_seconds = updateDto.durationSeconds;
    }
    if (updateDto.maxCodingCases !== undefined) {
      updatedDefinition.max_coding_cases = updateDto.maxCodingCases;
    }
    if (updateDto.doubleCodingAbsolute !== undefined) {
      updatedDefinition.double_coding_absolute = updateDto.doubleCodingAbsolute;
    }
    if (updateDto.doubleCodingPercentage !== undefined) {
      updatedDefinition.double_coding_percentage = updateDto.doubleCodingPercentage;
    }
    if (updateDto.caseOrderingMode !== undefined) {
      updatedDefinition.case_ordering_mode = updateDto.caseOrderingMode;
    }
    if (updateDto.missingsProfileId !== undefined) {
      updatedDefinition.missings_profile_id = nextMissingsProfileId;
    }
    if (updateDto.showScore !== undefined) {
      updatedDefinition.show_score = updateDto.showScore;
    }
    if (updateDto.allowComments !== undefined) {
      updatedDefinition.allow_comments = updateDto.allowComments;
    }
    if (updateDto.suppressGeneralInstructions !== undefined) {
      updatedDefinition.suppress_general_instructions =
        updateDto.suppressGeneralInstructions;
    }

    return updatedDefinition;
  }

  private async prepareJobDefinitionUpdate(
    id: number,
    workspaceId: number,
    updateDto: UpdateJobDefinitionDto,
    options: PrepareJobDefinitionUpdateOptions = {}
  ): Promise<PreparedJobDefinitionUpdate> {
    const manager = options.manager;
    const jobDefinition = await this.getJobDefinition(id, workspaceId, manager);
    const existingCoderAssignments = getStoredCoderAssignments(jobDefinition);
    const nextCoderAssignments = resolveCoderAssignments(updateDto, existingCoderAssignments);
    const distributionSeed = getDefinitionDistributionSeed(jobDefinition);
    const currentMissingsProfileId = await this.missingsProfilesService.resolveMissingsProfileId(
      jobDefinition.workspace_id,
      jobDefinition.missings_profile_id,
      manager
    );
    const nextMissingsProfileId = updateDto.missingsProfileId !== undefined ?
      await this.missingsProfilesService.resolveMissingsProfileId(
        jobDefinition.workspace_id,
        updateDto.missingsProfileId,
        manager
      ) :
      currentMissingsProfileId;
    const nextAssignedVariables = updateDto.assignedVariables !== undefined ?
      this.getAssignedVariablesForSave(
        jobDefinition.assigned_variables,
        updateDto.assignedVariables
      ) :
      jobDefinition.assigned_variables ?? [];
    const nextAssignedVariableBundles = updateDto.assignedVariableBundles !== undefined ?
      this.getAssignedVariableBundlesForSave(
        jobDefinition.assigned_variable_bundles,
        updateDto.assignedVariableBundles
      ) :
      this.toStoredAssignedVariableBundles(jobDefinition.assigned_variable_bundles);
    const nextState: JobDefinitionValidationState = {
      status: updateDto.status ?? jobDefinition.status,
      assignedVariables: nextAssignedVariables,
      assignedVariableBundles: nextAssignedVariableBundles,
      assignedCoders: nextCoderAssignments.assignedCoders,
      durationSeconds: updateDto.durationSeconds ?? jobDefinition.duration_seconds,
      maxCodingCases: updateDto.maxCodingCases !== undefined ?
        updateDto.maxCodingCases :
        jobDefinition.max_coding_cases,
      doubleCodingAbsolute: updateDto.doubleCodingAbsolute ?? jobDefinition.double_coding_absolute,
      doubleCodingPercentage: updateDto.doubleCodingPercentage ??
        toOptionalNumber(jobDefinition.double_coding_percentage),
      caseOrderingMode: updateDto.caseOrderingMode ?? jobDefinition.case_ordering_mode
    };

    this.validateStatusTransition(jobDefinition.status, updateDto.status);
    this.validateDefinitionState(nextState);
    if (updateDto.assignedVariableBundles !== undefined) {
      await this.assertAssignedVariableBundlesExist(nextState.assignedVariableBundles);
    }

    if (
      updateDto.assignedVariables !== undefined ||
      updateDto.assignedVariableBundles !== undefined ||
      updateDto.status === 'approved'
    ) {
      await this.codingJobService.assertDeriveErrorManualCodingEnabled(
        workspaceId,
        {
          selectedVariables: nextState.assignedVariables || [],
          selectedVariableBundles: nextState.assignedVariableBundles || []
        }
      );
    }

    const coderAssignmentsChanged = updateDto.assignedCoders !== undefined ||
      updateDto.assignedCoderConfigs !== undefined;
    const approvesDefinition = updateDto.status === 'approved' && jobDefinition.status !== 'approved';
    if (coderAssignmentsChanged || approvesDefinition) {
      await this.codingJobService.assertCodersCanCodeInWorkspace(
        nextCoderAssignments.assignedCoders,
        jobDefinition.workspace_id,
        manager
      );
    }

    const changedExistingJobBoundFields = this.collectExistingJobBoundChanges(
      jobDefinition,
      updateDto,
      nextCoderAssignments,
      currentMissingsProfileId,
      nextMissingsProfileId
    );
    const ignoreMissingValidationAvailabilityForVariableKeys =
      options.ignoreMissingValidationAvailabilityForExistingVariables ?
        await this.getDistributionVariableKeysForDefinition(jobDefinition) :
        undefined;

    if (this.hasDistributionRelevantChanges(changedExistingJobBoundFields)) {
      const conflicts = await this.checkVariableConflicts(
        jobDefinition.workspace_id,
        {
          jobDefinitionId: id,
          assignedVariables: nextState.assignedVariables || [],
          assignedVariableBundles: nextState.assignedVariableBundles || [],
          maxCodingCases: nextState.maxCodingCases,
          caseOrderingMode: nextState.caseOrderingMode,
          distributionSeed,
          excludeJobDefinitionId: id,
          requireAssignedBundles: updateDto.assignedVariableBundles !== undefined,
          ignoreMissingValidationAvailabilityForVariableKeys
        }
      );

      if (conflicts.length > 0) {
        throw new BadRequestException(
          `The following variables have no remaining cases for this job definition: ${conflicts.join(', ')}`
        );
      }
    }

    if (updateDto.status === 'approved' && jobDefinition.status !== 'approved') {
      await this.validateVariableAvailability({
        ...jobDefinition,
        assigned_variables: nextState.assignedVariables,
        assigned_variable_bundles: nextState.assignedVariableBundles,
        max_coding_cases: nextState.maxCodingCases,
        case_ordering_mode: nextState.caseOrderingMode,
        distribution_seed: distributionSeed
      } as JobDefinition);
    }

    return {
      existingDefinition: jobDefinition,
      updatedDefinition: this.buildUpdatedDefinitionForSave(
        jobDefinition,
        updateDto,
        nextState,
        nextCoderAssignments,
        nextMissingsProfileId
      ),
      nextState,
      nextCoderAssignments,
      nextMissingsProfileId,
      distributionSeed,
      createdJobsCount: await this.getCreatedJobsCount(jobDefinition),
      changedExistingJobBoundFields
    };
  }

  private assertUpdateRefreshIsRequired(
    jobDefinitionId: number,
    preparedUpdate: PreparedJobDefinitionUpdate
  ): void {
    if (preparedUpdate.createdJobsCount === 0) {
      throw new BadRequestException(
        `Cannot refresh coding jobs for job definition ${jobDefinitionId} because no coding jobs exist.`
      );
    }

    if (preparedUpdate.changedExistingJobBoundFields.length === 0) {
      throw new BadRequestException(
        'The proposed update does not require regenerating coding jobs.'
      );
    }

    if (preparedUpdate.changedExistingJobBoundFields.includes('status')) {
      throw new BadRequestException(
        'Status changes for job definitions with existing coding jobs are not part of the refresh flow.'
      );
    }
  }

  async updateJobDefinition(id: number, workspaceId: number, updateDto: UpdateJobDefinitionDto,
                            actorUserId?: number): Promise<JobDefinition> {
    return withWorkspaceTestResultsMutationTransaction(this.jobDefinitionRepository.manager, async transactionManager => {
      await lockWorkspaceTestResultsMutationInTransaction(transactionManager, workspaceId);
      const repository = transactionManager.getRepository(JobDefinition);

      await assertCodingResourceMutation(repository.manager, workspaceId, 'definition', id, actorUserId);
      const normalizedId = Number(id);
      const preparedUpdate = await this.prepareJobDefinitionUpdate(
        normalizedId,
        workspaceId,
        updateDto,
        { manager: transactionManager }
      );
      if (
        preparedUpdate.createdJobsCount > 0 &&
      preparedUpdate.changedExistingJobBoundFields.length > 0
      ) {
        throw new BadRequestException(
          `Cannot update job definition ${normalizedId} because existing coding jobs must be refreshed for changes to: ${preparedUpdate.changedExistingJobBoundFields.join(', ')}`
        );
      }

      const syncExistingJobDisplayOptions = preparedUpdate.createdJobsCount > 0 &&
      (
        updateDto.showScore !== undefined ||
        updateDto.allowComments !== undefined ||
        updateDto.suppressGeneralInstructions !== undefined
      );

      if (syncExistingJobDisplayOptions) {
        const manager = transactionManager;
        await assertCodingResourceMutation(manager, workspaceId, 'definition', normalizedId, actorUserId);
        const savedDefinition = await manager
          .getRepository(JobDefinition)
          .save(preparedUpdate.updatedDefinition);

        await this.codingJobService.updateCodingJobDisplayOptionsByDefinitionId(
          workspaceId,
          normalizedId,
          {
            showScore: updateDto.showScore,
            allowComments: updateDto.allowComments,
            suppressGeneralInstructions: updateDto.suppressGeneralInstructions
          },
          manager,
          actorUserId
        );

        await this.recordDefinitionEvent(transactionManager, workspaceId, id, 'JOB_DEFINITION_UPDATED', actorUserId);
        return savedDefinition;
      }

      const saved = await repository.save(preparedUpdate.updatedDefinition);
      await this.recordDefinitionEvent(transactionManager, workspaceId, id, 'JOB_DEFINITION_UPDATED', actorUserId);
      return saved;
    });
  }

  async approveJobDefinition(id: number, workspaceId: number, approveDto: ApproveJobDefinitionDto,
                             actorUserId?: number): Promise<JobDefinition> {
    return withWorkspaceTestResultsMutationTransaction(this.jobDefinitionRepository.manager, async transactionManager => {
      await lockWorkspaceTestResultsMutationInTransaction(transactionManager, workspaceId);
      const repository = transactionManager.getRepository(JobDefinition);

      await assertCodingResourceMutation(repository.manager, workspaceId, 'definition', id, actorUserId);
      const jobDefinition = await this.getJobDefinition(id, workspaceId, transactionManager);
      const coderAssignments = getStoredCoderAssignments(jobDefinition);

      this.validateStatusTransition(jobDefinition.status, approveDto.status);
      this.validateDefinitionState({
        status: approveDto.status,
        assignedVariables: jobDefinition.assigned_variables || [],
        assignedVariableBundles: jobDefinition.assigned_variable_bundles || [],
        assignedCoders: coderAssignments.assignedCoders,
        durationSeconds: jobDefinition.duration_seconds,
        maxCodingCases: jobDefinition.max_coding_cases,
        doubleCodingAbsolute: jobDefinition.double_coding_absolute,
        doubleCodingPercentage: toOptionalNumber(jobDefinition.double_coding_percentage),
        caseOrderingMode: jobDefinition.case_ordering_mode
      });

      if (approveDto.status === jobDefinition.status) {
        return jobDefinition;
      }

      if (approveDto.status === 'pending_review' && jobDefinition.status === 'draft') {
        jobDefinition.status = 'pending_review';
      } else if (approveDto.status === 'approved' && ['draft', 'pending_review'].includes(jobDefinition.status)) {
        await this.codingJobService.assertDeriveErrorManualCodingEnabled(
          workspaceId,
          buildPlannedVariableUsageBatchRequest(jobDefinition.id, {
            id: jobDefinition.id,
            assigned_variables: jobDefinition.assigned_variables || [],
            assigned_variable_bundles: jobDefinition.assigned_variable_bundles || [],
            max_coding_cases: jobDefinition.max_coding_cases,
            case_ordering_mode: jobDefinition.case_ordering_mode,
            distribution_seed: getDefinitionDistributionSeed(jobDefinition)
          })
        );
        await this.codingJobService.assertCodersCanCodeInWorkspace(
          coderAssignments.assignedCoders,
          jobDefinition.workspace_id,
          transactionManager
        );
        // Validate variable availability before approving
        await this.validateVariableAvailability(jobDefinition);
        jobDefinition.status = 'approved';
      } else {
        throw new BadRequestException(`Invalid status transition from ${jobDefinition.status} to ${approveDto.status}`);
      }

      jobDefinition.missings_profile_id = await this.missingsProfilesService.resolveMissingsProfileId(
        jobDefinition.workspace_id,
        jobDefinition.missings_profile_id,
        transactionManager
      );

      const savedDefinition = await repository.save(jobDefinition);
      await this.recordDefinitionEvent(transactionManager, workspaceId, id, approveDto.status === 'approved' ? 'JOB_DEFINITION_APPROVED' : 'JOB_DEFINITION_UPDATED', actorUserId);
      return savedDefinition;
    });
  }

  /**
   * Validate that assigned variables still have available cases
   */
  private async validateVariableAvailability(jobDefinition: JobDefinition): Promise<void> {
    const unavailableVariables = await this.checkVariableConflicts(
      jobDefinition.workspace_id,
      {
        jobDefinitionId: jobDefinition.id,
        assignedVariables: jobDefinition.assigned_variables || [],
        assignedVariableBundles: jobDefinition.assigned_variable_bundles || [],
        maxCodingCases: jobDefinition.max_coding_cases,
        caseOrderingMode: jobDefinition.case_ordering_mode,
        distributionSeed: getDefinitionDistributionSeed(jobDefinition),
        excludeJobDefinitionId: jobDefinition.id
      }
    );

    if (unavailableVariables.length > 0) {
      throw new BadRequestException(
        `Cannot approve job definition: The following variables have no remaining cases: ${unavailableVariables.join(', ')}`
      );
    }
  }

  async deleteJobDefinition(id: number, workspaceId: number,
                            actorUserId?: number): Promise<void> {
    return withWorkspaceTestResultsMutationTransaction(this.jobDefinitionRepository.manager, async transactionManager => {
      await lockWorkspaceTestResultsMutationInTransaction(transactionManager, workspaceId);
      const repository = transactionManager.getRepository(JobDefinition);

      await assertCodingResourceMutation(repository.manager, workspaceId, 'definition', id, actorUserId);
      const jobDefinition = await this.getJobDefinition(id, workspaceId, transactionManager);
      await this.assertJobDefinitionHasNoBlockingCreatedJobs(jobDefinition);
      await repository.remove(jobDefinition);
      await this.recordDefinitionEvent(transactionManager, workspaceId, id, 'JOB_DEFINITION_DELETED', actorUserId);
    });
  }

  async getApprovedJobDefinitions(workspaceId?: number): Promise<JobDefinition[]> {
    let definitions: JobDefinition[];

    if (workspaceId) {
      definitions = await this.jobDefinitionRepository.find({
        where: {
          status: 'approved' as const,
          workspace_id: workspaceId
        },
        order: { created_at: 'DESC' }
      });
    } else {
      definitions = await this.jobDefinitionRepository.find({
        where: {
          status: 'approved' as const
        },
        order: { created_at: 'DESC' }
      });
    }

    await this.hydrateAssignedVariableBundles(definitions);

    return definitions;
  }

  private async buildDistributionRequestFromDefinition(
    jobDefinitionId: number,
    workspaceId: number,
    providedJobDefinition?: JobDefinition
  ): Promise<DefinitionDistributionRequest> {
    // Resolve the full bundle for the request without changing what the update transaction saves.
    const jobDefinition = providedJobDefinition ?
      { ...providedJobDefinition } :
      await this.getJobDefinition(jobDefinitionId, workspaceId);

    if (jobDefinition.status !== 'approved') {
      throw new BadRequestException('Only approved job definitions can be used to create coding jobs');
    }

    if (providedJobDefinition) {
      await this.hydrateAssignedVariableBundles([jobDefinition]);
    }
    const coderAssignments = getStoredCoderAssignments(jobDefinition);
    const assignedCoderIds = coderAssignments.assignedCoders;
    const assignedUsers = assignedCoderIds.length > 0 ?
      await this.usersRepository.find({ where: { id: In(assignedCoderIds) } }) :
      [];
    const missingsProfileId = await this.missingsProfilesService.resolveMissingsProfileId(
      workspaceId,
      jobDefinition.missings_profile_id
    );
    return buildDistributionRequest(jobDefinition, coderAssignments, assignedUsers, missingsProfileId);
  }

  async createCodingJobFromDefinition(jobDefinitionId: number, workspaceId: number,
                                      actorUserId?: number) {
    await assertCodingResourceMutation(this.jobDefinitionRepository.manager, workspaceId, 'definition', jobDefinitionId, actorUserId);
    const request = await this.buildDistributionRequestFromDefinition(jobDefinitionId, workspaceId);
    return this.codingJobService.createDistributedCodingJobs(
      workspaceId,
      request,
      async (manager, result) => {
        await this.appendDistributionSnapshot(
          jobDefinitionId,
          'initial_creation',
          request,
          result,
          manager
        );
      },
      actorUserId
    );
  }

  async previewCodingJobFromDefinition(jobDefinitionId: number, workspaceId: number) {
    const request = await this.buildDistributionRequestFromDefinition(jobDefinitionId, workspaceId);
    const preview = await this.codingJobService.calculateDistribution(workspaceId, request);
    return {
      ...preview,
      selectedVariables: request.selectedVariables,
      selectedVariableBundles: request.selectedVariableBundles,
      selectedCoders: request.selectedCoders
    };
  }

  async previewJobDefinitionRefresh(
    jobDefinitionId: number,
    workspaceId: number
  ): Promise<JobDefinitionRefreshPreviewDto> {
    const request = await this.buildDistributionRequestFromDefinition(jobDefinitionId, workspaceId);
    return this.codingJobService.previewJobDefinitionRefresh(workspaceId, request);
  }

  async previewJobDefinitionUpdateRefresh(
    jobDefinitionId: number,
    workspaceId: number,
    updateDto: UpdateJobDefinitionDto
  ): Promise<JobDefinitionRefreshPreviewDto> {
    const preparedUpdate = await this.prepareJobDefinitionUpdate(
      jobDefinitionId,
      workspaceId,
      updateDto,
      { ignoreMissingValidationAvailabilityForExistingVariables: true }
    );

    this.assertUpdateRefreshIsRequired(jobDefinitionId, preparedUpdate);

    const request = await this.buildDistributionRequestFromDefinition(
      jobDefinitionId,
      workspaceId,
      preparedUpdate.updatedDefinition
    );

    return this.codingJobService.previewJobDefinitionRefresh(
      workspaceId,
      request
    );
  }

  async refreshCodingJobFromDefinition(
    jobDefinitionId: number,
    workspaceId: number,
    actorUserId?: number
  ): Promise<JobDefinitionRefreshApplyResultDto> {
    await assertCodingResourceMutation(this.jobDefinitionRepository.manager, workspaceId, 'definition', jobDefinitionId, actorUserId);
    const request = await this.buildDistributionRequestFromDefinition(jobDefinitionId, workspaceId);
    const result = await this.codingJobService.refreshDistributedCodingJobs(
      workspaceId,
      request,
      async (manager, transactionResult) => {
        await this.appendDistributionSnapshot(
          jobDefinitionId,
          'refresh',
          request,
          transactionResult,
          manager
        );
      },
      actorUserId
    );
    if (!result.success) {
      throw new BadRequestException(result.message);
    }

    return {
      success: true,
      message: `Updated job definition ${jobDefinitionId}: created ${result.jobsCreated} coding jobs.`,
      preview: result.preview,
      jobsCreated: result.jobsCreated
    };
  }

  async refreshCodingJobFromUpdatedDefinition(
    jobDefinitionId: number,
    workspaceId: number,
    updateDto: UpdateJobDefinitionDto,
    actorUserId?: number
  ): Promise<JobDefinitionRefreshApplyResultDto> {
    await assertCodingResourceMutation(this.jobDefinitionRepository.manager, workspaceId, 'definition', jobDefinitionId, actorUserId);
    const preparedUpdate = await this.prepareJobDefinitionUpdate(
      jobDefinitionId,
      workspaceId,
      updateDto,
      { ignoreMissingValidationAvailabilityForExistingVariables: true }
    );

    this.assertUpdateRefreshIsRequired(jobDefinitionId, preparedUpdate);

    const request = await this.buildDistributionRequestFromDefinition(
      jobDefinitionId,
      workspaceId,
      preparedUpdate.updatedDefinition
    );
    const result = await this.codingJobService.refreshDistributedCodingJobs(
      workspaceId,
      request,
      async (manager, transactionResult) => {
        await manager.getRepository(JobDefinition).save(
          preparedUpdate.updatedDefinition
        );
        await this.recordDefinitionEvent(manager, workspaceId, jobDefinitionId, 'JOB_DEFINITION_UPDATED', actorUserId);
        await this.appendDistributionSnapshot(
          jobDefinitionId,
          'refresh',
          request,
          transactionResult,
          manager
        );
      },
      actorUserId
    );

    if (!result.success) {
      throw new BadRequestException(result.message);
    }

    return {
      success: true,
      message: `Updated job definition ${jobDefinitionId}: created ${result.jobsCreated} coding jobs.`,
      preview: result.preview,
      jobsCreated: result.jobsCreated
    };
  }

  private recordDefinitionEvent(manager: EntityManager, workspaceId: number, id: number,
                                eventType: string, actorUserId?: number) {
    return JournalService.recordEventInTransaction(manager, {
      workspaceId,
      actorUserId,
      actorType: actorUserId ? 'user' : 'system',
      eventType,
      entityType: 'job-definition',
      entityId: id,
      result: 'success',
      summary: eventType
    });
  }
}
