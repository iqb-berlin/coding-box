import {
  BadRequestException, ConflictException, NotFoundException, Inject, Injectable, Logger
} from '@nestjs/common';
import { Job } from 'bullmq';
import { mapJobStateToStatus, extractJobResult } from './bull-job-result.util';
import { requireAutoCoderRun } from '../../../job-queue/auto-coder-run.util';
import { requireJobId } from '../../../job-queue/job-queue.util';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { JobQueueService, TestPersonCodingJobData } from '../../../job-queue/job-queue.service';
import { CodingStatistics } from '../shared';

import { CodingFreshnessService } from '../coding/coding-freshness.service';

import { CodingReadinessService } from '../coding/coding-readiness.service';

@Injectable()
export class BullJobManagementService {
  private readonly logger = new Logger(BullJobManagementService.name);

  constructor(
    private jobQueueService: JobQueueService,
    @Inject(CodingFreshnessService)
    private codingFreshnessService: CodingFreshnessService,
    @Inject(CodingReadinessService)
    private codingReadinessService: CodingReadinessService
  ) {}

  async pauseJob(jobId: string, workspaceId: number): Promise<{ success: boolean; message: string }> {
    const bullJob = await this.jobQueueService.getWorkspaceJob<TestPersonCodingJobData>(workspaceId, 'test-person-coding', jobId);
    if (!bullJob) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }

    const state = await bullJob.getState();
    if (state !== 'active' && state !== 'waiting' && state !== 'prioritized' && state !== 'delayed') {
      throw new ConflictException(`Job with ID ${jobId} cannot be paused because it is ${state}`);
    }

    const updatedData = {
      ...bullJob.data,
      isPaused: true
    };

    await bullJob.updateData(updatedData);
    this.logger.log(`Job ${jobId} has been paused successfully`);

