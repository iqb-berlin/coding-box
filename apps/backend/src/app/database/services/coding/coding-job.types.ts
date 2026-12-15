import { EntityManager } from 'typeorm';
import { ResponseMatchingFlag } from '../../../../../../../api-dto/coding/response-matching-flag';
import { CODING_JOB_UPDATABLE_STATUSES } from './coding-job-status-policy';
import { CreateCodingJobDto } from '../../../admin/coding-job/dto/create-coding-job.dto';
import { JobDefinitionRefreshPreviewDto } from '../../../../../../../api-dto/coding/job-refresh.dto';
import { ManualCodingVariableReference } from '../../utils/manual-coding-candidate.util';
import { ReplayCodingBundleContextDto, ReplayCodingBundleVariableStatus, ReplayCodingSessionUnitDto } from '../../../../../../../api-dto/coding/replay-coding-session.dto';

export { ResponseMatchingFlag } from '../../../../../../../api-dto/coding/response-matching-flag';

export function isSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

export interface CodingSchemeCode {
  id: number | string;
  code?: string;
  label?: string;
  score?: number;
  manualInstruction?: string | null;
}

export interface SelectableReviewCode {
  code: number;
  label: string;
  score: number | null;
}

export interface CodingSchemeVariableCoding {
  id: string;
  alias?: string;
  codes?: CodingSchemeCode[];
}

export interface CodingScheme {
  variableCodings?: CodingSchemeVariableCoding[];
}

export interface JobCreationWarning {
  unitName: string;
  variableId: string;
  message: string;
  casesInJobs: number;
  availableCases: number;
}

export interface TransferCodingCasesResult {
  sourceCoderId: number;
  targetCoderId: number;
  affectedJobs: number;
  updatedAssignments: number;
  removedDuplicateAssignments: number;
  transferredCases: number;
}

export type VariableReference = ManualCodingVariableReference;

export type BundleItem = {
  id: number;
  name: string;
  caseOrderingMode?: 'continuous' | 'alternating';
  variables: VariableReference[];
};

export type DistributionItem = (
  | { type: 'bundle'; item: BundleItem }
  | { type: 'variable'; item: VariableReference }
) & {
  itemKey: string;
  itemLabel: string;
  itemVariables: VariableReference[];
  itemCaseOrderingMode: 'continuous' | 'alternating';
};

export type DistributionCoderInput = {
  id: number;
  name: string;
  username: string;
  weight?: number;
  capacityPercent?: number;
};

export type NormalizedDistributionCoder = {
  id: number;
  name: string;
  username: string;
  weight: number;
  displayKey: string;
  tieBreaker: number;
};

export type DistributionDoubleCodingInfo = {
  totalCases: number;
  distinctCases: number;
  codingTasksTotal: number;
  doubleCodedCases: number;
  singleCodedCasesAssigned: number;
  doubleCodedCasesPerCoder: Record<string, number>;
  doubleCodedCasesPerCoderId: Record<string, number>;
};

type DistributionSelection = {
  selectedVariables: VariableReference[];
  selectedVariableBundles?: BundleItem[];
  caseOrderingMode?: 'continuous' | 'alternating';
  maxCodingCases?: number | null;
  distributionSeed?: string | number;
};

export type DistributionPreviewRequest = DistributionSelection & {
  selectedCoders: DistributionCoderInput[];
  doubleCodingAbsolute?: number;
  doubleCodingPercentage?: number;
};

export type DistributionPlanRequest = DistributionPreviewRequest & {
  creatorUserId?: number | null;
  jobDefinitionId?: number;
  showScore?: boolean;
  allowComments?: boolean;
  suppressGeneralInstructions?: boolean;
  missingsProfileId?: number;
};

export type DistributionVariableUsageRequest = DistributionSelection & {
  jobDefinitionId?: number;
  excludeJobDefinitionId?: number;
};

export type DistributionVariableUsageBatchRequest =
  DistributionVariableUsageRequest & {
    key: string | number;
  };

export type DistributionVariableUsageByStatus = {
  regular: number;
  deriveError: number;
  total: number;
};

export type DistributionVariableUsageCaseStatus = 'regular' | 'deriveError';

export type DeriveErrorManualCodingRequest = {
  selectedVariables?: ManualCodingVariableReference[];
  selectedVariableBundles?: Array<{
    variables?: ManualCodingVariableReference[];
  }>;
};

export type DistributionVariableUsageContext = {
  matchingFlags: ResponseMatchingFlag[];
  aggregationThreshold: number | null;
  derivedVariableSets: Map<string, Set<string>>;
  allResponses: SlimResponse[];
  assignedResponseIds: Set<number>;
  assignedResponseIdsByExcludedJobDefinitionId: Map<number, Set<number>>;
};

export type DistributionPlanItem = DistributionItem & {
  uniqueCases: number;
  totalResponses: number;
  availableCases: DistributionPlanCaseGroup[];
  caseStatusesByResponseId: Map<number, DistributionVariableUsageCaseStatus>;
  selectedCases: DistributionPlanCaseGroup[];
};

