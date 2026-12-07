import { Processor } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { DataSource, EntityManager } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { withPostgresLockSession } from '../../database/services/shared/postgres-lock-session.util';
import { recoverExport, saveExportOutcome } from './database-export-outcome';
import { WorkspaceWorkerHost } from '../../job-queue/workspace-worker-host';
import { requireJobId, rethrowJobError } from '../../job-queue/job-queue.util';
import { getErrorMessage, getErrorStack } from '../../utils/error.util';
import { DatabaseExportCancelledError } from './database-export-cancelled.error';
import { DatabaseExportService } from './database-export.service';
import { JournalService } from '../../database/services/shared/journal.service';

export interface DatabaseExportJobData {
  requestedByUserId: number;
  scope?: 'system' | 'workspace';
  workspaceId?: number;
  isCancelled?: boolean;
  workspaceArtifactPaths?: string[];
}

export interface DatabaseExportJobResult {
  filePath: string;
  fileName: string;
  fileSize: number;
  createdAt: number;
  requestedByUserId: number;
  scope: 'system' | 'workspace';
  workspaceId?: number;
}

@Injectable()
@Processor('database-export', { concurrency: 1 })
export class DatabaseExportProcessor extends WorkspaceWorkerHost {
  private readonly logger = new Logger(DatabaseExportProcessor.name);

  constructor(private readonly databaseExportService: DatabaseExportService,
              private readonly journalService: JournalService,
              private readonly database: DataSource) {
    super();
  }

  private async isJobCancelled(job: Job<DatabaseExportJobData>): Promise<boolean> {
    const latestJob = await Job.fromId<DatabaseExportJobData>(this.worker, requireJobId(job));
    return latestJob?.data?.isCancelled === true;
  }

  async processWorkspaceJob(job: Job<DatabaseExportJobData>): Promise<DatabaseExportJobResult> {
    // Serialize deliveries of the same ID across replicas, including a restore while the
    // original worker is still alive. Closing the dedicated session releases the lock.
    return withPostgresLockSession(this.database, async runner => {
      await runner.query("SELECT pg_advisory_lock(hashtextextended('database-export:' || $1, 0))", [requireJobId(job)]);
      const previous = await recoverExport(runner.manager, job);
      const result = previous ?? await this.createExport(job);
      await this.reportCompletion(job);
      return result;
    });
  }

  private async createExport(job: Job<DatabaseExportJobData>): Promise<DatabaseExportJobResult> {
    this.logger.log(`Starting database export job ${job.id}`);

    let outputFilePath: string | null = null;

    try {
      await job.updateProgress(0);

      const tempDir = path.join(process.cwd(), 'temp');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      outputFilePath = path.join(
        tempDir,
        job.data.scope === 'workspace' ?
          `workspace-${job.data.workspaceId}-database-export-${job.id}-${Date.now()}.sqlite` :
          `database-export-${job.id}-${Date.now()}.sqlite`
      );

      // The queue stores only the percentage. Avoid a Redis write for every fetch
      // and reserve 100 for the point where the result is available.
      let lastProgress = 0;
      const reportProgress = async (progress: number) => {
        if (progress <= lastProgress || progress >= 100) return;
        await job.updateProgress(progress);
        lastProgress = progress;
      };

      if (job.data.scope === 'workspace') {
        if (!job.data.workspaceId) {
          throw new Error('Workspace database export job is missing workspaceId.');
        }

        await this.databaseExportService.exportWorkspaceToSqliteFile(
          outputFilePath,
          job.data.workspaceId,
          reportProgress,
          async () => this.isJobCancelled(job)
        );
      } else {
        await this.databaseExportService.exportToSqliteFile(
          outputFilePath,
          reportProgress,
          async () => this.isJobCancelled(job)
        );
      }

      const stats = fs.statSync(outputFilePath);
      const result: DatabaseExportJobResult = {
        filePath: outputFilePath,
        fileName: path.basename(outputFilePath),
        fileSize: stats.size,
        createdAt: Date.now(),
        requestedByUserId: job.data.requestedByUserId,
        scope: job.data.scope || 'system',
        workspaceId: job.data.workspaceId
      };

      if (job.data.scope === 'workspace') {
        // Publish the path before releasing the lifecycle lock. BullMQ writes
        // returnvalue only after process() returns, which would leave a deletion race.
        await job.updateData({ ...job.data, workspaceArtifactPaths: [outputFilePath] });
      }
      await this.database.transaction(async manager => {
        if (await saveExportOutcome(manager, job, 'completed', result)) throw new DatabaseExportCancelledError();
        await this.recordOutcome(manager, job, 'success', { fileSize: stats.size });
      });
      this.logger.log(`Database export job ${job.id} completed successfully`);

      return result;
    } catch (error) {
      if (error instanceof DatabaseExportCancelledError) {
        this.logger.warn(`Database export job ${job.id} was cancelled`);
      } else {
        this.logger.error(
          `Database export job ${job.id} failed: ${getErrorMessage(error) || error}`,
          getErrorStack(error)
        );
      }

      const wasCancelled = error instanceof DatabaseExportCancelledError;
      // Keep the failure marker even when writing the audit log itself failed.
      const previous = await saveExportOutcome(this.database.manager, job, wasCancelled ? 'cancelled' : 'failed');
      if (previous === 'completed') {
        // A lost commit acknowledgement must not delete an already published file.
        const completed = await recoverExport(this.database.manager, job);
        if (completed) return completed;
      }

      if (outputFilePath && fs.existsSync(outputFilePath)) {
        try {
          fs.unlinkSync(outputFilePath);
        } catch (cleanupError) {
          this.logger.error(
            `Failed to clean up export file ${outputFilePath}: ${getErrorMessage(cleanupError) || cleanupError}`,
            getErrorStack(cleanupError)
          );
        }
      }

      const cancelled = previous ? previous === 'cancelled' : wasCancelled;
      await this.recordOutcome(this.database.manager, job, 'failure', { cancelled });
      if (cancelled && !wasCancelled) throw new DatabaseExportCancelledError();
      return rethrowJobError(error, job, () => this.worker);
    }
  }

  private async reportCompletion(job: Job<DatabaseExportJobData>): Promise<void> {
    // The export is already published. A progress error must never trigger file cleanup.
    try {
      await job.updateProgress(100);
    } catch (error) {
      this.logger.warn(`Could not report completion of database export job ${job.id}: ${getErrorMessage(error)}`);
    }
  }

  private async recordOutcome(
    manager: EntityManager, job: Job<DatabaseExportJobData>, result: 'success' | 'failure', details: Record<string, unknown>
  ): Promise<void> {
    if (job.data.scope !== 'workspace' || !job.data.workspaceId) return;
    await this.journalService.recordEvent({
      workspaceId: job.data.workspaceId,
      actorUserId: job.data.requestedByUserId,
      actorType: 'job',
      eventType: result === 'success' ? 'DATABASE_EXPORT_COMPLETED' : 'DATABASE_EXPORT_FAILED',
      entityType: 'workspace',
      entityId: job.data.workspaceId,
      result,
      summary: result === 'success' ? 'Workspace database export completed' : 'Workspace database export failed',
      jobId: job.id,
      details
    }, manager);
  }
}
