import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  BullModule, getQueueToken, Processor, WorkerHost
} from '@nestjs/bullmq';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import {
  Job, Queue, QueueEvents, Worker
} from 'bullmq';
import Redis from 'ioredis';
import { WorkspaceCodingExportController } from '../admin/workspace/workspace-coding-export.controller';
import { CodingExportJobsService } from '../admin/workspace/coding-export-jobs.service';
import { WorkspaceTestResultsExportController } from '../admin/workspace/workspace-test-results-export.controller';
import { JobQueueService, TestPersonCodingJobData } from './job-queue.service';
import { jobQueueClientProviders } from './job-queue-client.module';
import { WorkspaceJobService } from './workspace-job.service';
import { AutocoderRunService } from './autocoder-run.service';
import { TestPersonCodingProcessor } from './processors/test-person-coding.processor';
import { ExportJobProcessor } from './processors/export-job.processor';
import { ExportArtifactService } from '../database/services/coding/export-artifact.service';
import { CodingResetPreviewProcessor } from './processors/coding-reset-preview.processor';
import { CodingResetPreviewService } from '../database/services/coding/coding-reset-preview.service';
import { createJobQueueOptions, JOB_QUEUE_NAMES } from './job-queue.config';
import { requireJobId } from './job-queue.util';
import { ValidationTask } from '../database/entities/validation-task.entity';
import { CacheService } from '../cache/cache.service';

// Redis integration isolates queue delivery; PostgreSQL lifecycle locks have their own real-DB suite.
jest.mock('../database/services/shared/workspace-lifecycle-lock.util', () => ({
  withWorkspaceJobLock: jest.fn(async (_source, _workspaceId, operation: () => Promise<unknown>) => operation())
}));

const redisPort = Number(process.env.BULLMQ_TEST_REDIS_PORT);
const integration = redisPort ? describe : describe.skip;

