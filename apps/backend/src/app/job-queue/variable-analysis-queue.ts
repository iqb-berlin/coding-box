import { ConflictException } from '@nestjs/common';
import { Job, JobsOptions, Queue } from 'bullmq';
import { VariableAnalysisOptions } from '../../../../../api-dto/coding/variable-analysis-options';
import { jobMatchesWorkspace, withQueueJobId } from './job-queue.util';

export interface VariableAnalysisJobData extends VariableAnalysisOptions {
  skipRetries?: boolean;
  workspaceId: number;
  unitId?: number;
  variableId?: string;
  cacheKey?: string;
}

export async function enqueueVariableAnalysis(
  queue: Queue<VariableAnalysisJobData>, data: VariableAnalysisJobData, options?: JobsOptions
): Promise<Job<VariableAnalysisJobData>> {
  const conflict = () => new ConflictException(`A variable analysis job is already in progress for workspace ${data.workspaceId}`);
  // During an upgrade, outstanding jobs from the previous release have no deduplication key.
  const active = await queue.getJobs(['waiting', 'prioritized', 'active', 'delayed', 'waiting-children']);
  if (active.some(job => job?.data.workspaceId === data.workspaceId)) throw conflict();

  const opts = withQueueJobId({
    removeOnComplete: { age: 86400 },
    removeOnFail: { age: 604800 },
    ...options,
    deduplication: { id: `workspace-${data.workspaceId}` }
  }, data.workspaceId);
  const job = await queue.add('variable-analysis', data, opts);
  // BullMQ returns the winner's ID if a concurrent add is deduplicated.
  if (job.id !== opts.jobId) throw conflict();
  return job;
}

export async function listVariableAnalysisJobs(queue: Queue<VariableAnalysisJobData>, workspaceId: number) {
  const jobs = await queue.getJobs(['completed', 'failed', 'active', 'waiting', 'prioritized', 'delayed']);
  return jobs.filter(job => jobMatchesWorkspace(job, workspaceId));
}

// A locked active job may finish, but a later failure must not retry it.
export async function stopVariableAnalysis(
  job: Pick<Job<VariableAnalysisJobData>, 'data' | 'getState' | 'updateData' | 'remove'>,
  remove: boolean
): Promise<void> {
  const state = await job.getState();
  if (state === 'active') {
    await job.updateData({ ...job.data, skipRetries: true });
    if (remove) await job.remove().catch(() => undefined);
  } else if (remove || state === 'waiting' || state === 'prioritized' || state === 'delayed') {
    await job.remove();
  }
}
