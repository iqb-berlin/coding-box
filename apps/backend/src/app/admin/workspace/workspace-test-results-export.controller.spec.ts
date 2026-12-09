import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { get, type IncomingMessage, type Server } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { constants, zstdDecompressSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import type { Express } from 'express';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { workspaceExportTicketProvider } from './workspace-download-ticket';
import { WorkspaceTestResultsExportController } from './workspace-test-results-export.controller';
import type { WorkspaceTestResultsService } from '../../database/services/test-results';
import {
  DatabaseExportJobData,
  DatabaseExportJobResult
} from '../database/database-export.processor';
import { JobQueueService } from '../../job-queue/job-queue.service';
import type { CacheService } from '../../cache/cache.service';
import { ExportArtifactService } from '../../database/services/coding/export-artifact.service';
import { JournalService } from '../../database/services/shared';

jest.mock('../../database/services/test-results', () => ({
  WorkspaceTestResultsService: jest.fn()
}));

describe('WorkspaceTestResultsExportController', () => {
  const createTicket = () => workspaceExportTicketProvider.useFactory(new ConfigService({ JWT_SECRET: 'test-secret' }));
  const createController = (
    recordEvent = jest.fn().mockResolvedValue(undefined)
  ) => {
    const jobQueueService = {
      addExportJob: jest.fn().mockResolvedValue({ id: 'export-job-1' })
    } as unknown as JobQueueService;
    const journalService = {
      recordEvent
    } as unknown as JournalService;
    const databaseExportQueue = {
      add: jest.fn().mockResolvedValue({ id: 'database-job-1' }),
      getJobs: jest.fn().mockResolvedValue([])
    } as unknown as Queue<DatabaseExportJobData>;
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      jobQueueService,
      {} as ExportArtifactService,
      journalService,
      databaseExportQueue,
      createTicket()
    );

    return {
      controller,
      databaseExportQueue,
      jobQueueService,
      journalService
    };
  };

  it.each([
    'startWorkspaceDatabaseExportJob',
    'getWorkspaceDatabaseExportJobStatus',
    'prepareDatabaseDownload',
    'availableWorkspaceDatabaseExport',
    'downloadWorkspaceDatabaseExport'
  ] as const)('requires study-manager access for %s', methodName => {
    const handler = WorkspaceTestResultsExportController.prototype[methodName];

    expect(Reflect.getMetadata('accessLevel', handler)).toBe(3);
  });

  it('passes the workspace to export deletion and rejects a job outside that workspace', async () => {
    const deleteExportJob = jest.fn().mockResolvedValue(false);
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      { deleteExportJob } as unknown as JobQueueService,
      {} as ExportArtifactService,
      {} as JournalService,
      {} as Queue<DatabaseExportJobData>,
      createTicket()
    );

    await expect(controller.deleteExportJob(7, '17')).rejects.toThrow('Failed to delete job');
    expect(deleteExportJob).toHaveBeenCalledWith('17', 7);

    deleteExportJob.mockResolvedValue(true);
    await expect(controller.deleteExportJob(7, '18')).resolves.toMatchObject({ success: true });
    expect(deleteExportJob).toHaveBeenLastCalledWith('18', 7);
  });

  it('retains the completed file for repeated downloads and restricts preparation to its owner', async () => {
    const { controller, databaseExportQueue } = createController();
    const filePath = __filename;
    const result = {
      filePath, fileName: 'workspace.sqlite', requestedByUserId: 5, workspaceId: 7, createdAt: Date.now()
    };
    const job = {
      data: { scope: 'workspace', workspaceId: 7, requestedByUserId: 5 }, id: 'job', returnvalue: result, getState: async () => 'completed'
    };
    Object.assign(databaseExportQueue, { getJob: jest.fn().mockResolvedValue(job), getCompleted: jest.fn().mockResolvedValue([job]) });
    const url = '/api/admin/workspace/7/export/sqlite/job/job/download';
    const prepare = { user: { id: '5' }, originalUrl: `${url}/prepare` };
    const response = {
      cookie: jest.fn(), json: jest.fn(), setHeader: jest.fn(), download: jest.fn(), vary: jest.fn()
    };
    await expect(controller.availableWorkspaceDatabaseExport(7, prepare as never)).resolves.toMatchObject({ readyJobId: 'job' });
    await expect(controller.availableWorkspaceDatabaseExport(8, prepare as never)).resolves.not.toHaveProperty('readyJobId');
    await expect(controller.prepareDatabaseDownload(7, 'job', { ...prepare, user: { id: '6' } } as never, response as never))
      .rejects.toMatchObject({ status: 403 });
    await controller.prepareDatabaseDownload(7, 'job', prepare as never, response as never);
    const [key, value] = response.cookie.mock.calls[0];
    const request = { originalUrl: `${url}/file`, get: () => `${key}=${value}`, acceptsEncodings: () => 'identity' };
    await controller.downloadPreparedDatabaseFile(7, 'job', request as never, response as never);
    await controller.downloadPreparedDatabaseFile(7, 'job', request as never, response as never);
    expect(response.download).toHaveBeenCalledTimes(2);
    await expect(controller.downloadPreparedDatabaseFile(7, 'job', { ...request, get: () => '' } as never, response as never))
      .rejects.toMatchObject({ status: 404 });
    result.createdAt = 0;
    await expect(controller.downloadPreparedDatabaseFile(7, 'job', request as never, response as never))
      .rejects.toMatchObject({ status: 404 });
  });

  function requestFile(url: string, headers: Record<string, string>, method = 'GET'): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      get(url, { headers, method }, resolve).on('error', reject);
    });
  }

  describe('SQLite downloads over HTTP', () => {
    let directory: string;
    let original: Buffer;
    let server: Server;
    let base: string;
    let url: string;

    beforeAll(async () => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-sqlite-download-'));
      const filePath = path.join(directory, 'export.sqlite');
      const db = new DatabaseSync(filePath);
      db.exec('CREATE TABLE answers (content BLOB); INSERT INTO answers VALUES (randomblob(4194304)), (zeroblob(524288))');
      db.close();
      original = fs.readFileSync(filePath);
      const result = {
        filePath, fileName: 'export.sqlite', workspaceId: 7, requestedByUserId: 5, createdAt: Date.now()
      };
      const { controller, databaseExportQueue } = createController();
      Object.assign(databaseExportQueue, {
        getJob: async () => ({
          data: { scope: 'workspace', workspaceId: 7 }, returnvalue: result, getState: async () => 'completed'
        })
      });
      const replica = createController();
      Object.assign(replica.databaseExportQueue, { getJob: databaseExportQueue.getJob });
      const app = new ExpressAdapter().getInstance<Express>();
      app.get('/prepare', (req, res) => controller.prepareDatabaseDownload(7, 'job', Object.assign(req, { user: { id: '5' } }), res));
      app.get('/file', (req, res) => replica.controller.downloadPreparedDatabaseFile(7, 'job', req, res));
      app.get('/direct', (req, res) => controller.downloadWorkspaceDatabaseExport(
        7, 'job', Object.assign(req, { user: { id: '5' } }), res
      ));
      server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      url = `${base}/direct`;
    });

    afterAll(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
      fs.rmSync(directory, { recursive: true, force: true });
    });

    it('negotiates browser-compatible compression and preserves the file contents', async () => {
      const response = await requestFile(url, { 'Accept-Encoding': 'gzip, br, ZSTD' });
      const compressed = await buffer(response);
      expect(response.statusCode).toBe(200);
      expect(response.headers).toMatchObject({
        'content-encoding': 'zstd',
        'content-type': 'application/x-sqlite3',
        'content-disposition': expect.stringMatching(/^attachment; filename=(?:"export\.sqlite"|export\.sqlite)$/),
        'cache-control': 'no-store, no-transform',
        'accept-ranges': 'none',
        vary: 'Accept-Encoding'
      });
      expect(response.headers['content-length']).toBeUndefined();
      expect(compressed.length).toBeLessThan(original.length);
      expect(zstdDecompressSync(compressed, {
        params: { [constants.ZSTD_d_windowLogMax]: 23 }
      }).equals(original)).toBe(true);

      const head = await fetch(url, { method: 'HEAD', headers: { 'Accept-Encoding': 'zstd' } });
      expect(head.headers.get('content-encoding')).toBe('zstd');
      expect(head.headers.get('content-length')).toBeNull();
      const fallback = await Promise.all(['gzip', '*', 'zstd;q=0', 'zstd;Q=0', 'identity;q=1, zstd;q=0.2'].map(
        encoding => fetch(url, { headers: { 'Accept-Encoding': encoding } })
      ));
      expect(fallback.map(r => r.headers.get('content-encoding'))).toEqual([null, null, null, null, null]);
      const files = await Promise.all(fallback.map(async r => Buffer.from(await r.arrayBuffer())));
      expect(files.every(file => file.equals(original))).toBe(true);
      const refused = await fetch(url, { headers: { 'Accept-Encoding': 'identity;q=0, zstd;q=0' } });
      expect(refused.status).toBe(406);
    });

    it('preserves the original file validators for identity downloads', async () => {
      const headers = { 'Accept-Encoding': 'identity' };
      const raw = await requestFile(url, headers, 'HEAD');
      expect(raw.statusCode).toBe(200);
      const etag = raw.headers.etag!;
      expect(etag).toBeDefined();
      const unchanged = await requestFile(url, { ...headers, 'If-None-Match': etag });
      expect(unchanged.statusCode).toBe(304);
      expect(await buffer(unchanged)).toHaveLength(0);

      const encoded = await requestFile(url, {
        'Accept-Encoding': 'zstd', 'If-Modified-Since': raw.headers['last-modified']!
      });
      expect(encoded.statusCode).toBe(200);
      expect(encoded.headers.etag).toBeUndefined();
      expect(encoded.headers['last-modified']).toBeUndefined();
      expect(zstdDecompressSync(await buffer(encoded)).equals(original)).toBe(true);
    });

    it.each(['GET', 'HEAD'])('evaluates preconditions before serving a compressed %s', async method => {
      const headers = { 'Accept-Encoding': 'zstd' };
      const otherTag = '"another-representation"';

      const failed = await requestFile(url, { ...headers, 'If-Match': otherTag, 'If-None-Match': '*' }, method);
      expect(failed.statusCode).toBe(412);
      expect(failed.headers['content-encoding']).toBeUndefined();
      expect(await buffer(failed)).toHaveLength(0);

      const unchanged = await requestFile(url, { ...headers, 'If-None-Match': '*', Range: 'bytes=32-' }, method);
      expect(unchanged.statusCode).toBe(304);
      expect(unchanged.headers.vary).toBe('Accept-Encoding');
      expect(await buffer(unchanged)).toHaveLength(0);

      const current = await requestFile(url, { ...headers, 'If-Match': '*', 'If-None-Match': otherTag }, method);
      expect(current.statusCode).toBe(200);
      expect(current.headers['content-encoding']).toBe('zstd');
      expect(current.headers['content-range']).toBeUndefined();
      const body = await buffer(current);
      if (method === 'HEAD') {
        expect(body).toHaveLength(0);
      } else {
        expect(zstdDecompressSync(body).equals(original)).toBe(true);
      }
    });

    it('restarts an interrupted zstd stream and resumes an interrupted identity stream', async () => {
      const prepare = await fetch(`${base}/prepare`);
      const cookie = prepare.headers.getSetCookie()[0].split(';')[0];
      const fileUrl = `${base}/file`;
      const headers = { cookie, 'Accept-Encoding': 'zstd' };
      const compressed = await requestFile(fileUrl, headers);
      expect(compressed.headers['content-encoding']).toBe('zstd');
      const [prefix] = await once(compressed, 'data') as [Buffer];
      compressed.destroy();
      expect(prefix.length).toBeGreaterThan(0);

      const restarted = await requestFile(fileUrl, { ...headers, Range: `bytes=${prefix.length}-` });
      expect(restarted.statusCode).toBe(200);
      expect(restarted.headers['content-encoding']).toBe('zstd');
      expect(restarted.headers['content-range']).toBeUndefined();
      const complete = await buffer(restarted);
      expect(complete.length).toBeGreaterThan(prefix.length);
      expect(zstdDecompressSync(complete).equals(original)).toBe(true);

      const abort = new AbortController();
      const first = await fetch(fileUrl, { headers: { cookie, 'Accept-Encoding': 'identity' }, signal: abort.signal });
      expect(first.status).toBe(200);
      const { value } = await first.body!.getReader().read();
      abort.abort();
      const offset = value!.length;
      expect(offset).toBeLessThan(original.length);
      const rest = await fetch(fileUrl, { headers: { cookie, Range: `bytes=${offset}-`, 'Accept-Encoding': 'identity' } });
      expect(rest.status).toBe(206);
      expect(rest.headers.get('content-encoding')).toBeNull();
      expect(rest.headers.get('content-range')).toBe(`bytes ${offset}-${original.length - 1}/${original.length}`);
      expect(Buffer.concat([value!, Buffer.from(await rest.arrayBuffer())]).equals(original)).toBe(true);
    });
  });

  it('does not expose server file paths in database export job status', async () => {
    const result: DatabaseExportJobResult = {
      filePath: '/server/temp/workspace-7-export.sqlite',
      fileName: 'workspace-7-export.sqlite',
      fileSize: 1024,
      createdAt: 123456789,
      requestedByUserId: 5,
      scope: 'workspace',
      workspaceId: 7
    };
    const job = {
      data: {
        scope: 'workspace',
        workspaceId: 7
      },
      getState: jest.fn().mockResolvedValue('completed'),
      progress: 100,
      updateProgress: jest.fn().mockResolvedValue(100),
      returnvalue: result
    };
    const databaseExportQueue = {
      getJob: jest.fn().mockResolvedValue(job)
    } as unknown as Queue<DatabaseExportJobData>;
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      {} as JobQueueService,
      {} as ExportArtifactService,
      { recordEvent: jest.fn() } as unknown as JournalService,
      databaseExportQueue,
      createTicket()
    );

    const status = await controller.getWorkspaceDatabaseExportJobStatus(7, 'job-1');

    expect(databaseExportQueue.getJob).toHaveBeenCalledWith('job-1');
    expect(status).toEqual({
      status: 'completed',
      progress: 100,
      result: {
        fileName: 'workspace-7-export.sqlite',
        fileSize: 1024,
        createdAt: 123456789,
        requestedByUserId: 5,
        scope: 'workspace',
        workspaceId: 7
      }
    });
    expect(status.result).not.toHaveProperty('filePath');
  });

  it('records a database export audit event when starting a workspace database export job', async () => {
    const { controller, journalService } = createController();

    await controller.startWorkspaceDatabaseExportJob(
      7,
      { user: { id: 5 } } as never
    );

    expect(journalService.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 7,
        actorUserId: 5,
        eventType: 'DATABASE_EXPORT_STARTED',
        entityType: 'workspace',
        result: 'started',
        jobId: 'database-job-1'
      })
    );
  });

  it('records a test-results export audit event when starting a test-results export job', async () => {
    const { controller, journalService } = createController();

    await controller.startExportTestResultsJob(
      7,
      { user: { id: 5 }, headers: { authorization: 'Bearer token' } } as never,
      { groupNames: ['group-a'] }
    );

    expect(journalService.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 7,
        actorUserId: 5,
        eventType: 'TEST_RESULTS_EXPORT_STARTED',
        entityType: 'test-results-export',
        result: 'started',
        jobId: 'export-job-1',
        details: expect.objectContaining({
          exportType: 'test-results',
          hasFilters: true
        })
      })
    );
  });

  it('records a test-logs export audit event when starting a test-logs export job', async () => {
    const { controller, journalService } = createController();

    await controller.startExportTestLogsJob(
      7,
      { user: { id: 5 }, headers: { authorization: 'Bearer token' } } as never,
      { bookletNames: ['booklet-a'] }
    );

    expect(journalService.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 7,
        actorUserId: 5,
        eventType: 'TEST_LOGS_EXPORT_STARTED',
        entityType: 'test-logs-export',
        result: 'started',
        jobId: 'export-job-1',
        details: expect.objectContaining({
          exportType: 'test-logs',
          hasFilters: true
        })
      })
    );
  });

  it('still returns queued job IDs when audit event recording fails', async () => {
    const loggerSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const recordEvent = jest.fn().mockRejectedValue(new Error('journal unavailable'));

    const databaseExport = createController(recordEvent);
    await expect(
      databaseExport.controller.startWorkspaceDatabaseExportJob(
        7,
        { user: { id: 5 } } as never
      )
    ).resolves.toEqual({
      jobId: 'database-job-1',
      message: 'Workspace database export job started successfully.'
    });

    const testResultsExport = createController(recordEvent);
    await expect(
      testResultsExport.controller.startExportTestResultsJob(
        7,
        { user: { id: 5 }, headers: { authorization: 'Bearer token' } } as never
      )
    ).resolves.toEqual({
      jobId: 'export-job-1',
      message: 'Export job started successfully'
    });

    const testLogsExport = createController(recordEvent);
    await expect(
      testLogsExport.controller.startExportTestLogsJob(
        7,
        { user: { id: 5 }, headers: { authorization: 'Bearer token' } } as never
      )
    ).resolves.toEqual({
      jobId: 'export-job-1',
      message: 'Export job started successfully'
    });

    expect(recordEvent).toHaveBeenCalledTimes(3);
    loggerSpy.mockRestore();
  });

  it('cancels active test-results export jobs through the data export queue', async () => {
    const job = {
      id: 'job-1',
      data: {
        workspaceId: 7,
        exportType: 'test-results'
      },
      getState: jest.fn().mockResolvedValue('active')
    };
    const jobQueueService = {
      getExportJob: jest.fn().mockResolvedValue(job),
      markExportJobCancelled: jest.fn().mockResolvedValue(true),
      cancelExportJob: jest.fn().mockResolvedValue(true)
    } as unknown as JobQueueService;
    const exportArtifacts = {
      getArtifact: jest.fn(),
      deleteArtifacts: jest.fn().mockResolvedValue(undefined)
    } as unknown as ExportArtifactService;
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      jobQueueService,
      exportArtifacts,
      { recordEvent: jest.fn() } as unknown as JournalService,
      { getJob: jest.fn() } as unknown as Queue<DatabaseExportJobData>,
      createTicket()
    );

    await expect(controller.cancelExportJob(7, 'job-1')).resolves.toEqual({
      success: true,
      message: 'Export job cancellation requested'
    });
    expect(jobQueueService.markExportJobCancelled).toHaveBeenCalledWith('job-1', 7);
    expect(jobQueueService.cancelExportJob).toHaveBeenCalledWith('job-1', 7);
    expect(exportArtifacts.getArtifact).not.toHaveBeenCalled();
    expect(exportArtifacts.deleteArtifacts).not.toHaveBeenCalled();
  });

  it('does not report successful cancellation when queue cancellation was not accepted', async () => {
    const job = {
      id: 'job-1',
      data: {
        workspaceId: 7,
        exportType: 'test-results'
      },
      getState: jest.fn().mockResolvedValue('active')
    };
    const jobQueueService = {
      getExportJob: jest.fn().mockResolvedValue(job),
      markExportJobCancelled: jest.fn().mockResolvedValue(false),
      cancelExportJob: jest.fn().mockResolvedValue(false)
    } as unknown as JobQueueService;
    const exportArtifacts = {
      getArtifact: jest.fn(),
      deleteArtifacts: jest.fn()
    } as unknown as ExportArtifactService;
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      jobQueueService,
      exportArtifacts,
      { recordEvent: jest.fn() } as unknown as JournalService,
      { getJob: jest.fn() } as unknown as Queue<DatabaseExportJobData>,
      createTicket()
    );

    await expect(controller.cancelExportJob(7, 'job-1')).rejects.toMatchObject({ status: 500 });
    expect(jobQueueService.markExportJobCancelled).toHaveBeenCalledWith('job-1', 7);
    expect(jobQueueService.cancelExportJob).toHaveBeenCalledWith('job-1', 7);
    expect(exportArtifacts.deleteArtifacts).not.toHaveBeenCalled();
  });

  it('does not clean up finished exports when a job completes during cancellation', async () => {
    const job = {
      id: 'job-1',
      data: {
        workspaceId: 7,
        exportType: 'test-results'
      },
      getState: jest.fn()
        .mockResolvedValueOnce('active')
        .mockResolvedValueOnce('completed')
    };
    const jobQueueService = {
      getExportJob: jest.fn().mockResolvedValue(job),
      markExportJobCancelled: jest.fn().mockResolvedValue(true),
      cancelExportJob: jest.fn().mockResolvedValue(true)
    } as unknown as JobQueueService;
    const exportArtifacts = {
      getArtifact: jest.fn(),
      deleteArtifacts: jest.fn()
    } as unknown as ExportArtifactService;
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      jobQueueService,
      exportArtifacts,
      { recordEvent: jest.fn() } as unknown as JournalService,
      { getJob: jest.fn() } as unknown as Queue<DatabaseExportJobData>,
      createTicket()
    );

    await expect(controller.cancelExportJob(7, 'job-1')).resolves.toEqual({
      success: true,
      message: 'Export job cancellation requested'
    });
    expect(jobQueueService.markExportJobCancelled).toHaveBeenCalledWith('job-1', 7);
    expect(jobQueueService.cancelExportJob).toHaveBeenCalledWith('job-1', 7);
    expect(exportArtifacts.deleteArtifacts).not.toHaveBeenCalled();
  });

  it('offers a completed CSV only while its file exists, even if its metadata remains cached', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'test-results-export-'));
    const fileName = 'results.csv';
    const filePath = path.join(directory, fileName);
    const job = {
      id: 'job-1',
      data: { workspaceId: 7, exportType: 'test-results' },
      getState: jest.fn().mockResolvedValue('completed'),
      timestamp: 12345,
      progress: 100
    };
    const artifactService = new ExportArtifactService({
      get: jest.fn().mockResolvedValue({ workspaceId: 7, filePath, fileName }),
      getStrict: jest.fn().mockResolvedValue({ workspaceId: 7, filePath, fileName })
    } as unknown as CacheService, {} as never);
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      {
        getExportJobs: jest.fn().mockResolvedValue([job]),
        getExportJob: jest.fn().mockResolvedValue(job)
      } as unknown as JobQueueService,
      artifactService,
      {} as JournalService,
      {} as Queue<DatabaseExportJobData>,
      createTicket()
    );
    const response = { download: jest.fn() };

    try {
      fs.writeFileSync(filePath, 'response\n1\n');
      await expect(controller.getExportJobs(7)).resolves.toEqual([
        expect.objectContaining({ jobId: 'job-1', status: 'completed' })
      ]);
      await expect(controller.getExportJobStatus(7, 'job-1')).resolves.toMatchObject({ status: 'completed' });
      await controller.downloadExportJobResult(7, 'job-1', response as never);
      expect(response.download).toHaveBeenCalledWith(filePath, fileName);

      fs.unlinkSync(filePath);
      await expect(controller.getExportJobs(7)).resolves.toEqual([]);
      await expect(controller.getExportJobStatus(7, 'job-1')).rejects.toMatchObject({ status: 404 });
      await expect(controller.downloadExportJobResult(7, 'job-1', response as never))
        .rejects.toThrow('Export result not found or expired');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('propagates an artifact-cache read error from completed CSV status requests', async () => {
    const job = {
      id: 'job-1',
      data: { workspaceId: 7, exportType: 'test-results' },
      getState: jest.fn().mockResolvedValue('completed'),
      timestamp: 12345,
      progress: 100
    };
    const error = new Error('Redis temporarily unavailable');
    const artifactService = new ExportArtifactService({
      get: jest.fn().mockResolvedValue(null),
      getStrict: jest.fn().mockRejectedValue(error)
    } as unknown as CacheService, {} as never);
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      {
        getExportJobs: jest.fn().mockResolvedValue([job]),
        getExportJob: jest.fn().mockResolvedValue(job)
      } as unknown as JobQueueService,
      artifactService,
      {} as JournalService,
      {} as Queue<DatabaseExportJobData>,
      createTicket()
    );

    await expect(controller.getExportJobStatus(7, 'job-1')).rejects.toBe(error);
    await expect(controller.getExportJobs(7)).rejects.toBe(error);
  });

  it('reads one CSV job by ID and rejects jobs from other workspaces or export types', async () => {
    const job = {
      id: 'job-1',
      data: { workspaceId: 7, exportType: 'test-logs' },
      getState: jest.fn().mockResolvedValue('active'),
      progress: { percentage: 52 },
      timestamp: 12345
    };
    const getExportJob = jest.fn().mockResolvedValue(job);
    const getArtifact = jest.fn();
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      { getExportJob } as unknown as JobQueueService,
      { getArtifact } as unknown as ExportArtifactService,
      {} as JournalService,
      {} as Queue<DatabaseExportJobData>,
      createTicket()
    );

    await expect(controller.getExportJobStatus(7, 'job-1')).resolves.toMatchObject({
      jobId: 'job-1',
      status: 'active',
      progress: 52,
      exportType: 'test-logs'
    });
    expect(getExportJob).toHaveBeenCalledWith('job-1');
    expect(getArtifact).not.toHaveBeenCalled();
    await expect(controller.getExportJobStatus(8, 'job-1')).rejects.toMatchObject({ status: 404 });
    job.data.exportType = 'item-matrix';
    await expect(controller.getExportJobStatus(7, 'job-1')).rejects.toMatchObject({ status: 404 });
    getExportJob.mockResolvedValue(null);
    await expect(controller.getExportJobStatus(7, 'job-1')).rejects.toMatchObject({ status: 404 });
  });

  it('maps cancelled test-results export jobs in the job list', async () => {
    const activeCancelledJob = {
      id: 'job-1',
      data: {
        workspaceId: 7,
        exportType: 'test-logs',
        isCancelled: true
      },
      timestamp: 123456,
      failedReason: undefined,
      getState: jest.fn().mockResolvedValue('active'),
      progress: {
        percentage: 37.4,
        phase: 'writing',
        processedRows: 12,
        totalRows: 30
      },
      updateProgress: jest.fn().mockResolvedValue({
        percentage: 37.4,
        phase: 'writing',
        processedRows: 12,
        totalRows: 30
      })
    };
    const failedCancelledJob = {
      id: 'job-2',
      data: {
        workspaceId: 7,
        exportType: 'test-results',
        isCancelled: true
      },
      timestamp: 123457,
      failedReason: undefined,
      getState: jest.fn().mockResolvedValue('failed'),
      progress: 52,
      updateProgress: jest.fn().mockResolvedValue(52)
    };
    const completedCancelledJob = {
      id: 'job-3',
      data: {
        workspaceId: 7,
        exportType: 'test-results',
        isCancelled: true
      },
      timestamp: 123458,
      failedReason: undefined,
      getState: jest.fn().mockResolvedValue('completed'),
      progress: 21,
      updateProgress: jest.fn().mockResolvedValue(21)
    };
    const jobQueueService = {
      getExportJobs: jest.fn().mockResolvedValue([
        activeCancelledJob,
        failedCancelledJob,
        completedCancelledJob
      ])
    } as unknown as JobQueueService;
    const controller = new WorkspaceTestResultsExportController(
      {} as WorkspaceTestResultsService,
      jobQueueService,
      {} as ExportArtifactService,
      { recordEvent: jest.fn() } as unknown as JournalService,
      { getJob: jest.fn() } as unknown as Queue<DatabaseExportJobData>,
      createTicket()
    );

    await expect(controller.getExportJobs(7)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          jobId: 'job-1',
          status: 'cancelled',
          progress: 37,
          exportType: 'test-logs'
        }),
        expect.objectContaining({
          jobId: 'job-2',
          status: 'cancelled',
          progress: 52,
          exportType: 'test-results'
        }),
        expect.objectContaining({
          jobId: 'job-3',
          status: 'cancelled',
          progress: 21,
          exportType: 'test-results'
        })
      ])
    );
  });
});
