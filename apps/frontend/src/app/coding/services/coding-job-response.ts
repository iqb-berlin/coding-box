import type { CodingJobResponse } from '../../../../../../api-dto/coding/coding-job-response';
import type { CodingJob, JobDefinitionCoderConfig, CodingJobBundle } from '../models/coding-job.model';

// Keep historical wire names at the HTTP boundary. New fields belong to the shared contract.
export type CodingJobApi = CodingJobResponse<string | Date> & {
  assignedCoderConfigs?: JobDefinitionCoderConfig[];
  assigned_coder_configs?: JobDefinitionCoderConfig[];
  distributionSeed?: string;
  distribution_seed?: string;
  variableBundles?: CodingJobBundle[];
  variable_bundles?: CodingJobBundle[];
  coded?: number;
  total?: number;
  open?: number;
  show_score?: boolean;
  allow_comments?: boolean;
  suppress_general_instructions?: boolean;
  aggregation_enabled?: boolean;
  aggregation_threshold?: number | null;
  response_matching_flags?: string[] | null;
  aggregation_settings_version?: number | null;
  freshness_status?: CodingJob['freshnessStatus'];
  freshness_reason?: string | null;
  freshness_updated_at?: string | Date | null;
  freshness_affected_units?: number;
  freshness_affected_responses?: number;
};

function assignments(job: CodingJobApi) {
  const seed = job.distributionSeed ?? job.distribution_seed;
  const bundles = job.variableBundles ?? job.variable_bundles;
  return {
    assignedCoders: job.assignedCoders ?? job.assigned_coders ?? [],
    assignedCoderConfigs: job.assignedCoderConfigs ?? job.assigned_coder_configs ?? [],
    distributionSeed: typeof seed === 'string' ? seed : undefined,
    assignedVariables: job.assignedVariables ?? job.assigned_variables ?? job.variables ?? [],
    variables: job.variables ?? job.assigned_variables ?? job.assignedVariables ?? [],
    assignedVariableBundles: job.assignedVariableBundles ?? job.assigned_variable_bundles ?? bundles ?? [],
    variableBundles: bundles ?? job.assigned_variable_bundles ?? job.assignedVariableBundles ?? []
  };
}

function jobSettings(job: CodingJobApi) {
  // Destructuring defaults preserve explicit nulls, including a disabled aggregation threshold.
  const {
    aggregationThreshold = job.aggregation_threshold,
    responseMatchingFlags = job.response_matching_flags,
    aggregationSettingsVersion = job.aggregation_settings_version,
    freshnessReason = job.freshness_reason,
    freshnessUpdatedAt = job.freshness_updated_at
  } = job;
  return {
    aggregationEnabled: job.aggregationEnabled ?? job.aggregation_enabled,
    aggregationThreshold,
    responseMatchingFlags,
    aggregationSettingsVersion,
    freshnessStatus: job.freshnessStatus ?? job.freshness_status,
    freshnessReason,
    freshnessUpdatedAt,
    freshnessAffectedUnits: job.freshnessAffectedUnits ?? job.freshness_affected_units,
    freshnessAffectedResponses: job.freshnessAffectedResponses ?? job.freshness_affected_responses,
    showScore: job.showScore ?? job.show_score,
    allowComments: job.allowComments ?? job.allow_comments,
    suppressGeneralInstructions: job.suppressGeneralInstructions ?? job.suppress_general_instructions
  };
}

export function mapCodingJob(job: CodingJobApi): CodingJob {
  if (!job) return job;
  return {
    ...job,
    ...assignments(job),
    ...jobSettings(job),
    progress: job.progress ?? 0,
    codedUnits: job.codedUnits ?? job.coded_units ?? job.coded ?? 0,
    totalUnits: job.totalUnits ?? job.total_units ?? job.total ?? 0,
    openUnits: job.openUnits ?? job.open_units ?? job.open ?? 0,
    jobDefinitionId: job.jobDefinitionId ?? job.job_definition_id,
    created_at: job.created_at ?? job.createdAt,
    updated_at: job.updated_at ?? job.updatedAt,
    workspace_id: job.workspace_id ?? job.workspaceId
  };
}
