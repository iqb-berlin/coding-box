import { randomUUID } from 'node:crypto';
import fs = require('node:fs');
import * as path from 'node:path';
import Redis from 'ioredis';
import { ConflictException, ExecutionContext } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { Queue, Worker } from 'bullmq';
import { DataSource } from 'typeorm';
import { requestIdMiddleware } from '../http/request-id.middleware';
import { WorkspaceCodingVersionController } from '../admin/workspace/workspace-coding-version.controller';
import { WorkspaceCodingImportController } from '../admin/workspace/workspace-coding-import.controller';
import { AccessLevelGuard } from '../admin/workspace/access-level.guard';
import { WorkspaceGuard } from '../admin/workspace/workspace.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CodingStatisticsService, ExternalCodingImportService } from '../database/services/coding';
import { CodingResetPreviewService } from '../database/services/coding/coding-reset-preview.service';
import { JournalService } from '../database/services/shared';
import { ExternalCodingImportProcessor } from './processors/external-coding-import.processor';
import { WorkspaceTestResultsImportController } from '../admin/workspace/workspace-test-results-import.controller';
import { ResultUploadStagingService, RESULT_UPLOAD_ROOT } from '../admin/workspace/result-upload-staging.service';
import { UploadResultsService } from '../database/services/test-results';
import { CacheService } from '../cache/cache.service';
import { ValidationTask } from '../database/entities/validation-task.entity';
import { Job } from '../database/entities/job.entity';
import Workspace from '../database/entities/workspace.entity';
import { ValidationTaskService } from '../database/services/validation/validation-task.service';
import { JOB_QUEUE_NAMES } from './job-queue.config';
import { createExternalCodingImportFile, externalImportJobId, removeExternalCodingImportFile } from './external-coding-import-file.util';
import { JobQueueService } from './job-queue.service';
import { jobQueueClientProviders } from './job-queue-client.module';

const integration = process.env.POSTGRES_INTEGRATION_TESTS === 'true' && process.env.BULLMQ_TEST_REDIS_PORT ? describe : describe.skip;

