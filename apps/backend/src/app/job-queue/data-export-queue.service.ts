import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, JobsOptions, Queue } from 'bullmq';
import { getErrorMessage, getErrorStack } from '../utils/error.util';
import { type ExportJobData, listWorkspaceExportJobs, removeExpiredCsvExportJobs } from './data-export-queue-jobs';
import { type ExportCancellationOutcome, ExportJobCancellation } from './export-job-cancellation';
import { findActiveJob, isTestDataCsvExport, withQueueJobId } from './job-queue.util';
import { assertWorkspaceJobCanStart } from './workspace-job-dependencies';
import { WorkspaceJobService } from './workspace-job.service';

export type ExportCancellationResult = ExportCancellationOutcome | 'forbidden';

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
    return this.dataExportQueue.add('data-export', data, withQueueJobId(options));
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

  commitExportPublication(job: Job<ExportJobData>): Promise<void> {
    return this.exportCancellation.commitPublication(job);
  }

  async cancelExportJob(
    jobId: string,
    workspaceId: number,
    scope: 'coding' | 'test-data' = 'coding'
  ): Promise<ExportCancellationResult> {
    const job = await this.getExportJob(jobId);
    if (!job || (scope === 'test-data' && !isTestDataCsvExport(job.data.exportType))) return 'missing';
    if (!Number.isSafeInteger(workspaceId) || workspaceId < 1 || job.data.workspaceId !== workspaceId) return 'forbidden';

    const state = await job.getState();
    if (state === 'completed') return 'completed';
    if (state === 'failed') return job.data.isCancelled ? 'cancelled' : 'failed';
    try {
      return await this.exportCancellation.cancel(job);
    } catch (error) {
      this.logger.error(`Error cancelling export job: ${getErrorMessage(error)}`, getErrorStack(error));
      return 'rejected';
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