    return { success: true, message: `Job ${jobId} has been paused successfully` };
  }

  async resumeJob(jobId: string, workspaceId: number): Promise<{ success: boolean; message: string }> {
    const bullJob = await this.jobQueueService.getWorkspaceJob<TestPersonCodingJobData>(workspaceId, 'test-person-coding', jobId);
    if (!bullJob) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }

    if (!bullJob.data.isPaused) {
      throw new ConflictException(`Job with ID ${jobId} is not paused and cannot be resumed`);
    }

    const { isPaused, ...restData } = bullJob.data;
    await bullJob.updateData(restData);

    this.logger.log(`Job ${jobId} has been resumed successfully`);
    return { success: true, message: `Job ${jobId} has been resumed successfully` };
  }

  async restartJob(jobId: string, workspaceId: number): Promise<{ success: boolean; message: string; jobId?: string }> {
    const bullJob = await this.jobQueueService.getWorkspaceJob<TestPersonCodingJobData>(workspaceId, 'test-person-coding', jobId);
    if (!bullJob) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }

    const state = await bullJob.getState();
    if (state !== 'failed') {
      throw new ConflictException(`Job with ID ${jobId} is not failed and cannot be restarted`);
    }

    const sourceRevision = bullJob.data.freshnessSourceRevision;
    if (sourceRevision !== undefined && (!Number.isSafeInteger(sourceRevision) || sourceRevision < 0)) {
      throw new ConflictException('Der Job kann nicht neu gestartet werden: Die geplante Datenrevision ist ungültig.');
    }

    const autoCoderRun = bullJob.data.autoCoderRun;
    try {
      requireAutoCoderRun(autoCoderRun);
      await this.jobQueueService.assertNoDependencyConflicts('test-person-coding', bullJob.data.workspaceId);
      await this.codingFreshnessService.assertAutoCodingRunCanStart(workspaceId, autoCoderRun);
      await this.codingReadinessService.assertAutoCodingCanProcess(workspaceId, {
        personIds: bullJob.data.personIds,
        unitIds: bullJob.data.unitIds,
        autoCoderRun
      });
    } catch (error) {
      if (error instanceof BadRequestException) throw new ConflictException(error.message);
      throw error;
    }

    if (sourceRevision !== undefined && !await this.codingFreshnessService.isRevisionCurrent(workspaceId, sourceRevision)) {
      throw new ConflictException('Der Job kann nicht neu gestartet werden, weil sich die Testdaten oder Kodierschemata seit seiner Planung geändert haben. Bitte starten Sie einen neuen Autocoder-Lauf.');
    }

    const newJob = await this.jobQueueService.addTestPersonCodingJob({
      ...bullJob.data,
      isPaused: false,
      autoCoderRun
    });

    await this.jobQueueService.deleteTestPersonCodingJob(jobId, workspaceId);

    this.logger.log(`Job ${jobId} has been restarted as job ${newJob.id}`);
    return {
      success: true,
      message: `Job ${jobId} has been restarted as job ${newJob.id}`,
      jobId: requireJobId(newJob)
    };
  }

  mapJobStateToStatus(state: string): 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled' | 'paused' {
    return mapJobStateToStatus(state);
  }

  extractJobResult<T>(bullJob: Job<T>, state: string): { result?: CodingStatistics; error?: string } {
    return extractJobResult(bullJob, state);
  }

  async getBullJobs(workspaceId: number): Promise<{
    jobId: string;
    status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled' | 'paused';
    progress: number;
    result?: CodingStatistics;
    error?: string;
    workspaceId?: number;
    createdAt?: Date;
    groupNames?: string;
    durationMs?: number;
    completedAt?: Date;
    autoCoderRun?: number;
    source?: 'manual-selection' | 'coding-freshness';
    freshnessVersion?: 'v1' | 'v3';
    freshnessStates?: ('PENDING' | 'STALE')[];
    unitCount?: number;
  }[]> {
    const jobs: {
      jobId: string;
      status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled' | 'paused';
      progress: number;
      result?: CodingStatistics;
      error?: string;
      workspaceId?: number;
      createdAt?: Date;
      groupNames?: string;
      durationMs?: number;
      completedAt?: Date;
      autoCoderRun?: number;
      source?: 'manual-selection' | 'coding-freshness';
      freshnessVersion?: 'v1' | 'v3';
      freshnessStates?: ('PENDING' | 'STALE')[];
      unitCount?: number;
    }[] = [];

    try {
      const bullJobs = await this.jobQueueService.getTestPersonCodingJobs(workspaceId);
      for (const bullJob of bullJobs) {
        const state = await bullJob.getState();
        const progress = bullJob.progress || 0;
        // Map Bull job state to our job status
        const status = this.mapJobStateToStatus(state);
        const { result, error } = this.extractJobResult(bullJob, state);

        jobs.push({
          jobId: requireJobId(bullJob),
          status,
          progress: typeof progress === 'number' ? progress : 0,
          result,
          error,
          workspaceId: bullJob.data.workspaceId,
          createdAt: new Date(bullJob.timestamp),
          groupNames: bullJob.data.groupNames,
          completedAt: state === 'completed' ? new Date(bullJob.finishedOn || Date.now()) : undefined,
          durationMs: state === 'completed' && bullJob.finishedOn && bullJob.timestamp ?
            bullJob.finishedOn - bullJob.timestamp :
            undefined,
          autoCoderRun: bullJob.data.autoCoderRun,
          source: bullJob.data.source,
          freshnessVersion: bullJob.data.freshnessVersion,
          freshnessStates: bullJob.data.freshnessStates,
          unitCount: bullJob.data.unitIds?.length
        });
      }
    } catch (bullError) {
      this.logger.error(`Error getting jobs from Redis queue: ${getErrorMessage(bullError)}`, getErrorStack(bullError));
    }

    return jobs.sort((a, b) => {
      if (!a.createdAt) return 1;
      if (!b.createdAt) return -1;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
  }
}
