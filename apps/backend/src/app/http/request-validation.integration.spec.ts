import {
  BadRequestException,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  INestApplication,
  Logger,
  NotFoundException,
  Query
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json } from 'express';
import { CodingJobController } from '../admin/coding-job/coding-job.controller';
import { WsgCodingJobController } from '../wsg-admin/coding-job/coding-job.controller';
import { VariableBundleController } from '../admin/variable-bundle/variable-bundle.controller';
import { WorkspaceTestResultsImportController } from '../admin/workspace/workspace-test-results-import.controller';
import { CacheService } from '../cache/cache.service';
import { WorkspaceUsersController } from '../admin/workspace/workspace-users.controller';
import { WorkspaceUsersService } from '../database/services/workspace/workspace-users.service';
import { UsersController } from '../admin/users/users.controller';
import { WorkspaceCodingStatisticsController } from '../admin/workspace/workspace-coding-statistics.controller';
import { WorkspaceCodingAnalysisController } from '../admin/workspace/workspace-coding-analysis.controller';
import { CodingAnalysisService } from '../database/services/coding/coding-analysis.service';
import { WorkspaceTestCenterController } from '../admin/workspace/workspace-test-center.controller';
import { AccessLevelGuard } from '../admin/workspace/access-level.guard';
import { DistributionPreviewLimiterService } from '../admin/workspace-coding/distribution-preview-limiter.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WorkspaceGuard } from '../admin/workspace/workspace.guard';
import { CodingJobService, VariableBundleService } from '../database/services/coding';
import { UsersService } from '../database/services/users';
import { TestcenterService } from '../database/services/test-results';
import { createRequestValidationPipe } from './request-validation';
import { GlobalHttpExceptionFilter } from './global-http-exception.filter';

const readQuery = jest.fn((threshold: unknown, enabled: unknown) => ({ threshold, enabled }));

@Controller('validation-probe')
class PrimitiveQueryController {
  @Get()
  read(@Query('threshold') threshold: number, @Query('enabled') enabled: boolean) {
    return readQuery(threshold, enabled);
  }
}

