import type { CodingJobFreshnessStatus } from './job-refresh.dto';

export interface CodingJobIssueSummary {
  total: number;
  open: number;
  codeAssignmentUncertain: number;
  newCodeNeeded: number;
}

export interface CodingJobVariableRef {
  unitName: string;
  variableId: string;
}

export interface CodingJobBundleRef {
  name: string;
  variables: CodingJobVariableRef[];
}

/** Shared response fields. Dates are serialized by the HTTP layer. */
export interface CodingJobResponse<TDate = string> {
  id: number;
  name: string;
  status: string;
  workspace_id: number;
  workspaceId?: number;
  created_at: TDate;
  createdAt?: TDate;
  updated_at: TDate;
  updatedAt?: TDate;
  assignedCoders?: number[];
  assigned_coders?: number[];
  assignedVariables?: CodingJobVariableRef[];
  assigned_variables?: CodingJobVariableRef[];
  variables?: CodingJobVariableRef[];
  assignedVariableBundles?: CodingJobBundleRef[];
  assigned_variable_bundles?: CodingJobBundleRef[];
  progress?: number;
  codedUnits?: number;
  coded_units?: number;
  openUnits?: number;
  open_units?: number;
  totalUnits?: number;
  total_units?: number;
  jobDefinitionId?: number;
  job_definition_id?: number;
  aggregationEnabled?: boolean;
  aggregationThreshold?: number | null;
  responseMatchingFlags?: string[] | null;
  aggregationSettingsVersion?: number | null;
  freshnessStatus?: CodingJobFreshnessStatus;
  freshnessReason?: string | null;
  freshnessUpdatedAt?: TDate | null;
  freshnessAffectedUnits?: number;
  freshnessAffectedResponses?: number;
  hasIssues?: boolean;
  issueSummary?: CodingJobIssueSummary;
  showScore?: boolean;
  allowComments?: boolean;
  suppressGeneralInstructions?: boolean;
}

/** Totals across the complete filtered personal list, before pagination. */
export interface PersonalCodingJobSummary {
  codedUnits: number;
  totalUnits: number;
  completedJobs: number;
  incompleteJobs: number;
}

export interface PersonalCodingJobsPage<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  summary: PersonalCodingJobSummary;
}
