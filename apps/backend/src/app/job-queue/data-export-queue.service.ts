import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, JobsOptions, Queue } from 'bullmq';
import { getErrorMessage, getErrorStack } from '../utils/error.util';
import { type ExportJobData, listWorkspaceExportJobs, removeExpiredCsvExportJobs } from './data-export-queue-jobs';
import { ExportJobCancellation } from './export-job-cancellation';
import { findActiveJob, withQueueJobId } from './job-queue.util';
import { assertWorkspaceJobCanStart } from './workspace-job-dependencies';
import { WorkspaceJobService } from './workspace-job.service';

@Injectable()
export class DataExportQueueService {
  private readonly logger = new Logger(DataExportQueueService.name);

  constructor(
    @InjectQueue('data-export') private readonly dataExportQueue: Queue,
    private readonly workspaceJobs: WorkspaceJobService,
    private readonly exportCancellation: ExportJobCancellation
  ) {}

  async addExportJob(
    data: ExportJobData,
    options?: JobsOptions
  ): Promise<Job<ExportJobData>> {
    await assertWorkspaceJobCanStart('data-export', data.workspaceId, this.workspaceJobs);
    const existing = await findActiveJob<ExportJobData>(
      this.dataExportQueue,
      d => d.workspaceId === data.workspaceId && d.exportType === data.exportType
    );
    if (existing) {
      throw new ConflictException(
        `An export job of type '${data.exportType}' is already running for workspace ${data.workspaceId} (job ${existing.id})`
      );
    }
    this.logger.log(
      `Adding export job for workspace ${data.workspaceId}, type: ${data.exportType}`
    );
    return this.dataExportQueue.add('data-export', data, withQueueJobId(options, data.workspaceId));
  }

  async getExportJob(jobId: string): Promise<Job<ExportJobData> | null> {
    return (await this.dataExportQueue.getJob(jobId)) ?? null;
  }

  async getExportJobs(workspaceId: number): Promise<Job<ExportJobData>[]> {
    return listWorkspaceExportJobs(this.dataExportQueue, workspaceId);
  }

  async removeExpiredCsvExportJobs(expiresBefore: number): Promise<void> {
    await removeExpiredCsvExportJobs(this.dataExportQueue, expiresBefore, message => this.logger.warn(message));
  }

  createExportJobCancellationSignal(jobId: string): AbortSignal {
    return this.exportCancellation.createSignal(jobId);
  }

  clearExportJobCancellationSignal(jobId: string): void {
    this.exportCancellation.clearSignal(jobId);
  }

  async cancelExportJob(jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.workspaceJobs.getWorkspaceJob(workspaceId, 'data-export', jobId);
    if (!job) {
      this.logger.warn(`Export job with ID ${jobId} not found`);
      return false;
    }

    try {
      const state = await job.getState();

      // For waiting/delayed jobs, we can remove them directly
      if (state === 'waiting' || state === 'prioritized' || state === 'delayed') {
        await job.remove();
        this.logger.log(
          `Export job ${jobId} has been cancelled and removed from queue`
        );
        return true;
      }

      // For active jobs, we can't remove them - the processor will check the isCancelled flag
      // and handle cancellation. The worker suppresses retries for cancelled jobs.
      if (state === 'active') {
        await this.exportCancellation.mark(job, jobId);
        this.logger.log(
          `Export job ${jobId} is active, marked for cancellation (will stop at next checkpoint)`
        );
        return true;
      }

      // For completed/failed jobs, just log and return true
      if (state === 'completed' || state === 'failed') {
        this.logger.log(
          `Export job ${jobId} is already ${state}, no action needed`
        );
        return true;
      }

      // Fallback: try to remove
      await job.remove();
      this.logger.log(`Export job ${jobId} has been cancelled`);
      return true;
    } catch (error) {
      this.logger.error(
        `Error cancelling export job: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return false;
    }
  }

  async markExportJobCancelled(jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.workspaceJobs.getWorkspaceJob(workspaceId, 'data-export', jobId);
    if (!job) {
      this.logger.warn(
        `Export job with ID ${jobId} not found for cancellation marking`
      );
      return false;
    }

    try {
      await this.exportCancellation.mark(job, jobId);
      this.logger.log(`Export job ${jobId} has been marked as cancelled`);
      return true;
    } catch (error) {
      this.logger.error(
        `Error marking export job as cancelled: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return false;
    }
  }

  async isExportJobCancelled(jobId: string): Promise<boolean> {
    try {
      const job = await this.dataExportQueue.getJob(jobId);
      if (!job) {
        return false;
      }
      return job.data?.isCancelled === true;
    } catch (error) {
      this.logger.error(
        `Error checking export job cancellation: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return false;
    }
  }

  async deleteExportJob(jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.workspaceJobs.getWorkspaceJob(workspaceId, 'data-export', jobId);
    if (!job) {
      this.logger.warn(`Export job with ID ${jobId} not found`);
      return false;
    }

    try {
      await job.remove();
      this.logger.log(`Export job ${jobId} has been deleted`);
      return true;
    } catch (error) {
      this.logger.error(
        `Error deleting export job: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return false;
    }
  }
}
