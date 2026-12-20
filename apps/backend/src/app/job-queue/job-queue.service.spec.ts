import { getQueueToken } from '@nestjs/bullmq';
import { ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueueKeys } from 'bullmq';
import { DataSource } from 'typeorm';
import { CodingExportJobsService } from '../admin/workspace/coding-export-jobs.service';
import { jobQueueClientProviders } from './job-queue-client.module';
import { JOB_QUEUE_NAMES } from './job-queue.config';
import { JobQueueService } from './job-queue.service';
import { ValidationTask } from '../database/entities/validation-task.entity';
import { WorkspaceCodingExportController } from '../admin/workspace/workspace-coding-export.controller';
import { WorkspaceJobService } from './workspace-job.service';

const createJob = (
  data: Record<string, unknown> | null = { workspaceId: 1, taskId: 7 },
  state = 'waiting'
) => ({
  id: 'job-1',
  data,
  failedReason: undefined,
  timestamp: 100,
  processedOn: 110,
  finishedOn: 120,
  getState: jest.fn().mockResolvedValue(state),
  progress: 40,
  updateProgress: jest.fn().mockReturnValue(40),
  remove: jest.fn().mockResolvedValue(undefined),
  updateData: jest.fn().mockResolvedValue(undefined)
});

const queueKeys = new QueueKeys('test');
const createQueue = (name: string, job = createJob()) => ({
  keys: queueKeys.getKeys(name),
  toKey: (type: string) => queueKeys.toKey(name, type),
  remove: jest.fn().mockResolvedValue(0),
  setGlobalConcurrency: jest.fn().mockResolvedValue(1),
  add: jest.fn().mockImplementation(async (_name, data) => ({ ...job, data })),
  getJob: jest.fn().mockResolvedValue(job),
  getJobs: jest.fn().mockResolvedValue([job]),
  getJobCounts: jest.fn().mockResolvedValue({
    waiting: 1, active: 0, completed: 0, failed: 0, delayed: 0
  }),
  isPaused: jest.fn().mockResolvedValue(false),
  waitUntilReady: jest.fn().mockResolvedValue(undefined),
  getBackend: jest.fn().mockReturnValue({ client: Promise.resolve({ runCommand: jest.fn().mockResolvedValue('PONG') }) })
});

