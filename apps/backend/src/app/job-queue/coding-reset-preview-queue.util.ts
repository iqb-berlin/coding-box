import { ConflictException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { Job, Queue } from 'bullmq';
import { ResetCodingScope } from '../../../../../api-dto/coding/reset-coding-preview.dto';
import type { RequestBody } from '../../../../../api-dto/request-contracts';
import { requireJobId, withQueueJobId } from './job-queue.util';

export interface ResetCodingPreviewJobData {
  workspaceId: number;
  scope: ResetCodingScope;
  requestedByUserId?: string;
  dialog?: RequestBody<'WorkspaceCodingVersionController_previewReset'>['dialog'];
  superseded?: boolean;
}

export interface ResetCodingVersionJobData {
  workspaceId: number;
  requestedByUserId?: number | string;
  version: 'v1' | 'v2' | 'v3';
  unitFilters?: string[];
  variableFilters?: string[];
}

async function enqueuePreview(queue: Queue, data: ResetCodingPreviewJobData): Promise<Job<ResetCodingPreviewJobData>> {
  // This limit also applies when several backend replicas are running.
  await queue.setGlobalConcurrency(1);
  if (await queue.isPaused()) throw new ConflictException('Reset previews are temporarily paused.');
  const jobs = await queue.getJobs(['active', 'waiting', 'prioritized', 'delayed']);
  const current = jobs.filter(job => job && !job.data.superseded);
  const existing = current.find(job => job.data.workspaceId === data.workspaceId &&
    job.data.requestedByUserId === data.requestedByUserId && job.data.dialog?.id === data.dialog?.id);
  if (existing?.data.dialog && data.dialog && existing.data.dialog.sequence > data.dialog.sequence) {
    throw new ConflictException('A newer preview has already started in this dialog.');
  }
  if (existing && JSON.stringify(existing.data.scope) === JSON.stringify(data.scope)) {
    if (data.dialog) await existing.updateData(data);
    return existing;
  }
  if (!existing && current.length >= 20) {
    throw new ConflictException('Reset preview capacity is temporarily exhausted. Please try again later.');
  }
  if (existing && !await queue.remove(requireJobId(existing))) {
    // A worker acquired the job before removal. Let it interrupt the active query.
    await existing.updateData({ ...existing.data, superseded: true });
  }
  return queue.add('coding-reset-preview', data, withQueueJobId({
    attempts: 1, removeOnComplete: { age: 300, count: 100 }, removeOnFail: { age: 300, count: 100 }
  }));
}

export async function addCodingResetPreviewJob(database: DataSource, queue: Queue, data: ResetCodingPreviewJobData) {
  return database.transaction(async manager => {
    // Serialize admission across replicas, including the global capacity check.
    await manager.query('SELECT pg_advisory_xact_lock(774020257, 0)');
    return enqueuePreview(queue, data);
  });
}
