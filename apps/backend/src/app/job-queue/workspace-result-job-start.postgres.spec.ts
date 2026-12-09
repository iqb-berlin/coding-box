import { randomUUID } from 'node:crypto';
import fs = require('node:fs');
import * as path from 'node:path';
import Redis from 'ioredis';
import { ConflictException } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { WorkspaceTestResultsImportController } from '../admin/workspace/workspace-test-results-import.controller';
import { ResultUploadStagingService, RESULT_UPLOAD_ROOT } from '../admin/workspace/result-upload-staging.service';
import { UploadResultsService } from '../database/services/test-results';
import { CacheService } from '../cache/cache.service';
import { ValidationTask } from '../database/entities/validation-task.entity';
import { JOB_QUEUE_NAMES } from './job-queue.config';
import { JobQueueService } from './job-queue.service';
import { WorkspaceJobService, workspaceJobQueuesProvider } from './workspace-job.service';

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
          JobQueueService, WorkspaceJobService, workspaceJobQueuesProvider,
          { provide: getDataSourceToken(), useValue: database },
          { provide: getRepositoryToken(ValidationTask), useValue: {} }
        ]
      }).compile();
      apps.push(app);
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    for (const name of ['test-results-upload', 'test-person-coding']) {
      await apps[0].get<Queue>(getQueueToken(name)).obliterate({ force: true });
    }
  });

  afterAll(async () => {
    await Promise.all(apps.map(app => app.close()));
    await Promise.all(sources.map(source => source.destroy()));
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
