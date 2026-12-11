import { Processor } from '@nestjs/bullmq';
import {
  Injectable, Logger, Inject, OnModuleDestroy, OnModuleInit
} from '@nestjs/common';
import { Job } from 'bullmq';
import * as path from 'path';
import * as fs from 'fs';
import { pipeline } from 'stream/promises';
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
  CodingExportOrchestratorService,
  CodingExportService,
  CodingPsychometricExportService
} from '../../database/services/coding';
import {
  ExportArtifactService
} from '../../database/services/coding/export-artifact.service';
import { WorkspaceTestResultsService } from '../../database/services/test-results';
import { CacheService } from '../../cache/cache.service';
import { ExportJobCancelledException } from '../exceptions/export-job-cancelled.exception';
import { parseExportRequest } from '../../../../../../api-dto/coding/export-request.dto';
import type {
  ItemMatrixExportDiagnosticsDto
} from '../../../../../../api-dto/coding/export-request.dto';
import { ItemMatrixExportIncompleteError } from '../../database/services/coding/item-matrix-export-incomplete.error';
import { ItemMatrixDiagnosticsWriter } from '../../database/services/coding/item-matrix-diagnostics-writer';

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
    @Inject(CodingExportService)
    private codingExportService: CodingExportService,
    @Inject(CodingExportOrchestratorService)
    private codingExportOrchestratorService: CodingExportOrchestratorService,
    @Inject(WorkspaceTestResultsService)
    private workspaceTestResultsService: WorkspaceTestResultsService,
    private cacheService: CacheService,
    private jobQueueService: JobQueueService,
    private codingPsychometricExportService: CodingPsychometricExportService,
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

  private async writeStreamToFile(
    stream: NodeJS.ReadableStream,
    filePath: string,
    options: {
      prependUtf8Bom?: boolean;
      checkCancellation?: () => Promise<void>;
      cancellationSignal?: AbortSignal;
    } = {}
  ): Promise<void> {
    const writeStream = fs.createWriteStream(filePath);
    let cancellationTimer: ReturnType<typeof setInterval> | undefined;

    try {
      if (options.prependUtf8Bom) {
        writeStream.write('\uFEFF');
      }

      if (options.checkCancellation) {
        cancellationTimer = setInterval(() => {
          options.checkCancellation?.().catch(error => {
            (
              stream as NodeJS.ReadableStream & {
                destroy?: (error?: Error) => void;
              }
            ).destroy?.(error);
            writeStream.destroy(error);
          });
        }, 1000);
      }

      await pipeline(stream, writeStream, {
        signal: options.cancellationSignal
      });
    } catch (error) {
      if (options.cancellationSignal?.aborted && options.checkCancellation) {
        await options.checkCancellation();
      }

      throw error;
    } finally {
      if (cancellationTimer) {
        clearInterval(cancellationTimer);
      }
    }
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
    let itemMatrixArchiveId: string | undefined;

    try {
      await this.checkCancellation(job);
      await this.updateJobProgress(job, 10, { phase: 'preparing' });
      const tempDir = this.getExportTempDir();
      fs.mkdirSync(tempDir, { recursive: true });
      await this.cleanupExpiredExportFiles(tempDir);
      workingDirectory = this.createExportWorkingDirectory(tempDir, jobId);
      await this.startExportWorkingDirectoryLease(workingDirectory, jobId);
      const isCsv =
        job.data.exportType === 'detailed' ||
        job.data.exportType === 'by-variable-compact' ||
        (job.data.exportType === 'results-by-version' &&
          job.data.format !== 'excel') ||
        (job.data.exportType === 'coding-list' &&
          job.data.format !== 'excel' &&
          job.data.format !== 'json') ||
        (job.data.exportType === 'item-matrix' &&
          job.data.format !== 'excel') ||
        (job.data.exportType === 'psychometrics' &&
          job.data.format !== 'excel');
      let fileExt = isCsv ? 'csv' : 'xlsx';
      if (job.data.exportType === 'coding-list' && job.data.format === 'json') {
        fileExt = 'json';
      }
      if (
        job.data.exportType === 'results-by-version' &&
        job.data.format === 'excel' &&
        job.data.includeGeoGebraFiles
      ) {
        fileExt = 'zip';
      }
      const fileName = `export_${job.id}_${Date.now()}.${fileExt}`;
      filePath = path.join(workingDirectory, fileName);
      this.logger.log(`Generating export file: ${filePath}`);
      await this.checkCancellation(job, filePath);

      await this.updateJobProgress(job, 20, { phase: 'preparing' });
      const checkCancellation = async (): Promise<void> => {
        await this.checkCancellation(job, filePath);
      };

      const generationStartedAt = Date.now();

      // eslint-disable-next-line default-case
      switch (job.data.exportType) {
        case 'results-by-version': {
          const version = job.data.version || 'v2';
          const onProgress = async (
            percentage: number,
            details?: {
              phase?: ExportJobProgressPhase;
              processedRows?: number;
              totalRows?: number;
            }
          ) => {
            // Map 0-100% of sub-task to 20-90% of overall job
            const jobProgress = 20 + Math.round((percentage / 100) * 70);
            await this.updateJobProgress(job, jobProgress, {
              phase: details?.phase || 'writing',
              processedRows: details?.processedRows,
              totalRows: details?.totalRows
            });
            await checkCancellation();
          };

          if (job.data.format === 'excel') {
            const excelOptions = {
              workspaceId: job.data.workspaceId,
              version,
              authToken: job.data.authToken || '',
              serverUrl: job.data.serverUrl || '',
              includeReplayUrl: job.data.includeReplayUrl || false,
              onProgress,
              includeResponseValues: job.data.includeResponseValues !== false,
              includeGeoGebraResponseValues:
                job.data.includeGeoGebraResponseValues === true,
              includeGeoGebraFiles: job.data.includeGeoGebraFiles === true,
              missingsProfileId: job.data.missingsProfileId,
              checkCancellation
            };
            await this.codingExportOrchestratorService.exportResultsByVersionAsExcelToFile(
              filePath,
              excelOptions
            );
          } else {
            // CSV Stream
            const stream =
              await this.codingExportOrchestratorService.exportResultsByVersionAsCsv(
                {
                  workspaceId: job.data.workspaceId,
                  version,
                  authToken: job.data.authToken || '',
                  serverUrl: job.data.serverUrl || '',
                  includeReplayUrl: job.data.includeReplayUrl || false,
                  onProgress,
                  includeResponseValues:
                    job.data.includeResponseValues !== false,
                  includeGeoGebraResponseValues:
                    job.data.includeGeoGebraResponseValues === true,
                  missingsProfileId: job.data.missingsProfileId,
                  checkCancellation
                }
              );

            await this.writeStreamToFile(stream, filePath, {
              prependUtf8Bom: true,
              checkCancellation,
              cancellationSignal
            });
          }
          break;
        }

        case 'coding-list': {
          const onProgress = async (percentage: number) => {
            const jobProgress = 20 + Math.round((percentage / 100) * 70);
            await this.updateJobProgress(job, jobProgress, {
              phase: 'writing'
            });
            await checkCancellation();
          };

          if (job.data.format === 'excel') {
            await this.codingExportService.exportCodingListForJobAsExcelToFile(
              filePath,
              job.data.workspaceId,
              job.data.authToken || '',
              job.data.serverUrl || '',
              onProgress,
              job.data.trainingRequired,
              checkCancellation
            );
          } else if (job.data.format === 'json') {
            const stream =
              await this.codingExportService.exportCodingListForJobAsJson(
                job.data.workspaceId,
                job.data.authToken || '',
                job.data.serverUrl || '',
                onProgress,
                job.data.trainingRequired,
                checkCancellation
              );

            await this.writeStreamToFile(stream, filePath, {
              checkCancellation,
              cancellationSignal
            });
          } else {
            // CSV
            const stream =
              await this.codingExportService.exportCodingListForJobAsCsv(
                job.data.workspaceId,
                job.data.authToken || '',
                job.data.serverUrl || '',
                onProgress,
                job.data.trainingRequired,
                checkCancellation
              );

            await this.writeStreamToFile(stream, filePath, {
              prependUtf8Bom: true,
              checkCancellation,
              cancellationSignal
            });
          }
          break;
        }

        case 'item-matrix': {
          const onProgress = async (percentage: number) => {
            const jobProgress = 20 + Math.round((percentage / 100) * 70);
            await this.updateJobProgress(job, jobProgress, {
              phase: 'writing'
            });
            await checkCancellation();
          };

          const diagnosticsPath = path.join(path.dirname(filePath), 'diagnose.csv');
          const diagnosticsWriter = await ItemMatrixDiagnosticsWriter.create(diagnosticsPath);
          const itemMatrixOptions = {
            onDiagnostic: (cell: Parameters<ItemMatrixDiagnosticsWriter['write']>[0]) => diagnosticsWriter.write(cell),
            workspaceId: job.data.workspaceId,
            missingsProfileId: job.data.missingsProfileId,
            matrixValue: job.data.matrixValue || 'score',
            version: job.data.version || 'v2',
            notReachedScope: job.data.notReachedScope || 'unit',
            recodeTrailingOmissions: job.data.recodeTrailingOmissions || false,
            items: job.data.items,
            onProgress,
            checkCancellation
          };
          let diagnostics: ItemMatrixExportDiagnosticsDto;
          try {
            if (job.data.format === 'excel') {
              diagnostics =
                await this.codingExportOrchestratorService.exportItemMatrixAsExcelToFile(
                  filePath,
                  itemMatrixOptions
                );
            } else {
              diagnostics =
                await this.codingExportOrchestratorService.exportItemMatrixAsCsvToFile(
                  filePath,
                  itemMatrixOptions
                );
            }
          } finally {
            await diagnosticsWriter.close();
          }
          if (diagnostics.total > 0) {
            await checkCancellation();
            itemMatrixArchiveId = await this.exportArtifactService.publishItemMatrixDiagnostics(
              job.data.workspaceId,
              {
                jobId,
                createdAt: Date.now(),
                total: diagnostics.total,
                version: job.data.version || 'v2',
                matrixValue: job.data.matrixValue || 'score',
                missingsProfileId: job.data.missingsProfileId
              },
              diagnostics,
              diagnosticsPath
            );
            diagnostics.archiveId = itemMatrixArchiveId;
            await this.updateJobProgress(job, 90, { phase: 'finalizing' });
            await this.exportArtifactService.publishIncompleteArtifact({
              diagnosticsPath,
              jobId,
              matrixPath: filePath,
              matrixExtension: job.data.format === 'excel' ? 'xlsx' : 'csv',
              tempDir,
              workspaceId: job.data.workspaceId,
              userId: job.data.userId,
              exportType: job.data.exportType,
              version: job.data.version || 'v2',
              matrixValue: job.data.matrixValue || 'score',
              missingsProfileId: job.data.missingsProfileId,
              diagnostics,
              checkCancellation: () => this.checkCancellation(job, filePath)
            });
            throw new ItemMatrixExportIncompleteError(diagnostics);
          }
          break;
        }

        case 'psychometrics': {
          const onProgress = async (
            percentage: number,
            details?: {
              processedRows?: number;
              totalRows?: number;
            }
          ) => {
            const jobProgress = 20 + Math.round((percentage / 100) * 70);
            await this.updateJobProgress(job, jobProgress, {
              phase: 'writing',
              processedRows: details?.processedRows,
              totalRows: details?.totalRows
            });
            await checkCancellation();
          };
          const exportOptions = {
            workspaceId: job.data.workspaceId,
            version: job.data.version || 'v2',
            partWholeCorrection: job.data.partWholeCorrection !== false,
            missingsProfileId: job.data.missingsProfileId,
            domain: job.data.domain || { mode: 'workspace' as const },
            maxCategoryCount: job.data.maxCategoryCount ?? 10,
            onProgress,
            checkCancellation
          };

          if (job.data.format === 'excel') {
            await this.codingPsychometricExportService.writePsychometricsExcelToFile(
              filePath,
              exportOptions
            );
          } else {
            const stream =
              await this.codingPsychometricExportService.exportPsychometricsAsCsv(
                exportOptions
              );
            await this.writeStreamToFile(stream, filePath, {
              prependUtf8Bom: true,
              checkCancellation,
              cancellationSignal
            });
          }
          break;
        }

        case 'aggregated':
          await this.codingExportService.exportCodingResultsAggregatedToFile({
            outputFilePath: filePath,
            workspaceId: job.data.workspaceId,
            outputCommentsInsteadOfCodes: job.data.outputCommentsInsteadOfCodes,
            includeReplayUrl: job.data.includeReplayUrl,
            anonymizeCoders: job.data.anonymizeCoders,
            usePseudoCoders: job.data.usePseudoCoders,
            doubleCodingMethod: job.data.doubleCodingMethod,
            includeComments: job.data.includeComments,
            includeModalValue: job.data.includeModalValue,
            authToken: job.data.authToken,
            excludeAutoCoded: job.data.excludeAutoCoded,
            jobDefinitionIds: job.data.jobDefinitionIds,
            coderTrainingIds: job.data.coderTrainingIds,
            coderIds: job.data.coderIds,
            serverUrl: job.data.serverUrl,
            includeResponseValues: job.data.includeResponseValues,
            checkCancellation
          });
          break;

        case 'by-coder':
          await this.codingExportService.exportCodingResultsByCoderToFile(
            filePath,
            job.data.workspaceId,
            job.data.outputCommentsInsteadOfCodes || false,
            job.data.includeReplayUrl || false,
            job.data.anonymizeCoders || false,
            job.data.usePseudoCoders || false,
            job.data.authToken || '',
            undefined, // req is not available in background job
            job.data.excludeAutoCoded || false,
            checkCancellation,
            job.data.jobDefinitionIds,
            job.data.coderTrainingIds,
            job.data.coderIds,
            job.data.serverUrl || ''
          );
          break;

        case 'by-variable':
          await this.codingExportService.exportCodingResultsByVariableToFile(
            filePath,
            job.data.workspaceId,
            job.data.includeModalValue || false,
            job.data.includeDoubleCoded || false,
            job.data.includeComments || false,
            job.data.outputCommentsInsteadOfCodes || false,
            job.data.includeReplayUrl || false,
            job.data.anonymizeCoders || false,
            job.data.usePseudoCoders || false,
            job.data.authToken || '',
            undefined, // req is not available in background job
            job.data.excludeAutoCoded || false,
            checkCancellation,
            job.data.jobDefinitionIds,
            job.data.coderTrainingIds,
            job.data.coderIds,
            job.data.serverUrl || ''
          );
          break;

        case 'by-variable-compact':
          await this.writeStreamToFile(
            this.codingExportService.exportCodingResultsByVariableCompactAsCsvStream(
              job.data.workspaceId,
              job.data.includeModalValue || false,
              job.data.includeDoubleCoded || false,
              job.data.includeComments || false,
              job.data.outputCommentsInsteadOfCodes || false,
              job.data.includeReplayUrl || false,
              job.data.anonymizeCoders || false,
              job.data.usePseudoCoders || false,
              job.data.authToken || '',
              undefined, // req is not available in background job
              job.data.excludeAutoCoded || false,
              checkCancellation,
              job.data.jobDefinitionIds,
              job.data.coderTrainingIds,
              job.data.coderIds,
              job.data.serverUrl || ''
            ),
            filePath,
            {
              prependUtf8Bom: true,
              checkCancellation,
              cancellationSignal
            }
          );
          break;

        case 'detailed':
          await this.codingExportOrchestratorService.exportDetailedToFile(
            filePath,
            {
              workspaceId: job.data.workspaceId,
              outputCommentsInsteadOfCodes:
                job.data.outputCommentsInsteadOfCodes || false,
              includeReplayUrl: job.data.includeReplayUrl || false,
              anonymizeCoders: job.data.anonymizeCoders || false,
              usePseudoCoders: job.data.usePseudoCoders || false,
              authToken: job.data.authToken || '',
              excludeAutoCoded: job.data.excludeAutoCoded || false,
              checkCancellation,
              jobDefinitionIds: job.data.jobDefinitionIds,
              coderTrainingIds: job.data.coderTrainingIds,
              coderIds: job.data.coderIds,
              serverUrl: job.data.serverUrl || '',
              includeResponseValues: job.data.includeResponseValues || false
            }
          );
          break;

        case 'coding-times':
          await this.codingExportService.exportCodingTimesReportToFile(
            filePath,
            job.data.workspaceId,
            job.data.anonymizeCoders || false,
            job.data.usePseudoCoders || false,
            job.data.excludeAutoCoded || false,
            checkCancellation,
            job.data.jobDefinitionIds,
            job.data.coderTrainingIds,
            job.data.coderIds
          );
          break;

        case 'test-results':
          filePath = filePath.replace(/\.xlsx$/, '.csv');
          await this.workspaceTestResultsService.exportTestResultsToFile(
            job.data.workspaceId,
            filePath,
            job.data.testResultFilters,
            async progress => {
              const jobProgress = 20 + Math.round((progress / 100) * 70);
              await this.updateJobProgress(job, jobProgress, {
                phase: 'writing'
              });
              await this.checkCancellation(job, filePath);
            }
          );
          break;

        case 'test-logs':
          filePath = filePath.replace(/\.xlsx$/, '.csv');
          await this.workspaceTestResultsService.exportTestLogsToFile(
            job.data.workspaceId,
            filePath,
            job.data.testResultFilters,
            async progress => {
              const jobProgress = 20 + Math.round((progress / 100) * 70);
              await this.updateJobProgress(job, jobProgress, {
                phase: 'writing'
              });
              await this.checkCancellation(job, filePath);
            }
          );
          break;

        // no default - exportType is validated at the start of the method
      }

      await this.checkCancellation(job, filePath);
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
        checkCancellation: () => this.checkCancellation(job)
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
        if (itemMatrixArchiveId) {
          await this.exportArtifactService.diagnosticsArchive.remove(job.data.workspaceId, itemMatrixArchiveId);
        }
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