integration('BullMQ with real Redis and the production Nest worker', () => {
  let app: INestApplicationContext;
  let queue: Queue<TestPersonCodingJobData>;
  let events: QueueEvents;
  let service: JobQueueService;
  let workspaceJobs: WorkspaceJobService;
  const run = jest.fn();
  const validationTasks = { find: jest.fn().mockResolvedValue([]) };
  const previewRun = jest.fn().mockResolvedValue({ status: 'valid', affectedResponseCount: 123 });
  const result = { totalResponses: 1, statusCounts: { CODED: 1 } };
  const legacyPrefix = `bullmq-test-${randomUUID()}`;
  const options = createJobQueueOptions(new ConfigService({
    REDIS_HOST: process.env.BULLMQ_TEST_REDIS_HOST || '127.0.0.1',
    REDIS_PORT: String(redisPort),
    REDIS_PREFIX: legacyPrefix
  }));

  beforeAll(async () => {
    app = await Test.createTestingModule({
      imports: [
        BullModule.forRoot(options),
        BullModule.registerQueue(...JOB_QUEUE_NAMES.map(name => ({ name })))
      ],
      providers: [
        ...jobQueueClientProviders, TestPersonCodingProcessor, CodingResetPreviewProcessor,
        { provide: CodingResetPreviewService, useValue: { preview: previewRun } },
        { provide: getDataSourceToken(), useValue: { transaction: jest.fn().mockImplementation(operation => operation({ query: async () => [{ locked: true }] })) } },
        { provide: AutocoderRunService, useValue: { run } },
        { provide: getRepositoryToken(ValidationTask), useValue: validationTasks }
      ]
    }).compile();
    await app.init();
    queue = app.get<Queue<TestPersonCodingJobData>>(getQueueToken('test-person-coding'));
    service = app.get(JobQueueService);
    workspaceJobs = app.get(WorkspaceJobService);
    events = new QueueEvents('test-person-coding', options);
    await events.waitUntilReady();
    await app.get(TestPersonCodingProcessor).worker.waitUntilReady();
  }, 15_000);

  beforeEach(async () => {
    await queue.resume();
    run.mockReset();
    run.mockImplementation(async (job: Job) => {
      await job.updateProgress(37);
      return result;
    });
  });

  afterEach(async () => {
    await queue.resume();
    // Only queues with this test's random namespace are removed.
    await queue.drain(true);
  });

  afterAll(async () => {
    await events?.close();
    if (app) {
      for (const name of JOB_QUEUE_NAMES) {
        await app.get<Queue>(getQueueToken(name)).obliterate();
      }
    }
    await app?.close();
  });

  it('enqueues named work and persists progress/results through the real Nest worker', async () => {
    const job = await service.addTestPersonCodingJob({ workspaceId: 1, personIds: ['1'], autoCoderRun: 1 });
    expect(job.name).toBe('test-person-coding');
    await expect(job.waitUntilFinished(events, 5_000)).resolves.toEqual(result);
    const stored = await queue.getJob(requireJobId(job));
    expect(stored?.progress).toBe(37);
    expect(stored?.returnvalue).toEqual(result);
    expect(app.get(TestPersonCodingProcessor).worker.opts.concurrency).toBe(1);
    await expect(service.getTestPersonCodingJob('missing')).resolves.toBeNull();
    await expect(service.checkRedisConnection()).resolves.toMatchObject({ connected: true });
  });

  it('admits one concurrent analysis per workspace and releases the slot after completion', async () => {
    const queueName = 'variable-analysis';
    const analyses = app.get<Queue>(getQueueToken(queueName));
    const starts = await Promise.allSettled(Array.from({ length: 8 }, () => service.addVariableAnalysisJob({ workspaceId: 7 })));
    expect(starts.filter(start => start.status === 'fulfilled')).toHaveLength(1);
    for (const start of starts) {
      if (start.status === 'rejected') expect(start.reason.getStatus()).toBe(409);
    }
    expect(await analyses.getWaitingCount()).toBe(1);
    await service.addVariableAnalysisJob({ workspaceId: 8 });
    const [first] = await analyses.getWaiting();
    const done = new QueueEvents(queueName, options);
    await done.waitUntilReady();
    const worker = new Worker(queueName, async () => true, options);
    try {
      await first.waitUntilFinished(done, 5000);
      await expect(service.addVariableAnalysisJob({ workspaceId: first.data.workspaceId })).resolves.toBeDefined();
    } finally {
      await worker.close();
      await done.close();
    }
  });

  it('persists preview results in a separate queue with a Redis-enforced global concurrency limit', async () => {
    const previewQueue = app.get<Queue>(getQueueToken('coding-reset-preview'));
    const previewEvents = new QueueEvents('coding-reset-preview', options);
    await previewEvents.waitUntilReady();
    try {
      const scope = { version: 'v1' as const, unitFilters: ['DHB003'], variableFilters: [] };
      const job = await service.addResetCodingPreviewJob({ workspaceId: 7, scope });
      await expect(job.waitUntilFinished(previewEvents, 5_000)).resolves.toMatchObject({ affectedResponseCount: 123 });
      expect(await previewQueue.getGlobalConcurrency()).toBe(1);
      expect(previewRun).toHaveBeenCalledWith(7, scope, expect.any(Function));
      await expect(service.getWorkspaceJob(8, 'coding-reset-preview', requireJobId(job))).resolves.toBeNull();
    } finally {
      await previewEvents.close();
    }
  });

  it('signals an active preview and runs the replacement through the same worker', async () => {
    const eventsForPreview = new QueueEvents('coding-reset-preview', options);
    await eventsForPreview.waitUntilReady();
    let started!: () => void;
    const processing = new Promise<void>(resolve => { started = resolve; });
    previewRun.mockImplementationOnce(async (_workspaceId, _scope, superseded: () => Promise<boolean>) => {
      started();
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await superseded()) throw new Error('Superseded preview');
        await new Promise(resolve => { setTimeout(resolve, 20); });
      }
      throw new Error('Preview was never superseded');
    });
    try {
      const data = {
        workspaceId: 7,
        requestedByUserId: 'admin',
        dialog: { id: 'tab', sequence: 1 },
        scope: { version: 'v1' as const, unitFilters: ['MGV090'], variableFilters: [] }
      };
      const first = await service.addResetCodingPreviewJob(data);
      await processing;
      const stopped = expect(first.waitUntilFinished(eventsForPreview, 5000)).rejects.toThrow('Superseded preview');
      const replacement = await service.addResetCodingPreviewJob({
        ...data, dialog: { id: 'tab', sequence: 2 }, scope: { ...data.scope, unitFilters: [] }
      });
      await stopped;
      await expect(replacement.waitUntilFinished(eventsForPreview, 5000)).resolves.toMatchObject({ affectedResponseCount: 123 });
    } finally {
      await eventsForPreview.close();
    }
  });

  it('publishes a response analysis file pointer only while its run marker is current', async () => {
    const redis = new Redis({
      host: process.env.BULLMQ_TEST_REDIS_HOST || '127.0.0.1',
      port: redisPort,
      keyPrefix: `${legacyPrefix}:response-analysis:`
    });
    const cache = new CacheService(redis);
    const marker = { key: 'run', value: 'current-run' };
    try {
      const pointer = { storage: 'file', resultId: 'finished-analysis' };
      await cache.set('run', marker.value, 0);
      await expect(cache.publishIfMarkerMatches('result', pointer, 600, marker)).resolves.toBe(true);
      expect(await redis.ttl('result')).toBeGreaterThan(0);

      await cache.set('run', 'new-run', 0);
      await expect(cache.publishIfMarkerMatches('result', { stale: true }, 600, marker)).resolves.toBe(false);
      await expect(cache.get('result')).resolves.toEqual(pointer);
    } finally {
      await redis.del('run', 'result');
      await redis.quit();
    }
  });

  it('does not consume or overwrite the previous Bull namespace', async () => {
    const client = await queue.getBackend().client;
    const oldWait = `${legacyPrefix}:test-person-coding:wait`;
    const oldResult = `${legacyPrefix}:cache:codebook-result:1`;
    await client.runCommand('rpush', [oldWait, 'legacy-job']);
    await client.runCommand('set', [oldResult, 'legacy-result']);
    try {
      const job = await service.addTestPersonCodingJob({ workspaceId: 2, personIds: ['1'], autoCoderRun: 1 });
      expect(requireJobId(job)).toMatch(/^[a-f0-9-]{36}$/);
      await job.waitUntilFinished(events, 5_000);
      expect(await client.runCommand('lrange', [oldWait, 0, -1])).toEqual(['legacy-job']);
      expect(await client.runCommand('get', [oldResult])).toBe('legacy-result');
    } finally {
      await client.runCommand('del', [oldWait, oldResult]);
    }
  });

  it.each(['coding-list', 'test-results'] as const)(
    'removes an active %s export requeued between the state read and cancellation',
    async exportType => {
      const exports = app.get<Queue>(getQueueToken('data-export'));
      const worker = new Worker('data-export', null, { ...options, autorun: false });
      const token = 'requeued-export-worker';
      try {
        const job = await exports.add('data-export', { workspaceId: 3, exportType, userId: 7 });
        const id = requireJobId(job);
        const claimed = await worker.getNextJob(token, { block: false });
        if (!claimed || claimed.id !== id) throw new Error('Expected the worker to claim the export');
        const getState = job.getState.bind(job);
        jest.spyOn(job, 'getState').mockImplementationOnce(async () => {
          const state = await getState();
          expect(state).toBe('active');
          // Reproduce the active -> waiting transition without relying on a lock timeout.
          await claimed.moveToWait(token);
          expect(await getState()).toBe('waiting');
          return state;
        });
        jest.spyOn(exports, 'getJob').mockResolvedValueOnce(job);

        const scope = exportType === 'test-results' ? 'test-data' : 'coding';
        await expect(service.cancelExportJob(id, 3, scope)).resolves.toBe('removed');
        expect(await exports.getJob(id)).toBeFalsy();
        expect(await worker.getNextJob(token, { block: false })).toBeFalsy();
      } finally {
        jest.restoreAllMocks();
        await worker.close(true);
        await exports.obliterate({ force: true });
      }
    }
  );

  it.each([
    ['coding-list', 'before'],
    ['coding-list', 'after'],
    ['test-results', 'before'],
    ['test-results', 'after']
  ] as const)('handles %s cancellation %s publication while BullMQ still reports active', async (exportType, timing) => {
    const exports = app.get<Queue>(getQueueToken('data-export'));
    const worker = new Worker('data-export', null, { ...options, autorun: false });
    const redis = new Redis({
      host: process.env.BULLMQ_TEST_REDIS_HOST || '127.0.0.1',
      port: redisPort,
      keyPrefix: `${legacyPrefix}:export:`
    });
    const cache = new CacheService(redis);
    const artifacts = new ExportArtifactService(cache, {} as never);
    const writer = { write: async (_data: unknown, target: { filePath: string }) => fs.promises.writeFile(target.filePath, 'data') };
    const processor = new ExportJobProcessor(writer as never, cache, service, artifacts);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-publication-'));
    jest.spyOn(processor as never as { getExportTempDir: () => string }, 'getExportTempDir').mockReturnValue(tempDir);
    const api = exportType === 'coding-list' ?
      new WorkspaceCodingExportController(
        {} as never, {} as never, {} as never, new CodingExportJobsService(service, artifacts), {} as never, artifacts
      ) :
      new WorkspaceTestResultsExportController({} as never, service, artifacts, {} as never, {} as never, {} as never);
    const token = 'publishing-export-worker';
    const job = await exports.add('data-export', { workspaceId: 3, exportType, userId: 7 });
    const id = requireJobId(job);
    const cacheKey = ExportArtifactService.getExportResultCacheKey(id);
    try {
      const claimed = await worker.getNextJob(token, { block: false });
      if (!claimed || claimed.id !== id) throw new Error('Expected the worker to claim the export');
      if (timing === 'before') {
        const set = cache.set.bind(cache);
        jest.spyOn(cache, 'set').mockImplementation(async (key, value, ttl) => {
          const saved = await set(key, value, ttl);
          if (key === cacheKey) {
            await expect(api.cancelExportJob(3, id)).resolves.toMatchObject({ success: true });
          }
          return saved;
        });
      }

      const artifact = await processor.processWorkspaceJob(claimed);
      expect(await job.getState()).toBe('active');
      if (timing === 'after') {
        const cancellation = api.cancelExportJob(3, id);
        const message = 'Job already completed';
        if (exportType === 'coding-list') await expect(cancellation).resolves.toEqual({ success: false, message });
        else await expect(cancellation).rejects.toMatchObject({ status: 409, message });
        await expect(service.cancelWorkspaceJob(3, 'data-export', id)).resolves.toBe(false);
        expect((await exports.getJob(id))?.data.isCancelled).toBeUndefined();
        await expect(artifacts.getArtifact(id)).resolves.toEqual(artifact);
        expect(fs.readFileSync(artifact.filePath, 'utf8')).toBe('data');
      } else {
        expect(artifact).toMatchObject({ fileName: '', filePath: '', fileSize: 0 });
        expect(fs.readdirSync(tempDir)).toEqual([]);
        await expect(cache.getStrict(cacheKey)).resolves.toBeNull();
      }
      await claimed.moveToCompleted(artifact, token, false);
      await expect(api.getExportJobStatus(3, id)).resolves.toMatchObject({
        status: timing === 'before' ? 'cancelled' : 'completed'
      });
    } finally {
      jest.restoreAllMocks();
      await redis.del(cacheKey);
      await redis.quit();
      await worker.close(true);
      await exports.obliterate({ force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps a retry cancellable when the previous worker published and then lost its lock', async () => {
    const exports = app.get<Queue>(getQueueToken('data-export'));
    const worker = new Worker('data-export', null, { ...options, autorun: false });
    try {
      const job = await exports.add('data-export', { workspaceId: 3, exportType: 'coding-list', userId: 7 });
      const id = requireJobId(job);
      const first = await worker.getNextJob('first', { block: false });
      if (!first || first.id !== id) throw new Error('Expected the worker to claim the export');
      await service.commitExportPublication(first);
      await first.moveToWait('first');
      const retry = await worker.getNextJob('retry', { block: false });
      if (!retry || retry.id !== id) throw new Error('Expected the worker to reclaim the export');

      await expect(service.commitExportPublication(first)).rejects.toThrow('worker lock');
      await expect(service.cancelExportJob(id, 3)).resolves.toBe('requested');
      await expect(service.commitExportPublication(retry)).rejects.toThrow('was cancelled');
    } finally {
      await worker.close(true);
      await exports.obliterate({ force: true });
    }
  });

  it('removes waiting data exports and requests cancellation if a worker claims one concurrently', async () => {
    const exports = app.get<Queue>(getQueueToken('data-export'));
    const worker = new Worker('data-export', null, { ...options, autorun: false });
    const data = {
      workspaceId: 3, userId: 7, exportType: 'coding-list', includeComments: false, testResultFilters: { groupNames: [] }
    };
    const waiting = await exports.add('data-export', data);
    const id = requireJobId(waiting);
    const signal = service.createExportJobCancellationSignal(id);
    try {
      await expect(service.cancelExportJob(id, 4)).resolves.toBe('forbidden');
      await expect(service.cancelExportJob(id, 3, 'test-data')).resolves.toBe('missing');
      const getState = waiting.getState.bind(waiting);
      jest.spyOn(waiting, 'getState').mockImplementationOnce(async () => {
        const state = await getState();
        expect(state).toBe('waiting');
        await worker.getNextJob('data-export-worker', { block: false });
        return state;
      });
      jest.spyOn(exports, 'getJob').mockResolvedValueOnce(waiting);

      await expect(service.cancelExportJob(id, 3)).resolves.toBe('requested');
      expect(signal.aborted).toBe(true);
      expect(await getState()).toBe('active');
      expect((await exports.getJob(id))?.data).toEqual({ ...data, isCancelled: true });
      await expect(service.cancelExportJob(id, 3)).resolves.toBe('requested');

      const queued = await exports.add('data-export', data);
      await expect(service.cancelExportJob(requireJobId(queued), 3)).resolves.toBe('removed');
      expect(await exports.getJob(requireJobId(queued))).toBeFalsy();
    } finally {
      jest.restoreAllMocks();
      service.clearExportJobCancellationSignal(id);
      await worker.close(true);
      await exports.obliterate({ force: true });
    }
  });

  it.each([
    ['waiting', 'coding-list', 'completed'],
    ['waiting', 'coding-list', 'failed'],
    ['waiting', 'test-results', 'completed'],
    ['waiting', 'test-results', 'failed'],
    ['active', 'coding-list', 'completed'],
    ['active', 'coding-list', 'failed'],
    ['active', 'test-results', 'completed'],
    ['active', 'test-results', 'failed']
  ] as const)('preserves %s %s exports that have %s before cancellation', async (initial, exportType, terminal) => {
    const exports = app.get<Queue>(getQueueToken('data-export'));
    const worker = new Worker('data-export', null, { ...options, autorun: false });
    const data = { workspaceId: 3, exportType, userId: 7 };
    const job = await exports.add('data-export', data, { attempts: 1, removeOnComplete: false, removeOnFail: false });
    const id = requireJobId(job);
    const signal = service.createExportJobCancellationSignal(id);
    const file = { fileId: id, fileName: 'valid.csv' };
    try {
      const token = 'data-export-worker';
      const claim = () => worker.getNextJob(token, { block: false });
      const active = initial === 'active' ? await claim() : undefined;
      const getState = job.getState.bind(job);
      jest.spyOn(job, 'getState').mockImplementationOnce(async () => {
        const state = await getState();
        expect(state).toBe(initial);
        const claimed = active ?? await claim();
        if (!claimed || claimed.id !== id) throw new Error('Expected the worker to claim the export');
        if (terminal === 'completed') await claimed.moveToCompleted(file, token, false);
        else await claimed.moveToFailed(new Error('Export failed'), token, false);
        expect(await getState()).toBe(terminal);
        return state;
      });
      jest.spyOn(exports, 'getJob').mockResolvedValueOnce(job);

      const message = `Job already ${terminal}`;
      if (exportType === 'coding-list') {
        const api = new WorkspaceCodingExportController(
          {} as never, {} as never, {} as never, new CodingExportJobsService(service, {} as never), {} as never, {} as never
        );
        await expect(api.cancelExportJob(3, id)).resolves.toEqual({ success: false, message });
        await expect(api.getExportJobStatus(3, id)).resolves.toMatchObject(
          terminal === 'completed' ? { status: terminal, result: file } : { status: terminal, error: 'Export failed' }
        );
      } else {
        const api = new WorkspaceTestResultsExportController(
          {} as never, service, { getArtifact: async () => file } as never, {} as never, {} as never, {} as never
        );
        await expect(api.cancelExportJob(3, id)).rejects.toMatchObject({ status: 409, message });
        await expect(api.getExportJobStatus(3, id)).resolves.toMatchObject({ status: terminal });
      }
      expect(signal.aborted).toBe(false);
      const stored = await exports.getJob(id);
      expect(await stored?.getState()).toBe(terminal);
      expect(stored?.data).toEqual(data);
      if (terminal === 'completed') expect(stored?.returnvalue).toEqual(file);
      else expect(stored?.failedReason).toBe('Export failed');
    } finally {
      jest.restoreAllMocks();
      service.clearExportJobCancellationSignal(id);
      await worker.close(true);
      await exports.obliterate({ force: true });
    }
  });

  it.each([
    ['waiting', { workspaceId: 4, exportType: 'test-results' }],
    ['waiting', { workspaceId: 3, exportType: 'coding-list' }],
    ['active', { workspaceId: 4, exportType: 'test-results' }],
    ['active', { workspaceId: 3, exportType: 'coding-list' }]
  ] as const)('rechecks %s export ownership and type after a change to %j', async (state, changed) => {
    const exports = app.get<Queue>(getQueueToken('data-export'));
    const worker = new Worker('data-export', null, { ...options, autorun: false });
    const job = await exports.add('data-export', { workspaceId: 3, exportType: 'test-results' });
    const id = requireJobId(job);
    const signal = service.createExportJobCancellationSignal(id);
    try {
      if (state === 'active') await worker.getNextJob('data-export-worker', { block: false });
      const stale = await exports.getJob(id);
      expect(stale?.data).toEqual({ workspaceId: 3, exportType: 'test-results' });
      await job.updateData(changed);
      jest.spyOn(exports, 'getJob').mockResolvedValueOnce(stale);
      await expect(service.cancelExportJob(id, 3, 'test-data')).resolves.toBe('missing');
      expect(signal.aborted).toBe(false);
      expect((await exports.getJob(id))?.data).toEqual(changed);
      expect(await job.getState()).toBe(state);
    } finally {
      jest.restoreAllMocks();
      service.clearExportJobCancellationSignal(id);
      await worker.close(true);
      await exports.obliterate({ force: true });
    }
  });

  it('cancels a database export claimed between reading its state and removing it', async () => {
    const exports = app.get<Queue>(getQueueToken('database-export'));
    const worker = new Worker('database-export', null, { ...options, autorun: false });
    try {
      const job = await exports.add('database-export', { workspaceId: 3, scope: 'workspace', requestedByUserId: 7 });
      const id = requireJobId(job);
      const getState = job.getState.bind(job);
      jest.spyOn(job, 'getState').mockImplementationOnce(async () => {
        const state = await getState();
        expect(state).toBe('waiting');
        await worker.getNextJob('export-worker', { block: false });
        return state;
      });
      jest.spyOn(exports, 'getJob').mockResolvedValueOnce(job);

      await expect(service.cancelWorkspaceJob(3, 'database-export', id)).resolves.toBe(true);
      expect(await getState()).toBe('active');
      expect((await exports.getJob(id))?.data.isCancelled).toBe(true);
    } finally {
      jest.restoreAllMocks();
      await worker.close(true);
      await exports.obliterate({ force: true });
    }
  });

  it('uses the task row for persisted validation jobs and keeps the cleanup reference after deletion', async () => {
    const validationQueue = app.get<Queue>(getQueueToken('validation-task'));
    const legacy = await validationQueue.add('validation-task', { taskId: 71 });
    const conflicting = await validationQueue.add('validation-task', { taskId: 71, workspaceId: 4 });
    const id = requireJobId(legacy);
    validationTasks.find.mockResolvedValue([{ id: 71, workspace_id: 3, status: 'pending' }]);
    try {
      await expect(service.getWorkspaceJob(3, 'validation-task', id)).resolves.toMatchObject({ id });
      await expect(service.getWorkspaceJob(4, 'validation-task', id)).resolves.toBeNull();
      await expect(service.cancelWorkspaceJob(4, 'validation-task', id)).resolves.toBe(false);
      await expect(service.deleteJob('validation-task', requireJobId(conflicting), 4)).resolves.toBe(false);
      const processes = (await workspaceJobs.listProcesses(3)).filter(job => job.queueName === 'validation-task');
      expect(processes).toEqual(expect.arrayContaining([
        expect.objectContaining({ id, data: { taskId: 71 } }),
        expect.objectContaining({ id: conflicting.id, data: { taskId: 71, workspaceId: 3 } })
      ]));
      expect((await workspaceJobs.listProcesses(4)).some(job => job.queueName === 'validation-task')).toBe(false);
      await expect(workspaceJobs.getJobsForWorkspaceDeletion([3])).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ queueName: 'validation-task', workspaceId: 3, id })
      ]));
      const foreignCleanup = await workspaceJobs.getJobsForWorkspaceDeletion([4]);
      expect(foreignCleanup.some(job => job.queueName === 'validation-task')).toBe(false);

      validationTasks.find.mockResolvedValue([]);
      await expect(service.getWorkspaceJob(3, 'validation-task', id)).resolves.toBeNull();
      await expect(workspaceJobs.getJobForWorkspaceDeletionCleanup('validation-task', id)).resolves.toMatchObject({ id });
    } finally {
      validationTasks.find.mockResolvedValue([]);
      await validationQueue.obliterate();
    }
  });

  it('reports a validation waiting for recovery when its active lock is gone', async () => {
    const validationQueue = app.get<Queue>(getQueueToken('validation-task'));
    const worker = new Worker('validation-task', null, { ...options, autorun: false });
    try {
      const submitted = await service.addValidationTaskJob({ taskId: 71 });
      await worker.getNextJob('test-worker', { block: false });
      expect(await submitted.getState()).toBe('active');
      expect(await service.getValidationTaskRecovery([71])).toEqual(new Map());

      const redis = await validationQueue.getBackend().client;
      await redis.runCommand('del', [validationQueue.toKey(`${submitted.id}:lock`)]);
      expect(await submitted.getState()).toBe('active');
      expect(await service.getValidationTaskRecovery([71])).toEqual(new Map([[71, { status: 'pending' }]]));
    } finally {
      await worker.close(true);
      await validationQueue.obliterate({ force: true });
    }
  });

  it('includes prioritized and paused waiting work in ownership/conflict/cancellation checks', async () => {
    await queue.pause();
    const job = await service.addTestPersonCodingJob({ workspaceId: 3, personIds: ['1'], autoCoderRun: 1 }, { priority: 2 });
    expect(await job.getState()).toBe('prioritized');
    expect(await workspaceJobs.getJobsForWorkspaceDeletion([3])).toEqual(expect.arrayContaining([expect.objectContaining({ id: job.id, workspaceId: 3 })]));
    await expect(service.addTestPersonCodingJob({ workspaceId: 3, personIds: ['2'], autoCoderRun: 1 }))
      .rejects.toThrow('already running');
    await expect(service.getWorkspaceJob(4, 'test-person-coding', requireJobId(job))).resolves.toBeNull();
    expect((await workspaceJobs.listProcesses(3))[0].status).toBe('paused');
    await expect(service.checkRedisConnection()).resolves.toMatchObject({
      details: { queueStatus: { jobCounts: { waiting: 0, paused: 1 } } }
    });
    await expect(service.cancelWorkspaceJob(3, 'test-person-coding', requireJobId(job))).resolves.toBe(true);
    expect(await queue.getJob(requireJobId(job))).toBeUndefined();
    const waiting = await service.addTestPersonCodingJob({ workspaceId: 3, personIds: ['1'], autoCoderRun: 1 });
    expect(await waiting.getState()).toBe('waiting');
    expect(await workspaceJobs.getJobsForWorkspaceDeletion([3])).toEqual(expect.arrayContaining([expect.objectContaining({ id: waiting.id, workspaceId: 3 })]));
    expect((await workspaceJobs.listProcesses(3)).some(item => item.id === waiting.id)).toBe(true);
    await queue.resume();
    await waiting.waitUntilFinished(events, 5_000);
  });

  it.each([{}, { priority: 2 }, { delay: 60000 }])('removes only pending jobs owned by the workspace: %j', async opts => {
    await queue.pause();
    const job = await service.addTestPersonCodingJob({ workspaceId: 5, personIds: ['1'], autoCoderRun: 1 }, opts);
    const id = requireJobId(job);
    await expect(service.cancelTestPersonCodingJob(id, 4)).rejects.toMatchObject({ status: 404 });
    await expect(service.cancelTestPersonCodingJob('id', 5)).rejects.toMatchObject({ status: 404 });
    await service.cancelTestPersonCodingJob(id, 5);
    expect(await queue.getJob(id)).toBeUndefined();
    await expect(service.cancelTestPersonCodingJob(id, 5)).rejects.toMatchObject({ status: 404 });
  });

  it('preserves the result when the worker finishes before cancellation', async () => {
    const job = await service.addTestPersonCodingJob({ workspaceId: 5, personIds: ['1'], autoCoderRun: 1 });
    await job.waitUntilFinished(events, 5000);
    const id = requireJobId(job);
    await expect(service.cancelTestPersonCodingJob(id, 5)).rejects.toMatchObject({ status: 409 });
    expect((await queue.getJob(id))?.returnvalue).toEqual(result);
  });

  it('retains normal retry/backoff behavior', async () => {
    run.mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValue(result);
    const job = await service.addTestPersonCodingJob({ workspaceId: 4, personIds: ['1'], autoCoderRun: 1 }, {
      attempts: 3, backoff: { type: 'fixed', delay: 20 }
    });
    await expect(job.waitUntilFinished(events, 5_000)).resolves.toEqual(result);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each(['isPaused', 'isCancelled', 'skipRetries'])('stops retries after another process sets %s on an active job', async flag => {
    let started!: () => void;
    let release!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    run.mockImplementation(async () => {
      started();
      await gate;
      throw new Error('failed after pause');
    });
    const job = await service.addTestPersonCodingJob({ workspaceId: 5, personIds: ['1'], autoCoderRun: 1 }, {
      attempts: 3, backoff: { type: 'fixed', delay: 20 }
    });
    await active;
    try {
      const external = await queue.getJob(requireJobId(job));
      if (!external) throw new Error('Active job is missing');
      await expect(service.cancelTestPersonCodingJob(requireJobId(job), 5)).rejects.toMatchObject({ status: 409 });
      expect((await queue.getJob(requireJobId(job)))?.data.skipRetries).toBeUndefined();
      await external.updateData({ ...external.data, [flag]: true });
    } finally {
      release();
    }
    await expect(job.waitUntilFinished(events, 5_000)).rejects.toThrow('failed after pause');
    expect(run).toHaveBeenCalledTimes(1);
    expect(await (await queue.getJob(requireJobId(job)))?.getState()).toBe('failed');
  });

  it('waits for active work when the Nest context shuts down', async () => {
    let started!: () => void;
    let release!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    @Processor('shutdown-check', { concurrency: 1 })
    class ShutdownWorker extends WorkerHost {
      async process() {
        started();
        await gate;
        return 'completed-before-shutdown';
      }
    }
    const context = await Test.createTestingModule({
      imports: [BullModule.forRoot(options), BullModule.registerQueue({ name: 'shutdown-check' })],
      providers: [ShutdownWorker]
    }).compile();
    await context.init();
    const producer = context.get<Queue>(getQueueToken('shutdown-check'));
    const job = await producer.add('shutdown-check', {});
    const inspect = new Queue('shutdown-check', options);
    let closed = false;
    try {
      await active;
      const closing = context.close().then(() => { closed = true; });
      try {
        await new Promise(resolve => { setTimeout(resolve, 30); });
        expect(closed).toBe(false);
      } finally {
        release();
      }
      await closing;
      const stored = await inspect.getJob(requireJobId(job));
      expect(await stored?.getState()).toBe('completed');
      expect(stored?.returnvalue).toBe('completed-before-shutdown');
    } finally {
      release();
      if (!closed) await context.close();
      await inspect.obliterate();
      await inspect.close();
    }
  });
});