export type DistributionPlanCaseGroup = {
  caseKey: string;
  responses: SlimResponse[];
  representativeResponse: SlimResponse;
};

export type DistributionPlanCase = {
  item: DistributionPlanItem;
  response: SlimResponse;
  allocationCaseKey: string;
  isDoubleCoded: boolean;
  assignedCoderIds: number[];
};

export type DistributionPlanJob = {
  coder: NormalizedDistributionCoder;
  item: DistributionPlanItem;
  unitSubset: SlimResponse[];
};

export type DistributionSummary = {
  distribution: Record<string, Record<string, number>>;
  distributionByCoderId: Record<string, Record<string, number>>;
  doubleCodingInfo: Record<string, DistributionDoubleCodingInfo>;
  aggregationInfo: Record<
    string,
    { uniqueCases: number; totalResponses: number }
  >;
  matchingFlags: ResponseMatchingFlag[];
  warnings: JobCreationWarning[];
  pairDistribution: Record<string, number>;
  tasksPerCoder: Record<string, number>;
  coderWeights: Record<string, number>;
};

export type DistributionPlan = DistributionSummary & {
  jobsToCreate: DistributionPlanJob[];
  plannedCases: DistributionPlanCase[];
};

export type JobDefinitionExistingTaskRow = {
  responseId: number;
  itemKey: string;
  coderId: number;
  taskCount: number;
};

export type DistributionCreatedJob = {
  itemKey: string;
  coderId: number;
  coderName: string;
  variable: { unitName: string; variableId: string };
  jobId: number;
  jobName: string;
  caseCount: number;
};

export type CodingJobBundleVariableStatus = ReplayCodingBundleVariableStatus;

export type CodingJobBundleContext = ReplayCodingBundleContextDto;

export type CodingJobBundleTarget = {
  login: string;
  code: string;
  person_group: string;
  booklet_name: string;
  unit_name: string;
  variable_id: string;
};

export type CodingJobNavigationUnit = ReplayCodingSessionUnitDto & {
  notes: string | null;
  isDoubleCoded: boolean;
  otherCoders: string[];
};

export type DistributedCodingJobsResult = DistributionSummary & {
  success: boolean;
  jobsCreated: number;
  message: string;
  jobs: DistributionCreatedJob[];
};

export type DistributedCodingJobsTransactionHook = (
  manager: EntityManager,
  result: DistributedCodingJobsResult
) => Promise<void>;

export type CodingJobListScope = 'all' | 'training' | 'productive';

export type CodingJobListSortBy =
  | 'name'
  | 'description'
  | 'status'
  | 'createdAt'
  | 'updatedAt';

export type CodingJobListSortDirection = 'asc' | 'desc';

export interface CodingJobIssueSummary {
  total: number;
  open: number;
  codeAssignmentUncertain: number;
  newCodeNeeded: number;
}

export interface CodingJobListFilters {
  scope?: CodingJobListScope;
  status?: string;
  excludeStatus?: string;
  coderId?: number;
  jobName?: string;
  trainingId?: number | 'none';
  includeIssueSummary?: boolean;
  sortBy?: CodingJobListSortBy;
  sortDirection?: CodingJobListSortDirection;
}

export type RefreshDistributedCodingJobsTransactionHook = (
  manager: EntityManager,
  result: JobDefinitionRefreshCodingJobsResult
) => Promise<void>;

export type JobDefinitionRefreshCodingJobsResult = DistributedCodingJobsResult & {
  preview: JobDefinitionRefreshPreviewDto;
};

export const DEFAULT_DISTRIBUTION_CODER_WEIGHT = 1;

export const MIN_DISTRIBUTION_CODER_CAPACITY_PERCENT = 10;

export const MAX_DISTRIBUTION_CODER_CAPACITY_PERCENT = 300;

export interface SlimResponse {
  id: number;
  variableid: string;
  value: string | null;
  statusV1?: number | null;
  statusV2?: number | null;
  unitName: string;
  unitAlias: string | null;
  bookletName: string;
  personLogin: string;
  personCode: string;
  personGroup: string;
  variableBundleId?: number;
  aggregatedBundleResponseIds?: number[];
}

export interface DistributableResponses {
  filteredResponses: SlimResponse[];
  uniqueCases: number;
  totalResponses: number;
  caseStatusesByResponseId: Map<number, DistributionVariableUsageCaseStatus>;
}

export interface CodingJobCountRow {
  jobDefinitionId: number | string;
  jobsCount: number | string;
}

export const JOB_DEFINITION_DELETE_READY_STATUSES = ['results_applied', 'review'];

export type InternalCreateCodingJobDto = CreateCodingJobDto & {
  creatorUserId?: number | null;
  jobDefinitionId?: number;
};

export const UPDATABLE_CODING_JOB_STATUSES = new Set<string>(CODING_JOB_UPDATABLE_STATUSES);

export interface CodingJobAggregationSettings {
  aggregationEnabled: boolean;
  aggregationThreshold: number | null;
  responseMatchingFlags: ResponseMatchingFlag[];
  aggregationSettingsVersion: number | null;
  fromJobSnapshot: boolean;
}