describe('JobQueueService and workspace queue access', () => {
  let moduleRef: TestingModule;
  let validationTaskRepository: { find: jest.Mock };
  let service: JobQueueService;
  let workspaceJobs: WorkspaceJobService;

  function queue(name: typeof JOB_QUEUE_NAMES[number]): ReturnType<typeof createQueue> {
    return moduleRef.get(getQueueToken(name));
  }

  function exportController(): WorkspaceCodingExportController {
    return new WorkspaceCodingExportController(
      {} as never, {} as never, {} as never, new CodingExportJobsService(service, {} as never), {} as never, {} as never
    );
  }

  function mockExportCommand(result: number | string = 1) {
    const runCommand = jest.fn().mockResolvedValue(result);
    queue('data-export').getBackend.mockReturnValue({ client: Promise.resolve({ runCommand }) });
    return runCommand;
  }

  function clearListedJobs(): void {
    JOB_QUEUE_NAMES.forEach(name => queue(name).getJobs.mockResolvedValue([]));
  }

  beforeEach(async () => {
    validationTaskRepository = {
      find: jest.fn().mockResolvedValue([{ id: 7, workspace_id: 1 }])
    };
    const database = {
      transaction: jest.fn().mockImplementation(operation => operation({ query: async () => [{ locked: true }] }))
    };
    moduleRef = await Test.createTestingModule({
      providers: [
        ...jobQueueClientProviders,
        ...JOB_QUEUE_NAMES.map(name => ({ provide: getQueueToken(name), useValue: createQueue(name) })),
        { provide: getRepositoryToken(ValidationTask), useValue: validationTaskRepository },
        { provide: DataSource, useValue: database }
      ]
    }).compile();
    service = moduleRef.get(JobQueueService);
    workspaceJobs = moduleRef.get(WorkspaceJobService);
  });

  afterEach(() => moduleRef.close());

  it('bounds preview concurrency globally and reuses an in-flight request for the same scope', async () => {
    const data = { workspaceId: 1, scope: { version: 'v1' as const, unitFilters: ['DHB003'], variableFilters: [] } };
    queue('coding-reset-preview').getJobs.mockResolvedValue([]);
    await service.addResetCodingPreviewJob(data);
    expect(queue('coding-reset-preview').setGlobalConcurrency).toHaveBeenCalledWith(1);
    expect(queue('coding-reset-preview').add).toHaveBeenCalledWith('coding-reset-preview', data, expect.objectContaining({ attempts: 1 }));
    queue('coding-reset-preview').add.mockClear();
    queue('coding-reset-preview').getJobs.mockResolvedValue([createJob(data)]);
    await expect(service.addResetCodingPreviewJob(data)).resolves.toHaveProperty('id', 'job-1');
    expect(queue('coding-reset-preview').add).not.toHaveBeenCalled();
    const active = createJob(data, 'active');
    queue('coding-reset-preview').getJobs.mockResolvedValue([active]);
    await service.addResetCodingPreviewJob({ ...data, scope: { ...data.scope, unitFilters: ['other'] } });
    expect(active.updateData).toHaveBeenCalledWith({ ...data, superseded: true });
  });

  it('replaces only an older check from the same user, workspace and dialog', async () => {
    const data = {
      workspaceId: 7,
      requestedByUserId: 'admin',
      dialog: { id: 'tab', sequence: 2 },
      scope: { version: 'v1' as const, unitFilters: [], variableFilters: [] }
    };
    const previous = createJob({
      ...data, dialog: { id: 'tab', sequence: 1 }, scope: { ...data.scope, unitFilters: ['MGV090'] }
    });
    const others = [
      { workspaceId: 8 }, { requestedByUserId: 'another-admin' }, { dialog: { id: 'other-tab', sequence: 1 } }
    ].map((change, i) => ({ ...createJob({ ...previous.data, ...change }), id: `other-${i}` }));
    queue('coding-reset-preview').getJobs.mockResolvedValue([...others, previous]);
    queue('coding-reset-preview').remove.mockResolvedValue(1);
    await service.addResetCodingPreviewJob(data);
    expect(queue('coding-reset-preview').remove.mock.calls).toEqual([[previous.id]]);
    expect(previous.updateData).not.toHaveBeenCalled();

    queue('coding-reset-preview').getJobs.mockResolvedValue([createJob(data)]);
    await expect(service.addResetCodingPreviewJob({ ...data, dialog: { id: 'tab', sequence: 1 } }))
      .rejects.toBeInstanceOf(ConflictException);
    expect(queue('coding-reset-preview').add).toHaveBeenCalledTimes(1);
  });

  it('snapshots jobs from every state and resolves legacy validation-task ownership before deletion', async () => {
    clearListedJobs();
    const owned = createJob({ workspaceId: 1 });
    const foreign = createJob({ workspaceId: 2 });
    const validation = createJob({ taskId: 7 });
    const global = createJob({ scope: 'system' });
    queue('data-export').getJobs.mockImplementation(async (states, start) => (states[0] === 'completed' && start === 0 ? [owned, foreign] : []));
    queue('validation-task').getJobs.mockImplementation(async (states, start) => (states[0] === 'completed' && start === 0 ? [validation] : []));
    queue('database-export').getJobs.mockImplementation(async (states, start) => (states[0] === 'completed' && start === 0 ? [global] : []));
    await expect(workspaceJobs.getJobsForWorkspaceDeletion([1])).resolves.toEqual([expect.objectContaining({ id: 'job-1', queueName: 'data-export' }), expect.objectContaining({ id: 'job-1', queueName: 'validation-task' })]);
    expect(queue('data-export').getJobs.mock.calls.map(([states]) => states[0])).toEqual(expect.arrayContaining(['active', 'waiting-children', 'completed', 'failed']));
    expect(owned.remove).not.toHaveBeenCalled();
  });

  it('pages large histories, batches validation ownership and retains only cleanup pointers', async () => {
    clearListedJobs();
    const history = Array.from({ length: 60 }, (_, i) => ({
      ...createJob({ taskId: i + 1 }), id: `validation-${i + 1}`
    }));
    queue('validation-task').getJobs.mockImplementation(async (states, start: number, end: number) => (states[0] === 'completed' ? history.slice(start, end + 1) : []));
    validationTaskRepository.find.mockResolvedValue([1, 26, 51].map(id => ({ id, workspace_id: 1 })));
    const upload = createJob({ workspaceId: 1, file: { path: '/tmp/chunked-uploads/a.csv', buffer: Buffer.alloc(1024) } });
    queue('test-results-upload').getJobs.mockImplementation(async (states, start: number) => (states[0] === 'waiting' && start === 0 ? [upload] : []));
    const result = await workspaceJobs.getJobsForWorkspaceDeletion([1]);
    expect(result).toHaveLength(4);
    expect(validationTaskRepository.find).toHaveBeenCalledTimes(3);
    expect(queue('validation-task').getJobs).toHaveBeenCalledWith(['completed'], 25, 49);
    expect(queue('validation-task').getJobs).toHaveBeenCalledWith(['completed'], 50, 74);
    expect(queue('test-results-upload').getJobs).toHaveBeenCalledWith(['waiting'], 0, 0);
    expect(result[0].data.file).toEqual({ path: '/tmp/chunked-uploads/a.csv' });
    expect(JSON.stringify(result)).not.toContain('buffer');
  });

  it('adds and retrieves queue jobs', async () => {
    queue('test-person-coding').getJobs.mockResolvedValue([]);
    queue('reset-coding-version').getJobs.mockResolvedValue([]);
    queue('test-results-upload').getJobs.mockResolvedValue([]);

    await expect(service.addTestPersonCodingJob({
      workspaceId: 1,
      personIds: ['p1'],
      autoCoderRun: 1
    })).resolves.toMatchObject({ data: { workspaceId: 1, autoCoderRun: 1 } });
    await expect(service.getTestPersonCodingJob('job-1')).resolves.toHaveProperty('id', 'job-1');
    await expect(service.addUploadJob({
      workspaceId: 1,
      file: { originalname: 'results.xml' } as never,
      resultType: 'responses',
      overwriteExisting: false
    })).resolves.toHaveProperty('data.resultType', 'responses');
    await expect(service.getUploadJob('job-1')).resolves.toHaveProperty('id', 'job-1');
    await expect(service.addResetCodingVersionJob({ workspaceId: 1, version: 'v1' })).resolves.toHaveProperty('data.version', 'v1');
    await expect(service.getResetCodingVersionJob('job-1')).resolves.toHaveProperty('id', 'job-1');
    await expect(service.addCodingAnalysisJob({
      workspaceId: 1, matchingFlags: [], threshold: 0, cacheKey: 'k'
    })).resolves.toHaveProperty('data.cacheKey', 'k');
    await expect(service.getCodingAnalysisJob('job-1')).resolves.toHaveProperty('id', 'job-1');
    queue('variable-analysis').getJobs.mockResolvedValue([]);
    queue('variable-analysis').add.mockImplementation(async (_name, data, opts) => ({ ...createJob(data), id: opts.jobId }));
    await expect(service.addVariableAnalysisJob({ workspaceId: 1, unitId: 2 })).resolves.toHaveProperty('data.unitId', 2);
    await expect(service.getVariableAnalysisJob('job-1')).resolves.toHaveProperty('id', 'job-1');
    queue('external-coding-import').getJobs.mockResolvedValue([]);
    await expect(service.addExternalCodingImportJob({
      workspaceId: 1, requestedByUserId: 3, tempFilePath: '/tmp/a', fileName: 'a.csv'
    })).resolves.toHaveProperty('data.fileName', 'a.csv');
    await expect(service.getExternalCodingImportJob('job-1')).resolves.toHaveProperty('id', 'job-1');
  });

  it('looks up the requested queue and rejects jobs owned by another workspace', async () => {
    const foreignJob = createJob({ workspaceId: 2 });
    const readForeignProgress = jest.fn(() => 40);
    Object.defineProperty(foreignJob, 'progress', { get: readForeignProgress });
    const ownedJob = createJob({ workspaceId: 1 });
    queue('test-person-coding').getJob.mockResolvedValue(foreignJob);
    queue('coding-statistics').getJob.mockResolvedValue(ownedJob);

    await expect(service.getWorkspaceJob(1, 'test-person-coding', '17')).resolves.toBeNull();
    await expect(service.getWorkspaceJob(1, 'coding-statistics', '17')).resolves.toBe(ownedJob);
    expect(foreignJob.getState).not.toHaveBeenCalled();
    expect(readForeignProgress).not.toHaveBeenCalled();
    await expect(service.getWorkspaceJob(0, 'coding-statistics', '17')).resolves.toBeNull();
    await expect(service.getWorkspaceJob(1, 'unknown', '17')).resolves.toBeNull();
  });

  it.each([
    'deleteTestPersonCodingJob',
    'deleteExportJob',
    'cancelVariableAnalysisJob',
    'deleteVariableAnalysisJob'
  ] as const)('rejects foreign jobs before %s can read or mutate them', async operation => {
    const foreignJob = createJob({ workspaceId: 2 }, 'active');
    const readForeignProgress = jest.fn(() => 40);
    Object.defineProperty(foreignJob, 'progress', { get: readForeignProgress });
    JOB_QUEUE_NAMES.forEach(name => queue(name).getJob.mockResolvedValue(foreignJob));

    await expect(service[operation]('17', 1)).resolves.toBe(false);
    expect(foreignJob.getState).not.toHaveBeenCalled();
    expect(foreignJob.remove).not.toHaveBeenCalled();
    expect(foreignJob.updateData).not.toHaveBeenCalled();
  });

  it('rejects unowned jobs and scopes generic queue mutations', async () => {
    const unownedJob = createJob({});
    queue('test-person-coding').getJob.mockResolvedValue(unownedJob);

    await expect(service.getWorkspaceJob(1, 'test-person-coding', '17')).resolves.toBeNull();
    await expect(service.cancelJob('test-person-coding', '17', 1)).resolves.toBe(false);
    await expect(service.deleteJob('test-person-coding', '17', 1)).resolves.toBe(false);
    expect(unownedJob.remove).not.toHaveBeenCalled();
  });

  it('prevents duplicate active jobs where required', async () => {
    await expect(service.addTestPersonCodingJob({
      workspaceId: 1,
      personIds: ['p1'],
      autoCoderRun: 1
    })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.addCodingStatisticsJob(1, 'v2')).rejects.toBeInstanceOf(ConflictException);
    await expect(service.addFlatResponseFilterOptionsJob(1, 250)).resolves.toBeNull();
    await expect(service.addCodebookGenerationJob({
      workspaceId: 1,
      missingsProfile: 1,
      contentOptions: {
        exportFormat: 'docx',
        missingsProfile: 'default',
        hasOnlyManualCoding: false,
        hasGeneralInstructions: false,
        hasDerivedVars: false,
        hasOnlyVarsWithCodes: false,
        hasClosedVars: false,
        codeLabelToUpper: false,
        showScore: false,
        hideItemVarRelation: false
      },
      unitIds: [1]
    })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.addResetCodingVersionJob({ workspaceId: 1, version: 'v1' })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.addValidationTaskJob({ taskId: 7 })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.addExternalCodingImportJob({
      workspaceId: 1, requestedByUserId: 3, tempFilePath: '/tmp/a', fileName: 'a.csv'
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it.each([undefined, 0, 3])(
    'rejects test person coding jobs with autoCoderRun %s',
    async autoCoderRun => {
      await expect(service.addTestPersonCodingJob({
        workspaceId: 1,
        personIds: ['p1'],
        autoCoderRun
      } as never)).rejects.toThrow('autoCoderRun must be 1 or 2');

      expect(queue('test-person-coding').add).not.toHaveBeenCalled();
    }
  );

  it('reuses active coding statistics jobs for the same workspace and version', async () => {
    const activeStatisticsJob = createJob({ workspaceId: 1, version: 'v2' });
    queue('coding-statistics').getJobs.mockResolvedValue([activeStatisticsJob]);

    await expect(service.addCodingStatisticsJob(1, 'v2'))
      .resolves.toBe(activeStatisticsJob);
    await expect(service.getActiveCodingStatisticsJob(1, 'v2'))
      .resolves.toBe(activeStatisticsJob);
    expect(queue('coding-statistics').add).not.toHaveBeenCalled();
  });

  it('allows jobs when no duplicate active job exists', async () => {
    clearListedJobs();

    await expect(service.addTestPersonCodingJob({
      workspaceId: 1,
      personIds: ['p1'],
      autoCoderRun: 1
    })).resolves.toHaveProperty('data.workspaceId', 1);
    await expect(service.addCodingStatisticsJob(1, 'v1')).resolves.toHaveProperty('data.version', 'v1');
    await expect(service.addFlatResponseFilterOptionsJob(1, 100)).resolves.toHaveProperty('data.processingDurationThresholdMs', 100);
    await expect(service.addCodebookGenerationJob({
      workspaceId: 1,
      missingsProfile: 1,
      contentOptions: {
        exportFormat: 'docx',
        missingsProfile: 'default',
        hasOnlyManualCoding: false,
        hasGeneralInstructions: false,
        hasDerivedVars: false,
        hasOnlyVarsWithCodes: false,
        hasClosedVars: false,
        codeLabelToUpper: false,
        showScore: false,
        hideItemVarRelation: false
      },
      unitIds: [1]
    })).resolves.toHaveProperty('data.workspaceId', 1);
    await expect(service.addResetCodingVersionJob({ workspaceId: 1, version: 'v1' })).resolves.toHaveProperty('data.version', 'v1');
    await expect(service.addValidationTaskJob({ taskId: 8 })).resolves.toHaveProperty('data.taskId', 8);
    await expect(service.addExportJob({ workspaceId: 1, userId: 2, exportType: 'coding-list' })).resolves.toHaveProperty('data.exportType', 'coding-list');
  });

  it('cancels and deletes jobs across queues', async () => {
    mockExportCommand();
    await expect(service.cancelJob('test-person-coding', 'job-1', 1)).resolves.toBe(true);
    await expect(service.cancelJob('unknown', 'job-1', 1)).resolves.toBe(false);
    await expect(service.deleteJob('test-person-coding', 'job-1', 1)).resolves.toBe(true);
    await expect(service.deleteTestPersonCodingJob('job-1', 1)).resolves.toBe(true);
    await expect(service.cancelExportJob('job-1', 1)).resolves.toBe('removed');
    await expect(service.isExportJobCancelled('job-1')).resolves.toBe(false);
    await expect(service.deleteExportJob('job-1', 1)).resolves.toBe(true);
    await expect(service.deleteVariableAnalysisJob('job-1', 1)).resolves.toBe(true);
    await expect(service.cancelVariableAnalysisJob('job-1', 1)).resolves.toBe(true);
  });

  it.each([
    ['active', 'Export job cancellation requested (job will stop at next checkpoint)'],
    ['waiting', 'Export job cancelled successfully'],
    ['delayed', 'Export job cancelled successfully'],
    ['prioritized', 'Export job cancelled successfully'],
    ['waiting-children', 'Export job cancelled successfully']
  ] as const)('maps %s export cancellation through the controller and queue', async (state, message) => {
    const job = createJob({ workspaceId: 1, exportType: 'coding-list' }, state);
    const command = mockExportCommand(state === 'active' ? 'requested' : 1);
    queue('data-export').getJob.mockResolvedValue(job);
    const signal = service.createExportJobCancellationSignal('job-1');
    const controller = exportController();
    await expect(controller.cancelExportJob(1, 'job-1')).resolves.toEqual({ success: true, message });
    expect(command).toHaveBeenCalledTimes(1);
    expect(job.updateData).not.toHaveBeenCalled();
    expect(job.remove).not.toHaveBeenCalled();
    expect(signal.aborted).toBe(state === 'active');
  });

  it.each([
    ['waiting', 'requested', 'requested'],
    ['waiting', 'completed', 'completed'],
    ['waiting', 'failed', 'failed'],
    ['active', 1, 'removed']
  ] as const)('uses the atomic cancellation outcome for a previously %s export (%s)', async (state, outcome, expected) => {
    const job = createJob({ workspaceId: 1, exportType: 'test-results' }, state);
    const command = mockExportCommand(outcome);
    queue('data-export').getJob.mockResolvedValue(job);
    const signal = service.createExportJobCancellationSignal('job-1');
    await expect(service.cancelExportJob('job-1', 1, 'test-data')).resolves.toBe(expected);
    expect(signal.aborted).toBe(expected === 'requested');
    expect(command).toHaveBeenCalledTimes(1);
    expect(job.remove).not.toHaveBeenCalled();
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('reports a completed job when removal loses a race and never marks it', async () => {
    const job = createJob({ workspaceId: 1, exportType: 'coding-list' });
    mockExportCommand('completed');
    queue('data-export').getJob.mockResolvedValue(job);
    await expect(exportController().cancelExportJob(1, 'job-1')).resolves.toEqual({
      success: false, message: 'Job already completed'
    });
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('rejects a failed atomic removal without falling back to unconditional removal', async () => {
    const job = createJob({ workspaceId: 1, exportType: 'coding-list' });
    queue('data-export').getJob.mockResolvedValue(job);
    mockExportCommand().mockRejectedValueOnce(new Error('Redis write failed'));
    await expect(service.cancelExportJob('job-1', 1)).resolves.toBe('rejected');
    expect(job.remove).not.toHaveBeenCalled();
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('rejects foreign and non-test-data exports before reading their state', async () => {
    const job = createJob({ workspaceId: 1, exportType: 'coding-list' }, 'active');
    queue('data-export').getJob.mockResolvedValue(job);
    await expect(service.cancelExportJob('job-1', 2)).resolves.toBe('forbidden');
    await expect(service.cancelExportJob('job-1', 1, 'test-data')).resolves.toBe('missing');
    expect(job.getState).not.toHaveBeenCalled();
    expect(job.updateData).not.toHaveBeenCalled();
    expect(job.remove).not.toHaveBeenCalled();
  });

  it('rechecks the active state even for a previous cancellation', async () => {
    const command = mockExportCommand('requested');
    const job = createJob({ workspaceId: 1, exportType: 'coding-list', isCancelled: true }, 'active');
    queue('data-export').getJob.mockResolvedValue(job);
    await expect(service.cancelExportJob('job-1', 1)).resolves.toBe('requested');
    expect(command).toHaveBeenCalledTimes(1);
    expect(job.updateData).not.toHaveBeenCalled();
    expect(job.remove).not.toHaveBeenCalled();
  });

  it('never signals or reports cancellation after a failed write', async () => {
    const job = createJob({ workspaceId: 1, exportType: 'coding-list' }, 'active');
    queue('data-export').getJob.mockResolvedValue(job);
    const signal = service.createExportJobCancellationSignal('job-1');
    const command = mockExportCommand().mockRejectedValueOnce(new Error('Redis write failed'));
    await expect(exportController().cancelExportJob(1, 'job-1')).resolves.toEqual({
      success: false, message: 'Export job cancellation could not be requested'
    });
    expect(command).toHaveBeenCalledTimes(1);
    expect(job.updateData).not.toHaveBeenCalled();
    expect(signal.aborted).toBe(false);
  });

  it('signals only the data export whose cancellation was persisted', async () => {
    const job = createJob({ workspaceId: 1 }, 'active');
    queue('data-export').getJob.mockResolvedValue(job);
    const signal = service.createExportJobCancellationSignal('job-1');
    const otherSignal = service.createExportJobCancellationSignal('job-2');
    mockExportCommand('requested').mockRejectedValueOnce(new Error('Redis write failed'));

    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(false);
    expect(signal.aborted).toBe(false);
    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(true);
    expect(signal.aborted).toBe(true);
    expect(otherSignal.aborted).toBe(false);
  });

  it.each(['completed', 'failed', 'missing', 'rejected'])('does not signal a previously active %s workspace export', async outcome => {
    const job = createJob({ workspaceId: 1, exportType: 'test-results' }, 'active');
    queue('data-export').getJob.mockResolvedValue(job);
    const signal = service.createExportJobCancellationSignal('job-1');
    mockExportCommand(outcome);
    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(false);
    expect(signal.aborted).toBe(false);
    expect(job.remove).not.toHaveBeenCalled();
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it.each(['completed', 'failed'])('retains a %s export on dedicated cancellation and removes it on workspace cancellation', async state => {
    const job = createJob({ workspaceId: 1 }, state);
    queue('data-export').getJob.mockResolvedValue(job);

    await expect(service.cancelExportJob('job-1', 1)).resolves.toBe(state);
    expect(job.remove).not.toHaveBeenCalled();
    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(true);
    expect(job.remove).toHaveBeenCalledTimes(1);
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('only cancels workspace jobs that belong to the requested workspace', async () => {
    const ownJob = createJob({ workspaceId: 1 }, 'waiting');
    const otherWorkspaceJob = createJob({ workspaceId: 2 }, 'waiting');

    queue('test-person-coding').getJob.mockResolvedValueOnce(otherWorkspaceJob);
    await expect(service.cancelWorkspaceJob(1, 'test-person-coding', 'job-1')).resolves.toBe(false);
    expect(otherWorkspaceJob.remove).not.toHaveBeenCalled();

    queue('test-person-coding').getJob.mockResolvedValueOnce(ownJob);
    await expect(service.cancelWorkspaceJob(1, 'test-person-coding', 'job-1')).resolves.toBe(true);
    expect(ownJob.remove).toHaveBeenCalled();
  });

  it('checks validation-task ownership through the validation task table before cancelling', async () => {
    const validationJob = createJob({ taskId: 7 }, 'waiting');
    queue('validation-task').getJob.mockResolvedValue(validationJob);

    validationTaskRepository.find.mockResolvedValueOnce([{ id: 7, workspace_id: 2 }]);
    await expect(service.cancelWorkspaceJob(1, 'validation-task', 'job-1')).resolves.toBe(false);
    expect(validationJob.remove).not.toHaveBeenCalled();

    validationTaskRepository.find.mockResolvedValueOnce([{ id: 7, workspace_id: 1 }]);
    await expect(service.cancelWorkspaceJob(1, 'validation-task', 'job-1')).resolves.toBe(true);
    expect(validationJob.remove).toHaveBeenCalled();
  });

  it('uses the transaction repository when checking dependencies for validation jobs', async () => {
    clearListedJobs();
    const validationJob = createJob({ taskId: '7', workspaceId: 2 });
    queue('validation-task').getJobs.mockResolvedValue([validationJob]);
    const transactionRepository = { find: jest.fn().mockResolvedValue([{ id: 7, workspace_id: 1 }]) };
    const manager = { getRepository: jest.fn().mockReturnValue(transactionRepository) };

    await expect(service.assertNoDependencyConflicts('test-results-upload', 1, manager as never))
      .rejects.toThrow('a validation job is still active');
    await expect(service.assertNoDependencyConflicts('test-results-upload', 2, manager as never))
      .resolves.toBeUndefined();
    expect(manager.getRepository).toHaveBeenCalledWith(ValidationTask);
    expect(validationTaskRepository.find).not.toHaveBeenCalled();
  });

  it.each([{ scope: 'system' }, {}])('excludes system database exports from workspace access for payload %j', async scope => {
    clearListedJobs();
    const job = createJob({ workspaceId: 1, ...scope });
    queue('database-export').getJob.mockResolvedValue(job);
    queue('database-export').getJobs.mockImplementation(async (_states, start) => (start === undefined || start === 0 ? [job] : []));

    await expect(service.getWorkspaceJob(1, 'database-export', 'job-1')).resolves.toBeNull();
    await expect(service.cancelWorkspaceJob(1, 'database-export', 'job-1')).resolves.toBe(false);
    await expect(service.deleteJob('database-export', 'job-1', 1)).resolves.toBe(false);
    await expect(workspaceJobs.listProcesses(1)).resolves.toEqual([]);
    await expect(workspaceJobs.getJobsForWorkspaceDeletion([1])).resolves.toEqual([]);
    expect(job.getState).not.toHaveBeenCalled();
    expect(job.remove).not.toHaveBeenCalled();
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('signals a database export claimed by a worker during removal using its latest data', async () => {
    const queued = createJob({ workspaceId: 1, scope: 'workspace', requestedByUserId: 3 });
    const active = createJob({ ...queued.data, progressMessage: 'started' }, 'active');
    queue('database-export').getJob.mockResolvedValueOnce(queued).mockResolvedValueOnce(active);
    queued.remove.mockRejectedValueOnce(new Error('locked by worker'));

    await expect(service.cancelWorkspaceJob(1, 'database-export', 'job-1')).resolves.toBe(true);
    expect(active.updateData).toHaveBeenCalledWith({ ...active.data, isCancelled: true });
    expect(queued.updateData).not.toHaveBeenCalled();
  });

  it.each([
    ['waiting', 1],
    ['completed', 1],
    ['active', 2]
  ] as const)('does not signal a %s export in workspace %i after removal fails', async (state, workspaceId) => {
    const queued = createJob({ workspaceId: 1, scope: 'workspace' });
    const latest = createJob({ workspaceId, scope: 'workspace' }, state);
    queue('database-export').getJob.mockResolvedValueOnce(queued).mockResolvedValueOnce(latest);
    queued.remove.mockRejectedValueOnce(new Error('removal failed'));

    await expect(service.cancelWorkspaceJob(1, 'database-export', 'job-1')).resolves.toBe(false);
    expect(latest.updateData).not.toHaveBeenCalled();
  });

  it('marks supported active jobs for cancellation without removing locked jobs', async () => {
    const exportJob = createJob({ workspaceId: 1, exportType: 'test-results' }, 'active');
    queue('data-export').getJob.mockResolvedValue(exportJob);

    const command = mockExportCommand('requested');
    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(true);
    expect(command).toHaveBeenCalledWith('eval', expect.arrayContaining([
      JSON.stringify(exportJob.data), JSON.stringify({ ...exportJob.data, isCancelled: true })
    ]));
    expect(exportJob.updateData).not.toHaveBeenCalled();
    expect(exportJob.remove).not.toHaveBeenCalled();

    const databaseExportJob = createJob({
      requestedByUserId: 3,
      scope: 'workspace',
      workspaceId: 1
    }, 'active');
    queue('database-export').getJob.mockResolvedValue(databaseExportJob);
    await expect(service.cancelWorkspaceJob(1, 'database-export', 'job-1')).resolves.toBe(true);
    expect(databaseExportJob.updateData).toHaveBeenCalledWith({
      requestedByUserId: 3,
      scope: 'workspace',
      workspaceId: 1,
      isCancelled: true
    });
    expect(databaseExportJob.remove).not.toHaveBeenCalled();

    const unsupportedActiveJob = createJob({ workspaceId: 1 }, 'active');
    queue('coding-statistics').getJob.mockResolvedValue(unsupportedActiveJob);
    await expect(service.cancelWorkspaceJob(1, 'coding-statistics', 'job-1')).resolves.toBe(false);
    expect(unsupportedActiveJob.remove).not.toHaveBeenCalled();
  });

  it('removes paused workspace jobs', async () => {
    const pausedJob = createJob({ workspaceId: 1 }, 'paused');
    queue('coding-statistics').getJob.mockResolvedValue(pausedJob);

    await expect(service.cancelWorkspaceJob(1, 'coding-statistics', 'job-1')).resolves.toBe(true);
    expect(pausedJob.remove).toHaveBeenCalled();

    const cancelledJob = createJob({ workspaceId: 1 }, 'cancelled');
    queue('coding-statistics').getJob.mockResolvedValue(cancelledJob);

    await expect(service.cancelWorkspaceJob(1, 'coding-statistics', 'job-1')).resolves.toBe(true);
    expect(cancelledJob.remove).toHaveBeenCalled();
  });

  it('handles missing jobs and failing queue operations', async () => {
    JOB_QUEUE_NAMES.forEach(name => queue(name).getJob.mockResolvedValue(null));

    await expect(service.cancelJob('test-person-coding', 'missing', 1)).resolves.toBe(false);
    await expect(service.deleteJob('test-person-coding', 'missing', 1)).resolves.toBe(false);
    await expect(service.deleteTestPersonCodingJob('missing', 1)).resolves.toBe(false);
    await expect(service.cancelExportJob('missing', 1)).resolves.toBe('missing');
    await expect(service.isExportJobCancelled('missing')).resolves.toBe(false);
    await expect(service.deleteExportJob('missing', 1)).resolves.toBe(false);
    await expect(service.deleteVariableAnalysisJob('missing', 1)).resolves.toBe(false);
    await expect(service.cancelVariableAnalysisJob('missing', 1)).resolves.toBe(false);
  });

  it.each(['active', 'completed'])('presents Content-Pool %s jobs with numeric progress and useful sanitized metadata', async state => {
    const job = {
      ...createJob({
        workspaceId: 1, operation: 'upload-files', acpId: 'fixture-acp', fileIds: [4, 8], changelog: 'private'
      }, state),
      progress: {
        progress: state === 'completed' ? 100 : 45, message: 'Dateien werden übertragen', processedFiles: 1, totalFiles: 2
      }
    };
    queue('content-pool').getJobs.mockResolvedValue([job] as never);
    const result = (await workspaceJobs.listProcesses(1)).find(row => row.queueName === 'content-pool');
    expect(result).toMatchObject({
      progress: state === 'completed' ? 100 : 45,
      data: {
        operation: 'upload-files', acpId: 'fixture-acp', fileCount: 2, progressMessage: 'Dateien werden übertragen'
      }
    });
    expect(result?.data).not.toHaveProperty('changelog');
    expect(result?.data).not.toHaveProperty('fileIds');
  });

  it('lists workspace jobs and queue-specific jobs', async () => {
    const processes = await workspaceJobs.listProcesses(1);
    expect(processes.length).toBeGreaterThan(0);
    expect(processes[0]).toMatchObject({ queueName: expect.any(String), status: 'waiting' });

    await expect(service.getTestPersonCodingJobs(1)).resolves.toHaveLength(1);
    await expect(service.getExportJobs(1)).resolves.toHaveLength(1);
    await expect(service.getVariableAnalysisJobs(1)).resolves.toHaveLength(1);
    await expect(service.getActiveResetCodingVersionJob(1)).resolves.toHaveProperty('id', 'job-1');
  });

  it('reports the first blocking queue for uploads and skips unrelated queues', async () => {
    const findActive = jest.spyOn(workspaceJobs, 'findActiveWorkspaceJob');
    await expect(service.assertNoDependencyConflicts('test-results-upload', 1)).rejects.toThrow(
      'a validation job is still active for this workspace (job job-1)'
    );
    expect(findActive.mock.calls.map(([name]) => name)).toEqual(['validation-task']);

    findActive.mockClear();
    await expect(service.assertNoDependencyConflicts('codebook-generation', 1)).resolves.toBeUndefined();
    expect(findActive).not.toHaveBeenCalled();
  });

  it('ignores stale null jobs when listing export jobs', async () => {
    queue('data-export').getJobs.mockResolvedValue([
      null,
      createJob(null),
      createJob({ workspaceId: 2, exportType: 'test-results' }),
      createJob({ workspaceId: 1, exportType: 'test-results' })
    ] as never);

    const exportJobs = await service.getExportJobs(1);

    expect(exportJobs).toHaveLength(1);
    expect(exportJobs[0].data).toMatchObject({
      workspaceId: 1,
      exportType: 'test-results'
    });
  });

  it('finds the queued response analysis that owns the run marker', async () => {
    const scope = { workspaceId: 1, cacheKey: 'analysis-key' };
    const stale = createJob({ ...scope, runId: 'stale' }, 'active');
    const replacement = createJob({ ...scope, runId: 'current' });
    queue('response-analysis').getJobs.mockResolvedValue([stale, replacement]);

    await expect(service.getActiveCodingAnalysisJob(1, scope.cacheKey, null)).resolves.toBeNull();
    await expect(service.getActiveCodingAnalysisJob(1, scope.cacheKey, 'current')).resolves.toBe(replacement);

    const legacy = createJob(scope, 'active');
    queue('response-analysis').getJobs.mockResolvedValue([stale, legacy]);
    await expect(service.getActiveCodingAnalysisJob(1, scope.cacheKey, null)).resolves.toBe(legacy);
  });

  it('removes expired completed CSV jobs across pages and keeps recent and unrelated exports', async () => {
    const retained = createJob({ exportType: 'item-matrix' }, 'completed');
    const recent = { ...createJob({ exportType: 'test-results' }, 'completed'), finishedOn: 200 };
    const expired = Array.from({ length: 101 }, (_, index) => (
      createJob({ exportType: index % 2 ? 'test-logs' : 'test-results' }, 'completed')
    ));
    const history = [retained, ...expired, recent];
    queue('data-export').getJobs.mockImplementation(async (_states, start, end) => (
      history.filter(job => !job.remove.mock.calls.length).slice(start, end + 1)
    ));

    await service.removeExpiredCsvExportJobs(200);

    expect(queue('data-export').getJobs).toHaveBeenNthCalledWith(1, ['completed'], 0, 99, true);
    expect(queue('data-export').getJobs).toHaveBeenNthCalledWith(2, ['completed'], 1, 100, true);
    expired.forEach(job => expect(job.remove).toHaveBeenCalledTimes(1));
    expect(retained.remove).not.toHaveBeenCalled();
    expect(recent.remove).not.toHaveBeenCalled();
  });

  it('shows export percentages, messages and terminal cancellations', async () => {
    clearListedJobs();
    queue('data-export').getJobs.mockResolvedValue([
      { ...createJob({ workspaceId: 1 }, 'active'), progress: { percentage: 41, message: 'Writing CSV' } },
      { ...createJob({ workspaceId: 1 }, 'failed'), failedReason: 'Export job job-1 was cancelled' }
    ]);
    expect(await workspaceJobs.listProcesses(1)).toEqual([
      expect.objectContaining({ status: 'active', progress: 41, data: expect.objectContaining({ progressMessage: 'Writing CSV' }) }),
      expect.objectContaining({ status: 'cancelled' })
    ]);
  });

  it('shows an interrupted preview as cancelled and retains genuine preview errors', async () => {
    clearListedJobs();
    const failedReason = 'canceling statement due to user request';
    queue('coding-reset-preview').getJobs.mockResolvedValue([
      { ...createJob({ workspaceId: 1, superseded: true }, 'failed'), failedReason },
      { ...createJob({ workspaceId: 1 }, 'failed'), failedReason: 'statement timeout' },
      createJob({ workspaceId: 1, superseded: true }, 'active')
    ]);

    expect(await workspaceJobs.listProcesses(1)).toMatchObject([
      { status: 'cancelled', failedReason: undefined },
      { status: 'failed', failedReason: 'statement timeout' },
      { status: 'active', failedReason: undefined }
    ]);
  });

  it('covers all registered process overview queues', async () => {
    queue('database-export').getJobs.mockResolvedValue([createJob({ scope: 'workspace', workspaceId: 1 })]);
    const processes = await workspaceJobs.listProcesses(1);

    expect(processes.map(job => job.queueName).sort()).toEqual([...JOB_QUEUE_NAMES].sort());
  });

  it('uses validation task progress and metadata from the task entity in the process overview', async () => {
    clearListedJobs();
    queue('validation-task').getJobs.mockResolvedValue([
      createJob({ taskId: 7 }, 'active')
    ]);
    validationTaskRepository.find.mockResolvedValueOnce([{
      id: 7,
      workspace_id: 1,
      validation_type: 'testFiles',
      status: 'processing',
      progress: 65,
      progress_message: 'Testdateien werden geprüft...',
      error: 'Schema validation failed'
    }]);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toEqual([
      expect.objectContaining({
        queueName: 'validation-task',
        status: 'active',
        progress: 65,
        failedReason: undefined,
        data: {
          taskId: 7,
          validationType: 'testFiles',
          progressMessage: 'Testdateien werden geprüft...'
        }
      })
    ]);
  });

  it('shows cancelled validation task entity statuses in the process overview', async () => {
    clearListedJobs();
    queue('validation-task').getJobs.mockResolvedValue([
      createJob({ taskId: 7 }, 'completed')
    ]);
    validationTaskRepository.find.mockResolvedValueOnce([{
      id: 7,
      workspace_id: 1,
      validation_type: 'testFiles',
      status: 'cancelled',
      progress: 30,
      progress_message: 'Validierung abgebrochen.',
      error: 'Cancelled by user'
    }]);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toEqual([
      expect.objectContaining({
        queueName: 'validation-task',
        status: 'cancelled',
        progress: 30,
        failedReason: undefined,
        data: {
          taskId: 7,
          validationType: 'testFiles',
          progressMessage: 'Validierung abgebrochen.'
        }
      })
    ]);
  });

  it('keeps active Bull validation tasks active even when the task entity is cancelled', async () => {
    clearListedJobs();
    queue('validation-task').getJobs.mockResolvedValue([
      createJob({ taskId: 7 }, 'active')
    ]);
    validationTaskRepository.find.mockResolvedValueOnce([{
      id: 7,
      workspace_id: 1,
      validation_type: 'testFiles',
      status: 'cancelled',
      progress: 30,
      progress_message: 'Validierung abgebrochen.',
      error: 'Cancelled by user'
    }]);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toEqual([
      expect.objectContaining({
        queueName: 'validation-task',
        status: 'active',
        progress: 30,
        failedReason: undefined,
        data: {
          taskId: 7,
          validationType: 'testFiles',
          progressMessage: 'Validierung abgebrochen.'
        }
      })
    ]);
  });

  it('uses the validation task entity status even when Bull completed the job', async () => {
    clearListedJobs();
    queue('validation-task').getJobs.mockResolvedValue([
      createJob({ taskId: 7 }, 'completed')
    ]);
    validationTaskRepository.find.mockResolvedValueOnce([{
      id: 7,
      workspace_id: 1,
      validation_type: 'testFiles',
      status: 'failed',
      progress: 100,
      progress_message: 'Validierung fehlgeschlagen.',
      error: 'Schema validation failed'
    }]);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toEqual([
      expect.objectContaining({
        queueName: 'validation-task',
        status: 'failed',
        progress: 100,
        failedReason: 'Schema validation failed',
        data: {
          taskId: 7,
          validationType: 'testFiles',
          progressMessage: 'Validierung fehlgeschlagen.'
        }
      })
    ]);
  });

  it('shows completed paused auto-coding jobs as paused in the process overview', async () => {
    clearListedJobs();
    queue('test-person-coding').getJobs.mockResolvedValue([
      createJob({ workspaceId: 1, isPaused: true }, 'completed')
    ]);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toEqual([
      expect.objectContaining({
        queueName: 'test-person-coding',
        status: 'paused',
        progress: 40,
        data: {
          workspaceId: 1,
          isPaused: true
        }
      })
    ]);
  });

  it('sanitizes workspace job data before exposing process metadata', async () => {
    clearListedJobs();
    queue('data-export').getJobs.mockResolvedValue([
      createJob({
        workspaceId: 1,
        exportType: 'test-results',
        authToken: 'secret-token',
        serverUrl: 'https://example.test',
        personIds: ['p1', 'p2'],
        testResultFilters: { personIds: [1, 2] }
      })
    ]);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toHaveLength(1);
    expect(processes[0].data).toEqual({
      workspaceId: 1,
      exportType: 'test-results',
      personCount: 2
    });
    expect(JSON.stringify(processes[0].data)).not.toContain('secret-token');
    expect(JSON.stringify(processes[0].data)).not.toContain('example.test');
  });

  it('lists workspace-scoped database export jobs in the process overview', async () => {
    clearListedJobs();
    queue('database-export').getJobs.mockResolvedValue([
      createJob({
        requestedByUserId: 9,
        scope: 'workspace',
        workspaceId: 1,
        isCancelled: false
      })
    ]);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toHaveLength(1);
    expect(processes[0]).toMatchObject({
      queueName: 'database-export',
      status: 'waiting',
      progress: 40,
      data: {
        scope: 'workspace',
        workspaceId: 1,
        isCancelled: false
      }
    });
    expect(JSON.stringify(processes[0].data)).not.toContain('requestedByUserId');
  });

  it('ignores stale null jobs returned by Bull when listing workspace jobs', async () => {
    clearListedJobs();
    queue('coding-statistics').getJobs.mockResolvedValue([
      null,
      createJob({ workspaceId: 1, version: 'v1' })
    ] as never);

    const processes = await workspaceJobs.listProcesses(1);

    expect(processes).toHaveLength(1);
    expect(processes[0]).toMatchObject({
      queueName: 'coding-statistics',
      status: 'waiting'
    });
  });

  it('ignores stale null jobs when checking dependency conflicts', async () => {
    clearListedJobs();
    queue('coding-statistics').getJobs.mockResolvedValue([null] as never);

    await expect(service.assertNoDependencyConflicts('data-export', 1)).resolves.toBeUndefined();
  });

  it('checks dependency conflicts and redis status', async () => {
    await expect(service.assertNoDependencyConflicts('data-export', 1)).rejects.toBeInstanceOf(ConflictException);

    clearListedJobs();
    await expect(service.assertNoDependencyConflicts('data-export', 1)).resolves.toBeUndefined();

    await expect(service.checkRedisConnection()).resolves.toMatchObject({ connected: true });
    queue('test-person-coding').getBackend.mockReturnValue({ client: Promise.resolve(null) } as never);
    await expect(service.checkRedisConnection()).resolves.toMatchObject({ connected: false });
  });

  it('keeps foreign analysis jobs untouched when clearing a workspace with a mixture of job states', async () => {
    const foreign = createJob({ workspaceId: 2 }, 'active');
    const waiting = createJob({ workspaceId: 1 });
    const active = createJob({ workspaceId: 1 }, 'active');
    active.remove.mockRejectedValueOnce(new Error('locked'));
    queue('variable-analysis').getJobs.mockResolvedValue([foreign, active, waiting]);
    await service.deleteVariableAnalysisJobs(1);
    expect(foreign.remove).not.toHaveBeenCalled();
    expect(foreign.updateData).not.toHaveBeenCalled();
    expect(active.updateData).toHaveBeenCalledWith({ workspaceId: 1, skipRetries: true });
    expect(waiting.remove).toHaveBeenCalledTimes(1);
  });

  it('stops retries without removing an active variable analysis on cancellation', async () => {
    const activeJob = createJob({ workspaceId: 1 }, 'active');
    queue('variable-analysis').getJob.mockResolvedValue(activeJob);
    await expect(service.cancelVariableAnalysisJob('job-1', 1)).resolves.toBe(true);
    expect(activeJob.updateData).toHaveBeenCalledWith({ workspaceId: 1, skipRetries: true });
    expect(activeJob.remove).not.toHaveBeenCalled();
  });

  it('deletes all variable analysis jobs including active ones', async () => {
    const activeJob = createJob({ workspaceId: 1 }, 'active');
    queue('variable-analysis').getJobs.mockResolvedValue([activeJob]);

    await service.deleteVariableAnalysisJobs(1);

    expect(activeJob.updateData).toHaveBeenCalledWith({ workspaceId: 1, skipRetries: true });
    expect(activeJob.remove).toHaveBeenCalled();
  });
});
