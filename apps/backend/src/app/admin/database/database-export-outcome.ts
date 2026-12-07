import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { EntityManager } from 'typeorm';
import { requireJobId } from '../../job-queue/job-queue.util';
import type { DatabaseExportJobData, DatabaseExportJobResult } from './database-export.processor';
import { WORKSPACE_SQLITE_RETENTION_MS } from './database-export-retention';

type ExportStatus = 'completed' | 'failed' | 'cancelled';

interface Outcome {
  workspace_id: number | null;
  requested_by: number;
  status: ExportStatus;
  file_name: string | null;
  file_size: string | null;
  created_at_ms: string | null;
}

// First terminal state wins, including cancellations racing with publication.
// Return the existing status only if a previous write already won.
export async function saveExportOutcome(
  manager: EntityManager, job: Job<DatabaseExportJobData>, status: ExportStatus, file?: DatabaseExportJobResult
): Promise<ExportStatus | undefined> {
  const rows = await manager.query(
    `INSERT INTO public.database_export_outcome
       (job_id, workspace_id, requested_by, status, file_name, file_size, created_at_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (job_id) DO NOTHING RETURNING job_id`,
    [requireJobId(job), job.data.scope === 'workspace' ? job.data.workspaceId : null,
      job.data.requestedByUserId, status, file?.fileName, file?.fileSize, file?.createdAt]
  );
  if (rows.length) return undefined;
  const [previous]: Outcome[] = await manager.query(
    'SELECT status FROM public.database_export_outcome WHERE job_id = $1', [requireJobId(job)]
  );
  return previous.status;
}

// Restoring an already completed Redis job bypasses the worker entirely.
export async function isExportPublished(
  manager: EntityManager, jobId: string, file: DatabaseExportJobResult
): Promise<boolean> {
  const [outcome]: Outcome[] = await manager.query(
    'SELECT status, file_name, workspace_id, requested_by FROM public.database_export_outcome WHERE job_id = $1', [jobId]
  );
  // Completed exports from before the migration have no outcome row.
  return !outcome || (outcome.status === 'completed' && outcome.file_name === file.fileName &&
    outcome.workspace_id === (file.workspaceId ?? null) && outcome.requested_by === file.requestedByUserId);
}

export async function markRemovedExport(manager: EntityManager, job: Job): Promise<void> {
  const previous = await saveExportOutcome(manager, job, 'cancelled');
  if (previous === 'completed') {
    // A snapshot must not make an explicitly removed download available again.
    await manager.query('UPDATE public.database_export_outcome SET file_name = NULL WHERE job_id = $1', [requireJobId(job)]);
  }
}

export async function cancelActiveExport(manager: EntityManager, job: Job<DatabaseExportJobData>): Promise<boolean> {
  const previous = await saveExportOutcome(manager, job, 'cancelled');
  if (previous && previous !== 'cancelled') return false;
  await job.updateData({ ...job.data, isCancelled: true });
  return true;
}

export async function removeDatabaseExport(
  manager: EntityManager, queue: Queue<DatabaseExportJobData>, job: Job<DatabaseExportJobData>
): Promise<boolean> {
  await markRemovedExport(manager, job);
  try {
    await job.remove();
  } catch (error) {
    // A worker may have claimed the job since the caller checked its state.
    const latest = await queue.getJob(requireJobId(job));
    if (!latest) return true;
    if (await latest.getState() !== 'active') throw error;
    return cancelActiveExport(manager, latest);
  }
  return true;
}

async function rejectCancellation(job: Job<DatabaseExportJobData>): Promise<never> {
  await job.updateData({ ...job.data, isCancelled: true });
  throw new UnrecoverableError('Database export was cancelled.');
}

export async function recoverExport(
  manager: EntityManager, job: Job<DatabaseExportJobData>
): Promise<DatabaseExportJobResult | undefined> {
  const id = requireJobId(job);
  const workspaceId = job.data.scope === 'workspace' ? job.data.workspaceId : undefined;
  const [outcome]: Outcome[] = await manager.query(
    'SELECT * FROM public.database_export_outcome WHERE job_id = $1', [id]
  );
  if (!outcome) {
    if (job.data.isCancelled) {
      await saveExportOutcome(manager, job, 'cancelled');
      return rejectCancellation(job);
    }
    // Older system jobs have no durable audit trail. A restored waiting job is indistinguishable
    // from one that already finished. New producers explicitly set scope to system.
    if (!job.data.scope) throw new UnrecoverableError('Älterer Systemexport. Bitte einen neuen Export starten.');
    if (workspaceId) {
      const [legacy] = await manager.query(
        `SELECT event_type, details FROM public.journal_entries
         WHERE workspace_id = $1 AND job_id = $2
           AND event_type IN ('DATABASE_EXPORT_COMPLETED', 'DATABASE_EXPORT_FAILED')
         ORDER BY id DESC LIMIT 1`, [workspaceId, id]
      );
      if (legacy?.details?.cancelled === true) return rejectCancellation(job);
      if (legacy) throw new UnrecoverableError('Dieser frühere Export ist bereits beendet. Bitte einen neuen Export starten.');
    }
    return undefined;
  }

  if (outcome.workspace_id !== (workspaceId ?? null) || outcome.requested_by !== job.data.requestedByUserId) {
    throw new UnrecoverableError('Der gespeicherte Export gehört zu einem anderen Auftrag.');
  }
  if (outcome.status === 'cancelled') return rejectCancellation(job);
  if (outcome.status === 'failed') {
    throw new UnrecoverableError('Dieser Export ist bereits fehlgeschlagen. Bitte einen neuen Export starten.');
  }

  return restoreFile(job, outcome, workspaceId);
}

async function restoreFile(
  job: Job<DatabaseExportJobData>, outcome: Outcome, workspaceId?: number
): Promise<DatabaseExportJobResult> {
  const fileName = outcome.file_name;
  const createdAt = Number(outcome.created_at_ms);
  const fileSize = Number(outcome.file_size);
  const unavailable = 'Der Export wurde bereits abgeschlossen. Die Datei ist nicht mehr verfügbar. Bitte neu exportieren.';
  if (!fileName || basename(fileName) !== fileName || (workspaceId && createdAt <= Date.now() - WORKSPACE_SQLITE_RETENTION_MS)) {
    throw new UnrecoverableError(unavailable);
  }
  const filePath = join(process.cwd(), 'temp', fileName);
  const file = await stat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!file?.isFile() || file.size !== fileSize) throw new UnrecoverableError(unavailable);
  if (workspaceId) await job.updateData({ ...job.data, workspaceArtifactPaths: [filePath] });
  return {
    fileName,
    filePath,
    fileSize,
    createdAt,
    requestedByUserId: outcome.requested_by,
    scope: workspaceId ? 'workspace' : 'system',
    workspaceId
  };
}
