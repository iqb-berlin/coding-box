import { ConflictException } from '@nestjs/common';
import { ExportJobCancellation } from './export-job-cancellation';
import { DataExportQueueService } from './data-export-queue.service';
import { JobQueueService } from './job-queue.service';
import { ValidationTask } from '../database/entities/validation-task.entity';
import { WorkspaceJobService, workspaceJobQueuesProvider } from './workspace-job.service';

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

const createQueue = (job = createJob()) => ({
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
  let queues: ReturnType<typeof createQueue>[];
  let validationTaskRepository: { find: jest.Mock };
  let service: JobQueueService;
  let workspaceJobs: WorkspaceJobService;

  beforeEach(() => {
    queues = Array.from({ length: 14 }, () => createQueue());
    validationTaskRepository = {
      find: jest.fn().mockResolvedValue([{ id: 7, workspace_id: 1 }])
    };
    const providerQueues = [...queues.slice(0, 7), queues[13], ...queues.slice(7, 13)];
    const exportCancellation = new ExportJobCancellation();
    workspaceJobs = new WorkspaceJobService(
      workspaceJobQueuesProvider.useFactory(...providerQueues as never[]),
      validationTaskRepository as never,
      exportCancellation
    );
    service = new JobQueueService(
      queues[0] as never,
      queues[1] as never,
      new DataExportQueueService(queues[2] as never, workspaceJobs, exportCancellation),
      queues[3] as never,
      queues[4] as never,
      queues[5] as never,
      queues[6] as never,
      queues[7] as never,
      queues[8] as never,
      queues[9] as never,
      queues[10] as never,
      queues[12] as never,
      queues[13] as never,
      { transaction: jest.fn().mockImplementation(operation => operation({ query: async () => [{ locked: true }] })) } as never,
      workspaceJobs
    );
  });

  it('bounds preview concurrency globally and reuses an in-flight request for the same scope', async () => {
    const data = { workspaceId: 1, scope: { version: 'v1' as const, unitFilters: ['DHB003'], variableFilters: [] } };
    queues[13].getJobs.mockResolvedValue([]);
    await service.addResetCodingPreviewJob(data);
    expect(queues[13].setGlobalConcurrency).toHaveBeenCalledWith(1);
    expect(queues[13].add).toHaveBeenCalledWith('coding-reset-preview', data, expect.objectContaining({ attempts: 1 }));
    queues[13].add.mockClear();
    queues[13].getJobs.mockResolvedValue([createJob(data)]);
    await expect(service.addResetCodingPreviewJob(data)).resolves.toHaveProperty('id', 'job-1');
    expect(queues[13].add).not.toHaveBeenCalled();
    const active = createJob(data, 'active');
    queues[13].getJobs.mockResolvedValue([active]);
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
    queues[13].getJobs.mockResolvedValue([...others, previous]);
    queues[13].remove.mockResolvedValue(1);
    await service.addResetCodingPreviewJob(data);
    expect(queues[13].remove.mock.calls).toEqual([[previous.id]]);
    expect(previous.updateData).not.toHaveBeenCalled();

    queues[13].getJobs.mockResolvedValue([createJob(data)]);
    await expect(service.addResetCodingPreviewJob({ ...data, dialog: { id: 'tab', sequence: 1 } }))
      .rejects.toBeInstanceOf(ConflictException);
    expect(queues[13].add).toHaveBeenCalledTimes(1);
  });

  it('snapshots jobs from every state and resolves legacy validation-task ownership before deletion', async () => {
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    const owned = createJob({ workspaceId: 1 });
    const foreign = createJob({ workspaceId: 2 });
    const validation = createJob({ taskId: 7 });
    const global = createJob({ scope: 'system' });
    queues[2].getJobs.mockImplementation(async (states, start) => (states[0] === 'completed' && start === 0 ? [owned, foreign] : []));
    queues[7].getJobs.mockImplementation(async (states, start) => (states[0] === 'completed' && start === 0 ? [validation] : []));
    queues[11].getJobs.mockImplementation(async (states, start) => (states[0] === 'completed' && start === 0 ? [global] : []));
    await expect(workspaceJobs.getJobsForWorkspaceDeletion([1])).resolves.toEqual([expect.objectContaining({ id: 'job-1', queueName: 'data-export' }), expect.objectContaining({ id: 'job-1', queueName: 'validation-task' })]);
    expect(queues[2].getJobs.mock.calls.map(([states]) => states[0])).toEqual(expect.arrayContaining(['active', 'waiting-children', 'completed', 'failed']));
    expect(owned.remove).not.toHaveBeenCalled();
  });

  it('pages large histories, batches validation ownership and retains only cleanup pointers', async () => {
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    const history = Array.from({ length: 60 }, (_, i) => ({
      ...createJob({ taskId: i + 1 }), id: `validation-${i + 1}`
    }));
    queues[7].getJobs.mockImplementation(async (states, start: number, end: number) => (states[0] === 'completed' ? history.slice(start, end + 1) : []));
    validationTaskRepository.find.mockResolvedValue([1, 26, 51].map(id => ({ id, workspace_id: 1 })));
    const upload = createJob({ workspaceId: 1, file: { path: '/tmp/chunked-uploads/a.csv', buffer: Buffer.alloc(1024) } });
    queues[4].getJobs.mockImplementation(async (states, start: number) => (states[0] === 'waiting' && start === 0 ? [upload] : []));
    const result = await workspaceJobs.getJobsForWorkspaceDeletion([1]);
    expect(result).toHaveLength(4);
    expect(validationTaskRepository.find).toHaveBeenCalledTimes(3);
    expect(queues[7].getJobs).toHaveBeenCalledWith(['completed'], 25, 49);
    expect(queues[7].getJobs).toHaveBeenCalledWith(['completed'], 50, 74);
    expect(queues[4].getJobs).toHaveBeenCalledWith(['waiting'], 0, 0);
    expect(result[0].data.file).toEqual({ path: '/tmp/chunked-uploads/a.csv' });
    expect(JSON.stringify(result)).not.toContain('buffer');
  });

  it('adds and retrieves queue jobs', async () => {
    queues[0].getJobs.mockResolvedValue([]);
    queues[6].getJobs.mockResolvedValue([]);
    queues[4].getJobs.mockResolvedValue([]);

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
    queues[9].getJobs.mockResolvedValue([]);
    queues[9].add.mockImplementation(async (_name, data, opts) => ({ ...createJob(data), id: opts.jobId }));
    await expect(service.addVariableAnalysisJob({ workspaceId: 1, unitId: 2 })).resolves.toHaveProperty('data.unitId', 2);
    await expect(service.getVariableAnalysisJob('job-1')).resolves.toHaveProperty('id', 'job-1');
    queues[10].getJobs.mockResolvedValue([]);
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
    queues[0].getJob.mockResolvedValue(foreignJob);
    queues[1].getJob.mockResolvedValue(ownedJob);

    await expect(service.getWorkspaceJob(1, 'test-person-coding', '17')).resolves.toBeNull();
    await expect(service.getWorkspaceJob(1, 'coding-statistics', '17')).resolves.toBe(ownedJob);
    expect(foreignJob.getState).not.toHaveBeenCalled();
    expect(readForeignProgress).not.toHaveBeenCalled();
    await expect(service.getWorkspaceJob(0, 'coding-statistics', '17')).resolves.toBeNull();
    await expect(service.getWorkspaceJob(1, 'unknown', '17')).resolves.toBeNull();
  });

  it.each([
    'deleteTestPersonCodingJob',
    'cancelExportJob',
    'markExportJobCancelled',
    'deleteExportJob',
    'cancelVariableAnalysisJob',
    'deleteVariableAnalysisJob'
  ] as const)('rejects foreign jobs before %s can read or mutate them', async operation => {
    const foreignJob = createJob({ workspaceId: 2 }, 'active');
    const readForeignProgress = jest.fn(() => 40);
    Object.defineProperty(foreignJob, 'progress', { get: readForeignProgress });
    queues.forEach(queue => queue.getJob.mockResolvedValue(foreignJob));

    await expect(service[operation]('17', 1)).resolves.toBe(false);
    expect(foreignJob.getState).not.toHaveBeenCalled();
    expect(foreignJob.remove).not.toHaveBeenCalled();
    expect(foreignJob.updateData).not.toHaveBeenCalled();
  });

  it('rejects unowned jobs and scopes generic queue mutations', async () => {
    const unownedJob = createJob({});
    queues[0].getJob.mockResolvedValue(unownedJob);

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

      expect(queues[0].add).not.toHaveBeenCalled();
    }
  );

  it('reuses active coding statistics jobs for the same workspace and version', async () => {
    const activeStatisticsJob = createJob({ workspaceId: 1, version: 'v2' });
    queues[1].getJobs.mockResolvedValue([activeStatisticsJob]);

    await expect(service.addCodingStatisticsJob(1, 'v2'))
      .resolves.toBe(activeStatisticsJob);
    await expect(service.getActiveCodingStatisticsJob(1, 'v2'))
      .resolves.toBe(activeStatisticsJob);
    expect(queues[1].add).not.toHaveBeenCalled();
  });

  it('allows jobs when no duplicate active job exists', async () => {
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));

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
    await expect(service.cancelJob('test-person-coding', 'job-1', 1)).resolves.toBe(true);
    await expect(service.cancelJob('unknown', 'job-1', 1)).resolves.toBe(false);
    await expect(service.deleteJob('test-person-coding', 'job-1', 1)).resolves.toBe(true);
    await expect(service.deleteTestPersonCodingJob('job-1', 1)).resolves.toBe(true);
    await expect(service.cancelExportJob('job-1', 1)).resolves.toBe(true);
    await expect(service.markExportJobCancelled('job-1', 1)).resolves.toBe(true);
    await expect(service.isExportJobCancelled('job-1')).resolves.toBe(false);
    await expect(service.deleteExportJob('job-1', 1)).resolves.toBe(true);
    await expect(service.deleteVariableAnalysisJob('job-1', 1)).resolves.toBe(true);
    await expect(service.cancelVariableAnalysisJob('job-1', 1)).resolves.toBe(true);
  });

  it('aborts registered export cancellation signals when an export job is marked cancelled', async () => {
    const exportJob = createJob({ workspaceId: 1, exportType: 'coding-list' }, 'active');
    queues[2].getJob.mockResolvedValue(exportJob);
    const signal = service.createExportJobCancellationSignal('job-1');

    await expect(service.markExportJobCancelled('job-1', 1)).resolves.toBe(true);

    expect(signal.aborted).toBe(true);
  });

  it('aborts registered export cancellation signals when cancelling an active export job directly', async () => {
    const exportJob = createJob({ workspaceId: 1, exportType: 'coding-list' }, 'active');
    queues[2].getJob.mockResolvedValue(exportJob);
    const signal = service.createExportJobCancellationSignal('job-1');

    await expect(service.cancelExportJob('job-1', 1)).resolves.toBe(true);

    expect(signal.aborted).toBe(true);
  });

  it('signals only the data export whose cancellation was persisted', async () => {
    const job = createJob({ workspaceId: 1 }, 'active');
    queues[2].getJob.mockResolvedValue(job);
    const signal = service.createExportJobCancellationSignal('job-1');
    const otherSignal = service.createExportJobCancellationSignal('job-2');
    job.updateData.mockRejectedValueOnce(new Error('Redis write failed'));

    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(false);
    expect(signal.aborted).toBe(false);
    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(true);
    expect(signal.aborted).toBe(true);
    expect(otherSignal.aborted).toBe(false);
  });

  it.each(['completed', 'failed'])('retains a %s export on dedicated cancellation and removes it on workspace cancellation', async state => {
    const job = createJob({ workspaceId: 1 }, state);
    queues[2].getJob.mockResolvedValue(job);

    await expect(service.cancelExportJob('job-1', 1)).resolves.toBe(true);
    expect(job.remove).not.toHaveBeenCalled();
    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(true);
    expect(job.remove).toHaveBeenCalledTimes(1);
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('only cancels workspace jobs that belong to the requested workspace', async () => {
    const ownJob = createJob({ workspaceId: 1 }, 'waiting');
    const otherWorkspaceJob = createJob({ workspaceId: 2 }, 'waiting');

    queues[0].getJob.mockResolvedValueOnce(otherWorkspaceJob);
    await expect(service.cancelWorkspaceJob(1, 'test-person-coding', 'job-1')).resolves.toBe(false);
    expect(otherWorkspaceJob.remove).not.toHaveBeenCalled();

    queues[0].getJob.mockResolvedValueOnce(ownJob);
    await expect(service.cancelWorkspaceJob(1, 'test-person-coding', 'job-1')).resolves.toBe(true);
    expect(ownJob.remove).toHaveBeenCalled();
  });

  it('checks validation-task ownership through the validation task table before cancelling', async () => {
    const validationJob = createJob({ taskId: 7 }, 'waiting');
    queues[7].getJob.mockResolvedValue(validationJob);

    validationTaskRepository.find.mockResolvedValueOnce([{ id: 7, workspace_id: 2 }]);
    await expect(service.cancelWorkspaceJob(1, 'validation-task', 'job-1')).resolves.toBe(false);
    expect(validationJob.remove).not.toHaveBeenCalled();

    validationTaskRepository.find.mockResolvedValueOnce([{ id: 7, workspace_id: 1 }]);
    await expect(service.cancelWorkspaceJob(1, 'validation-task', 'job-1')).resolves.toBe(true);
    expect(validationJob.remove).toHaveBeenCalled();
  });

  it('uses the transaction repository when checking dependencies for validation jobs', async () => {
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    const validationJob = createJob({ taskId: '7', workspaceId: 2 });
    queues[7].getJobs.mockResolvedValue([validationJob]);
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    const job = createJob({ workspaceId: 1, ...scope });
    queues[11].getJob.mockResolvedValue(job);
    queues[11].getJobs.mockImplementation(async (_states, start) => (start === undefined || start === 0 ? [job] : []));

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
    queues[11].getJob.mockResolvedValueOnce(queued).mockResolvedValueOnce(active);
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
    queues[11].getJob.mockResolvedValueOnce(queued).mockResolvedValueOnce(latest);
    queued.remove.mockRejectedValueOnce(new Error('removal failed'));

    await expect(service.cancelWorkspaceJob(1, 'database-export', 'job-1')).resolves.toBe(false);
    expect(latest.updateData).not.toHaveBeenCalled();
  });

  it('marks supported active jobs for cancellation without removing locked jobs', async () => {
    const exportJob = createJob({ workspaceId: 1, exportType: 'test-results' }, 'active');
    queues[2].getJob.mockResolvedValue(exportJob);

    await expect(service.cancelWorkspaceJob(1, 'data-export', 'job-1')).resolves.toBe(true);
    expect(exportJob.updateData).toHaveBeenCalledWith({
      workspaceId: 1,
      exportType: 'test-results',
      isCancelled: true
    });
    expect(exportJob.remove).not.toHaveBeenCalled();

    const databaseExportJob = createJob({
      requestedByUserId: 3,
      scope: 'workspace',
      workspaceId: 1
    }, 'active');
    queues[11].getJob.mockResolvedValue(databaseExportJob);
    await expect(service.cancelWorkspaceJob(1, 'database-export', 'job-1')).resolves.toBe(true);
    expect(databaseExportJob.updateData).toHaveBeenCalledWith({
      requestedByUserId: 3,
      scope: 'workspace',
      workspaceId: 1,
      isCancelled: true
    });
    expect(databaseExportJob.remove).not.toHaveBeenCalled();

    const unsupportedActiveJob = createJob({ workspaceId: 1 }, 'active');
    queues[1].getJob.mockResolvedValue(unsupportedActiveJob);
    await expect(service.cancelWorkspaceJob(1, 'coding-statistics', 'job-1')).resolves.toBe(false);
    expect(unsupportedActiveJob.remove).not.toHaveBeenCalled();
  });

  it('removes paused workspace jobs', async () => {
    const pausedJob = createJob({ workspaceId: 1 }, 'paused');
    queues[1].getJob.mockResolvedValue(pausedJob);

    await expect(service.cancelWorkspaceJob(1, 'coding-statistics', 'job-1')).resolves.toBe(true);
    expect(pausedJob.remove).toHaveBeenCalled();

    const cancelledJob = createJob({ workspaceId: 1 }, 'cancelled');
    queues[1].getJob.mockResolvedValue(cancelledJob);

    await expect(service.cancelWorkspaceJob(1, 'coding-statistics', 'job-1')).resolves.toBe(true);
    expect(cancelledJob.remove).toHaveBeenCalled();
  });

  it('handles missing jobs and failing queue operations', async () => {
    queues.forEach(queue => queue.getJob.mockResolvedValue(null));

    await expect(service.cancelJob('test-person-coding', 'missing', 1)).resolves.toBe(false);
    await expect(service.deleteJob('test-person-coding', 'missing', 1)).resolves.toBe(false);
    await expect(service.deleteTestPersonCodingJob('missing', 1)).resolves.toBe(false);
    await expect(service.cancelExportJob('missing', 1)).resolves.toBe(false);
    await expect(service.markExportJobCancelled('missing', 1)).resolves.toBe(false);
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
    queues[12].getJobs.mockResolvedValue([job] as never);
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
    expect(findActive.mock.calls.map(([queue]) => queue)).toEqual(['validation-task']);

    findActive.mockClear();
    await expect(service.assertNoDependencyConflicts('codebook-generation', 1)).resolves.toBeUndefined();
    expect(findActive).not.toHaveBeenCalled();
  });

  it('ignores stale null jobs when listing export jobs', async () => {
    queues[2].getJobs.mockResolvedValue([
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
    queues[8].getJobs.mockResolvedValue([stale, replacement]);

    await expect(service.getActiveCodingAnalysisJob(1, scope.cacheKey, null)).resolves.toBeNull();
    await expect(service.getActiveCodingAnalysisJob(1, scope.cacheKey, 'current')).resolves.toBe(replacement);

    const legacy = createJob(scope, 'active');
    queues[8].getJobs.mockResolvedValue([stale, legacy]);
    await expect(service.getActiveCodingAnalysisJob(1, scope.cacheKey, null)).resolves.toBe(legacy);
  });

  it('removes expired completed CSV jobs across pages and keeps recent and unrelated exports', async () => {
    const retained = createJob({ exportType: 'item-matrix' }, 'completed');
    const recent = { ...createJob({ exportType: 'test-results' }, 'completed'), finishedOn: 200 };
    const expired = Array.from({ length: 101 }, (_, index) => (
      createJob({ exportType: index % 2 ? 'test-logs' : 'test-results' }, 'completed')
    ));
    const history = [retained, ...expired, recent];
    queues[2].getJobs.mockImplementation(async (_states, start, end) => (
      history.filter(job => !job.remove.mock.calls.length).slice(start, end + 1)
    ));

    await service.removeExpiredCsvExportJobs(200);

    expect(queues[2].getJobs).toHaveBeenNthCalledWith(1, ['completed'], 0, 99, true);
    expect(queues[2].getJobs).toHaveBeenNthCalledWith(2, ['completed'], 1, 100, true);
    expired.forEach(job => expect(job.remove).toHaveBeenCalledTimes(1));
    expect(retained.remove).not.toHaveBeenCalled();
    expect(recent.remove).not.toHaveBeenCalled();
  });

  it('shows export percentages, messages and terminal cancellations', async () => {
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[2].getJobs.mockResolvedValue([
      { ...createJob({ workspaceId: 1 }, 'active'), progress: { percentage: 41, message: 'Writing CSV' } },
      { ...createJob({ workspaceId: 1 }, 'failed'), failedReason: 'Export job job-1 was cancelled' }
    ]);
    expect(await workspaceJobs.listProcesses(1)).toEqual([
      expect.objectContaining({ status: 'active', progress: 41, data: expect.objectContaining({ progressMessage: 'Writing CSV' }) }),
      expect.objectContaining({ status: 'cancelled' })
    ]);
  });

  it('shows an interrupted preview as cancelled and retains genuine preview errors', async () => {
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    const failedReason = 'canceling statement due to user request';
    queues[13].getJobs.mockResolvedValue([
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
    queues[11].getJobs.mockResolvedValue([createJob({ scope: 'workspace', workspaceId: 1 })]);
    const processes = await workspaceJobs.listProcesses(1);

    expect(processes.map(job => job.queueName).sort()).toEqual([
      'codebook-generation',
      'coding-reset-preview',
      'coding-statistics',
      'content-pool',
      'data-export',
      'database-export',
      'external-coding-import',
      'flat-response-filter-options',
      'reset-coding-version',
      'response-analysis',
      'test-person-coding',
      'test-results-upload',
      'validation-task',
      'variable-analysis'
    ]);
  });

  it('uses validation task progress and metadata from the task entity in the process overview', async () => {
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[7].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[7].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[7].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[7].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[0].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[2].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[11].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[1].getJobs.mockResolvedValue([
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
    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    queues[1].getJobs.mockResolvedValue([null] as never);

    await expect(service.assertNoDependencyConflicts('data-export', 1)).resolves.toBeUndefined();
  });

  it('checks dependency conflicts and redis status', async () => {
    await expect(service.assertNoDependencyConflicts('data-export', 1)).rejects.toBeInstanceOf(ConflictException);

    queues.forEach(queue => queue.getJobs.mockResolvedValue([]));
    await expect(service.assertNoDependencyConflicts('data-export', 1)).resolves.toBeUndefined();

    await expect(service.checkRedisConnection()).resolves.toMatchObject({ connected: true });
    queues[0].getBackend.mockReturnValue({ client: Promise.resolve(null) } as never);
    await expect(service.checkRedisConnection()).resolves.toMatchObject({ connected: false });
  });

  it('stops retries without removing an active variable analysis on cancellation', async () => {
    const activeJob = createJob({ workspaceId: 1 }, 'active');
    queues[9].getJob.mockResolvedValue(activeJob);
    await expect(service.cancelVariableAnalysisJob('job-1', 1)).resolves.toBe(true);
    expect(activeJob.updateData).toHaveBeenCalledWith({ workspaceId: 1, skipRetries: true });
    expect(activeJob.remove).not.toHaveBeenCalled();
  });

  it('deletes all variable analysis jobs including active ones', async () => {
    const activeJob = createJob({ workspaceId: 1 }, 'active');
    queues[9].getJobs.mockResolvedValue([activeJob]);

    await service.deleteVariableAnalysisJobs(1);

    expect(activeJob.updateData).toHaveBeenCalledWith({ workspaceId: 1, skipRetries: true });
    expect(activeJob.remove).toHaveBeenCalled();
  });
});
