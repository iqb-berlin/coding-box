import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, JobsOptions, Queue } from 'bullmq';
import { findActiveJob, withQueueJobId } from './job-queue.util';
import {
  enqueueVariableAnalysis, listVariableAnalysisJobs, stopVariableAnalysis, VariableAnalysisJobData
} from './variable-analysis-queue';
import { getErrorMessage, getErrorStack } from '../utils/error.util';
import { WorkspaceJobService } from './workspace-job.service';

export interface FlatResponseFilterOptionsJobData {
  workspaceId: number;
  processingDurationThresholdMs: number;
}

export interface CodingStatisticsJobData {
  workspaceId: number;
  version?: 'v1' | 'v2' | 'v3';
}

export interface CodingAnalysisJobData {
  workspaceId: number;
  matchingFlags: string[]; // passed as string array, converted in processor if needed or kept as is
  threshold: number;
  cacheKey: string;
  runId?: string;
}

@Injectable()
export class AnalysisQueueService {
  private readonly logger = new Logger(AnalysisQueueService.name);

  constructor(
    @InjectQueue('coding-statistics') private readonly codingStatisticsQueue: Queue,
    @InjectQueue('flat-response-filter-options') private readonly flatResponseFilterOptionsQueue: Queue,
    @InjectQueue('response-analysis') private readonly responseAnalysisQueue: Queue,
    @InjectQueue('variable-analysis') private readonly variableAnalysisQueue: Queue,
    private readonly workspaceJobs: WorkspaceJobService
  ) { }

  private normalizeCodingStatisticsVersion(
    version?: 'v1' | 'v2' | 'v3'
  ): 'v1' | 'v2' | 'v3' {
    return version || 'v1';
  }

  async addCodingStatisticsJob(
    workspaceId: number,
    version?: 'v1' | 'v2' | 'v3',
    options?: JobsOptions
  ): Promise<Job<CodingStatisticsJobData>> {
    const requestedVersion = this.normalizeCodingStatisticsVersion(version);
    const existing = await findActiveJob<CodingStatisticsJobData>(
      this.codingStatisticsQueue,
      d => Number(d.workspaceId) === Number(workspaceId)
    );
    if (existing) {
      const existingVersion = this.normalizeCodingStatisticsVersion(
        existing.data?.version
      );
      if (existingVersion === requestedVersion) {
        this.logger.log(
          `Reusing coding statistics job ${existing.id} for workspace ${workspaceId} (version: ${requestedVersion})`
        );
        return existing;
      }
      throw new ConflictException(
        `A coding statistics job is already running for workspace ${workspaceId} ` +
        `(version: ${existingVersion}, job ${existing.id})`
      );
    }
    this.logger.log(
      `Adding coding statistics job for workspace ${workspaceId} (version: ${requestedVersion})`
    );
    return this.codingStatisticsQueue.add(
      'coding-statistics', { workspaceId, version: requestedVersion }, withQueueJobId(options, workspaceId)
    );
  }

  async getActiveCodingStatisticsJob(
    workspaceId: number,
    version?: 'v1' | 'v2' | 'v3'
  ): Promise<Job<CodingStatisticsJobData> | undefined> {
    const requestedVersion = this.normalizeCodingStatisticsVersion(version);
    return findActiveJob<CodingStatisticsJobData>(
      this.codingStatisticsQueue,
      d => Number(d.workspaceId) === Number(workspaceId) &&
        this.normalizeCodingStatisticsVersion(d.version) === requestedVersion
    );
  }

  async getCodingStatisticsJob(
    jobId: string
  ): Promise<Job<CodingStatisticsJobData> | null> {
    return (await this.codingStatisticsQueue.getJob(jobId)) ?? null;
  }

