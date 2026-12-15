import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { validationTaskJobId } from '../../../job-queue/validation-task-queue-state';
import {
  ValidationTask,
  ValidationType
} from '../../entities/validation-task.entity';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import {
  JobQueueService
} from '../../../job-queue/job-queue.service';
import { WorkspaceTestResultsService } from '../test-results';
import {
  TestResultsDeleteRequestDto,
  TestResultsResponseCleanupRequestDto
} from '../../../../../../../api-dto/test-results/test-results-deletion.dto';

type ReportProgress = (progress: number, message?: string) => Promise<void>;

@Injectable()
export class ValidationTaskService {
  private readonly logger = new Logger(ValidationTaskService.name);

  constructor(
    @InjectRepository(ValidationTask)
    private taskRepository: Repository<ValidationTask>,
    private validationService: WorkspaceFilesService,
    private testResultsService: WorkspaceTestResultsService,
    @Inject(JobQueueService)
    private readonly jobQueueService: JobQueueService
  ) { }

  async createValidationTask(
    workspaceId: number,
    validationType: ValidationType,
    page?: number,
    limit?: number,
    additionalData?: Record<string, unknown>
  ): Promise<ValidationTask> {
    let cacheKey: string | undefined;

    if (validationType === 'testFiles') {
      cacheKey =
        await this.validationService.getTestFilesValidationCacheKey(
          workspaceId
        );

      const runningTask = await this.findRunningTestFilesValidationTask(
        workspaceId,
        cacheKey
      );
      if (runningTask) {
        this.logger.log(
          `Reusing running test files validation task ${runningTask.id} for workspace ${workspaceId}`
        );
        return runningTask;
      }

      const cachedTask = await this.findCachedTestFilesValidationTask(
        workspaceId,
        cacheKey
      );
      if (cachedTask) {
        this.logger.log(
          `Returning cached test files validation task ${cachedTask.id} for workspace ${workspaceId}`
        );
        cachedTask.progress = 100;
        cachedTask.progress_message =
          'Testdateien unverändert - letztes Validierungsergebnis wird verwendet.';
        return cachedTask;
      }
    }

    await this.jobQueueService.assertNoDependencyConflicts('validation-task', workspaceId);

    let progressMessage: string | undefined;
    if (validationType === 'testFiles') {
      progressMessage = 'Testdateien werden auf Änderungen geprüft...';
    } else if (ValidationTaskService.isDeletionTask(validationType)) {
      progressMessage = 'Löschung wird vorbereitet...';
    }

    const task = this.taskRepository.create({
      workspace_id: workspaceId,
      validation_type: validationType,
      page: page,
      limit: limit,
      status: 'pending',
      progress: 0,
      progress_message: progressMessage,
      cache_key: cacheKey,
      result: additionalData ? JSON.stringify(additionalData) : undefined
    });

    const savedTask = await this.taskRepository.save(task);
    this.logger.log(`Created validation task with ID ${savedTask.id}`);

    try {
      await this.jobQueueService.addValidationTaskJob({ taskId: savedTask.id }, undefined, workspaceId);
    } catch (error) {
      // Redis may have accepted the job before the admission transaction failed to commit.
      const job = await this.jobQueueService.getValidationTaskJob(validationTaskJobId(savedTask.id))
        .catch(lookupError => {
          this.logger.warn(`Could not verify submission of task ${savedTask.id}: ${getErrorMessage(lookupError)}`);
          return null;
        });
      if (job?.data.taskId === savedTask.id) return savedTask;

      // A worker can already have claimed the task while we checked the queue.
      const failure = await this.taskRepository.update(
        { id: savedTask.id, status: 'pending' },
        { status: 'failed', error: `Failed to queue validation task: ${getErrorMessage(error)}` }
      );
      if (!failure.affected) return this.getValidationTask(savedTask.id);
      throw error;
    }

    return savedTask;
  }

