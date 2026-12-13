import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, JobsOptions, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { findActiveJob, withQueueJobId, jobMatchesWorkspace } from './job-queue.util';
import { addCodingResetPreviewJob, ResetCodingPreviewJobData, ResetCodingVersionJobData } from './coding-reset-preview-queue.util';

@Injectable()
export class CodingResetQueueService {
  private readonly logger = new Logger(CodingResetQueueService.name);

  constructor(
    @InjectQueue('reset-coding-version') private readonly resetCodingVersionQueue: Queue,
    @InjectQueue('coding-reset-preview') private readonly resetPreviewQueue: Queue,
    private readonly database: DataSource
  ) { }

  async addResetCodingPreviewJob(data: ResetCodingPreviewJobData): Promise<Job<ResetCodingPreviewJobData>> {
    return addCodingResetPreviewJob(this.database, this.resetPreviewQueue, data);
  }

  async addResetCodingVersionJob(
    data: ResetCodingVersionJobData,
    options?: JobsOptions
  ): Promise<Job<ResetCodingVersionJobData>> {
    const existing = await findActiveJob<ResetCodingVersionJobData>(
      this.resetCodingVersionQueue,
      d => d.workspaceId === data.workspaceId
    );
    if (existing) {
      throw new ConflictException(
        `A reset coding version job is already running for workspace ${data.workspaceId} (job ${existing.id})`
      );
    }
    this.logger.log(
      `Adding reset coding version job for workspace ${data.workspaceId}, version ${data.version}`
    );
    return this.resetCodingVersionQueue.add('reset-coding-version', data, withQueueJobId(options));
  }

  async getResetCodingVersionJob(
    jobId: string
  ): Promise<Job<ResetCodingVersionJobData> | null> {
    return (await this.resetCodingVersionQueue.getJob(jobId)) ?? null;
  }

  async getActiveResetCodingVersionJob(
    workspaceId: number
  ): Promise<Job<ResetCodingVersionJobData> | null> {
    const jobs = await this.resetCodingVersionQueue.getJobs([
      'active',
      'waiting',
      'prioritized',
      'delayed'
    ]);
    return (
      jobs.find(job => jobMatchesWorkspace(job, workspaceId)) || null
    );
  }
}
