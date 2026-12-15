import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, JobsOptions, Queue } from 'bullmq';
import { DataSource, EntityManager } from 'typeorm';
import { cancelPendingCodingJob } from './cancel-pending-coding-job';
import {
  startWorkspaceResultJob, QueuedUploadFile, TestResultsUploadJobData, UploadQueueOptions
} from './workspace-result-job-start';
import { externalImportFileIds } from './external-coding-import-file.util';
import type { BlockingQueue } from './workspace-job-dependencies';
import { withQueueJobId, jobMatchesWorkspace } from './job-queue.util';
import { AutoCoderRun, requireAutoCoderRun } from './auto-coder-run.util';
import { getErrorMessage, getErrorStack } from '../utils/error.util';
import { WorkspaceJobService } from './workspace-job.service';

export interface TestPersonCodingJobData {
  workspaceId: number;
  personIds: string[];
  unitIds?: number[];
  groupNames?: string;
  isPaused?: boolean;
  skipRetries?: boolean;
  autoCoderRun: AutoCoderRun;
  source?: 'manual-selection' | 'coding-freshness';
  freshnessVersion?: 'v1' | 'v3';
  freshnessStates?: ('PENDING' | 'STALE')[];
  freshnessSourceRevision?: number;
}

export interface ExternalCodingImportJobData {
  workspaceId: number;
  // Jobs queued before the rollout have no run ID.
  importRunId?: string;
  requestedByUserId: number;
  tempFilePath: string;
  fileName: string;
  sourceFormat?: 'external-coding' | 'coding-list' | 'coding-results';
  sourceVersion?: 'v1' | 'v2' | 'v3';
  scoreMode?: 'import' | 'derive';
  existingCodingMode?: 'skip-conflicts' | 'fill-empty' | 'overwrite';
}

export interface RedisConnectionStatus {
  connected: boolean;
  message: string;
  details?: {
    pingLatency?: number;
    queueStatus?: {
      name: string;
      isReady: boolean;
      jobCounts?: {
        waiting: number;
        active: number;
        completed: number;
        failed: number;
        delayed: number;
        paused: number;
      };
    };
  };
}

@Injectable()
export class CodingResultsQueueService {
  private readonly logger = new Logger(CodingResultsQueueService.name);

  constructor(
    @InjectQueue('test-person-coding') private readonly testPersonCodingQueue: Queue,
    @InjectQueue('test-results-upload') private readonly testResultsUploadQueue: Queue,
    @InjectQueue('external-coding-import') private readonly externalCodingImportQueue: Queue,
    private readonly database: DataSource,
    private readonly workspaceJobs: WorkspaceJobService
  ) { }

  private startResultJob<T>(
    queue: BlockingQueue, workspaceId: number, enqueue: () => Promise<T>, manager?: EntityManager
  ): Promise<T> {
    return startWorkspaceResultJob(
      manager ?? this.database,
      workspaceId,
      queue,
      this.workspaceJobs,
      enqueue
    );
  }

  async addUploadJob(data: TestResultsUploadJobData, options?: JobsOptions): Promise<Job<TestResultsUploadJobData>> {
    return this.startResultJob('test-results-upload', data.workspaceId, () => (
      this.testResultsUploadQueue.add('test-results-upload', data, withQueueJobId(options, data.workspaceId))
    ));
  }

  async addUploadJobs(
    data: Omit<TestResultsUploadJobData, 'file'>,
    files: QueuedUploadFile[],
    options: UploadQueueOptions = {}
  ): Promise<Job<TestResultsUploadJobData>[]> {
    return this.startResultJob('test-results-upload', data.workspaceId, () => this.testResultsUploadQueue.addBulk(files.map(file => ({
      name: 'test-results-upload',
      data: { ...data, file },
      opts: withQueueJobId({ jobId: options.jobIdForFile?.(file) }, data.workspaceId)
    }))), options.manager);
  }

  async getUploadJob(jobId: string): Promise<Job<TestResultsUploadJobData> | null> {
    return (await this.testResultsUploadQueue.getJob(jobId)) ?? null;
  }

  async addTestPersonCodingJob(
    data: TestPersonCodingJobData,
    options?: JobsOptions
  ): Promise<Job<TestPersonCodingJobData>> {
    const validatedData = {
      ...data,
      autoCoderRun: requireAutoCoderRun(data.autoCoderRun)
    };
    return this.startResultJob('test-person-coding', data.workspaceId, () => (
      this.testPersonCodingQueue.add('test-person-coding', validatedData, withQueueJobId(options, data.workspaceId))
    ));
  }