  private async findRunningTestFilesValidationTask(
    workspaceId: number,
    cacheKey: string
  ): Promise<ValidationTask | null> {
    const tasks = await this.taskRepository.find({
      where: {
        workspace_id: workspaceId,
        validation_type: 'testFiles',
        cache_key: cacheKey,
        status: In(['pending', 'processing'])
      },
      order: { created_at: 'DESC' }
    });

    return tasks[0] || null;
  }

  private async findCachedTestFilesValidationTask(
    workspaceId: number,
    cacheKey: string,
    excludeTaskId?: number
  ): Promise<ValidationTask | null> {
    const tasks = await this.taskRepository.find({
      where: {
        workspace_id: workspaceId,
        validation_type: 'testFiles',
        cache_key: cacheKey,
        status: 'completed'
      },
      order: { created_at: 'DESC' }
    });

    return tasks.find(task => task.id !== excludeTaskId && !!task.result) || null;
  }

  async getValidationTask(taskId: number, workspaceId?: number): Promise<ValidationTask> {
    const whereClause: { id: number; workspace_id?: number } = { id: taskId };

    if (workspaceId !== undefined) {
      whereClause.workspace_id = workspaceId;
    }

    const task = await this.taskRepository.findOne({ where: whereClause });
    if (!task) {
      if (workspaceId !== undefined) {
        throw new Error(`Task with ID ${taskId} not found in workspace ${workspaceId}`);
      } else {
        throw new Error(`Task with ID ${taskId} not found`);
      }
    }
    if (workspaceId !== undefined) await this.reconcileQueueStatus([task]);
    return task;
  }

  async markInterruptedTaskFailed(taskId: number, reason: string): Promise<boolean> {
    const update = await this.taskRepository.update(
      { id: taskId, status: In(['pending', 'processing']) },
      { status: 'failed', error: reason, progress_message: 'Der Hintergrundauftrag wurde unterbrochen.' }
    );
    return Boolean(update.affected);
  }

  async getWorkspaceIdsForTaskIds(taskIds: number[]): Promise<Map<number, number>> {
    if (taskIds.length === 0) return new Map();
    const tasks = await this.taskRepository.find({
      where: { id: In(taskIds) },
      select: { id: true, workspace_id: true }
    });
    return new Map(tasks.map(t => [t.id, t.workspace_id]));
  }

  async getValidationTasks(workspaceId: number): Promise<ValidationTask[]> {
    const tasks = await this.taskRepository.find({
      where: { workspace_id: workspaceId },
      order: { created_at: 'DESC' }
    });
    await this.reconcileQueueStatus(tasks);
    return tasks;
  }

  private async reconcileQueueStatus(tasks: ValidationTask[]): Promise<void> {
    const pending = tasks.filter(task => (
      task.status === 'processing' || (task.status === 'pending' &&
      task.updated_at instanceof Date && Date.now() - task.updated_at.getTime() > 60_000)
    ));
    if (!pending.length) return;
    const recovery = await this.jobQueueService.getValidationTaskRecovery(pending.map(task => task.id))
      .catch(error => {
        this.logger.warn(`Could not load validation queue state: ${getErrorMessage(error)}`);
        return null;
      });
    for (const task of pending) {
      const state = recovery?.get(task.id);
      if (state?.status === 'failed' && await this.markInterruptedTaskFailed(task.id, state.reason)) {
        task.status = 'failed';
        task.error = state.reason;
        task.progress_message = 'Der Hintergrundauftrag wurde unterbrochen.';
      } else if (state?.status === 'pending' && task.status === 'processing') {
        task.status = 'pending';
        task.progress = 0;
        task.progress_message = 'Die Verarbeitung wurde unterbrochen. Der Auftrag wartet auf den Wiederanlauf.';
      }
    }
  }

  private static parseResponseIds(value: unknown): number[] {
    if (Array.isArray(value)) {
      return value
        .map(id => Number(id))
        .filter(id => Number.isInteger(id) && id > 0);
    }

    if (typeof value === 'string') {
      return value
        .split(',')
        .map(id => Number(id.trim()))
        .filter(id => Number.isInteger(id) && id > 0);
    }

    return [];
  }

