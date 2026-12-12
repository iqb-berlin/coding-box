import {
  Injectable,
  Logger,
  ConflictException
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { DataSource, EntityManager } from 'typeorm';
import {
  Queue, JobsOptions, Job
} from 'bullmq';
import {
  startWorkspaceResultJob, QueuedUploadFile, TestResultsUploadJobData, UploadQueueOptions
} from './workspace-result-job-start';
import { cleanupRemovedImport } from './external-coding-import-file.util';
import { ContentPoolJobData, ContentPoolJobResult, validateContentPoolJobData } from '../admin/content-pool/content-pool-job';
import { findActiveJob, withQueueJobId } from './job-queue.util';
import {
  AnalysisQueueService, CodingStatisticsJobData, CodingAnalysisJobData, FlatResponseFilterOptionsJobData
} from './analysis-queue.service';
import {
  CodingResultsQueueService, TestPersonCodingJobData, ExternalCodingImportJobData, RedisConnectionStatus
} from './coding-results-queue.service';
import { CodingResetQueueService } from './coding-reset-queue.service';
import { DataExportQueueService } from './data-export-queue.service';
import type { VariableAnalysisJobData } from './variable-analysis-queue';
import { ResetCodingPreviewJobData, ResetCodingVersionJobData } from './coding-reset-preview-queue.util';
import {
  CodebookExportFormat,
  CodebookTrainingRequirementFilter
} from '../../../../../api-dto/coding/codebook-content-setting';
import type { ExportJobData } from './data-export-queue-jobs';
import { readValidationTaskRecovery, validationTaskJobId } from './validation-task-queue-state';
import { assertWorkspaceJobCanStart } from './workspace-job-dependencies';
import { WorkspaceJobService } from './workspace-job.service';

export type {
  ExportJobData, ExportJobProgress, ExportJobProgressPhase, ExportJobResult
} from './data-export-queue-jobs';
export type { FlatResponseFilterOptionsJobData, CodingStatisticsJobData, CodingAnalysisJobData } from './analysis-queue.service';
export type { TestPersonCodingJobData, ExternalCodingImportJobData, RedisConnectionStatus } from './coding-results-queue.service';
export type { QueuedUploadFile, TestResultsUploadJobData, UploadQueueOptions } from './workspace-result-job-start';
export type { ResetCodingPreviewJobData, ResetCodingVersionJobData } from './coding-reset-preview-queue.util';

export interface CodebookGenerationJobData {
  workspaceId: number;
  missingsProfile: number;
  contentOptions: {
    exportFormat: CodebookExportFormat;
    missingsProfile: string;
    hasOnlyManualCoding: boolean;
    hasGeneralInstructions: boolean;
    hasDerivedVars: boolean;
    hasOnlyVarsWithCodes: boolean;
    hasClosedVars: boolean;
    codeLabelToUpper: boolean;
    showScore: boolean;
    hideItemVarRelation: boolean;
    trainingRequirement?: CodebookTrainingRequirementFilter;
    jobDefinitionId?: number | null;
    variableBundleIds?: number[];
  };
  unitIds: number[];
}

export interface CodebookJobResult {
  fileId: string;
  fileName: string;
  filePath: string;
  fileSize: number;
  workspaceId: number;
  exportFormat: CodebookExportFormat;
  createdAt: number;
}

export interface ValidationTaskJobData {
  taskId: number;
}

export type { VariableAnalysisJobData } from './variable-analysis-queue';

export type VariableAnalysisJobResult = VariableAnalysisResultCacheManifest &
  { cacheKey: string; resultVersion: number };

export interface VariableAnalysisResultCacheManifest {
  storage: 'chunked';
  workspaceId: number;
  total: number;
  variableComboChunks: number;
  frequencyChunks: number;
  storedAt: string;
}

export interface DatabaseExportJobData {
  workspaceArtifactPaths?: string[];
  requestedByUserId: number;
  scope?: 'system' | 'workspace';
  workspaceId?: number;
  isCancelled?: boolean;
}

@Injectable()
export class JobQueueService {
  private readonly logger = new Logger(JobQueueService.name);

  constructor(
    private readonly analysis: AnalysisQueueService,
    private readonly codingResults: CodingResultsQueueService,
    private readonly codingReset: CodingResetQueueService,
    private readonly dataExports: DataExportQueueService,
    @InjectQueue('codebook-generation') private codebookGenerationQueue: Queue,
    @InjectQueue('validation-task') private validationTaskQueue: Queue,
    @InjectQueue('content-pool') private readonly contentPoolQueue: Queue<ContentPoolJobData, ContentPoolJobResult>,
    private readonly database: DataSource,
    private readonly workspaceJobs: WorkspaceJobService
  ) { }

  async addContentPoolJob(data: ContentPoolJobData): Promise<Job<ContentPoolJobData, ContentPoolJobResult>> {
    return this.contentPoolQueue.add(data.operation, validateContentPoolJobData(data), withQueueJobId({
      // External writes are not safe to retry automatically after a provider error.
      attempts: 1,
      removeOnComplete: { age: 1800, count: 1000 },
      removeOnFail: { age: 86400, count: 1000 }
    }, data.workspaceId));
  }

  getWorkspaceJob<T = Record<string, unknown>, R = Job['returnvalue']>(
    workspaceId: number,
    queueName: string,
    jobId: string
  ): Promise<Job<T, R> | null> {
    return this.workspaceJobs.getWorkspaceJob<T, R>(workspaceId, queueName, jobId);
  }

  cancelJob(queueName: string, jobId: string, workspaceId: number): Promise<boolean> {
    return this.workspaceJobs.cancelJob(queueName, jobId, workspaceId);
  }

  async cancelWorkspaceJob(workspaceId: number, queueName: string, jobId: string): Promise<boolean> {
    return this.cancelJob(queueName, jobId, workspaceId);
  }

  async deleteJob(queueName: string, jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.getWorkspaceJob(workspaceId, queueName, jobId);
    if (!job) return false;

    try {
      await job.remove();
      cleanupRemovedImport(queueName, job.data?.tempFilePath);
      return true;
    } catch {
      return false;
    }
  }

  async assertNoDependencyConflicts(
    targetQueue: string,
    workspaceId: number, manager?: EntityManager
  ): Promise<void> {
    await assertWorkspaceJobCanStart(targetQueue, workspaceId, this.workspaceJobs, manager);
  }

  addTestPersonCodingJob(
    data: TestPersonCodingJobData,
    options?: JobsOptions
  ): Promise<Job<TestPersonCodingJobData>> {
    return this.codingResults.addTestPersonCodingJob(data, options);
  }

  getTestPersonCodingJob(
    jobId: string
  ): Promise<Job<TestPersonCodingJobData> | null> {
    return this.codingResults.getTestPersonCodingJob(jobId);
  }

  addCodingStatisticsJob(
    workspaceId: number,
    version?: 'v1' | 'v2' | 'v3',
    options?: JobsOptions
  ): Promise<Job<CodingStatisticsJobData>> {
    return this.analysis.addCodingStatisticsJob(workspaceId, version, options);
  }

  getActiveCodingStatisticsJob(
    workspaceId: number,
    version?: 'v1' | 'v2' | 'v3'
  ): Promise<Job<CodingStatisticsJobData> | undefined> {
    return this.analysis.getActiveCodingStatisticsJob(workspaceId, version);
  }

  getCodingStatisticsJob(
    jobId: string
  ): Promise<Job<CodingStatisticsJobData> | null> {
    return this.analysis.getCodingStatisticsJob(jobId);
  }

  addFlatResponseFilterOptionsJob(
    workspaceId: number,
    processingDurationThresholdMs: number,
    options?: JobsOptions
  ): Promise<Job<FlatResponseFilterOptionsJobData> | null> {
    return this.analysis.addFlatResponseFilterOptionsJob(workspaceId, processingDurationThresholdMs, options);
  }

  addUploadJob(data: TestResultsUploadJobData, options?: JobsOptions): Promise<Job<TestResultsUploadJobData>> {
    return this.codingResults.addUploadJob(data, options);
  }

  addUploadJobs(
    data: Omit<TestResultsUploadJobData, 'file'>,
    files: QueuedUploadFile[],
    options: UploadQueueOptions = {}
  ): Promise<Job<TestResultsUploadJobData>[]> {
    return this.codingResults.addUploadJobs(data, files, options);
  }

  getUploadJob(jobId: string): Promise<Job<TestResultsUploadJobData> | null> {
    return this.codingResults.getUploadJob(jobId);
  }

  getTestPersonCodingJobs(
    workspaceId: number
  ): Promise<Job<TestPersonCodingJobData>[]> {
    return this.codingResults.getTestPersonCodingJobs(workspaceId);
  }

  cancelTestPersonCodingJob(jobId: string, workspaceId: number): Promise<void> {
    return this.codingResults.cancelTestPersonCodingJob(jobId, workspaceId);
  }

  deleteTestPersonCodingJob(jobId: string, workspaceId: number): Promise<boolean> {
    return this.codingResults.deleteTestPersonCodingJob(jobId, workspaceId);
  }

  addExportJob(
    data: ExportJobData,
    options?: JobsOptions
  ): Promise<Job<ExportJobData>> {
    return this.dataExports.addExportJob(data, options);
  }

  getExportJob(jobId: string): Promise<Job<ExportJobData> | null> {
    return this.dataExports.getExportJob(jobId);
  }

  getExportJobs(workspaceId: number): Promise<Job<ExportJobData>[]> {
    return this.dataExports.getExportJobs(workspaceId);
  }

  removeExpiredCsvExportJobs(expiresBefore: number): Promise<void> {
    return this.dataExports.removeExpiredCsvExportJobs(expiresBefore);
  }

  createExportJobCancellationSignal(jobId: string): AbortSignal {
    return this.dataExports.createExportJobCancellationSignal(jobId);
  }

  clearExportJobCancellationSignal(jobId: string): void {
    this.dataExports.clearExportJobCancellationSignal(jobId);
  }

  cancelExportJob(jobId: string, workspaceId: number): Promise<boolean> {
    return this.dataExports.cancelExportJob(jobId, workspaceId);
  }

  markExportJobCancelled(jobId: string, workspaceId: number): Promise<boolean> {
    return this.dataExports.markExportJobCancelled(jobId, workspaceId);
  }

  isExportJobCancelled(jobId: string): Promise<boolean> {
    return this.dataExports.isExportJobCancelled(jobId);
  }

  deleteExportJob(jobId: string, workspaceId: number): Promise<boolean> {
    return this.dataExports.deleteExportJob(jobId, workspaceId);
  }

  async addCodebookGenerationJob(
    data: CodebookGenerationJobData,
    options?: JobsOptions
  ): Promise<Job<CodebookGenerationJobData>> {
    const existing = await findActiveJob<CodebookGenerationJobData>(
      this.codebookGenerationQueue,
      d => d.workspaceId === data.workspaceId
    );
    if (existing) {
      throw new ConflictException(
        `A codebook generation job is already running for workspace ${data.workspaceId} (job ${existing.id})`
      );
    }
    this.logger.log(
      `Adding codebook generation job for workspace ${data.workspaceId} with ${data.unitIds.length} units`
    );
    return this.codebookGenerationQueue.add('codebook-generation', data, withQueueJobId(options, data.workspaceId));
  }

  async getCodebookGenerationJob(
    jobId: string
  ): Promise<Job<CodebookGenerationJobData> | null> {
    return (await this.codebookGenerationQueue.getJob(jobId)) ?? null;
  }

  addResetCodingPreviewJob(data: ResetCodingPreviewJobData): Promise<Job<ResetCodingPreviewJobData>> {
    return this.codingReset.addResetCodingPreviewJob(data);
  }

  addResetCodingVersionJob(
    data: ResetCodingVersionJobData,
    options?: JobsOptions
  ): Promise<Job<ResetCodingVersionJobData>> {
    return this.codingReset.addResetCodingVersionJob(data, options);
  }

  getResetCodingVersionJob(
    jobId: string
  ): Promise<Job<ResetCodingVersionJobData> | null> {
    return this.codingReset.getResetCodingVersionJob(jobId);
  }

  async addValidationTaskJob(
    data: ValidationTaskJobData,
    options?: JobsOptions,
    workspaceId?: number
  ): Promise<Job<ValidationTaskJobData>> {
    const enqueue = () => this.enqueueValidationTask(data, options);
    return workspaceId === undefined ? enqueue() : startWorkspaceResultJob(
      this.database, workspaceId, 'validation-task', this.workspaceJobs, enqueue
    );
  }

  private async enqueueValidationTask(data: ValidationTaskJobData, options?: JobsOptions): Promise<Job<ValidationTaskJobData>> {
    const existing = await findActiveJob<ValidationTaskJobData>(
      this.validationTaskQueue,
      d => d.taskId === data.taskId
    );
    if (existing) {
      throw new ConflictException(
        `A validation task job is already running for task ${data.taskId} (job ${existing.id})`
      );
    }
    this.logger.log(`Adding validation task job for task ${data.taskId}`);
    return this.validationTaskQueue.add('validation-task', data, withQueueJobId({
      ...options, jobId: validationTaskJobId(data.taskId)
    }, data.taskId));
  }

  getValidationTaskRecovery(taskIds: number[]) {
    return readValidationTaskRecovery(this.validationTaskQueue, taskIds);
  }

  async getValidationTaskJob(
    jobId: string
  ): Promise<Job<ValidationTaskJobData> | null> {
    return (await this.validationTaskQueue.getJob(jobId)) ?? null;
  }

  addCodingAnalysisJob(
    data: CodingAnalysisJobData,
    options?: JobsOptions
  ): Promise<Job<CodingAnalysisJobData>> {
    return this.analysis.addCodingAnalysisJob(data, options);
  }

  getCodingAnalysisJob(
    jobId: string
  ): Promise<Job<CodingAnalysisJobData> | null> {
    return this.analysis.getCodingAnalysisJob(jobId);
  }

  getActiveCodingAnalysisJob(
    workspaceId: number, cacheKey: string, runId: string | null
  ): Promise<Job<CodingAnalysisJobData> | null> {
    return this.analysis.getActiveCodingAnalysisJob(workspaceId, cacheKey, runId);
  }

  addVariableAnalysisJob(
    data: VariableAnalysisJobData,
    options?: JobsOptions
  ): Promise<Job<VariableAnalysisJobData>> {
    return this.analysis.addVariableAnalysisJob(data, options);
  }

  getVariableAnalysisJob(
    jobId: string
  ): Promise<Job<VariableAnalysisJobData> | null> {
    return this.analysis.getVariableAnalysisJob(jobId);
  }

  getVariableAnalysisJobs(
    workspaceId: number
  ): Promise<Job<VariableAnalysisJobData>[]> {
    return this.analysis.getVariableAnalysisJobs(workspaceId);
  }

  deleteVariableAnalysisJob(jobId: string, workspaceId: number): Promise<boolean> {
    return this.analysis.deleteVariableAnalysisJob(jobId, workspaceId);
  }

  deleteVariableAnalysisJobs(workspaceId: number): Promise<void> {
    return this.analysis.deleteVariableAnalysisJobs(workspaceId);
  }

  cancelVariableAnalysisJob(jobId: string, workspaceId: number): Promise<boolean> {
    return this.analysis.cancelVariableAnalysisJob(jobId, workspaceId);
  }

  getActiveResetCodingVersionJob(
    workspaceId: number
  ): Promise<Job<ResetCodingVersionJobData> | null> {
    return this.codingReset.getActiveResetCodingVersionJob(workspaceId);
  }

  checkRedisConnection(): Promise<RedisConnectionStatus> {
    return this.codingResults.checkRedisConnection();
  }

  addExternalCodingImportJob(
    data: ExternalCodingImportJobData,
    options?: JobsOptions
  ): Promise<Job<ExternalCodingImportJobData>> {
    return this.codingResults.addExternalCodingImportJob(data, options);
  }

  getExternalCodingImportJob(
    jobId: string
  ): Promise<Job<ExternalCodingImportJobData> | null> {
    return this.codingResults.getExternalCodingImportJob(jobId);
  }
}
