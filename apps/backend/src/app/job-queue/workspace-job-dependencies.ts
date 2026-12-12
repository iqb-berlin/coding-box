import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { JOB_QUEUE_NAMES } from './job-queue.config';
import type { WorkspaceJobService } from './workspace-job.service';

type QueueName = typeof JOB_QUEUE_NAMES[number];

const labels = {
  'validation-task': 'validation',
  'test-person-coding': 'auto-coding',
  'reset-coding-version': 'reset coding version',
  'external-coding-import': 'external coding import',
  'test-results-upload': 'test results upload'
} satisfies Partial<Record<QueueName, string>>;

export type BlockingQueue = keyof typeof labels;

// Order determines which conflict is reported when several jobs are active.
const blockers: ReadonlyMap<string, readonly BlockingQueue[]> = new Map<QueueName, readonly BlockingQueue[]>([
  ['test-results-upload', ['validation-task', 'test-person-coding', 'reset-coding-version', 'external-coding-import']],
  ['test-person-coding', ['test-results-upload', 'reset-coding-version', 'external-coding-import', 'validation-task']],
  ['validation-task', ['test-person-coding', 'test-results-upload', 'reset-coding-version']],
  ['coding-statistics', ['test-person-coding', 'external-coding-import']],
  ['data-export', ['test-person-coding']],
  ['reset-coding-version', ['test-person-coding', 'external-coding-import', 'test-results-upload', 'validation-task']],
  ['external-coding-import', ['test-person-coding', 'test-results-upload', 'reset-coding-version']]
]);

export async function assertWorkspaceJobCanStart(
  targetQueue: string, workspaceId: number, workspaceJobs: WorkspaceJobService, manager?: EntityManager
): Promise<void> {
  for (const queue of blockers.get(targetQueue) ?? []) {
    const job = await workspaceJobs.findActiveWorkspaceJob(queue, workspaceId, manager);
    if (job) {
      throw new ConflictException(
        `Cannot start: a ${labels[queue]} job is still active for this workspace (job ${job.id}). Please wait until it completes.`
      );
    }
  }
}
