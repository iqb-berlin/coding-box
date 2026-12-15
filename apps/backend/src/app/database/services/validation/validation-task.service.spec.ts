import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ValidationTask } from '../../entities/validation-task.entity';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import { WorkspaceTestResultsService } from '../test-results';
import { JobQueueService } from '../../../job-queue/job-queue.service';
import { ValidationTaskService } from './validation-task.service';

describe('ValidationTaskService', () => {
  let service: ValidationTaskService;
  let taskRepository: Partial<Record<keyof Repository<ValidationTask>, jest.Mock>>;
  let workspaceFilesService: {
    getTestFilesValidationCacheKey: jest.Mock;
    refreshTestFilesValidationResult: jest.Mock;
    deleteInvalidResponses: jest.Mock;
    deleteAllInvalidResponses: jest.Mock;
  };
  let jobQueueService: {
    assertNoDependencyConflicts: jest.Mock;
    addValidationTaskJob: jest.Mock;
    getValidationTaskJob: jest.Mock;
    getValidationTaskRecovery: jest.Mock;
  };
  let workspaceTestResultsService: {
    deleteTestResultsByRequest: jest.Mock;
    deleteTestLogsByRequest: jest.Mock;
  };

  beforeEach(async () => {
    taskRepository = {
      create: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      save: jest.fn()
    };
    workspaceFilesService = {
      getTestFilesValidationCacheKey: jest.fn(),
      refreshTestFilesValidationResult: jest.fn(),
      deleteInvalidResponses: jest.fn(),
      deleteAllInvalidResponses: jest.fn()
    };
    jobQueueService = {
      assertNoDependencyConflicts: jest.fn(),
      addValidationTaskJob: jest.fn(),
      getValidationTaskJob: jest.fn().mockResolvedValue(null),
      getValidationTaskRecovery: jest.fn().mockResolvedValue(new Map())
    };
    workspaceTestResultsService = {
      deleteTestResultsByRequest: jest.fn(),
      deleteTestLogsByRequest: jest.fn()
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ValidationTaskService,
        {
          provide: getRepositoryToken(ValidationTask),
          useValue: taskRepository
        },
        {
          provide: WorkspaceFilesService,
          useValue: workspaceFilesService
        },
        {
          provide: WorkspaceTestResultsService,
          useValue: workspaceTestResultsService
        },
        {
          provide: JobQueueService,
          useValue: jobQueueService
        }
      ]
    }).compile();

    service = module.get<ValidationTaskService>(ValidationTaskService);
  });

  it('checks dependencies before persisting a new validation task', async () => {
    jobQueueService.assertNoDependencyConflicts.mockRejectedValue(new Error('busy'));
    await expect(service.createValidationTask(7, 'testTakers')).rejects.toThrow('busy');
    expect(jobQueueService.assertNoDependencyConflicts).toHaveBeenCalledWith('validation-task', 7);
    expect(taskRepository.save).not.toHaveBeenCalled();
    expect(jobQueueService.addValidationTaskJob).not.toHaveBeenCalled();
  });

  function prepareFailedSubmission() {
    const task = {
      id: 8, workspace_id: 7, validation_type: 'deleteTestResults', status: 'pending'
    };
    taskRepository.create?.mockReturnValue(task);
    taskRepository.save?.mockResolvedValue(task);
    jobQueueService.addValidationTaskJob.mockRejectedValue(new Error('enqueue failed'));
    return task;
  }

  it('rejects a mismatched receipt and prevents the worker from executing a rejected deletion', async () => {
    const task = prepareFailedSubmission();
    jobQueueService.getValidationTaskJob.mockResolvedValue({ data: { taskId: 9 } });
    taskRepository.update?.mockResolvedValueOnce({ affected: 1 }).mockResolvedValueOnce({ affected: 0 });
    await expect(service.createValidationTask(7, 'deleteTestResults')).rejects.toThrow('enqueue failed');
    expect(jobQueueService.getValidationTaskJob).toHaveBeenCalledWith('validation-task-8');
    expect(taskRepository.update).toHaveBeenCalledWith(
      { id: 8, status: 'pending' }, expect.objectContaining({ status: 'failed' })
    );
    taskRepository.findOne?.mockResolvedValue({ ...task, status: 'failed', result: '{"scope":"persons"}' });
    await expect(service.processValidationTask(8)).rejects.toThrow('in state failed');
    expect(workspaceTestResultsService.deleteTestResultsByRequest).not.toHaveBeenCalled();
    expect(taskRepository.save).toHaveBeenCalledTimes(1);
  });

  it('preserves a worker claim when the acknowledgement and receipt lookup both fail', async () => {
    const task = prepareFailedSubmission();
    jobQueueService.getValidationTaskJob.mockRejectedValue(new Error('Redis unavailable'));
    taskRepository.update?.mockResolvedValue({ affected: 0 });
    taskRepository.findOne?.mockResolvedValue({ ...task, status: 'processing', progress: 50 });
    await expect(service.createValidationTask(7, 'deleteTestResults')).resolves.toMatchObject({
      id: 8, status: 'processing', progress: 50
    });
    expect(taskRepository.save).toHaveBeenCalledTimes(1);
  });

  it('only marks a processing task failed when deletion throws', async () => {
    taskRepository.update?.mockResolvedValue({ affected: 1 });
    taskRepository.findOne?.mockResolvedValue({
      id: 8, workspace_id: 7, validation_type: 'deleteTestResults', status: 'processing', result: '{"scope":"persons","userId":1}'
    });
    workspaceTestResultsService.deleteTestResultsByRequest.mockRejectedValue(new Error('deletion interrupted'));
    await service.processValidationTask(8);
    expect(taskRepository.update).toHaveBeenLastCalledWith(
      { id: 8, status: 'processing' },
      expect.objectContaining({ status: 'failed', error: 'deletion interrupted', progress: 100 })
    );
    expect(taskRepository.save).not.toHaveBeenCalled();
  });

  it('returns a waiting state for an interrupted validation without persisting stale progress', async () => {
    const task = {
      id: 1, workspace_id: 7, validation_type: 'testTakers', status: 'processing', progress: 60
    };
    taskRepository.findOne?.mockImplementation(() => Promise.resolve({ ...task }));
    jobQueueService.getValidationTaskRecovery.mockResolvedValue(new Map([[1, { status: 'pending' }]]));

    expect(await service.getValidationTask(1, 7)).toMatchObject({
      status: 'pending', progress: 0, progress_message: expect.stringContaining('Wiederanlauf')
    });
    expect(taskRepository.update).not.toHaveBeenCalled();

    jobQueueService.getValidationTaskRecovery.mockResolvedValue(new Map());
    expect(await service.getValidationTask(1, 7)).toMatchObject({ status: 'processing', progress: 60 });
  });

  it('should refresh GeoGebra package status when returning cached test file results', async () => {
    const cachedResult = {
      testTakersFound: true,
      validationResults: [],
      geogebra: {
        hasTasks: true,
        units: ['UNIT1'],
        packageStatus: {
          exists: true,
          valid: true,
          name: 'Geogebra'
        }
      }
    };
    const refreshedResult = {
      ...cachedResult,
      geogebra: {
        ...cachedResult.geogebra,
        packageStatus: {
          exists: false,
          valid: false,
          errors: ['GeoGebra Math Apps Bundle ist nicht installiert.']
        }
      }
    };
    const task = {
      id: 1,
      workspace_id: 7,
      validation_type: 'testFiles',
      status: 'completed',
      result: JSON.stringify(cachedResult)
    } as ValidationTask;

    taskRepository.findOne?.mockResolvedValue(task);
    taskRepository.save?.mockImplementation(
      savedTask => Promise.resolve(savedTask)
    );
    workspaceFilesService.refreshTestFilesValidationResult.mockResolvedValue(
      refreshedResult
    );

    const result = await service.getValidationResults(1, 7);

    expect(
      workspaceFilesService.refreshTestFilesValidationResult
    ).toHaveBeenCalledWith(7, cachedResult);
    expect(result).toEqual(refreshedResult);
    expect(taskRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        result: JSON.stringify(refreshedResult)
      })
    );
  });

  it('should mark unchanged test file validations as reused when returning a cached task', async () => {
    const cachedTask = {
      id: 2,
      workspace_id: 7,
      validation_type: 'testFiles',
      status: 'completed',
      progress: 100,
      result: '{}'
    } as ValidationTask;

    workspaceFilesService.getTestFilesValidationCacheKey.mockResolvedValue(
      'cache-key'
    );
    taskRepository.find
      ?.mockResolvedValueOnce([])
      .mockResolvedValueOnce([cachedTask]);

    const task = await service.createValidationTask(7, 'testFiles');

    expect(task).toBe(cachedTask);
    expect(task.progress).toBe(100);
    expect(task.progress_message).toBe(
      'Testdateien unverändert - letztes Validierungsergebnis wird verwendet.'
    );
    expect(jobQueueService.addValidationTaskJob).not.toHaveBeenCalled();
  });

  it('should process test log deletion tasks', async () => {
    const task = {
      id: 3,
      workspace_id: 7,
      validation_type: 'deleteTestLogs',
      status: 'processing',
      result: JSON.stringify({
        scope: 'filteredPersons',
        userId: 'user-1'
      })
    } as ValidationTask;

    taskRepository.findOne?.mockResolvedValue(task);
    taskRepository.save?.mockImplementation(
      savedTask => Promise.resolve(savedTask)
    );
    workspaceTestResultsService.deleteTestLogsByRequest.mockResolvedValue({
      targetType: 'logs',
      scope: 'filteredPersons',
      label: 'alle sichtbaren Testpersonen',
      persons: 1,
      booklets: 1,
      units: 1,
      responses: 1,
      bookletLogs: 2,
      unitLogs: 3,
      sessions: 1,
      groups: [],
      bookletNames: [],
      unitNames: [],
      warnings: [],
      deletedTargetCount: 6
    });

    taskRepository.update?.mockResolvedValue({ affected: 1 });
    await service.processValidationTask(3);

    expect(
      workspaceTestResultsService.deleteTestLogsByRequest
    ).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ scope: 'filteredPersons' }),
      'user-1',
      expect.any(Function)
    );
    expect(task.progress_message).toBe('Löschung abgeschlossen.');
    expect(task.status).toBe('completed');
  });

  it('should process delete response tasks with comma-separated response IDs', async () => {
    const task = {
      id: 4,
      workspace_id: 7,
      validation_type: 'deleteResponses',
      status: 'processing',
      result: JSON.stringify({
        responseIds: '1, 2, invalid, 3', userId: 7
      })
    } as ValidationTask;

    taskRepository.findOne?.mockResolvedValue(task);
    taskRepository.save?.mockImplementation(
      savedTask => Promise.resolve(savedTask)
    );
    workspaceFilesService.deleteInvalidResponses.mockResolvedValue(3);

    taskRepository.update?.mockResolvedValue({ affected: 1 });
    await service.processValidationTask(4);

    expect(workspaceFilesService.deleteInvalidResponses).toHaveBeenCalledWith(
      7,
      [1, 2, 3],
      { actorUserId: 7, jobId: 4 }
    );
    expect(task.result).toBe(JSON.stringify({ deletedCount: 3 }));
    expect(task.progress_message).toBe('Löschung abgeschlossen.');
    expect(task.status).toBe('completed');
  });
});
