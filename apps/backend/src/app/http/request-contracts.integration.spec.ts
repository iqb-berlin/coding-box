import Ajv from 'ajv';
import { ExecutionContext, INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SchemaObject, SwaggerModule } from '@nestjs/swagger';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CodingExportJobsService } from '../admin/workspace/coding-export-jobs.service';
import { WorkspaceSettingsService } from '../workspace/workspace-settings.service';
import { WorkspaceFilesController } from '../admin/workspace/workspace-files.controller';
import { WorkspaceTestResultsExportController } from '../admin/workspace/workspace-test-results-export.controller';
import { WorkspaceCodingJobController } from '../admin/workspace/workspace-coding-job.controller';
import { BullJobManagementService } from '../database/services/jobs';
import { CodingStatisticsService } from '../database/services/coding';
import { WorkspaceFilesService } from '../database/services/workspace';
import { WorkspaceController } from '../admin/workspace/workspace.controller';
import { WorkspaceCodingExportController } from '../admin/workspace/workspace-coding-export.controller';
import { JobQueueService } from '../job-queue/job-queue.service';
import { WorkspaceCodingCodebookController } from '../admin/workspace/workspace-coding-codebook.controller';
import { WorkspaceSettingsController } from '../workspace/workspace-settings.controller';
import { Setting } from '../database/entities/setting.entity';
import { WorkspaceCoreService } from '../database/services/workspace/workspace-core.service';
import { CacheService } from '../cache/cache.service';
import { AdminGuard } from '../admin/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkspaceGuard } from '../admin/workspace/workspace.guard';
import { AccessLevelGuard } from '../admin/workspace/access-level.guard';
import { GlobalHttpExceptionFilter } from './global-http-exception.filter';
import { createRequestValidationPipe } from './request-validation';

