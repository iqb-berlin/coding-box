import { firstValueFrom } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import {
  provideHttpClient,
  withInterceptorsFromDi
} from '@angular/common/http';
import type { CodingJobResponse } from '../../../../../../api-dto/coding/coding-job-response';
import { CodingJobBackendService } from './coding-job-backend.service';
import { AuthSessionState } from '../../core/services/auth-session-state.service';
import { SERVER_URL } from '../../injection-tokens';
import { ValidationTaskStateService } from '../../shared/services/validation/validation-task-state.service';

jest.unmock('jwt-decode');

describe('CodingJobBackendService', () => {
  let service: CodingJobBackendService;
  let httpMock: HttpTestingController;
  let validationTaskStateServiceMock: { invalidateWorkspace: jest.Mock };
  let fetchMock: jest.Mock;
  let originalFetch: typeof globalThis.fetch | undefined;

  const mockServerUrl = 'http://localhost/api/';

  beforeEach(() => {
    validationTaskStateServiceMock = {
      invalidateWorkspace: jest.fn()
    };
    originalFetch = globalThis.fetch;
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: jest.fn().mockReturnValue('mock-token')
      },
      writable: true
    });

    TestBed.configureTestingModule({
      providers: [
        CodingJobBackendService,
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        {
          provide: ValidationTaskStateService,
          useValue: validationTaskStateServiceMock
        },
        { provide: SERVER_URL, useValue: mockServerUrl }
      ]
    });

    service = TestBed.inject(CodingJobBackendService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    if (originalFetch) {
      globalThis.fetch = originalFetch;
    } else {
      delete (globalThis as { fetch?: unknown }).fetch;
    }
    httpMock.verify();
  });

  it('reads current authorization for each job action and prepares browser links separately', async () => {
    const url = `${mockServerUrl}admin/workspace/5/coding/export/job/export-1`;
    service.getExportJobStatus(5, 'export-1').subscribe();
    const status = httpMock.expectOne({ method: 'GET', url });
    expect(status.request.headers.get('Authorization')).toBe('Bearer mock-token');
    status.flush({ status: 'processing', progress: 30 });
    jest.mocked(localStorage.getItem).mockReturnValue('updated');

    service.cancelExportJob(5, 'export-1').subscribe();
    const cancel = httpMock.expectOne({ method: 'POST', url: `${url}/cancel` });
    expect(cancel.request.body).toEqual({});
    expect(cancel.request.headers.get('Authorization')).toBe('Bearer updated');
    cancel.flush({ success: true, message: 'requested' });

    service.downloadExportFile(5, 'export-1').subscribe();
    const download = httpMock.expectOne({ method: 'GET', url: `${url}/download` });
    expect(download.request.responseType).toBe('blob');
    expect(download.request.headers.get('Authorization')).toBe('Bearer updated');
    download.flush(new Blob());

    const prepared = firstValueFrom(service.prepareResultsCsvDownload(5, 'export-1'));
    const prepare = httpMock.expectOne({ method: 'GET', url: `${url}/download/prepare` });
    expect(prepare.request.headers.has('Authorization')).toBe(false);
    prepare.flush({});
    await expect(prepared).resolves.toBe(`${url}/download/file`);

    service.deleteExportJob(5, 'export-1').subscribe();
    const deletion = httpMock.expectOne({ method: 'DELETE', url });
    expect(deletion.request.headers.get('Authorization')).toBe('Bearer updated');
    deletion.flush({ success: true, message: 'deleted' });
  });

  it('gets one filtered page of my jobs across workspaces with the full selection totals', async () => {
    const summary = {
      codedUnits: 7, totalUnits: 10, incompleteJobs: 4, completedJobs: 8
    };
    const response = firstValueFrom(service.getPersonalCodingJobs([2, 5], 2, 10, { status: 'active', jobName: 'A & B' }));
    const request = httpMock.expectOne(req => req.url === `${mockServerUrl}wsg-admin/coding-jobs/mine`);
    expect(request.request.params.get('workspaceIds')).toBe('2,5');
    expect(request.request.params.get('page')).toBe('2');
    expect(request.request.params.get('limit')).toBe('10');
    expect(request.request.params.get('status')).toBe('active');
    expect(request.request.params.get('jobName')).toBe('A & B');
    request.flush({
      data: [{ id: 21, workspace_id: 5, coded_units: 4 }], page: 2, limit: 10, total: 12, summary
    });
    await expect(response).resolves.toMatchObject({ data: [{ id: 21, codedUnits: 4 }], total: 12, summary });
  });

  it('submits bulk deletion as one workspace-scoped request', () => {
    service.deleteCodingJobs(5, [1, 2]).subscribe(result => expect(result.success).toBe(true));
    const request = httpMock.expectOne(`${mockServerUrl}wsg-admin/workspace/5/coding-job/bulk-delete`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ ids: [1, 2] });
    request.flush({ success: true });
  });

  describe('keepalive fetch authentication', () => {
    const tokenFor = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;

    beforeEach(() => {
      fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 204
      });
      globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    });

    it('attaches the current token for the accepted user to keepalive job updates synchronously', () => {
      TestBed.inject(AuthSessionState).establish({ sub: 'owner' });
      const token = tokenFor('owner');
      jest.mocked(localStorage.getItem).mockReturnValue(token);
      service.updateCodingJobKeepalive(1, 2, 'active');

      expect(fetchMock).toHaveBeenCalledWith(
        `${mockServerUrl}wsg-admin/workspace/1/coding-job/2/status`,
        expect.objectContaining({
          method: 'PUT',
          keepalive: true,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ status: 'active' })
        })
      );
    });

    it('skips job writes after a sibling changes the user, including during the resulting reload', () => {
      const session = TestBed.inject(AuthSessionState);
      session.establish({ sub: 'owner' });
      jest.mocked(localStorage.getItem).mockReturnValue(tokenFor('other'));
      service.pauseCodingJobKeepalive(1, 2);
      service.updateCodingJobKeepalive(1, 2, 'paused');
      session.clear();
      service.pauseCodingJobKeepalive(1, 2);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not send a stored token when the UI session is no longer accepted', () => {
      const session = TestBed.inject(AuthSessionState);
      session.establish({ sub: 'owner' });
      jest.mocked(localStorage.getItem).mockReturnValue(tokenFor('owner'));
      session.setLoggedIn(false);
      service.pauseCodingJobKeepalive(1, 2);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([null, 'unreadable'])('skips an unverified stored token (%s) during unload', token => {
      TestBed.inject(AuthSessionState).establish({ sub: 'owner' });
      jest.mocked(localStorage.getItem).mockReturnValue(token);
      service.pauseCodingJobKeepalive(1, 2);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('preserves explicit scoped tokens for keepalive pause requests', () => {
      service.pauseCodingJobKeepalive(1, 2, 'scoped-token');

      expect(fetchMock).toHaveBeenCalledWith(
        `${mockServerUrl}wsg-admin/workspace/1/coding-job/2/pause`,
        expect.objectContaining({
          method: 'POST',
          keepalive: true,
          headers: {
            Authorization: 'Bearer scoped-token'
          }
        })
      );
    });
  });

  describe('getVariableBundles', () => {
    it('loads all paginated variable bundles', done => {
      service.getVariableBundles(1).subscribe(bundles => {
        expect(bundles.map(bundle => bundle.id)).toEqual([1, 2]);
        done();
      });

      const firstRequest = httpMock.expectOne(
        request => request.url === `${mockServerUrl}admin/workspace/1/variable-bundle` &&
          request.params.get('page') === '1' &&
          request.params.get('limit') === '100'
      );
      expect(firstRequest.request.method).toBe('GET');
      firstRequest.flush({
        data: [
          {
            id: 1,
            name: 'Bundle 1',
            createdAt: new Date(),
            updatedAt: new Date(),
            variables: []
          }
        ],
        total: 101,
        page: 1,
        limit: 100
      });

      const secondRequest = httpMock.expectOne(
        request => request.url === `${mockServerUrl}admin/workspace/1/variable-bundle` &&
          request.params.get('page') === '2' &&
          request.params.get('limit') === '100'
      );
      expect(secondRequest.request.method).toBe('GET');
      secondRequest.flush({
        data: [
          {
            id: 2,
            name: 'Bundle 2',
            createdAt: new Date(),
            updatedAt: new Date(),
            variables: []
          }
        ],
        total: 101,
        page: 2,
        limit: 100
      });
    });
  });

  it.each(['list', 'detail', 'create'] as const)('normalizes coding job assignments and counts for %s', async operation => {
    const url = `${mockServerUrl}wsg-admin/workspace/1/coding-job`;
    const payload = {
      id: 8,
      name: 'Job',
      status: 'pending',
      workspaceId: 1,
      assigned_coders: [7],
      assigned_variables: [{ unitName: 'U', variableId: 'V' }],
      assigned_variable_bundles: [{ name: 'Group', variables: [] }],
      createdAt: '2026-01-02T00:00:00.000Z',
      job_definition_id: 17,
      codedUnits: 0,
      coded_units: 9,
      total: 12,
      open_units: 3,
      aggregationEnabled: false,
      aggregation_enabled: true,
      freshness_affected_units: 0
    };
    const read = () => {
      if (operation === 'list') return firstValueFrom(service.getCodingJobs(1)).then(page => page.data[0]);
      if (operation === 'detail') return firstValueFrom(service.getCodingJob(1, 8));
      return firstValueFrom(service.createCodingJob(1, {
        name: 'Job', workspace_id: 1, status: 'pending', assignedCoders: [7], created_at: new Date(), updated_at: new Date()
      }));
    };
    const result = read();
    const req = httpMock.expectOne(operation === 'detail' ? `${url}/8` : url);
    req.flush(operation === 'list' ? { data: [payload], total: 1 } : payload);
    expect(await result).toMatchObject({
      workspace_id: 1,
      created_at: payload.createdAt,
      assignedCoders: [7],
      variables: payload.assigned_variables,
      assignedVariables: payload.assigned_variables,
      variableBundles: payload.assigned_variable_bundles,
      jobDefinitionId: 17,
      codedUnits: 0,
      totalUnits: 12,
      openUnits: 3,
      aggregationEnabled: false,
      freshnessAffectedUnits: 0
    });
  });

  describe('getCodingJobs', () => {
    it.each([
      ['aggregationThreshold', 'aggregation_threshold', 2],
      ['responseMatchingFlags', 'response_matching_flags', ['IGNORE_CASE']],
      ['aggregationSettingsVersion', 'aggregation_settings_version', 1],
      ['freshnessReason', 'freshness_reason', 'AUTOCODE_RUN'],
      ['freshnessUpdatedAt', 'freshness_updated_at', '2026-01-02T00:00:00.000Z']
    ] as const)('preserves null and only falls back to the legacy name for missing %s', async (field, legacy, value) => {
      const result = firstValueFrom(service.getCodingJobs(1));
      const req = httpMock.expectOne(`${mockServerUrl}wsg-admin/workspace/1/coding-job`);
      req.flush({
        data: [
          { id: 1, [field]: null },
          { id: 2, [field]: null, [legacy]: value },
          { id: 3, [legacy]: value },
          { id: 4, [legacy]: null },
          { id: 5 }
        ],
        total: 5
      });
      expect((await result).data.map(job => job[field])).toStrictEqual([null, null, value, null, undefined]);
    });

    it('should fetch jobs and map properties', () => {
      const mockApiResponse = {
        data: [
          {
            id: 1,
            name: 'Job1',
            created_at: '2023-01-01',
            assigned_coders: [1],
            job_definition_id: 99
          }
        ],
        total: 1
      };

      service.getCodingJobs(1).subscribe(res => {
        expect(res.data.length).toBe(1);
        expect(res.data[0].assignedCoders).toEqual([1]);
        expect(res.data[0].assignedVariables).toEqual([]);
        expect(res.data[0].jobDefinitionId).toBe(99);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/1/coding-job`
      );
      expect(req.request.method).toBe('GET');
      req.flush(mockApiResponse);
    });

    it('should pass assignedTo=me when requesting own coding jobs', () => {
      service
        .getCodingJobs(1, undefined, undefined, { assignedTo: 'me' })
        .subscribe(res => {
          expect(res.data).toEqual([]);
        });

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/1/coding-job?assignedTo=me`
      );
      expect(req.request.method).toBe('GET');
      req.flush({ data: [], total: 0, page: 1 });
    });

    it('should pass pagination and list filter options when requesting coding jobs', () => {
      service
        .getCodingJobs(1, 2, 25, {
          scope: 'productive',
          status: 'completed',
          excludeStatus: 'review',
          coderId: 7,
          jobName: 'Job 1',
          sortBy: 'updatedAt',
          sortDirection: 'asc',
          trainingId: 'none',
          includeIssueSummary: true
        })
        .subscribe(res => {
          expect(res.data).toEqual([]);
        });

      const req = httpMock.expectOne(
        request => request.url === `${mockServerUrl}wsg-admin/workspace/1/coding-job` &&
          request.params.get('page') === '2' &&
          request.params.get('limit') === '25' &&
          request.params.get('scope') === 'productive' &&
          request.params.get('status') === 'completed' &&
          request.params.get('excludeStatus') === 'review' &&
          request.params.get('coderId') === '7' &&
          request.params.get('jobName') === 'Job 1' &&
          request.params.get('sortBy') === 'updatedAt' &&
          request.params.get('sortDirection') === 'asc' &&
          request.params.get('trainingId') === 'none' &&
          request.params.get('includeIssueSummary') === 'true'
      );
      expect(req.request.method).toBe('GET');
      req.flush({
        data: [],
        total: 0,
        page: 2,
        limit: 25
      });
    });
  });

  describe('getJobDefinitions', () => {
    it('should map created coding job counts from API responses', () => {
      service.getJobDefinitions(1).subscribe(definitions => {
        expect(definitions).toEqual([
          expect.objectContaining({
            id: 7,
            name: 'Lesen Klasse 4',
            description: 'Erste Erhebung',
            createdJobsCount: 3,
            blockingCreatedJobsCount: 1,
            showScore: true,
            allowComments: false,
            suppressGeneralInstructions: true,
            assignedCoderConfigs: [{ coderId: 1, capacityPercent: 50 }],
            distributionSeed: 'seed-7',
            distributionSnapshots: [
              expect.objectContaining({
                version: 1,
                source: 'initial_creation',
                distributionSeed: 'seed-7'
              })
            ],
            plannedVariableUsage: { 'Unit 1::Var 1': 2 }
          }),
          expect.objectContaining({
            id: 8,
            createdJobsCount: 0,
            blockingCreatedJobsCount: 0,
            showScore: false,
            allowComments: true,
            suppressGeneralInstructions: false
          })
        ]);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions`
      );
      expect(req.request.method).toBe('GET');
      req.flush([
        {
          id: 7,
          name: 'Lesen Klasse 4',
          description: 'Erste Erhebung',
          status: 'approved',
          created_jobs_count: 3,
          blocking_created_jobs_count: 1,
          assigned_coder_configs: [{ coderId: 1, capacityPercent: 50 }],
          distribution_seed: 'seed-7',
          distribution_snapshots: [
            {
              version: 1,
              source: 'initial_creation',
              createdAt: '2026-06-01T00:00:00.000Z',
              distributionSeed: 'seed-7',
              selectedVariables: [],
              selectedVariableBundles: [],
              selectedCoders: [{ coderId: 1, capacityPercent: 50 }],
              settings: {},
              distributionByCoderId: {},
              doubleCodingInfo: {},
              aggregationInfo: {},
              matchingFlags: [],
              pairDistribution: {},
              tasksPerCoder: {},
              coderWeights: {},
              jobs: []
            }
          ],
          planned_variable_usage: { 'Unit 1::Var 1': 2 },
          show_score: true,
          allow_comments: false,
          suppress_general_instructions: true
        },
        {
          id: 8,
          status: 'draft',
          createdJobsCount: 0,
          blockingCreatedJobsCount: 0,
          showScore: false,
          allowComments: true,
          suppressGeneralInstructions: false
        }
      ]);
    });

    it('should request planned usage when asked', () => {
      service.getJobDefinitions(1, { includePlannedUsage: true }).subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions?includePlannedUsage=true`
      );
      expect(req.request.method).toBe('GET');
      req.flush([]);
    });

    it('should create coding jobs through the dedicated job definition endpoint', () => {
      service.createCodingJobFromDefinition(1, 42).subscribe(response => {
        expect(response.success).toBe(true);
        expect(response.jobsCreated).toBe(3);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions/42/create-job`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      expect(req.request.headers.get('Authorization')).toBe('Bearer mock-token');
      req.flush({
        success: true,
        jobsCreated: 3,
        message: 'created',
        distribution: {},
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        jobs: []
      });
    });

    it('should preview coding jobs through the dedicated job definition endpoint', () => {
      service.previewCodingJobFromDefinition(1, 42).subscribe(response => {
        expect(response.distribution).toEqual({ 'Unit::Var': { Ada: 1 } });
        expect(response.warnings).toEqual([]);
        expect(response.selectedVariables).toEqual([
          { unitName: 'Unit', variableId: 'Var', includeDeriveError: true }
        ]);
        expect(response.selectedVariableBundles).toEqual([]);
        expect(response.selectedCoders).toEqual([
          {
            id: 1,
            name: 'Ada',
            username: 'Ada',
            capacityPercent: 100
          }
        ]);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions/42/create-job-preview`
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer mock-token');
      req.flush({
        distribution: { 'Unit::Var': { Ada: 1 } },
        distributionByCoderId: { 'Unit::Var': { 1: 1 } },
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        warnings: [],
        pairDistribution: {},
        tasksPerCoder: {},
        coderWeights: {},
        selectedVariables: [
          { unitName: 'Unit', variableId: 'Var', includeDeriveError: true }
        ],
        selectedVariableBundles: [],
        selectedCoders: [
          {
            id: 1,
            name: 'Ada',
            username: 'Ada',
            capacityPercent: 100
          }
        ]
      });
    });

    it('should export a job definition distribution as CSV', () => {
      const mockBlob = new Blob(['Jobdefinition-ID;Coder'], {
        type: 'text/csv'
      });

      service
        .exportJobDefinitionDistributionCsv(1, 42)
        .subscribe(response => {
          expect(response).toBe(mockBlob);
        });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions/42/distribution/csv`
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.responseType).toBe('blob');
      expect(req.request.headers.get('Authorization')).toBe('Bearer mock-token');
      req.flush(mockBlob);
    });

    it('should preview a job definition refresh', () => {
      service.previewJobDefinitionRefresh(1, 42).subscribe(response => {
        expect(response.addedCases).toBe(2);
        expect(response.canApply).toBe(true);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions/42/refresh-preview`
      );
      expect(req.request.method).toBe('GET');
      req.flush({
        jobDefinitionId: 42,
        existingJobsCount: 2,
        staleJobsCount: 1,
        existingCases: 5,
        plannedCases: 7,
        retainedCases: 5,
        addedCases: 2,
        removedCases: 0,
        addedCodingTasks: 2,
        removedCodingTasks: 0,
        canApply: true
      });
    });

    it('should apply a job definition refresh and invalidate validation state', () => {
      service.applyJobDefinitionRefresh(1, 42).subscribe(response => {
        expect(response.success).toBe(true);
        expect(response.jobsCreated).toBe(2);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions/42/refresh-apply`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      req.flush({
        success: true,
        message: 'updated',
        jobsCreated: 2,
        preview: {
          jobDefinitionId: 42,
          existingJobsCount: 2,
          staleJobsCount: 1,
          existingCases: 5,
          plannedCases: 7,
          retainedCases: 5,
          addedCases: 2,
          removedCases: 0,
          addedCodingTasks: 2,
          removedCodingTasks: 0,
          canApply: true
        }
      });
      expect(
        validationTaskStateServiceMock.invalidateWorkspace
      ).toHaveBeenCalledWith(1);
    });

    it('should preview a job definition update refresh with the proposed definition', () => {
      const update = { maxCodingCases: 4 };

      service
        .previewJobDefinitionUpdateRefresh(1, 42, update)
        .subscribe(response => {
          expect(response.plannedCases).toBe(4);
          expect(response.canApply).toBe(true);
        });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions/42/update-refresh-preview`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(update);
      req.flush({
        jobDefinitionId: 42,
        existingJobsCount: 2,
        staleJobsCount: 1,
        existingCases: 5,
        plannedCases: 4,
        retainedCases: 4,
        addedCases: 0,
        removedCases: 1,
        addedCodingTasks: 0,
        removedCodingTasks: 1,
        canApply: true
      });
    });

    it('should apply a job definition update refresh and invalidate validation state', () => {
      const update = { maxCodingCases: 4 };

      service
        .applyJobDefinitionUpdateRefresh(1, 42, update)
        .subscribe(response => {
          expect(response.success).toBe(true);
          expect(response.jobsCreated).toBe(2);
        });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/1/coding/job-definitions/42/update-refresh-apply`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(update);
      req.flush({
        success: true,
        message: 'updated',
        jobsCreated: 2,
        preview: {
          jobDefinitionId: 42,
          existingJobsCount: 2,
          staleJobsCount: 1,
          existingCases: 5,
          plannedCases: 4,
          retainedCases: 4,
          addedCases: 0,
          removedCases: 1,
          addedCodingTasks: 0,
          removedCodingTasks: 1,
          canApply: true
        }
      });
      expect(
        validationTaskStateServiceMock.invalidateWorkspace
      ).toHaveBeenCalledWith(1);
    });
  });

  describe('getCodingIncompleteVariables', () => {
    it('should pass the excluded job definition id when loading availability', () => {
      service
        .getCodingIncompleteVariables(1, 'Unit 1', false, true, 55)
        .subscribe(response => {
          expect(response).toEqual([]);
        });

      const req = httpMock.expectOne(
        request => request.url ===
            `${mockServerUrl}admin/workspace/1/coding/incomplete-variables` &&
          request.params.get('unitName') === 'Unit 1' &&
          request.params.get('trainingRequired') === 'false' &&
          request.params.get('includeDeriveErrorOnly') === 'true' &&
          request.params.get('excludeJobDefinitionId') === '55' &&
          request.params.has('_t')
      );
      expect(req.request.method).toBe('GET');
      req.flush([]);
    });
  });

  describe('auth token override', () => {
    it('should use the supplied auth token when loading coding job units', () => {
      service.getCodingJobUnits(47, 123, 'url-token').subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/47/coding-job/123/units`
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer url-token');
      req.flush([]);
    });

    it('should request only open coding job units when requested', () => {
      service.getCodingJobUnits(47, 123, 'url-token', true).subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/47/coding-job/123/units?onlyOpen=true`
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer url-token');
      req.flush([]);
    });

    it('should load a replay session with the supplied token and onlyOpen flag', () => {
      service.getReplayCodingSession(47, 123, 'url-token', true).subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/47/coding-job/123/replay-session?onlyOpen=true`
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Authorization')).toBe('Bearer url-token');
      req.flush({
        units: [],
        progress: {},
        notes: {},
        job: {
          status: 'active',
          comment: null,
          showScore: false,
          allowComments: true,
          suppressGeneralInstructions: false
        },
        serverTimings: {}
      });
    });

    it('should prepare coding job reviews through the read-only endpoint', () => {
      service.prepareCodingJobReview(47, 123).subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/47/coding-job/123/review`
      );
      expect(req.request.method).toBe('GET');
      req.flush({ total: 1, firstReplayUrl: 'http://replay.url' });
    });

    it('should submit coding jobs for review through the coder endpoint', () => {
      service.submitCodingJobForReview(47, 123).subscribe(job => {
        expect(job).toEqual(
          expect.objectContaining({
            id: 123,
            workspace_id: 47,
            status: 'review'
          })
        );
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/47/coding-job/123/submit-review`
      );
      expect(req.request.method).toBe('POST');
      req.flush({
        id: 123,
        workspace_id: 47,
        status: 'review'
      });
    });

    it.each([
      ['pauseCodingJob', 'pause'],
      ['resumeCodingJob', 'resume'],
      ['submitCodingJob', 'submit']
    ] as const)(
      'should use the %s endpoint with auth token override',
      (methodName, path) => {
        service[methodName](47, 123, 'url-token').subscribe();

        const req = httpMock.expectOne(
          `${mockServerUrl}wsg-admin/workspace/47/coding-job/123/${path}`
        );
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({});
        expect(req.request.headers.get('Authorization')).toBe(
          'Bearer url-token'
        );
        req.flush({});
      }
    );

    it('should use the supplied auth token when saving coding progress', () => {
      service
        .saveCodingProgress(
          47,
          123,
          {
            testPerson: 'login@code@booklet',
            unitId: 'UNIT',
            variableId: 'VAR',
            selectedCode: { id: 1, code: '1', label: 'Code 1' }
          },
          'url-token'
        )
        .subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/47/coding-job/123/progress`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.headers.get('Authorization')).toBe('Bearer url-token');
      req.flush({});
    });
  });

  describe('createCodingJob', () => {
    it('normalizes the creation response without assignments or progress', async () => {
      const now = new Date('2026-01-02T00:00:00.000Z');
      const job = {
        name: 'J', workspace_id: 1, status: 'pending', assignedCoders: [7], created_at: now, updated_at: now
      };
      const result = firstValueFrom(service.createCodingJob(1, job));
      const req = httpMock.expectOne(`${mockServerUrl}wsg-admin/workspace/1/coding-job`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(job);
      const payload = {
        id: 8,
        name: job.name,
        status: job.status,
        workspace_id: 1,
        workspaceId: 1,
        created_at: now.toISOString(),
        createdAt: now.toISOString(),
        updated_at: now.toISOString(),
        updatedAt: now.toISOString(),
        aggregationEnabled: false,
        aggregationThreshold: null,
        freshnessReason: null,
        freshnessUpdatedAt: null
      } satisfies CodingJobResponse;
      req.flush(payload);
      expect(await result).toMatchObject({
        ...payload, assignedCoders: [], assignedVariables: [], variableBundles: [], progress: 0
      });
    });
  });

  describe('transferCodingCases', () => {
    it('should post transfer request for coder cases', () => {
      service.transferCodingCases(7, 11, 22).subscribe(response => {
        expect(response.affectedJobs).toBe(3);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}wsg-admin/workspace/7/coding-job/transfer-cases`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        sourceCoderId: 11,
        targetCoderId: 22
      });
      req.flush({
        sourceCoderId: 11,
        targetCoderId: 22,
        affectedJobs: 3,
        updatedAssignments: 3,
        removedDuplicateAssignments: 0,
        transferredCases: 42
      });
    });
  });

  describe('triggerResponseAnalysis', () => {
    it('should post the selected threshold when restarting response analysis', () => {
      service.triggerResponseAnalysis(5, 17).subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/response-analysis`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ threshold: 17 });
      req.flush(null);
    });

    it('should post an empty body when no threshold is supplied', () => {
      service.triggerResponseAnalysis(5).subscribe();

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/response-analysis`
      );
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      req.flush(null);
    });
  });

  describe('psychometric exports', () => {
    it('loads VOMD domain candidates for the workspace', () => {
      service.getPsychometricDomainCandidates(5).subscribe(result => {
        expect(result.candidates[0].entryId).toBe('domain');
        expect(result.mappingIssueCount).toBe(0);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/export/psychometric-domain-candidates`
      );
      expect(req.request.method).toBe('GET');
      req.flush({
        candidates: [
          {
            scope: 'ITEM',
            profileId: 'profile',
            entryId: 'domain',
            label: 'Domäne',
            coverage: 2,
            itemCount: 2,
            singleValued: true,
            selectable: true
          }
        ],
        itemCount: 2,
        mappingIssueCount: 0,
        mappingFallbackCount: 0,
        mappingIssuePreview: [],
        mappingFallbackPreview: []
      });
    });
  });

  describe('item dataset exports', () => {
    it('loads selectable VOMD items and mapping issues', () => {
      service.getItemDatasetOptions(5).subscribe(result => {
        expect(result.items[0].columnName).toBe('Aufgabe1_ITEM1');
        expect(result.mappingIssues).toEqual([]);
        expect(result.mappingWarnings).toEqual([]);
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/export/item-dataset-options`
      );
      expect(req.request.method).toBe('GET');
      req.flush({
        items: [{
          unitId: 'UNIT1',
          unitLabel: 'Aufgabe 1',
          itemId: 'ITEM1',
          itemLabel: 'Item 1',
          columnName: 'Aufgabe1_ITEM1'
        }],
        mappingIssues: [],
        mappingWarnings: []
      });
    });

    it('loads diagnostics for a failed item matrix export', () => {
      service.getItemMatrixExportDiagnostics(5, 'job-1')
        .subscribe(result => expect(result.total).toBe(2));

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/export/job/job-1/item-matrix-diagnostics`
      );
      expect(req.request.method).toBe('GET');
      req.flush({ total: 2, sampleLimit: 20, groups: [] });
    });

    it('downloads quarantined item matrix exports with the server filename', () => {
      let download: { blob: Blob; fileName?: string } | undefined;
      service.downloadIncompleteItemMatrix(5, 'job-1').subscribe(result => {
        download = result;
      });
      const downloadRequest = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/export/job/job-1/download-incomplete`
      );
      expect(downloadRequest.request.method).toBe('GET');
      expect(downloadRequest.request.responseType).toBe('blob');
      downloadRequest.flush(new Blob(['zip']), {
        headers: {
          'Content-Disposition':
            'attachment; filename="Itemdatensatz-UNVOLLSTAENDIG-2026-07-24.zip"'
        }
      });
      expect(download?.fileName).toBe(
        'Itemdatensatz-UNVOLLSTAENDIG-2026-07-24.zip'
      );
      expect(download?.blob).toBeInstanceOf(Blob);

      service.deleteExportJob(5, 'job-1').subscribe();
      const deleteRequest = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/export/job/job-1`
      );
      expect(deleteRequest.request.method).toBe('DELETE');
      deleteRequest.flush({ success: true, message: 'deleted' });
    });

    it('falls back safely when an incomplete download has no filename header', () => {
      let fileName: string | undefined = 'not-set';
      service.downloadIncompleteItemMatrix(5, 'job-2').subscribe(result => {
        fileName = result.fileName;
      });
      const request = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/5/coding/export/job/job-2/download-incomplete`
      );
      request.flush(new Blob(['zip']));
      expect(fileName).toBeUndefined();
    });
  });
});
