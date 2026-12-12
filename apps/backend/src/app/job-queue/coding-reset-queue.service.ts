import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, JobsOptions, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { WorkspaceJobService } from './workspace-job.service';
import { startWorkspaceResultJob } from './workspace-result-job-start';
import { withQueueJobId, jobMatchesWorkspace } from './job-queue.util';
import { addCodingResetPreviewJob, ResetCodingPreviewJobData, ResetCodingVersionJobData } from './coding-reset-preview-queue.util';

@Injectable()
export class CodingResetQueueService {
  constructor(
    @InjectQueue('reset-coding-version') private readonly resetCodingVersionQueue: Queue,
    @InjectQueue('coding-reset-preview') private readonly resetPreviewQueue: Queue,
    private readonly database: DataSource,
    private readonly workspaceJobs: WorkspaceJobService
  ) { }

  async addResetCodingPreviewJob(data: ResetCodingPreviewJobData): Promise<Job<ResetCodingPreviewJobData>> {
    return addCodingResetPreviewJob(this.database, this.resetPreviewQueue, data);
  }

  async addResetCodingVersionJob(
    data: ResetCodingVersionJobData,
    options?: JobsOptions
  ): Promise<Job<ResetCodingVersionJobData>> {
    return startWorkspaceResultJob(this.database, data.workspaceId, 'reset-coding-version', this.workspaceJobs, () => (
      this.resetCodingVersionQueue.add('reset-coding-version', data, withQueueJobId(options, data.workspaceId))
    ));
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
