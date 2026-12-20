import { getQueueToken } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Job, JobType, Queue } from 'bullmq';
import { EntityManager, In, Repository } from 'typeorm';
import { ProcessDto } from '../../../../../api-dto/workspaces/process-dto';
import { ValidationTask } from '../database/entities/validation-task.entity';
import { JOB_QUEUE_NAMES } from './job-queue.config';
import { ExportJobCancellation } from './export-job-cancellation';
import { toJobProcess } from './job-queue-overview';
import { jobWorkspaceId, requireJobId } from './job-queue.util';

const WORKSPACE_JOB_QUEUES = Symbol('WORKSPACE_JOB_QUEUES');

export const workspaceJobQueuesProvider = {
  provide: WORKSPACE_JOB_QUEUES,
  inject: JOB_QUEUE_NAMES.map(name => getQueueToken(name)),
  useFactory: (...queues: Queue[]): ReadonlyMap<string, Queue> => new Map(
    JOB_QUEUE_NAMES.map((name, index) => [name, queues[index]])
  )
};

/** Retain only cleanup pointers, never uploaded buffers or analysis result payloads. */
export interface WorkspaceDeletionJob {
  workspaceId: number;
  id: string;
  queueName: string;
  data: {
    tempFilePath?: string;
    file?: { path: string };
    workspaceArtifactPaths?: string[];
  };
  returnvalue?: { filePath: string };
}

@Injectable()
export class WorkspaceJobService {
  constructor(
    @Inject(WORKSPACE_JOB_QUEUES) private readonly queues: ReadonlyMap<string, Queue>,
    @InjectRepository(ValidationTask) private readonly validationTasks: Repository<ValidationTask>,
    private readonly exportCancellation: ExportJobCancellation
  ) { }

  async getWorkspaceJob<T = Record<string, unknown>, R = Job['returnvalue']>(
    workspaceId: number,
    queueName: string,
    jobId: string
  ): Promise<Job<T, R> | null> {
    if (!Number.isSafeInteger(workspaceId) || workspaceId < 1) return null;
    const job = await this.queues.get(queueName)?.getJob(jobId);
    if (!job) return null;

    const tasks = await this.loadValidationTasks(queueName, [job]);
    return this.workspaceIdFor(queueName, job, tasks) === workspaceId ? job as Job<T, R> : null;
  }

  private async removeOrCancelDatabaseExport(job: Job, workspaceId: number): Promise<boolean> {
    try {
      await job.remove();
    } catch {
      // A worker may have locked the export since the state check.
      const active = await this.getWorkspaceJob(workspaceId, 'database-export', requireJobId(job));
      if (!active || await active.getState() !== 'active') return false;
      await active.updateData({ ...active.data, isCancelled: true });
    }
    return true;
  }

  async cancelJob(queueName: string, jobId: string, workspaceId: number): Promise<boolean> {
    const job = await this.getWorkspaceJob(workspaceId, queueName, jobId);
    if (!job) return false;

    try {
      const state = await job.getState();
      if (queueName === 'data-export' && state !== 'completed' && state !== 'failed') {
        const result = await this.exportCancellation.cancel(job);
        return result === 'requested' || result === 'removed';
      }
      const removableStates = ['waiting', 'prioritized', 'delayed', 'paused', 'completed', 'failed', 'cancelled'];
      if (removableStates.includes(state)) {
        if (queueName === 'database-export') return await this.removeOrCancelDatabaseExport(job, workspaceId);
        await job.remove();
        return true;
      }

      if (state !== 'active') return false;
      if (queueName === 'database-export') {
        await job.updateData({ ...job.data, isCancelled: true });
        return true;
      }
      if (queueName !== 'test-person-coding') return false;
      await job.updateData({ ...job.data, isPaused: true });
      return true;
    } catch {
      return false;
    }
  }

  async findActiveWorkspaceJob(queueName: string, workspaceId: number, manager?: EntityManager): Promise<Job | undefined> {
    const queue = this.queues.get(queueName);
    if (!queue) return undefined;

    const jobs = (await queue.getJobs(['active', 'waiting', 'prioritized', 'delayed'])).filter(Boolean);
    const tasks = await this.loadValidationTasks(queueName, jobs, manager);
    const requestedWorkspaceId = Number(workspaceId);
    return jobs.find(job => this.workspaceIdFor(queueName, job, tasks) === requestedWorkspaceId);
  }

