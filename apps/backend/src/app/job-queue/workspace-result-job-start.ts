import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import type { WorkspaceJobService } from './workspace-job.service';
import { assertWorkspaceJobCanStart, BlockingQueue } from './workspace-job-dependencies';

import type { FileIo } from '../admin/workspace/file-io.interface';

export type QueuedUploadFile = Omit<FileIo, 'buffer'> & { buffer?: Buffer };

export interface TestResultsUploadJobData {
  workspaceId: number;
  requestedByUserId?: number;
  file: QueuedUploadFile;
  resultType: 'logs' | 'responses';
  overwriteExisting: boolean;
  personMatchMode?: 'strict' | 'loose';
  overwriteMode?: 'skip' | 'merge' | 'replace';
  scope?: 'person' | 'workspace' | 'group' | 'booklet' | 'unit' | 'response';
  scopeFilters?: { groupName?: string; bookletName?: string; unitNameOrAlias?: string; variableId?: string; subform?: string; };
}

export interface UploadQueueOptions {
  jobIdForFile?: (file: QueuedUploadFile) => string;
  manager?: EntityManager;
}

// A transport retry carrying the same X-Request-Id can recover its receipt
// while BullMQ retains the job. Scope it to the caller and the exact operation.
export function resultRequestJobId(
  requestId: string | undefined, workspaceId: number, userId: string | number,
  parameters: object, content = ''
): string | undefined {
  if (!requestId) return undefined;
  return createHash('sha256').update(JSON.stringify([requestId, workspaceId, userId, parameters]))
    .update(content).digest('hex');
}

// Separate from the long-running worker locks on test results and unit files.
const WORKSPACE_RESULT_JOB_START_NAMESPACE = 774020256;

export async function startWorkspaceResultJob<T>(
  database: Pick<DataSource, 'transaction'>,
  workspaceId: number,
  queue: BlockingQueue,
  jobs: WorkspaceJobService,
  enqueue: () => Promise<T>
): Promise<T> {
  return database.transaction(async manager => {
    const [row]: { locked: boolean }[] = await manager.query(
      'SELECT pg_try_advisory_xact_lock($1::int, $2::int) AS locked',
      [WORKSPACE_RESULT_JOB_START_NAMESPACE, workspaceId]
    );
    if (!row.locked) {
      throw new ConflictException('Another result job is being started for this workspace.');
    }

    await assertWorkspaceJobCanStart(queue, workspaceId, jobs, manager);
    if (queue !== 'validation-task') {
      const current = await jobs.findActiveWorkspaceJob(queue, workspaceId, manager);
      if (current) {
        throw new ConflictException(`${queue} is already running for workspace ${workspaceId} (job ${current.id})`);
      }
    }

    // The transaction owns the lock until Redis has accepted the entire submission.
    return enqueue();
  });
}
