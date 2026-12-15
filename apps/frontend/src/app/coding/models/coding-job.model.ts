import type { CodingJobIssueSummary } from '../../../../../../api-dto/coding/coding-job-response';
import { MissingsProfilesDto } from '../../../../../../api-dto/coding/missings-profiles.dto';
import { CodingJobFreshnessStatus } from '../../../../../../api-dto/coding/job-refresh.dto';
import { CoderTraining } from './coder-training.model';

// Job responses can contain bundle summaries without the full administration metadata.
export type CodingJobBundle = Pick<VariableBundle, 'name' | 'variables'> & Partial<VariableBundle>;

export interface CodingJob {
  creatorUserId?: number | null;
  id: number;
  workspace_id: number;
  name: string;
  description?: string;
  comment?: string;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
  assignedCoders: number[];
  assignedCoderConfigs?: JobDefinitionCoderConfig[];
  distributionSeed?: string;
  plannedVariableUsage?: Record<string, number>;
  plannedVariableUsageByStatus?: Record<string, DistributionVariableUsageByStatus>;
  assignedVariables?: Variable[];
  assignedVariableBundles?: CodingJobBundle[];
  variables?: Variable[];
  variableBundles?: CodingJobBundle[];
  variableBundleIds?: number[];
  progress?: number;
  codedUnits?: number;
  totalUnits?: number;
  openUnits?: number;
  missings_profile_id?: number;
  missingsProfileId?: number | null;
  missings_profile?: MissingsProfilesDto;
  training_id?: number;
  training?: CoderTraining;
  durationSeconds?: number;
  maxCodingCases?: number | null;
  doubleCodingAbsolute?: number;
  doubleCodingPercentage?: number;
  caseOrderingMode?: 'continuous' | 'alternating';
  jobDefinitionId?: number;
  showScore?: boolean;
  allowComments?: boolean;
  suppressGeneralInstructions?: boolean;
  hasIssues?: boolean;
  issueSummary?: CodingJobIssueSummary;
  aggregationEnabled?: boolean;
  aggregationThreshold?: number | null;
  responseMatchingFlags?: string[] | null;
  aggregationSettingsVersion?: number | null;
  freshnessStatus?: CodingJobFreshnessStatus;
  freshnessReason?: string | null;
  freshnessUpdatedAt?: Date | string | null;
  freshnessAffectedUnits?: number;
  freshnessAffectedResponses?: number;
}

export interface DistributionVariableUsageByStatus {
  regular: number;
  deriveError: number;
  total: number;
}

export type { CodingJobIssueSummary } from '../../../../../../api-dto/coding/coding-job-response';

export interface JobDefinitionCoderConfig {
  coderId: number;
  capacityPercent: number;
}

export interface Variable {
  unitName: string;
  variableId: string;
  responseCount?: number;
  deriveErrorResponseCount?: number;
  casesInJobs?: number;
  availableCases?: number;
  uniqueCasesAfterAggregation?: number;
  availableCasesWithDeriveError?: number;
  uniqueCasesAfterAggregationWithDeriveError?: number;
  isDerived?: boolean;
  coderTrainingRequired?: boolean;
  includeDeriveError?: boolean;
}

export interface VariableBundle {
  creatorUserId?: number | null;
  id: number;
  name: string;
  description?: string;
  createdAt: Date;
  updatedAt: Date;
  variables: Variable[];
  caseOrderingMode?: 'continuous' | 'alternating';
}