describe('Workspace request contracts over HTTP', () => {
  let app: INestApplication;
  let baseUrl: string;
  let log: jest.SpyInstance;
  const exportJob = jest.fn();
  const cancelExportJob = jest.fn();
  const codingStatus = jest.fn();
  const jobAction = jest.fn(async () => ({ success: true, message: 'Applied' }));
  const repository = {
    findOne: jest.fn().mockResolvedValue({ id: 47, name: 'Original' }),
    save: jest.fn(async value => value)
  };

  beforeAll(async () => {
    const settings = {
      findOne: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue({ affected: 0 }),
      manager: {}
    };
    settings.manager = { transaction: async callback => callback({ getRepository: () => settings }) };
    const manager = {
      findOne: repository.findOne,
      save: jest.fn(async (_entity, value) => repository.save(value)),
      getRepository: () => ({ create: value => value, save: async value => value })
    };
    const core = new WorkspaceCoreService(repository as never, {
      transaction: async callback => callback(manager)
    } as never, {
      delete: jest.fn()
    } as never, {} as never, {} as never);
    const builder = Test.createTestingModule({
      controllers: [WorkspaceController, WorkspaceSettingsController, WorkspaceCodingCodebookController, WorkspaceCodingExportController,
        WorkspaceFilesController, WorkspaceTestResultsExportController, WorkspaceCodingJobController],
      providers: [
        WorkspaceSettingsService,
        CodingExportJobsService,
        { provide: CodingStatisticsService, useValue: { getJobStatus: codingStatus, cancelJob: jobAction, deleteJob: jobAction } },
        { provide: BullJobManagementService, useValue: { pauseJob: jobAction, resumeJob: jobAction, restartJob: jobAction } },
        { provide: WorkspaceFilesService, useValue: { findFiles: async () => [[], 0, []] } },
        {
          provide: JobQueueService,
          useValue: {
            getExportJob: exportJob,
            cancelExportJob,
            getCodebookGenerationJob: jest.fn().mockRejectedValue(new Error('EACCES: /srv/private/codebook.docx'))
          }
        },
        { provide: getRepositoryToken(Setting), useValue: settings },
        { provide: WorkspaceCoreService, useValue: core },
        {
          provide: CacheService,
          useValue: {
            get: jest.fn().mockRejectedValue(new Error('EACCES: /srv/private/codebook.docx'))
          }
        }
      ]
    }).useMocker(() => ({}));
    [AdminGuard, JwtAuthGuard, WorkspaceGuard, AccessLevelGuard].forEach(guard => {
      builder.overrideGuard(guard).useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { id: 7 };
          return true;
        }
      });
    });
    const module = await builder.compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(createRequestValidationPipe());
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  beforeEach(() => {
    cancelExportJob.mockReset().mockRejectedValue(new Error('EACCES: /srv/private/export.zip'));
    exportJob.mockReset().mockRejectedValue(new Error('EACCES: /srv/private/export.zip'));
  });

  afterAll(async () => { await app.close(); log.mockRestore(); });

  it.each([{}, { name: 'Updated' }, { id: 0 }, { id: 1.5 }])('rejects invalid workspace IDs before persistence: %j', async payload => {
    repository.save.mockClear();
    const response = await fetch(`${baseUrl}/api/admin/workspace`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    expect(response.status).toBe(400);
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('persists a partial workspace update with its ID', async () => {
    const response = await fetch(`${baseUrl}/api/admin/workspace`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 47, name: 'Updated' })
    });
    expect(response.status).toBe(200);
    expect(repository.save).toHaveBeenCalledWith({ id: 47, name: 'Updated' });
  });

  it.each(['PUT', 'DELETE'])('returns 404 for missing settings with %s', async method => {
    const response = await fetch(`${baseUrl}/api/workspace/47/settings/workspace-47-missing`, {
      method, ...(method === 'PUT' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: '{}' }) } : {})
    });
    expect(response.status).toBe(404);
  });

  it('sanitizes codebook status errors instead of returning a successful error object', async () => {
    const response = await fetch(`${baseUrl}/api/admin/workspace/47/coding/codebook/job/probe`);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ message: 'Internal server error' });
  });

  it('sanitizes download errors through the global filter', async () => {
    const response = await fetch(`${baseUrl}/api/admin/workspace/47/coding/codebook/job/probe/download`);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.message).toBe('Internal server error');
    expect(body.requestId).toEqual(expect.any(String));
    expect(JSON.stringify(body)).not.toMatch(/EACCES|\/srv\/private/);
  });

  it.each([
    ['GET', '/coding/export/job/probe'],
    ['GET', '/coding/export/job/probe/download'],
    ['DELETE', '/coding/export/job/probe'],
    ['POST', '/coding/export/job/probe/cancel']
  ])('sanitizes unexpected export errors with %s %s', async (method, path) => {
    const response = await fetch(`${baseUrl}/api/admin/workspace/47${path}`, { method });
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.message).toBe('Internal server error');
    expect(JSON.stringify(body)).not.toMatch(/EACCES|\/srv\/private/);
  });

  it.each([
    ['', 1, 20], ['?page=2&limit=5', 2, 5], ['?page=0&limit=10001', 1, 10000]
  ])('returns numeric pagination for files%s', async (query, page, limit) => {
    const response = await fetch(`${baseUrl}/api/admin/workspace/47/files${query}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ page, limit });
  });

  it.each(['cancel', 'delete', 'restart', 'pause', 'resume'])('rejects GET for job action %s', async action => {
    const response = await fetch(`${baseUrl}/api/admin/workspace/47/coding/job/17/${action}`);
    expect(response.status).toBe(404);
  });

  it.each([
    ['DELETE', ''], ['POST', '/cancel'], ['POST', '/pause'], ['POST', '/resume'], ['POST', '/restart']
  ])('executes job command %s job/17%s in its workspace', async (method, suffix) => {
    jobAction.mockClear();
    const response = await fetch(`${baseUrl}/api/admin/workspace/47/coding/job/17${suffix}`, { method });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
    expect(jobAction).toHaveBeenCalledWith('17', 47);
  });

  it.each([200, 404, 409, 500])('matches the OpenAPI response for export cancellation with status %i', async status => {
    if (status === 404) cancelExportJob.mockResolvedValue('missing');
    if (status === 409) cancelExportJob.mockResolvedValue('completed');
    if (status === 200) cancelExportJob.mockResolvedValue('requested');
    const route = '/api/admin/workspace/{workspace_id}/results/export/jobs/{jobId}/cancel';
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    const expected = document.paths[route].post?.responses[status];
    if (!expected || '$ref' in expected) throw new Error('Missing OpenAPI response');
    const schema = expected.content?.['application/json']?.schema;
    if (!schema) throw new Error('Missing response schema');

    const response = await fetch(baseUrl + route.replace('{workspace_id}', '47').replace('{jobId}', '17'), { method: 'POST' });
    const body = await response.json();
    expect(response.status).toBe(status);
    expect(new Ajv().validate(schema, body)).toBe(true);
    if (status === 200) expect(body.success).toBe(true);
    else expect(body.statusCode).toBe(status);
  });

  it('distinguishes a missing coding job from an unavailable job store', async () => {
    const url = `${baseUrl}/api/admin/workspace/47/coding/job/17`;
    codingStatus.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Redis offline'));
    expect((await fetch(url)).status).toBe(404);
    const failed = await fetch(url);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ statusCode: 500, message: 'Internal server error' });
  });

  it('documents the same required ID and bounds as runtime validation', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    const body = document.paths['/api/admin/workspace'].patch?.requestBody;
    if (!body || '$ref' in body) throw new Error('Missing workspace request schema');
    const schema = body.content['application/json'].schema as SchemaObject;
    expect(schema.required).toContain('id');
    expect(schema.required).not.toContain('name');
    expect(schema.properties?.id).toEqual({ type: 'integer', minimum: 1 });
  });
});