integration('Workspace result job starts with two API instances', () => {
  const prefix = `result-job-start-${randomUUID()}`;
  const sources: DataSource[] = [];
  const apps: TestingModule[] = [];
  const uploadData = { resultType: 'responses' as const, overwriteExisting: false };
  const files = ['one.csv', 'two.csv'].map(originalname => ({
    originalname, fieldname: 'files', mimetype: 'text/csv', size: 0, encoding: 'utf8'
  }));

  beforeAll(async () => {
    for (let index = 0; index < 2; index++) {
      const database = await new DataSource({
        type: 'postgres',
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT),
        username: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        database: process.env.POSTGRES_DB,
        entities: [Workspace, Job, ValidationTask],
        extra: { max: 1, connectionTimeoutMillis: 5000 }
      }).initialize();
      sources.push(database);
      const app = await Test.createTestingModule({
        imports: [
          BullModule.forRoot({
            prefix,
            connection: {
              host: process.env.BULLMQ_TEST_REDIS_HOST, port: Number(process.env.BULLMQ_TEST_REDIS_PORT)
            }
          }),
          BullModule.registerQueue(...JOB_QUEUE_NAMES.map(name => ({ name })))
        ],
        providers: [
          ...jobQueueClientProviders,
          { provide: getDataSourceToken(), useValue: database },
          { provide: getRepositoryToken(ValidationTask), useValue: database.getRepository(ValidationTask) }
        ]
      }).compile();
      apps.push(app);
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    for (const name of ['test-results-upload', 'test-person-coding', 'external-coding-import', 'reset-coding-version', 'validation-task']) {
      await apps[0].get<Queue>(getQueueToken(name)).obliterate({ force: true });
    }
  });

  afterAll(async () => {
    await Promise.all(apps.map(app => app.close()));
    await Promise.all(sources.map(source => source.destroy()));
  });

  it('recovers a queued deletion when the admission commit fails and executes it only once', async () => {
    const database = sources[0];
    const [workspace] = await database.query('INSERT INTO workspace (name) VALUES ($1) RETURNING id', [randomUUID()]);
    const remove = jest.fn().mockResolvedValue({ deletedTargetCount: 1 });
    const tasks = new ValidationTaskService(
      database.getRepository(ValidationTask), {} as never, { deleteTestResultsByRequest: remove } as never, apps[0].get(JobQueueService)
    );
    try {
      const transaction = database.transaction.bind(database);
      jest.spyOn(database, 'transaction').mockImplementationOnce((async (run: Parameters<typeof database.transaction>[1]) => (
        transaction(async manager => {
          jest.spyOn(manager.queryRunner!, 'commitTransaction').mockRejectedValueOnce(new Error('commit failed after enqueue'));
          return run(manager);
        })
      )) as typeof database.transaction);
      const task = await tasks.createValidationTask(
        workspace.id, 'deleteTestResults', undefined, undefined, { scope: 'persons', personIds: [1], userId: 1 }
      );
      const queue = apps[1].get<Queue>(getQueueToken('validation-task'));
      expect((await queue.getWaiting()).map(job => job.data.taskId)).toEqual([task.id]);
      expect((await tasks.getValidationTask(task.id)).status).toBe('pending');
      await tasks.processValidationTask(task.id);
      await tasks.processValidationTask(task.id);
      expect(remove).toHaveBeenCalledTimes(1);
      expect((await tasks.getValidationTask(task.id)).status).toBe('completed');
    } finally {
      await database.query('DELETE FROM workspace WHERE id = $1', [workspace.id]);
    }
  });

  it.each(['waiting', 'completed'])('journals one reset when overlapping requests recover a %s job', async state => {
    const recordEvent = jest.fn();
    const controllers = apps.map(app => new WorkspaceCodingVersionController(
      {} as never, { recordEvent } as never, app.get(JobQueueService), {} as never
    ));
    const request = { requestId: randomUUID(), user: { id: '1' } } as never;
    const submit = (index: number) => controllers[index].resetCodingVersion(17, { version: 'v2' }, request);
    const queue = apps[0].get<Queue>(getQueueToken('reset-coding-version'));
    const jobs = apps[0].get(JobQueueService);
    const add = jobs.addResetCodingVersionJob.bind(jobs);
    let otherId: string | undefined;
    // Let the other replica win between the initial receipt lookup and admission.
    jest.spyOn(jobs, 'addResetCodingVersionJob').mockImplementationOnce(async (...args) => {
      otherId = (await submit(1)).jobId;
      if (state === 'completed') {
        const worker = new Worker(queue.name, null, { prefix, connection: queue.opts.connection, autorun: false });
        try {
          const job = await worker.getNextJob('worker', { block: false });
          await job.moveToCompleted({}, 'worker', false);
        } finally { await worker.close(true); }
      }
      return add(...args);
    });
    const { jobId } = await submit(0);
    expect(jobId).toBe(otherId);
    expect(await queue.getJobCountByTypes('waiting', 'completed')).toBe(1);
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ jobId, result: 'started' }));
    await (await queue.getJob(jobId))!.remove();
    expect((await submit(1)).jobId).toBe(jobId);
    expect(recordEvent).toHaveBeenCalledTimes(2);
  });

  it('returns one receipt across two API instances while the first file read is delayed', async () => {
    const redis = new Redis(Number(process.env.BULLMQ_TEST_REDIS_PORT), process.env.BULLMQ_TEST_REDIS_HOST || '127.0.0.1', { keyPrefix: prefix });
    const cache = new CacheService(redis);
    const controllers = apps.map((app, index) => {
      const jobs = app.get(JobQueueService);
      const uploads = new UploadResultsService({} as never, jobs, {} as never, sources[index]);
      const staging = new ResultUploadStagingService(sources[index], cache, jobs);
      return new WorkspaceTestResultsImportController(uploads, cache, jobs, staging);
    });
    const uploadId = randomUUID();
    const directory = path.join(RESULT_UPLOAD_ROOT, uploadId);
    const bytes = Buffer.from('unit,answer\nU1,ä\n');
    const key = `chunked-upload:${uploadId}`;
    const session = {
      uploadId,
      workspaceId: 17,
      resultType: 'responses',
      fileName: 'results.csv',
      mimeType: 'text/csv',
      fileSize: bytes.length,
      tempDir: directory,
      totalChunks: 1,
      receivedChunks: [0]
    };
    let resumeRead!: () => void;
    let notifyRead!: () => void;
    const paused = new Promise<void>(resolve => { notifyRead = resolve; });
    const resume = new Promise<void>(resolve => { resumeRead = resolve; });
    let first: Promise<unknown> | undefined;
    try {
      await fs.promises.mkdir(directory, { recursive: true });
      await fs.promises.writeFile(path.join(directory, 'chunk_000000'), bytes);
      await cache.set(key, session);
      const read = fs.createReadStream;
      jest.spyOn(fs, 'createReadStream').mockImplementationOnce((...args) => {
        const stream = read(...args);
        const iterator = stream[Symbol.asyncIterator]();
        const next = iterator.next.bind(iterator);
        jest.spyOn(iterator, 'next').mockImplementationOnce(async () => {
          notifyRead();
          await resume;
          return next();
        });
        jest.spyOn(stream, Symbol.asyncIterator).mockReturnValue(iterator);
        return stream;
      });

      first = controllers[0].completeChunkedUpload(17, uploadId);
      await paused;
      // The first API has only one pool connection. File I/O must leave it available.
      await expect(sources[0].query('SELECT 1 AS ok')).resolves.toEqual([{ ok: 1 }]);
      const receipt = [{ jobId: `upload-${uploadId}` }];
      await expect(controllers[1].completeChunkedUpload(17, uploadId)).resolves.toEqual(receipt);
      const target = path.join(directory, 'merged.csv');
      expect(await fs.promises.readFile(target)).toEqual(bytes);
      // The worker has already consumed the file when the slower API resumes.
      await fs.promises.unlink(target);
      resumeRead();
      await expect(first).resolves.toEqual(receipt);
      expect(await fs.promises.readdir(directory)).toEqual([]);
      const queue = apps[0].get<Queue>(getQueueToken('test-results-upload'));
      expect((await queue.getWaiting()).map(job => job.id)).toEqual([receipt[0].jobId]);
    } finally {
      resumeRead();
      await first?.catch(() => {});
      await cache.delete(key);
      redis.disconnect();
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  }, 15000);

  it('accepts one HTTP import, returns 409 for a concurrent reset and hands off the staged bytes', async () => {
    const servers = await Promise.all(apps.map(async api => {
      const http = await Test.createTestingModule({
        controllers: [WorkspaceCodingImportController, WorkspaceCodingVersionController],
        providers: [
          { provide: JobQueueService, useValue: api.get(JobQueueService) },
          { provide: JournalService, useValue: { recordEvent: jest.fn() } },
          ...[ExternalCodingImportService, CodingResetPreviewService, CodingStatisticsService, CacheService]
            .map(provide => ({ provide, useValue: {} }))
        ]
      }).overrideGuard(JwtAuthGuard).useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { id: 1 };
          return true;
        }
      }).overrideGuard(WorkspaceGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(AccessLevelGuard)
        .useValue({ canActivate: () => true })
        .compile();
      const server = http.createNestApplication();
      server.use(requestIdMiddleware);
      await server.listen(0, '127.0.0.1');
      return server;
    }));
    const post = async (index: number, route: string, body: object) => fetch(
      `${await servers[index].getUrl()}/admin/workspace/17/coding/${route}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'http-retry' }, body: JSON.stringify(body) }
    );
    const queue = apps[0].get<Queue>(getQueueToken('external-coding-import'));
    const add = queue.add.bind(queue);
    let status: number | undefined;
    let file: string | undefined;
    jest.spyOn(queue, 'add').mockImplementationOnce(async (...args) => {
      file = args[1].tempFilePath;
      status = (await post(1, 'reset-version', { version: 'v2' })).status;
      return add(...args);
    });
    try {
      const payload = { file: Buffer.from('synthetic').toString('base64'), fileName: 'codes.csv' };
      const response = await post(0, 'external-coding-import/apply', payload);
      expect(response.status).toBe(202);
      expect(status).toBe(409);
      const { jobId } = await response.json() as { jobId: string };
      const repeated = await post(1, 'external-coding-import/apply', payload);
      expect(await repeated.json()).toEqual({ jobId });
      expect(await queue.getWaitingCount()).toBe(1);
      const job = await apps[1].get(JobQueueService).getExternalCodingImportJob(jobId);
      const importExternalCoding = jest.fn().mockResolvedValue({
        processedRows: 1, updatedRows: 1, errors: [], affectedRows: []
      });
      const processor = new ExternalCodingImportProcessor({ importExternalCoding } as never, { set: jest.fn() } as never);
      await processor.processWorkspaceJob(job!);
      expect(importExternalCoding).toHaveBeenCalledWith(17, expect.objectContaining(payload), expect.any(Function), 1);
      expect(fs.existsSync(path.dirname(file!))).toBe(false);
      await job!.remove();
      const reset = await post(1, 'reset-version', { version: 'v2' });
      expect(reset.status).toBe(201);
      const second = await post(0, 'reset-version', { version: 'v2' });
      expect(await second.json()).toEqual(await reset.json());
      expect((await post(0, 'reset-version', { version: 'v1' })).status).toBe(409);
    } finally {
      if (file) removeExternalCodingImportFile(file);
      await Promise.all(servers.map(server => server.close()));
    }
  }, 15000);

  it.each(['reset', 'import'])('serializes competing writes during and after %s admission', async first => {
    const api = apps[0].get(JobQueueService);
    const other = apps[1].get(JobQueueService);
    const reset = (jobs: JobQueueService, workspaceId: number) => jobs.addResetCodingVersionJob({ workspaceId, version: 'v2' });
    const importCodes = (jobs: JobQueueService, workspaceId: number) => jobs.addExternalCodingImportJob({
      workspaceId, requestedByUserId: 1, fileName: 'codes.csv', tempFilePath: 'unused'
    });
    const [start, compete] = first === 'reset' ? [reset, importCodes] : [importCodes, reset];
    const queue = apps[0].get<Queue>(getQueueToken(first === 'reset' ? 'reset-coding-version' : 'external-coding-import'));
    const add = queue.add.bind(queue);
    jest.spyOn(queue, 'add').mockImplementationOnce(async (...args) => {
      await expect(compete(other, 17)).rejects.toBeInstanceOf(ConflictException);
      await expect(compete(other, 18)).resolves.toBeDefined();
      return add(...args);
    });
    const admitted = await start(api, 17);
    await expect(compete(other, 17)).rejects.toBeInstanceOf(ConflictException);
    await expect(start(other, 17)).rejects.toBeInstanceOf(ConflictException);
    await admitted.remove();
    await expect(compete(other, 17)).resolves.toBeDefined();
  });

  it('cleans up a waiting import cancelled on another API instance', async () => {
    const file = createExternalCodingImportFile(Buffer.from('synthetic'));
    try {
      const job = await apps[0].get(JobQueueService).addExternalCodingImportJob({
        workspaceId: 7, requestedByUserId: 1, tempFilePath: file, fileName: 'codes.csv'
      });
      expect(job.id).toBe(externalImportJobId(file));
      expect(await apps[1].get(JobQueueService).cancelWorkspaceJob(7, 'external-coding-import', job.id!)).toBe(true);
      expect(fs.existsSync(path.dirname(file))).toBe(false);
    } finally { removeExternalCodingImportFile(file); }
  });

  it('isolates the replacement file and result when an import receipt is reused during cleanup', async () => {
    const connection = { host: process.env.BULLMQ_TEST_REDIS_HOST, port: Number(process.env.BULLMQ_TEST_REDIS_PORT) };
    const redis = new Redis({ ...connection, keyPrefix: prefix });
    const cache = new CacheService(redis);
    const worker = new Worker('external-coding-import', null, { prefix, connection, autorun: false });
    const jobs = apps[0].get(JobQueueService);
    const result = {
      message: 'done', processedRows: 5, updatedRows: 5, errors: [], affectedRows: []
    };
    const importService = {
      importExternalCoding: jest.fn().mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, updatedRows: 0 })
    } as unknown as ExternalCodingImportService;
    const controller = new WorkspaceCodingImportController(importService, jobs, cache);
    const processor = new ExternalCodingImportProcessor(importService, cache);
    const submit = () => controller.applyExternalCodingImport(17, {
      file: Buffer.from('synthetic').toString('base64'), fileName: 'codes.csv'
    }, { user: { id: 1 }, requestId: 'retry' });
    const run = async () => {
      const job = await worker.getNextJob('worker', { block: false });
      const summary = await processor.processWorkspaceJob(job);
      await job.moveToCompleted(summary, 'worker', false);
      return job;
    };
    let key: string | undefined;
    try {
      const receipt = await submit();
      key = `external-coding-import-result:${receipt.jobId}`;
      const old = await run();
      await expect(controller.getExternalCodingImportResult(17, receipt.jobId)).resolves.toEqual(result);
      // Redis removes the old job before the first API gets its reply. A second API
      // can already reuse the receipt while the old file cleanup is still pending.
      const other = apps[1].get(JobQueueService);
      const queue = apps[1].get<Queue>(getQueueToken('external-coding-import'));
      const completed = (await queue.getJob(receipt.jobId))!;
      const remove = completed.remove.bind(completed);
      let retry: { jobId: string } | undefined;
      jest.spyOn(completed, 'remove').mockImplementationOnce(async () => {
        await remove();
        retry = await submit();
      });
      jest.spyOn(queue, 'getJob').mockResolvedValueOnce(completed);
      expect(await other.cancelWorkspaceJob(17, 'external-coding-import', receipt.jobId)).toBe(true);
      expect(retry).toEqual(receipt);
      await expect(controller.getExternalCodingImportResult(17, receipt.jobId)).rejects.toMatchObject({ status: 404 });
      jest.spyOn(cache, 'set').mockResolvedValueOnce(false);
      const current = await run();
      expect(current.data.importRunId).not.toEqual(old.data.importRunId);
      expect(current.data.tempFilePath).not.toEqual(old.data.tempFilePath);
      expect(importService.importExternalCoding).toHaveBeenCalledTimes(2);
      await expect(controller.getExternalCodingImportResult(17, receipt.jobId)).rejects.toMatchObject({ status: 404 });
    } finally {
      if (key) await cache.delete(key);
      redis.disconnect();
      await worker.close(true);
    }
  });

  it('blocks a reset during an admitted result upload, independently of start order', async () => {
    const api = apps[0].get(JobQueueService);
    const other = apps[1].get(JobQueueService);
    const [upload] = await api.addUploadJobs({ workspaceId: 17, ...uploadData }, [files[0]]);
    await expect(other.addResetCodingVersionJob({ workspaceId: 17, version: 'v2' })).rejects.toBeInstanceOf(ConflictException);
    await upload.remove();
    await other.addResetCodingVersionJob({ workspaceId: 17, version: 'v2' });
    await expect(api.addUploadJobs({ workspaceId: 17, ...uploadData }, files)).rejects.toBeInstanceOf(ConflictException);
  });

  it('admits a later request when Redis rejects the enqueue', async () => {
    const queue = apps[0].get<Queue>(getQueueToken('test-results-upload'));
    jest.spyOn(queue, 'addBulk').mockRejectedValueOnce(new Error('enqueue failed'));
    await expect(apps[0].get(JobQueueService).addUploadJobs({ workspaceId: 17, ...uploadData }, files))
      .rejects.toThrow('enqueue failed');
    await expect(apps[1].get(JobQueueService).addTestPersonCodingJob({
      workspaceId: 17, personIds: ['1'], autoCoderRun: 1
    })).resolves.toHaveProperty('id');
  });

  it.each(['upload', 'coding'] as const)('admits only the first request while %s is being enqueued', async first => {
    const firstApi = apps[0].get(JobQueueService);
    const otherApi = apps[1].get(JobQueueService);
    const upload = (api: JobQueueService, workspaceId: number) => api.addUploadJobs({ workspaceId, ...uploadData }, files);
    const coding = (api: JobQueueService, workspaceId: number) => api.addTestPersonCodingJob({ workspaceId, personIds: ['1'], autoCoderRun: 1 });
    const competingStart = first === 'upload' ? coding : upload;
    const queue = apps[0].get<Queue>(getQueueToken(first === 'upload' ? 'test-results-upload' : 'test-person-coding'));
    // Let a second API attempt both workspaces after the checks and before Redis receives the winning job.
    const beforeEnqueue = jest.fn(async () => {
      await expect(competingStart(otherApi, 17)).rejects.toBeInstanceOf(ConflictException);
      await expect(competingStart(otherApi, 18)).resolves.toBeDefined();
    });
    if (first === 'upload') {
      const add = queue.addBulk.bind(queue);
      jest.spyOn(queue, 'addBulk').mockImplementationOnce(async jobs => {
        await beforeEnqueue();
        return add(jobs);
      });
      const jobs = await firstApi.addUploadJobs({ workspaceId: 17, ...uploadData }, files, { jobIdForFile: file => `multipart-${file.originalname}` });
      expect(jobs.map(job => job.id)).toEqual(['multipart-one.csv', 'multipart-two.csv']);
    } else {
      const add = queue.add.bind(queue);
      jest.spyOn(queue, 'add').mockImplementationOnce(async (...args) => {
        await beforeEnqueue();
        return add(...args);
      });
      await coding(firstApi, 17);
    }
    expect(beforeEnqueue).toHaveBeenCalledTimes(1);
    await expect(competingStart(otherApi, 17)).rejects.toBeInstanceOf(ConflictException);
    const admitted = await queue.getJobs(['waiting']);
    expect(admitted.map(job => job.data.workspaceId)).toEqual(first === 'upload' ? [17, 17] : [17]);
    for (const job of admitted) await job.remove();
    await expect(competingStart(otherApi, 17)).resolves.toBeDefined();
  });
});
