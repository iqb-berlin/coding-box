import { Processor } from '@nestjs/bullmq';
import {
  Injectable, Logger, OnModuleDestroy, OnModuleInit
} from '@nestjs/common';
import { Job } from 'bullmq';
import * as path from 'path';
import * as fs from 'fs';
import { removeExpiredWorkspaceDatabase } from '../../admin/database/database-export-retention';
import { WorkspaceWorkerHost } from '../workspace-worker-host';
import { requireJobId, rethrowJobError } from '../job-queue.util';
import { getErrorMessage, getErrorStack } from '../../utils/error.util';
import {
  ExportJobData,
  ExportJobProgress,
  ExportJobProgressPhase,
  ExportJobResult,
  JobQueueService
} from '../job-queue.service';
import {
  ExportArtifactService
} from '../../database/services/coding/export-artifact.service';
import { CacheService } from '../../cache/cache.service';
import { ExportJobCancelledException } from '../exceptions/export-job-cancelled.exception';
import { parseExportRequest } from '../../../../../../api-dto/coding/export-request.dto';
import { ExportJobFileWriter, exportFileExtension } from './export-job-file-writer';

@Injectable()
@Processor('data-export', { concurrency: 1 })
export class ExportJobProcessor extends WorkspaceWorkerHost implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExportJobProcessor.name);
  private static readonly expiredFileCleanupIntervalMs = 5 * 60 * 1000;
  private static readonly workingDirectoryHeartbeatIntervalMs = 60 * 1000;
  private static readonly workingDirectoryLeaseTtlSeconds = 10 * 60;
  private static readonly workingDirectoryPrefix = '.export-working-';
  private expiredFileCleanupTimer?: ReturnType<typeof setInterval>;
  private isCleaningExpiredJobs = false;
  private readonly workingDirectoryHeartbeatTimers = new Map<
    string,
    ReturnType<typeof setInterval>
  >();

  constructor(
    private readonly writer: ExportJobFileWriter,
    private cacheService: CacheService,
    private jobQueueService: JobQueueService,
    private exportArtifactService: ExportArtifactService
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    const tempDir = this.getExportTempDir();
    fs.mkdirSync(tempDir, { recursive: true });
    await this.cleanupExpiredExportFiles(tempDir);
    this.expiredFileCleanupTimer = setInterval(
      () => this.cleanupExpiredExportFiles(tempDir, true),
      ExportJobProcessor.expiredFileCleanupIntervalMs
    );
    this.expiredFileCleanupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.expiredFileCleanupTimer) {
      clearInterval(this.expiredFileCleanupTimer);
      this.expiredFileCleanupTimer = undefined;
    }
    this.workingDirectoryHeartbeatTimers.forEach(timer => (
      clearInterval(timer)
    ));
    this.workingDirectoryHeartbeatTimers.clear();
  }

  private getExportTempDir(): string {
    return path.join(process.cwd(), 'temp');
  }

  private createExportWorkingDirectory(tempDir: string, jobId: string): string {
    const safeJobId = jobId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return fs.mkdtempSync(
      path.join(
        tempDir,
        `${ExportJobProcessor.workingDirectoryPrefix}${safeJobId}-`
      )
    );
  }

  private getExportWorkingDirectoryLeaseKey(workingDirectory: string): string {
    return `export-working-lease:${path.basename(workingDirectory)}`;
  }

  private async refreshExportWorkingDirectoryLease(
    workingDirectory: string,
    jobId: string
  ): Promise<void> {
    if (!fs.existsSync(workingDirectory)) {
      return;
    }
    try {
      const now = new Date();
      fs.utimesSync(workingDirectory, now, now);
      await this.cacheService.set(
        this.getExportWorkingDirectoryLeaseKey(workingDirectory),
        { jobId, refreshedAt: now.getTime() },
        ExportJobProcessor.workingDirectoryLeaseTtlSeconds
      );
    } catch (error) {
      this.logger.warn(
        `Failed to refresh export working directory lease for ${workingDirectory}: ${getErrorMessage(error)}`
      );
    }
  }

  private async startExportWorkingDirectoryLease(
    workingDirectory: string,
    jobId: string
  ): Promise<void> {
    await this.refreshExportWorkingDirectoryLease(workingDirectory, jobId);
    const timer = setInterval(
      () => {
        this.refreshExportWorkingDirectoryLease(
          workingDirectory,
          jobId
        ).catch(error => {
          this.logger.warn(
            `Failed to refresh export working directory lease for ${workingDirectory}: ${error.message}`
          );
        });
      },
      ExportJobProcessor.workingDirectoryHeartbeatIntervalMs
    );
    timer.unref?.();
    this.workingDirectoryHeartbeatTimers.set(workingDirectory, timer);
  }

  private async stopExportWorkingDirectoryLease(
    workingDirectory?: string
  ): Promise<void> {
    if (!workingDirectory) {
      return;
    }
    const timer = this.workingDirectoryHeartbeatTimers.get(workingDirectory);
    if (timer) {
      clearInterval(timer);
      this.workingDirectoryHeartbeatTimers.delete(workingDirectory);
    }
    await this.cacheService.delete(
      this.getExportWorkingDirectoryLeaseKey(workingDirectory)
    );
  }

  private cleanupExportWorkingDirectory(workingDirectory?: string): void {
    if (!workingDirectory || !fs.existsSync(workingDirectory)) {
      return;
    }
    try {
      fs.rmSync(workingDirectory, { recursive: true, force: true });
    } catch (cleanupError) {
      this.logger.warn(
        `Failed to clean up export working directory ${workingDirectory}: ${getErrorMessage(cleanupError)}`
      );
    }
  }

  private async checkCancellation(
    job: Job<ExportJobData>,
    filePath?: string
  ): Promise<void> {
    if (
      job.data.isCancelled ||
      (await this.jobQueueService.isExportJobCancelled(requireJobId(job)))
    ) {
      this.logger.log(`Export job ${job.id} cancellation detected`);
      this.cleanupPartialExportFile(filePath);
      throw new ExportJobCancelledException(requireJobId(job));
    }
  }

  private cleanupPartialExportFile(
    filePath?: string,
    failOnError = false
  ): void {
    if (!filePath || !fs.existsSync(filePath)) {
      return;
    }

    try {
      fs.unlinkSync(filePath);
      this.logger.log(`Cleaned up partial export file: ${filePath}`);
    } catch (cleanupError) {
      this.logger.warn(
        `Failed to clean up partial file ${filePath}: ${getErrorMessage(cleanupError)}`
      );
      if (failOnError) {
        throw cleanupError;
      }
    }
  }

  private async cleanupExpiredExportFiles(tempDir: string, pruneJobs = false): Promise<void> {
    if (pruneJobs && this.isCleaningExpiredJobs) return;
    if (pruneJobs) this.isCleaningExpiredJobs = true;
    try {
      this.exportArtifactService.cleanupExpiredArtifacts(tempDir);
      const expiresBefore = Date.now() -
        ExportArtifactService.ttlSeconds * 1000;
      const entries = fs.readdirSync(tempDir, { withFileTypes: true });
      for (const entry of entries) {
        const expiredPath = path.join(tempDir, entry.name);
        try {
          if (entry.isFile()) {
            await removeExpiredWorkspaceDatabase(expiredPath, this.jobQueueService);
            continue;
          }
          if (
            !entry.isDirectory() ||
            !entry.name.startsWith(
              ExportJobProcessor.workingDirectoryPrefix
            ) ||
            fs.statSync(expiredPath).mtimeMs >= expiresBefore
          ) {
            continue;
          }
          const lease = await this.cacheService.get<{ jobId: string }>(
            this.getExportWorkingDirectoryLeaseKey(expiredPath)
          );
          if (
            !lease &&
            fs.existsSync(expiredPath) &&
            fs.statSync(expiredPath).mtimeMs < expiresBefore
          ) {
            fs.rmSync(expiredPath, { recursive: true, force: true });
          }
        } catch (entryError) {
          this.logger.warn(
            `Failed to clean up expired export path ${expiredPath}: ${getErrorMessage(entryError)}`
          );
        }
      }
      if (pruneJobs) await this.jobQueueService.removeExpiredCsvExportJobs(expiresBefore);
    } catch (error) {
      this.logger.warn(`Failed to clean up expired exports: ${getErrorMessage(error)}`);
    } finally {
      if (pruneJobs) this.isCleaningExpiredJobs = false;
    }
  }

  private createCancelledResult(job: Job<ExportJobData>): ExportJobResult {
    return {
      fileId: requireJobId(job),
      fileName: '',
      filePath: '',
      fileSize: 0,
      workspaceId: job.data.workspaceId,
      userId: job.data.userId,
      exportType: job.data.exportType,
      createdAt: Date.now()
    };
  }

  private clampProgress(percentage: number): number {
    return Math.max(0, Math.min(100, Math.round(percentage)));
  }

  private async updateJobProgress(
    job: Job<ExportJobData>,
    percentage: number,
    details: {
      phase?: ExportJobProgressPhase;
      processedRows?: number;
      totalRows?: number;
      message?: string;
    } = {}
  ): Promise<void> {
    const progress: ExportJobProgress = {
      percentage: this.clampProgress(percentage)
    };

    if (details.phase) {
      progress.phase = details.phase;
    }
    if (typeof details.processedRows === 'number') {
      progress.processedRows = Math.max(0, Math.round(details.processedRows));
    }
    if (typeof details.totalRows === 'number') {
      progress.totalRows = Math.max(0, Math.round(details.totalRows));
    }
    if (details.message) {
      progress.message = details.message;
    }

    await job.updateProgress(progress);
  }

  async processWorkspaceJob(job: Job<ExportJobData>): Promise<ExportJobResult> {
    this.logger.log(
      `Processing export job ${job.id} for workspace ${job.data.workspaceId}, type: ${job.data.exportType}`
    );
    const startedAt = Date.now();

    parseExportRequest(job.data);

    const jobId = requireJobId(job);
    const cancellationSignal =
      this.jobQueueService.createExportJobCancellationSignal(jobId);
    let filePath: string | undefined;
    let workingDirectory: string | undefined;

    try {
      await this.checkCancellation(job);
      await this.updateJobProgress(job, 10, { phase: 'preparing' });
      const tempDir = this.getExportTempDir();
      fs.mkdirSync(tempDir, { recursive: true });
      await this.cleanupExpiredExportFiles(tempDir);
      workingDirectory = this.createExportWorkingDirectory(tempDir, jobId);
      await this.startExportWorkingDirectoryLease(workingDirectory, jobId);
      const fileExt = exportFileExtension(job.data);
      const fileName = `export_${job.id}_${Date.now()}.${fileExt}`;
      filePath = path.join(workingDirectory, fileName);
      this.logger.log(`Generating export file: ${filePath}`);
      await this.checkCancellation(job, filePath);

      await this.updateJobProgress(job, 20, { phase: 'preparing' });
      const checkCancellation = async (): Promise<void> => {
        await this.checkCancellation(job, filePath);
      };

      const generationStartedAt = Date.now();

      await this.writer.write(job.data, {
        jobId,
        filePath,
        tempDir,
        cancellationSignal,
        checkCancellation,
        onProgress: async (percentage, details) => {
          await this.updateJobProgress(job, 20 + Math.round((percentage / 100) * 70), {
            ...details, phase: details?.phase || 'writing'
          });
          await checkCancellation();
        },
        onFinalizing: () => this.updateJobProgress(job, 90, { phase: 'finalizing' })
      });
      await checkCancellation();
      const generationFinishedAt = Date.now();

      await this.updateJobProgress(job, 90, { phase: 'finalizing' });

      const finalFileName =
        job.data.exportType === 'item-matrix' ?
          `Itemdatensatz-${new Date().toISOString().slice(0, 10)}.${fileExt}` :
          path.basename(filePath);
      const metadata = await this.exportArtifactService.publishArtifact({
        jobId: requireJobId(job),
        workingFilePath: filePath,
        tempDir,
        fileName: finalFileName,
        workspaceId: job.data.workspaceId,
        userId: job.data.userId,
        exportType: job.data.exportType,
        checkCancellation: () => this.checkCancellation(job),
        commitPublication: () => this.jobQueueService.commitExportPublication(job)
      });
      filePath = metadata.filePath;
      const fileWriteFinishedAt = Date.now();

      this.logger.log(
        `Export file generated successfully: ${finalFileName} (${metadata.fileSize} bytes) ` +
        `in ${fileWriteFinishedAt - startedAt}ms ` +
        `(generation: ${generationFinishedAt - generationStartedAt}ms, ` +
        `file write: ${fileWriteFinishedAt - generationFinishedAt}ms)`
      );

      await this.updateJobProgress(job, 100, { phase: 'completed' });

      this.logger.log(
        `Job ${job.id} completed successfully in ${Date.now() - startedAt}ms`
      );
      return metadata;
    } catch (error) {
      if (error instanceof ExportJobCancelledException) {
        this.logger.log(
          `Export job ${job.id} was cancelled after ${Date.now() - startedAt}ms`
        );
        this.cleanupPartialExportFile(filePath);
        return this.createCancelledResult(job);
      }
      this.logger.error(
        `Error processing export job ${job.id}: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      this.cleanupPartialExportFile(filePath);
      return await rethrowJobError(error, job, () => this.worker);
    } finally {
      await this.stopExportWorkingDirectoryLease(workingDirectory);
      this.cleanupExportWorkingDirectory(workingDirectory);
      this.jobQueueService.clearExportJobCancellationSignal(jobId);
    }
  }
}