  async listProcesses(workspaceId: number): Promise<ProcessDto[]> {
    const requestedWorkspaceId = Number(workspaceId);
    const results = await Promise.all([...this.queues].map(async ([name, queue]) => {
      const jobs = (await queue.getJobs(['active', 'waiting', 'prioritized', 'delayed', 'completed', 'failed'])).filter(Boolean);
      const tasks = await this.loadValidationTasks(name, jobs);
      const ownedJobs = jobs.filter(job => this.workspaceIdFor(name, job, tasks) === requestedWorkspaceId);
      const isPaused = ownedJobs.length > 0 && await queue.isPaused();
      return Promise.all(ownedJobs.map(async job => {
        const state = await job.getState();
        const bullState = isPaused && (state === 'waiting' || state === 'prioritized') ? 'paused' : state;
        return toJobProcess(name, job, bullState, tasks?.get(Number(job.data?.taskId)));
      }));
    }));
    return results.flat().sort((a, b) => b.timestamp - a.timestamp);
  }

  /** Resolve ownership before workspace deletion removes the validation-task rows. */
  async getJobsForWorkspaceDeletion(workspaceIds: number[]): Promise<WorkspaceDeletionJob[]> {
    const requestedIds = new Set(workspaceIds);
    const snapshots: WorkspaceDeletionJob[][] = [];
    for (const [name, queue] of this.queues) {
      snapshots.push(await this.snapshotQueueForDeletion(name, queue, requestedIds));
    }
    return snapshots.flat();
  }

  /** Descriptors come from the persisted cleanup manifest after the ownership records are gone. */
  async getJobForWorkspaceDeletionCleanup(queueName: string, jobId: string): Promise<Job | undefined> {
    return this.queues.get(queueName)?.getJob(jobId);
  }

  private async snapshotQueueForDeletion(
    name: string, queue: Queue, requestedIds: ReadonlySet<number>
  ): Promise<WorkspaceDeletionJob[]> {
    const result: WorkspaceDeletionJob[] = [];
    const seen = new Set<string>();
    const states: JobType[] = ['active', 'waiting', 'prioritized', 'delayed', 'waiting-children', 'completed', 'failed'];
    // Upload jobs can contain entire files; keep at most one such payload in a page.
    const pageSize = name === 'test-results-upload' ? 1 : 25;
    for (const state of states) {
      for (let start = 0; ; start += pageSize) {
        const page = await queue.getJobs([state], start, start + pageSize - 1);
        if (page.length === 0) break;
        const jobs = page.filter(job => job && !seen.has(requireJobId(job)));
        const tasks = await this.loadValidationTasks(name, jobs);
        for (const job of jobs) {
          const owner = this.workspaceIdFor(name, job, tasks);
          if (owner === undefined || !requestedIds.has(owner)) continue;

          seen.add(requireJobId(job));
          result.push(this.snapshotForDeletion(name, job, owner));
        }
      }
    }
    return result;
  }

  private async loadValidationTasks(
    queueName: string, jobs: Job[], manager?: EntityManager
  ): Promise<ReadonlyMap<number, ValidationTask> | undefined> {
    if (queueName !== 'validation-task') return undefined;
    const ids = [...new Set(jobs.map(job => Number(job.data?.taskId)).filter(id => Number.isSafeInteger(id) && id > 0))];
    if (ids.length === 0) return undefined;

    const repository = manager?.getRepository(ValidationTask) ?? this.validationTasks;
    const tasks = await repository.find({
      where: { id: In(ids) },
      select: {
        id: true,
        workspace_id: true,
        validation_type: true,
        status: true,
        progress: true,
        progress_message: true,
        error: true
      }
    });
    return new Map(tasks.map(task => [Number(task.id), task]));
  }

  private workspaceIdFor(
    queueName: string, job: Job, tasks?: ReadonlyMap<number, ValidationTask>
  ): number | undefined {
    if (queueName === 'validation-task') {
      // Validation jobs can have only a taskId. The task row is authoritative.
      const workspaceId = Number(tasks?.get(Number(job.data?.taskId))?.workspace_id);
      return Number.isSafeInteger(workspaceId) && workspaceId > 0 ? workspaceId : undefined;
    }
    // A missing scope is also a system-wide database export.
    if (queueName === 'database-export' && job.data?.scope !== 'workspace') return undefined;
    return jobWorkspaceId(job);
  }

  private snapshotForDeletion(queueName: string, job: Job, workspaceId: number): WorkspaceDeletionJob {
    return {
      workspaceId,
      id: requireJobId(job),
      queueName,
      data: {
        tempFilePath: typeof job.data.tempFilePath === 'string' ? job.data.tempFilePath : undefined,
        file: typeof job.data.file?.path === 'string' ? { path: job.data.file.path } : undefined,
        workspaceArtifactPaths: Array.isArray(job.data.workspaceArtifactPaths) ?
          job.data.workspaceArtifactPaths.filter((file: unknown): file is string => typeof file === 'string') : undefined
      },
      returnvalue: typeof job.returnvalue?.filePath === 'string' ? { filePath: job.returnvalue.filePath } : undefined
    };
  }
}
