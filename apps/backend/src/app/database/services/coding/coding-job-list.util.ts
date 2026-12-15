import type { PersonalCodingJobSummary } from '../../../../../../../api-dto/coding/coding-job-response';
import type { CodingJob } from '../../entities/coding-job.entity';
import type { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import type { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import type { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import type { CodingJobIssueSummary } from './coding-job.types';

export type JobProgress = { progress: number; coded: number; total: number; open: number };

export function normalizeJobNameFilter(jobName?: string): string | undefined {
  const normalized = jobName?.trim();
  return normalized || undefined;
}

export function personalJobSummary(
  jobs: Pick<CodingJob, 'status' | 'id'>[],
  progress: Map<number, JobProgress>
): PersonalCodingJobSummary {
  const summary = {
    codedUnits: 0, totalUnits: 0, completedJobs: 0, incompleteJobs: 0
  };
  for (const job of jobs) {
    if (job.status !== 'review') {
      const counts = progress.get(job.id);
      summary.codedUnits += counts?.coded ?? 0;
      summary.totalUnits += counts?.total ?? 0;
    }
    if (['completed', 'review', 'results_applied'].includes(job.status)) {
      summary.completedJobs += 1;
    } else {
      summary.incompleteJobs += 1;
    }
  }
  return summary;
}

export function mapJobDetails(
  jobs: CodingJob[],
  allCoders: CodingJobCoder[],
  allVariables: CodingJobVariable[],
  variableBundleEntities: CodingJobVariableBundle[],
  progressByJobId: Map<number, JobProgress>,
  issueSummaryByJobId: Map<number, CodingJobIssueSummary>
) {
  const codersByJobId = new Map<number, number[]>();
  allCoders.forEach(coder => {
    if (!codersByJobId.has(coder.coding_job_id)) {
      codersByJobId.set(coder.coding_job_id, []);
    }
    codersByJobId.get(coder.coding_job_id)!.push(coder.user_id);
  });

  const variablesByJobId = new Map<
    number,
    { unitName: string; variableId: string }[]
  >();
  allVariables.forEach(variable => {
    if (!variablesByJobId.has(variable.coding_job_id)) {
      variablesByJobId.set(variable.coding_job_id, []);
    }
    variablesByJobId.get(variable.coding_job_id)!.push({
      unitName: variable.unit_name,
      variableId: variable.variable_id
    });
  });

  const variableBundlesByJobId = new Map<
    number,
    { name: string; variables: { unitName: string; variableId: string }[] }[]
  >();
  variableBundleEntities.forEach(bundleAssignment => {
    if (!variableBundlesByJobId.has(bundleAssignment.coding_job_id)) {
      variableBundlesByJobId.set(bundleAssignment.coding_job_id, []);
    }
    if (bundleAssignment.variable_bundle?.name) {
      variableBundlesByJobId.get(bundleAssignment.coding_job_id)!.push({
        name: bundleAssignment.variable_bundle.name,
        variables: bundleAssignment.variable_bundle.variables || []
      });
    }
  });

  return jobs.map(job => {
    const progress = progressByJobId.get(job.id);
    const issueSummary = issueSummaryByJobId.get(job.id);
    return {
      ...job,
      assignedCoders: codersByJobId.get(job.id) || [],
      assignedVariables: variablesByJobId.get(job.id) || [],
      assignedVariableBundles: variableBundlesByJobId.get(job.id) || [],
      progress: progress?.progress || 0,
      codedUnits: progress?.coded || 0,
      totalUnits: progress?.total || 0,
      openUnits: progress?.open || 0,
      ...(issueSummary ?
        { issueSummary, hasIssues: issueSummary.total > 0 } :
        {})
    };
  });
}