  async getTestPersonCodingJob(
    jobId: string
  ): Promise<Job<TestPersonCodingJobData> | null> {
    return (await this.testPersonCodingQueue.getJob(jobId)) ?? null;
  }

  async getTestPersonCodingJobs(
    workspaceId: number
  ): Promise<Job<TestPersonCodingJobData>[]> {
    this.logger.log(
      `Fetching all test person coding jobs for workspace ${workspaceId}`
    );
    const jobs = await this.testPersonCodingQueue.getJobs([
      'completed',
      'failed',
      'active',
      'waiting',
      'prioritized',
      'delayed'
    ]);
    this.logger.log(`Found ${jobs.length} jobs in total`);
    return jobs.filter(job => jobMatchesWorkspace(job, workspaceId));
  }

  async cancelTestPersonCodingJob(jobId: string, workspaceId: number): Promise<void> {
    await cancelPendingCodingJob(this.testPersonCodingQueue, jobId, workspaceId);
  }

  async deleteTestPersonCodingJob(jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.workspaceJobs.getWorkspaceJob(workspaceId, 'test-person-coding', jobId);
    if (!job) {
      this.logger.warn(`Job with ID ${jobId} not found`);
      return false;
    }

    try {
      await job.remove();
      this.logger.log(`Job ${jobId} has been deleted`);
      return true;
    } catch (error) {
      this.logger.error(`Error deleting job: ${getErrorMessage(error)}`, getErrorStack(error));
      return false;
    }
  }

  async addExternalCodingImportJob(
    data: ExternalCodingImportJobData,
    options?: JobsOptions
  ): Promise<Job<ExternalCodingImportJobData>> {
    const staged = externalImportFileIds(data.tempFilePath);
    return this.startResultJob('external-coding-import', data.workspaceId, async () => {
      // A concurrent retry may have completed between the API lookup and the workspace lock.
      // BullMQ would accept a duplicate ID without taking ownership of this file.
      if (staged?.importRunId && await this.getExternalCodingImportJob(staged.jobId)) {
        throw new ConflictException('This import has already been submitted.');
      }
      const importRunId = staged?.importRunId ?? randomUUID();
      return this.externalCodingImportQueue.add('external-coding-import', { ...data, importRunId }, withQueueJobId({
        attempts: 1,
        removeOnComplete: { age: 3600 },
        removeOnFail: { age: 86400 },
        ...options,
        jobId: staged?.jobId ?? options?.jobId
      }, data.workspaceId));
    });
  }

  async getExternalCodingImportJob(
    jobId: string
  ): Promise<Job<ExternalCodingImportJobData> | null> {
    return (await this.externalCodingImportQueue.getJob(jobId)) ?? null;
  }

  async checkRedisConnection(): Promise<RedisConnectionStatus> {
    try {
      this.logger.log('Checking Redis connection status...');

      // Use BullMQ's public Redis backend for the connectivity probe
      const client = await this.testPersonCodingQueue.getBackend().client;

      if (!client) {
        return {
          connected: false,
          message: 'Redis client is not available'
        };
      }

      const startTime = Date.now();
      await client.runCommand('ping', []);
      const pingLatency = Date.now() - startTime;
      const originalJobCounts = await this.testPersonCodingQueue.getJobCounts('waiting', 'prioritized', 'active', 'completed', 'failed', 'delayed');
      const isPaused = await this.testPersonCodingQueue.isPaused();
      const waiting = (originalJobCounts.waiting ?? 0) + (originalJobCounts.prioritized ?? 0);
      const jobCounts = {
        waiting: isPaused ? 0 : waiting,
        active: originalJobCounts.active ?? 0,
        completed: originalJobCounts.completed ?? 0,
        failed: originalJobCounts.failed ?? 0,
        delayed: originalJobCounts.delayed ?? 0,
        paused: isPaused ? waiting : 0
      };
      let isReady = false;
      try {
        await this.testPersonCodingQueue.waitUntilReady();
        isReady = true;
      } catch (readyError) {
        this.logger.warn(`Queue ready check failed: ${getErrorMessage(readyError)}`);
      }

      return {
        connected: true,
        message: 'Redis is connected and jobs can be managed',
        details: {
          pingLatency,
          queueStatus: {
            name: 'test-person-coding',
            isReady,
            jobCounts
          }
        }
      };
    } catch (error) {
      this.logger.error(
        `Redis connection check failed: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );

      return {
        connected: false,
        message: `Redis connection failed: ${getErrorMessage(error)}`
      };
    }
  }
}