  async getValidationResults(taskId: number, workspaceId?: number): Promise<unknown> {
    const task = await this.getValidationTask(taskId, workspaceId);

    if (task.status !== 'completed') {
      throw new Error(`Task with ID ${taskId} is not completed (status: ${task.status})`);
    }

    if (!task.result) {
      throw new Error(`Task with ID ${taskId} has no results`);
    }

    let result: unknown;
    try {
      result = JSON.parse(task.result);
    } catch (error) {
      this.logger.error(`Error parsing results for task ${taskId}: ${getErrorMessage(error)}`, getErrorStack(error));
      throw new Error(`Error parsing results for task ${taskId}`);
    }

    if (task.validation_type !== 'testFiles') {
      return result;
    }

    const refreshedResult =
      await this.validationService.refreshTestFilesValidationResult(
        task.workspace_id,
        result
      );
    const serializedRefreshedResult = JSON.stringify(refreshedResult);
    if (serializedRefreshedResult !== task.result) {
      task.result = serializedRefreshedResult;
      await this.taskRepository.save(task);
    }

    return refreshedResult;
  }

  async processValidationTask(taskId: number): Promise<void> {
    // BullMQ may redeliver a stalled job in 'processing'. Never reopen a terminal task.
    const claim = await this.taskRepository.update(
      { id: taskId, status: In(['pending', 'processing']) },
      { status: 'processing', progress: 10, progress_message: 'Validierung wird vorbereitet...' }
    );
    const task = await this.getValidationTask(taskId);
    if (task.status === 'completed') return;
    if (!claim.affected || task.status !== 'processing') {
      throw new Error(`Cannot process validation task ${taskId} in state ${task.status}`);
    }
    try {
      const onProgress = async (progress: number, message?: string) => {
        // Update progress in database if it changed significantly (at least 5%)
        // or if it's nearing completion.
        if (
          !task.progress ||
          progress - task.progress >= 5 ||
          (progress > 90 && progress !== task.progress) ||
          (message && message !== task.progress_message)
        ) {
          task.progress = progress;
          if (message) {
            task.progress_message = message;
          }
          await this.taskRepository.save(task);
        }
      };

      const taskData = this.parseTaskData(task);
      if (task.validation_type === 'testFiles' && await this.reuseTestFilesResult(task)) return;
      const result = ValidationTaskService.isDeletionTask(task.validation_type) ?
        await this.processDeletion(task, taskData, onProgress) :
        await this.validate(task, onProgress);

      task.result = JSON.stringify(result);
      task.status = 'completed';
      task.progress = 100;
      task.progress_message = ValidationTaskService.isDeletionTask(task.validation_type) ?
        'Löschung abgeschlossen.' :
        'Validierung abgeschlossen.';
      await this.taskRepository.save(task);

      this.logger.log(`Completed validation task with ID ${taskId}`);
    } catch (error) {
      try {
        await this.taskRepository.update({ id: taskId, status: 'processing' }, {
          error: getErrorMessage(error),
          status: 'failed',
          progress: 100,
          progress_message: ValidationTaskService.isDeletionTask(task.validation_type) ?
            'Löschung fehlgeschlagen.' :
            'Validierung fehlgeschlagen.'
        });
      } catch (innerError) {
        this.logger.error(`Failed to update task ${taskId} with error: ${getErrorMessage(innerError)}`, getErrorStack(innerError));
      }
      this.logger.error(`Failed to process task ${taskId}: ${getErrorMessage(error)}`, getErrorStack(error));
    }
  }

  private parseTaskData(task: ValidationTask): Record<string, unknown> | null {
    if (!task.result) return null;
    try {
      return JSON.parse(task.result);
    } catch (error) {
      this.logger.error(`Error parsing task data for task ${task.id}: ${getErrorMessage(error)}`, getErrorStack(error));
      return null;
    }
  }