describe('HTTP request validation and exception handling', () => {
  let app: INestApplication;
  let baseUrl: string;
  const codingJobs = {
    createCodingJob: jest.fn(),
    deleteCodingJobs: jest.fn().mockResolvedValue({ success: true }),
    createDistributedCodingJobs: jest.fn(),
    calculateDistribution: jest.fn()
  };
  const uploadCache = { set: jest.fn() };
  const bundles = { createVariableBundle: jest.fn() };
  const users = { updateUsersAccess: jest.fn() };
  const testcenter = { getTestgroups: jest.fn(), importWorkspaceFiles: jest.fn() };
  const analysis = { saveAggregationSettings: jest.fn() };
  let logError: jest.SpyInstance;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        CodingJobController,
        WsgCodingJobController,
        VariableBundleController,
        UsersController,
        WorkspaceUsersController,
        WorkspaceTestResultsImportController,
        PrimitiveQueryController,
        WorkspaceCodingStatisticsController,
        WorkspaceTestCenterController,
        WorkspaceCodingAnalysisController
      ],
      providers: [
        { provide: CodingJobService, useValue: codingJobs },
        { provide: VariableBundleService, useValue: bundles },
        { provide: UsersService, useValue: users },
        { provide: CacheService, useValue: uploadCache },
        { provide: WorkspaceUsersService, useValue: { findCoders: jest.fn().mockRejectedValue(new Error('Database private detail')) } },
        { provide: TestcenterService, useValue: testcenter },
        { provide: CodingAnalysisService, useValue: analysis },
        {
          provide: DistributionPreviewLimiterService,
          useValue: { run: (callback: () => Promise<unknown>) => callback() }
        }
      ]
    })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { id: 7 };
          return true;
        }
      })
      .overrideGuard(WorkspaceGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AccessLevelGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.use(json({ limit: '1kb' }));
    app.setGlobalPrefix('api');
    app.useGlobalPipes(createRequestValidationPipe());
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    codingJobs.createCodingJob.mockResolvedValue({ id: 124 });
    codingJobs.createDistributedCodingJobs.mockResolvedValue({ success: true, jobsCreated: 1, jobs: [] });
    codingJobs.calculateDistribution.mockResolvedValue({ distribution: {} });
    bundles.createVariableBundle.mockResolvedValue({ id: 12, variables: [] });
    users.updateUsersAccess.mockResolvedValue(true);
  });

  afterAll(async () => {
    logError?.mockRestore();
    await app?.close();
  });

  function post(route: string, payload: unknown, method = 'POST'): Promise<Response> {
    return fetch(`${baseUrl}/api/${route}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  it.each([
    { name: 123, assignedCoders: 'not-an-array', showScore: 'yes' },
    { name: 'Job', assignedCoders: ['7'] },
    { name: 'Job', assignedCoders: [1.5] },
    { name: 'Job', assignedCoders: [0] },
    { name: 'Job', variableBundleIds: [-1] },
    { name: 'Job', missings_profile_id: 1.5 },
    { name: 'Job', durationSeconds: 0 },
    { name: 'Job', maxCodingCases: -1 },
    { name: 'Job', maxCodingCases: 1.5 },
    { name: 'Job', doubleCodingAbsolute: -1 },
    { name: 'Job', doubleCodingPercentage: 150 },
    { name: 'Job', doubleCodingPercentage: -1 },
    { name: 'Job', variables: [{ unitName: 'U1', variableId: 12 }] },
    { name: 'Job', status: 'unrecognized' },
    null, [], [{ name: 'Job' }], 'Job', 1, true
  ])('rejects malformed coding job DTOs before invoking the service: %j', async payload => {
    const response = await post('admin/workspace/47/coding-job', payload);
    expect(response.status).toBe(400);
    expect(codingJobs.createCodingJob).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects unusable upload sizes before creating a session: %j', async fileSize => {
    const response = await post('admin/workspace/47/upload/results/responses/init', {
      fileName: 'responses.csv', mimeType: 'text/csv', fileSize
    });
    expect(response.status).toBe(400);
    expect(uploadCache.set).not.toHaveBeenCalled();
  });

  it.each([{}, { ids: '23' }, { ids: ['23'] }, { ids: [1.5] }, { ids: [0] }, []])(
    'rejects malformed bulk-delete bodies before mutation: %j', async payload => {
      const response = await post('wsg-admin/workspace/47/coding-job/bulk-delete', payload);
      expect(response.status).toBe(400);
      expect(codingJobs.deleteCodingJobs).not.toHaveBeenCalled();
    }
  );

  it('retains workspace and actor context for valid bulk deletes', async () => {
    const response = await post('wsg-admin/workspace/47/coding-job/bulk-delete', { ids: [23] });
    expect(response.status).toBe(201);
    expect(codingJobs.deleteCodingJobs).toHaveBeenCalledWith(47, [23], 7);
  });

  it('retains valid payloads', async () => {
    const payload = {
      name: 'Job',
      assignedCoders: [7],
      showScore: false,
      variables: [{ unitName: 'U1', variableId: 'V1' }]
    };
    const response = await post('admin/workspace/47/coding-job', payload);
    expect(response.status).toBe(201);
    expect(codingJobs.createCodingJob).toHaveBeenCalledWith(47, payload, 7);
  });

  it('documents the same coding job numeric bounds that runtime validation enforces', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    const schema = document.components?.schemas?.CreateCodingJobDto;
    if (!schema || '$ref' in schema) throw new Error('Missing coding job schema');
    expect(schema.properties?.assignedCoders).toMatchObject({
      type: 'array', items: { type: 'integer', minimum: 1, maximum: 2147483647 }
    });
    expect(schema.properties?.maxCodingCases).toMatchObject({ type: 'integer', minimum: 1 });
    expect(schema.properties?.doubleCodingPercentage).toMatchObject({ minimum: 0, maximum: 100 });
  });

  it('preserves the zero profile sentinel used by existing clients', async () => {
    const payload = { name: 'Job', missings_profile_id: 0 };
    expect((await post('admin/workspace/47/coding-job', payload)).status).toBe(201);
    expect(codingJobs.createCodingJob).toHaveBeenCalledWith(47, payload, 7);
  });

  function distributionPayload(maxCodingCases: unknown) {
    return {
      selectedVariables: [{ unitName: 'U1', variableId: 'V1' }],
      selectedCoders: [{ id: 7, name: 'Coder', username: 'coder' }],
      doubleCodingAbsolute: 0,
      doubleCodingPercentage: 0,
      caseOrderingMode: 'continuous',
      maxCodingCases
    };
  }

  it.each([null, 100, undefined])('creates distributed jobs with the frontend case limit %j', async maxCodingCases => {
    const payload = distributionPayload(maxCodingCases);
    const response = await post('admin/workspace/47/coding/create-distributed-jobs', payload);
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ success: true, jobsCreated: 1, jobs: [] });
    expect(codingJobs.createDistributedCodingJobs).toHaveBeenCalledWith(
      47, JSON.parse(JSON.stringify(payload)), undefined, 7
    );
  });

  it.each([null, 100, undefined])('previews distribution with case limit %j', async maxCodingCases => {
    const payload = distributionPayload(maxCodingCases);
    const response = await post('admin/workspace/47/coding/calculate-distribution', payload);
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ distribution: {} });
    expect(codingJobs.calculateDistribution).toHaveBeenCalledWith(47, JSON.parse(JSON.stringify(payload)));
  });

  it.each(['100', {}, -1, 0, 1.5])('rejects malformed case limits before creating jobs: %j', async maxCodingCases => {
    const response = await post('admin/workspace/47/coding/create-distributed-jobs', distributionPayload(maxCodingCases));
    expect(response.status).toBe(400);
    expect(codingJobs.createDistributedCodingJobs).not.toHaveBeenCalled();
  });

  it.each([
    { doubleCodingAbsolute: -1 }, { doubleCodingAbsolute: 1.5 },
    { doubleCodingPercentage: -1 }, { doubleCodingPercentage: 101 },
    { selectedCoders: [{ id: 1.5, name: 'Coder', username: 'coder' }] },
    { selectedVariableBundles: [{ id: 0, name: 'Bundle', variables: [] }] }
  ])('rejects invalid distribution bounds before calculation or job creation: %j', async invalid => {
    const payload = { ...distributionPayload(null), ...invalid };
    for (const route of ['calculate-distribution', 'create-distributed-jobs']) {
      expect((await post(`admin/workspace/47/coding/${route}`, payload)).status).toBe(400);
    }
    expect(codingJobs.calculateDistribution).not.toHaveBeenCalled();
    expect(codingJobs.createDistributedCodingJobs).not.toHaveBeenCalled();
  });

  it.each([{ assignedCoders: [1.5] }, { maxCodingCases: -1 }, { doubleCodingPercentage: 101 }])(
    'rejects invalid updates as well as creates: %j', async payload => {
      expect((await post('admin/workspace/47/coding-job/23', payload, 'PUT')).status).toBe(400);
    }
  );

  it('accepts typed imports and rejects the former GET and string flags', async () => {
    const route = 'admin/workspace/47/importWorkspaceFiles';
    const input = {
      testCenterWorkspace: 'tc',
      server: '',
      url: 'https://example.invalid/a%20b',
      token: 'test-token',
      options: { definitions: true },
      testGroups: [],
      overwriteFileIds: ['a;b'],
      importRunId: 'run'
    };
    expect((await fetch(`${baseUrl}/api/${route}`)).status).toBe(404);
    expect((await post(route, { ...input, overwriteExistingLogs: 'false' })).status).toBe(400);
    expect((await post(route, { ...input, options: { definitions: 'true' } })).status).toBe(400);
    for (const options of [{ responses: true }, { logs: true }, { definitions: true, logs: true }]) {
      expect((await post(route, { ...input, options })).status).toBe(400);
    }
    expect(testcenter.importWorkspaceFiles).not.toHaveBeenCalled();
    testcenter.importWorkspaceFiles.mockResolvedValue({ success: false });
    expect((await post(route, input)).status).toBe(200);
    expect(testcenter.importWorkspaceFiles).toHaveBeenCalledWith(
      '47', 'tc', '', input.url, input.token, expect.objectContaining({ definitions: 'true', logs: 'false' }), [], false, ['a;b'], 'run', undefined, 7
    );
    expect((await post(route, { ...input, options: { responses: true, logs: true }, testGroups: ['g1'] })).status).toBe(200);
  });

  it('omits Testcenter credentials from logs when group retrieval fails', async () => {
    const token = 'synthetic-testcenter-token';
    const error = new Error('Testcenter unavailable');
    testcenter.getTestgroups.mockRejectedValue(error);
    const response = await post('admin/workspace/47/importWorkspaceFiles/testGroups', {
      testCenterWorkspace: '1', server: '', url: 'https://example.invalid', token
    });
    const body = await response.json();
    expect(response.status).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(testcenter.getTestgroups).toHaveBeenCalledWith('47', '1', '', 'https://example.invalid', token, undefined);
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining(`[${body.requestId}] POST /api/admin/workspace/47/importWorkspaceFiles/testGroups failed with 500`),
      error.stack
    );
    expect(JSON.stringify(logError.mock.calls)).not.toContain(token);
  });

  it.each([undefined, {}])('accepts aggregation defaults with body %j', async payload => {
    analysis.saveAggregationSettings.mockResolvedValue({ threshold: 2, flags: [] });
    const response = await post('admin/workspace/47/coding/aggregation-settings', payload);
    expect(response.status).toBe(201);
    expect(analysis.saveAggregationSettings).toHaveBeenCalledWith(47, 2, undefined);
  });

  it('still rejects malformed aggregation settings', async () => {
    const response = await post('admin/workspace/47/coding/aggregation-settings', { threshold: 'wrong' });
    expect(response.status).toBe(400);
    expect(analysis.saveAggregationSettings).not.toHaveBeenCalled();
  });

  it('returns 400 for an incomplete Testcenter source before calling the service', async () => {
    const response = await post('admin/workspace/47/importWorkspaceFiles/testGroups', { url: 'https://example.invalid' });
    expect(response.status).toBe(400);
    expect((await response.json()).message).toBe('Invalid request body');
    expect(testcenter.getTestgroups).not.toHaveBeenCalled();
  });

  it('rejects a missing DTO body before invoking the service', async () => {
    const response = await post('admin/workspace/47/coding-job', undefined);
    expect(response.status).toBe(400);
    expect(codingJobs.createCodingJob).not.toHaveBeenCalled();
  });

  it('returns 400 for malformed JSON without exposing its contents', async () => {
    const response = await fetch(`${baseUrl}/api/admin/workspace/47/coding-job`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"name": private-request-value}'
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain('private-request-value');
    expect(codingJobs.createCodingJob).not.toHaveBeenCalled();
  });

  it('returns 413 for oversized bodies before invoking the service', async () => {
    const response = await post('admin/workspace/47/coding-job', { name: 'x'.repeat(2048) });
    expect(response.status).toBe(413);
    expect(codingJobs.createCodingJob).not.toHaveBeenCalled();
  });

  it('rejects malformed nested variables in bundles', async () => {
    const response = await post('admin/workspace/47/variable-bundle', {
      name: 'Bundle', variables: [{ unitName: 'U1', variableId: 12 }]
    });
    expect(response.status).toBe(400);
    expect(bundles.createVariableBundle).not.toHaveBeenCalled();
  });

  it.each([
    { id: 5, accessLevel: 1 },
    [{ id: '5', accessLevel: 1 }],
    [{ id: 5, accessLevel: 1, canCode: 'true' }],
    [{ id: 5 }]
  ].map(payload => [payload]))('validates array request elements before persisting access: %j', async payload => {
    const response = await post('admin/users/access/47', payload, 'PATCH');
    expect(response.status).toBe(400);
    expect(users.updateUsersAccess).not.toHaveBeenCalled();
  });

  it('accepts the existing minimal user-access write contract', async () => {
    const payload = [{ id: 5, accessLevel: 1, canCode: false }];
    const response = await post('admin/users/access/47', payload, 'PATCH');
    expect(response.status).toBe(200);
    expect(users.updateUsersAccess).toHaveBeenCalledWith(47, payload, 7);
  });

  it.each([
    'threshold=NaN&enabled=false',
    'threshold=1&threshold=2&enabled=false',
    'threshold=0.85&enabled=wrong',
    'threshold=0.85&enabled=true&enabled=false'
  ])('rejects malformed query parameters before invoking a handler: %s', async query => {
    const response = await fetch(`${baseUrl}/api/validation-probe?${query}`);
    expect(response.status).toBe(400);
    expect(readQuery).not.toHaveBeenCalled();
  });

  it('retains valid scalar query values for the existing conversions', async () => {
    const response = await fetch(`${baseUrl}/api/validation-probe?threshold=0.85&enabled=false`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ threshold: '0.85', enabled: 'false' });
  });

  it('rejects fractional path IDs before user-access updates', async () => {
    const response = await post('admin/users/access/47.5', [{ id: 5, accessLevel: 1 }], 'PATCH');
    expect(response.status).toBe(400);
    expect(users.updateUsersAccess).not.toHaveBeenCalled();
  });

  it.each([
    [new BadRequestException('Invalid assignment'), 400],
    [new ForbiddenException('Ownership denied'), 403],
    [new NotFoundException('Workspace not found'), 404]
  ])('preserves service HTTP exceptions (%s)', async (error, status) => {
    codingJobs.createCodingJob.mockRejectedValue(error);
    const response = await post('admin/workspace/47/coding-job', { name: 'Job' });
    expect(response.status).toBe(status);
    expect((await response.json()).message).toBe(error.message);
  });

  it.each(['coders', 'coding-jobs/23/coders'])('propagates coder-list failures through %s', async path => {
    const response = await fetch(`${baseUrl}/api/admin/workspace/47/${path}`);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.message).toBe('Internal server error');
    expect(JSON.stringify(body)).not.toContain('Database private detail');
  });

  it('returns a safe 500 for an unexpected variable-bundle creation failure', async () => {
    const error = new Error('Database private detail');
    bundles.createVariableBundle.mockRejectedValueOnce(error);
    const response = await post('admin/workspace/47/variable-bundle', { name: 'Bundle', variables: [] });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ message: 'Internal server error' });
    expect(logError).toHaveBeenCalledWith(expect.any(String), error.stack);
  });

  it('returns a sanitized 500 and logs the original server failure with a request ID', async () => {
    const error = new Error('Database password=synthetic-private-detail');
    codingJobs.createCodingJob.mockRejectedValue(error);
    const response = await post('admin/workspace/47/coding-job', { name: 'Job' });
    const body = await response.json();
    expect(response.status).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(JSON.stringify(body)).not.toContain('synthetic-private-detail');
    expect(body.requestId).toBeTruthy();
    expect(logError).toHaveBeenCalledWith(expect.stringContaining(`[${body.requestId}]`), error.stack);
  });
});