  async addFlatResponseFilterOptionsJob(
    workspaceId: number,
    processingDurationThresholdMs: number,
    options?: JobsOptions
  ): Promise<Job<FlatResponseFilterOptionsJobData> | null> {
    const existing = await findActiveJob<FlatResponseFilterOptionsJobData>(
      this.flatResponseFilterOptionsQueue,
      d => d.workspaceId === workspaceId
    );
    if (existing) {
      this.logger.debug(
        `Skipping flat-response-filter-options job for workspace ${workspaceId} — already queued (job ${existing.id})`
      );
      return null;
    }
    this.logger.log(
      `Adding flat response filter-options cache job for workspace ${workspaceId}`
    );
    return this.flatResponseFilterOptionsQueue.add(
      'flat-response-filter-options', {
        workspaceId,
        processingDurationThresholdMs
      }, withQueueJobId(options, workspaceId)
    );
  }

  async addCodingAnalysisJob(
    data: CodingAnalysisJobData,
    options?: JobsOptions
  ): Promise<Job<CodingAnalysisJobData>> {
    this.logger.log(
      `Adding coding analysis job for workspace ${data.workspaceId}`
    );
    return this.responseAnalysisQueue.add('response-analysis', data, withQueueJobId(options, data.workspaceId));
  }

  async getCodingAnalysisJob(
    jobId: string
  ): Promise<Job<CodingAnalysisJobData> | null> {
    return (await this.responseAnalysisQueue.getJob(jobId)) ?? null;
  }

  async getActiveCodingAnalysisJob(
    workspaceId: number, cacheKey: string, runId: string | null
  ): Promise<Job<CodingAnalysisJobData> | null> {
    const job = await findActiveJob<CodingAnalysisJobData>(this.responseAnalysisQueue, data => (
      Number(data.workspaceId) === workspaceId && data.cacheKey === cacheKey && (data.runId ?? null) === runId
    ));
    return job ?? null;
  }

  async addVariableAnalysisJob(
    data: VariableAnalysisJobData,
    options?: JobsOptions
  ): Promise<Job<VariableAnalysisJobData>> {
    return enqueueVariableAnalysis(this.variableAnalysisQueue, data, options);
  }

  async getVariableAnalysisJob(
    jobId: string
  ): Promise<Job<VariableAnalysisJobData> | null> {
    return (await this.variableAnalysisQueue.getJob(jobId)) ?? null;
  }

  async getVariableAnalysisJobs(
    workspaceId: number
  ): Promise<Job<VariableAnalysisJobData>[]> {
    this.logger.log(
      `Fetching all variable analysis jobs for workspace ${workspaceId}`
    );
    return listVariableAnalysisJobs(this.variableAnalysisQueue, workspaceId);
  }

  async deleteVariableAnalysisJob(jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.workspaceJobs.getWorkspaceJob(workspaceId, 'variable-analysis', jobId);
    if (!job) {
      this.logger.warn(`Variable analysis job with ID ${jobId} not found`);
      return false;
    }
    try {
      await job.remove();
      this.logger.log(`Variable analysis job ${jobId} has been deleted`);
      return true;
    } catch (error) {
      this.logger.error(
        `Error deleting variable analysis job: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return false;
    }
  }

  async deleteVariableAnalysisJobs(workspaceId: number): Promise<void> {
    const jobs = await this.getVariableAnalysisJobs(workspaceId);
    this.logger.log(
      `Deleting all ${jobs.length} variable analysis jobs for workspace ${workspaceId}`
    );

    for (const job of jobs) {
      try {
        await stopVariableAnalysis(job, true);
      } catch (error) {
        this.logger.warn(
          `Failed to remove variable analysis job ${job.id}: ${getErrorMessage(error)}`
        );
      }
    }
  }

  async cancelVariableAnalysisJob(jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.workspaceJobs.getWorkspaceJob<VariableAnalysisJobData>(workspaceId, 'variable-analysis', jobId);
    if (!job) {
      this.logger.warn(`Variable analysis job with ID ${jobId} not found`);
      return false;
    }

    try {
      await stopVariableAnalysis(job, false);
      return true;
    } catch (error) {
      this.logger.error(
        `Error cancelling variable analysis job: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return false;
    }
  }
}