  private async reuseTestFilesResult(task: ValidationTask): Promise<boolean> {
    const cacheKey =
      task.cache_key ||
      await this.validationService.getTestFilesValidationCacheKey(
        task.workspace_id
      );
    task.cache_key = cacheKey;

    const cachedTask = await this.findCachedTestFilesValidationTask(
      task.workspace_id,
      cacheKey,
      task.id
    );
    if (!cachedTask?.result) return false;
    task.result = cachedTask.result;
    task.status = 'completed';
    task.progress = 100;
    task.progress_message =
      'Letztes Validierungsergebnis wurde wiederverwendet.';
    await this.taskRepository.save(task);
    this.logger.log(
      `Completed validation task ${task.id} from cached task ${cachedTask.id}`
    );
    return true;
  }

  private validate(task: ValidationTask, onProgress: ReportProgress): Promise<unknown> {
    const { workspace_id: workspaceId } = task;
    const page = task.page || 1;
    const limit = task.limit || 10;
    switch (task.validation_type) {
      case 'variables':
        return this.validationService.validateVariables(workspaceId, page, limit, onProgress);
      case 'variableTypes':
        return this.validationService.validateVariableTypes(workspaceId, page, limit, onProgress);
      case 'responseStatus':
        return this.validationService.validateResponseStatus(workspaceId, page, limit, onProgress);
      case 'duplicateResponses':
        return this.validationService.validateDuplicateResponses(workspaceId, page, limit, onProgress);
      case 'groupResponses':
        return this.validationService.validateGroupResponses(workspaceId, page, limit, onProgress);
      case 'testTakers':
        return this.validationService.validateTestTakers(workspaceId, onProgress);
      case 'testFiles':
        return this.validationService.validateTestFiles(workspaceId, onProgress);
      default:
        throw new Error(`Unknown validation type: ${task.validation_type}`);
    }
  }

  private async processDeletion(
    task: ValidationTask, data: Record<string, unknown> | null, onProgress: ReportProgress
  ): Promise<unknown> {
    const { workspace_id: workspaceId } = task;
    const actorUserId = ValidationTaskService.actorUserId(data?.userId);
    const userId = String(actorUserId ?? '');
    const actor = { actorUserId, jobId: task.id };
    switch (task.validation_type) {
      case 'deleteResponses': {
        const ids = ValidationTaskService.parseResponseIds(data?.responseIds);
        if (!ids.length) throw new Error('No response IDs provided for deletion');
        return { deletedCount: await this.validationService.deleteInvalidResponses(workspaceId, ids, actor) };
      }
      case 'deleteAllResponses': {
        if (typeof data?.validationType !== 'string') throw new Error('No validation type provided for deletion');
        const type = data.validationType as Parameters<WorkspaceFilesService['deleteAllInvalidResponses']>[1];
        return { deletedCount: await this.validationService.deleteAllInvalidResponses(workspaceId, type, actor) };
      }
      case 'deleteTestResults':
        if (typeof data?.scope !== 'string') throw new Error('No test result deletion scope provided');
        return this.testResultsService.deleteTestResultsByRequest(
          workspaceId, data as unknown as TestResultsDeleteRequestDto, userId, onProgress
        );
      case 'deleteTestResultResponses':
        if (!Array.isArray(data?.unitNames) || data.answeredBefore === undefined) {
          throw new Error('No response cleanup unit names or cutoff timestamp provided');
        }
        return this.testResultsService.deleteTestResultResponsesByRequest(
          workspaceId, data as unknown as TestResultsResponseCleanupRequestDto, userId, onProgress
        );
      case 'deleteTestLogs':
        if (typeof data?.scope !== 'string') throw new Error('No test log deletion scope provided');
        return this.testResultsService.deleteTestLogsByRequest(
          workspaceId, data as unknown as TestResultsDeleteRequestDto, userId, onProgress
        );
      default:
        throw new Error(`Unknown validation type: ${task.validation_type}`);
    }
  }

  private static actorUserId(value: unknown): string | number | undefined {
    return typeof value === 'string' || typeof value === 'number' ? value : undefined;
  }

  private static isDeletionTask(validationType: ValidationType): boolean {
    return validationType === 'deleteResponses' ||
      validationType === 'deleteAllResponses' ||
      validationType === 'deleteTestResults' ||
      validationType === 'deleteTestResultResponses' ||
      validationType === 'deleteTestLogs';
  }
}
