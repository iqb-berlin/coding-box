import { randomUUID } from 'crypto';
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
import { JobQueueService, TestPersonCodingJobData } from './job-queue.service';
import { jobQueueClientProviders } from './job-queue-client.module';
import { WorkspaceJobService } from './workspace-job.service';
import { AutocoderRunService } from './autocoder-run.service';
import { TestPersonCodingProcessor } from './processors/test-person-coding.processor';
import { CodingResetPreviewProcessor } from './processors/coding-reset-preview.processor';
import { CodingResetPreviewService } from '../database/services/coding/coding-reset-preview.service';
import { createJobQueueOptions, JOB_QUEUE_NAMES } from './job-queue.config';
import { requireJobId, withQueueJobId } from './job-queue.util';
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

  it('hydrates only the requested page despite 500 foreign jobs and reconciles changes', async () => {
    const stats = app.get<Queue>(getQueueToken('coding-statistics'));
    const foreign = await stats.addBulk(Array.from({ length: 500 }, () => ({ name: 'stats', data: { workspaceId: 82 }, opts: withQueueJobId({}, 82) })));
    const owned = await stats.add('stats', { workspaceId: 81 }, { timestamp: 100 });
    const redis = await stats.getBackend().client;
    const opts = await redis.runCommand('hget', [stats.toKey(foreign[0].id!), 'opts']);
    expect(JSON.parse(String(opts))).toMatchObject({ processOwner: 82 });
    const load = jest.spyOn(stats, 'getJob');
    const history = jest.spyOn(stats, 'getJobs');
    const ranges = jest.spyOn(stats, 'getRanges');
    try {
      const first = await workspaceJobs.listProcessPage(81, 0, 1);
      expect(first).toMatchObject({ total: 1, items: [{ id: owned.id }], types: ['coding-statistics'] });
      expect(load.mock.calls).toEqual([[owned.id]]);
      expect(history).not.toHaveBeenCalled();
      await foreign[0].updateProgress(12);
      await owned.updateProgress(37);
      expect(await workspaceJobs.listProcessPage(81, 0, 1)).toMatchObject({
        total: 1, items: [{ id: owned.id, progress: 37 }]
      });
      expect(ranges).toHaveBeenCalledTimes(1);
      expect(load.mock.calls).toEqual([[owned.id], [owned.id]]);
      load.mockClear();
      const upload = {
        queueName: 'test-files-upload', id: 'upload', timestamp: 110, progress: 10, status: 'active' as const
      };
      expect(await workspaceJobs.listProcessPage(81, 0, 1, upload)).toMatchObject({ items: [upload], total: 2 });
      expect(load).not.toHaveBeenCalled();
      expect(ranges).toHaveBeenCalledTimes(1);
      const newer = await stats.add('stats', { workspaceId: 81 }, withQueueJobId({ timestamp: 120 }, 81));
      expect(await workspaceJobs.listProcessPage(81, 1, 1, upload)).toMatchObject({ items: [upload], total: 3 });
      await owned.remove();
      expect(await workspaceJobs.listProcessPage(81, 0, 5)).toMatchObject({ items: [{ id: newer.id }], total: 1 });
      expect(load.mock.calls).toEqual([[newer.id]]);
      // A receipt can be reused after removal without an intermediate lookup.
      await newer.remove();
      await stats.add('stats', { workspaceId: 81 }, withQueueJobId({ jobId: newer.id, timestamp: 140 }, 81));
      const middle = await stats.add('stats', { workspaceId: 81 }, { timestamp: 130 });
      expect(await workspaceJobs.listProcessPage(81, 0, 1)).toMatchObject({
        items: [{ id: newer.id, timestamp: 140 }], total: 2
      });
      expect(await workspaceJobs.listProcessPage(81, 1, 1)).toMatchObject({ items: [{ id: middle.id }] });
    } finally {
      load.mockRestore();
      history.mockRestore();
      ranges.mockRestore();
      await stats.obliterate({ force: true });
    }
  });

  it('keeps equal-timestamp uploads on stable pages when a worker starts the oldest job', async () => {
    const uploads = app.get<Queue>(getQueueToken('test-results-upload'));
    const worker = new Worker(uploads.name, null, { ...options, autorun: false });
    try {
      const jobs = await uploads.addBulk(Array.from({ length: 6 }, (_, index) => ({
        name: uploads.name,
        data: { workspaceId: 83 },
        opts: withQueueJobId({ jobId: `file-${index}`, timestamp: 100 }, 83)
      })));
      const first = await workspaceJobs.listProcessPage(83, 0, 5);
      const active = await worker.getNextJob('test-worker', { block: false });
      expect(active.id).toBe(jobs[0].id);
      const last = await workspaceJobs.listProcessPage(83, 5, 5);

      expect(first.total).toBe(6);
      expect(last.total).toBe(6);
      expect([...first.items, ...last.items].map(job => job.id).sort()).toEqual(jobs.map(job => job.id));
    } finally {
      await worker.close(true);
      await uploads.obliterate({ force: true });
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
