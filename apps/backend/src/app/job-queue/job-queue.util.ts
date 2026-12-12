import { randomUUID } from 'crypto';
import {
  Job, JobsOptions, Queue, UnrecoverableError, Worker
} from 'bullmq';
import { getErrorMessage, toError } from '../utils/error.util';

/** Jobs constructed before persistence need not have an ID; API/worker jobs must. */
export function requireJobId(job: { id?: string | number }): string {
  if (job.id === undefined || job.id === null || String(job.id).length === 0) {
    throw new Error('Queue job is missing its persisted ID');
  }
  return String(job.id);
}

export function numericJobProgress(job: { progress?: unknown }): number {
  return typeof job.progress === 'number' && Number.isFinite(job.progress) ? job.progress : 0;
}

export function isTestDataCsvExport(exportType: string): boolean {
  return exportType === 'test-results' || exportType === 'test-logs';
}

/** New queue counters must not collide with old export/cache entries keyed by ID. */
export function withQueueJobId(options: JobsOptions = {}, processOwner?: number): JobsOptions & { processOwner?: number } {
  // BullMQ persists custom options together with the job. The overview reads
  // this small projection without fetching the input file or return value.
  return { ...options, jobId: options.jobId ?? randomUUID(), processOwner };
}

/** BullMQ 6 replaces discard() with an UnrecoverableError in the worker. */
export async function rethrowJobError(
  error: unknown,
  job: Job,
  worker: () => Worker
): Promise<never> {
  let data = job.data;
  try {
    const latest = await Job.fromId(worker(), requireJobId(job));
    data = latest?.data ?? data;
  } catch {
    // Keep the original error if Redis or the worker is no longer available.
  }
  if (data?.skipRetries === true || data?.isCancelled === true || data?.isPaused === true) {
    throw new UnrecoverableError(getErrorMessage(error));
  }
  throw toError(error);
}

export function jobWorkspaceId(job: Pick<Job, 'data'> | null | undefined): number | undefined {
  const workspaceId = Number((job?.data as { workspaceId?: unknown } | undefined)?.workspaceId);
  return Number.isSafeInteger(workspaceId) && workspaceId > 0 ? workspaceId : undefined;
}

export function jobMatchesWorkspace(
  job: Pick<Job, 'data'> | null | undefined,
  workspaceId: number
): boolean {
  return jobWorkspaceId(job) === Number(workspaceId);
}

export async function findActiveJob<T>(
  queue: Queue,
  matchFn: (data: T) => boolean
): Promise<Job<T> | undefined> {
  const jobs = await queue.getJobs(['active', 'waiting', 'prioritized', 'delayed']);
  return jobs.find(job => job?.data && matchFn(job.data));
}
