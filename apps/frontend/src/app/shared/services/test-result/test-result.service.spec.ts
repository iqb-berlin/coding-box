import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { of } from 'rxjs';
import { TestResultService } from './test-result.service';
import { TestResultCacheService } from './test-result-cache.service';
import { SERVER_URL } from '../../../injection-tokens';
import { ValidationTaskStateService } from '../validation/validation-task-state.service';
import { SUPPRESS_GLOBAL_HTTP_ERROR } from '../../../core/interceptors/http-error-context';

describe('TestResultService', () => {
  let service: TestResultService;
  let httpMock: HttpTestingController;
  let cacheServiceMock: jest.Mocked<TestResultCacheService>;
  let validationTaskStateServiceMock: { invalidateWorkspace: jest.Mock };

  const mockServerUrl = 'http://localhost/api/';
  const mockWorkspaceId = 1;

  beforeEach(() => {
    cacheServiceMock = {
      getTestResults: jest.fn(),
      getPersonTestResults: jest.fn(),
      invalidateWorkspaceCache: jest.fn()
    } as unknown as jest.Mocked<TestResultCacheService>;
    validationTaskStateServiceMock = {
      invalidateWorkspace: jest.fn()
    };

    // Mock localStorage
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: jest.fn().mockReturnValue('mock-token')
      },
      writable: true
    });

    TestBed.configureTestingModule({
      providers: [
        TestResultService,
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        { provide: TestResultCacheService, useValue: cacheServiceMock },
        {
          provide: ValidationTaskStateService,
          useValue: validationTaskStateServiceMock
        },
        { provide: SERVER_URL, useValue: mockServerUrl }
      ]
    });

    service = TestBed.inject(TestResultService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('passes page parameters through and keeps the total on empty pages', () => {
    const result = jest.fn();
    service.searchBookletsByName(1, 'B', 4, 10).subscribe(result);
    const req = httpMock.expectOne(request => request.url.endsWith('/workspace/1/booklets/search'));
    expect(req.request.params.toString()).toBe('bookletName=B&page=4&limit=10');
    req.flush({ data: [], total: 25 });
    expect(result).toHaveBeenCalledWith({ data: [], total: 25 });
  });

  it('passes string zero and nullable response values through the unit search', () => {
    const result = jest.fn();
    service.searchUnitsByName(1, 'U', 2, 20).subscribe(result);
    const req = httpMock.expectOne(request => request.url.endsWith('/workspace/1/units/search'));
    expect(req.request.params.toString()).toBe('unitName=U&page=2&limit=20');
    const page = { data: [{ unitId: 4, responses: [{ code: '0', score: null }] }], total: 21 };
    req.flush(page);
    expect(result).toHaveBeenCalledWith(page);
  });

  describe('getTestResults', () => {
    it('should delegate to cache service', () => {
      const mockResponse = { data: [], total: 0 };
      cacheServiceMock.getTestResults.mockReturnValue(of(mockResponse));

      service.getTestResults(mockWorkspaceId, 1, 10, 'search').subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      expect(cacheServiceMock.getTestResults).toHaveBeenCalledWith(mockWorkspaceId, 1, 10, 'search');
    });
  });

  it('handles a failed deletion preview locally without submitting a deletion job', () => {
    const result = jest.fn();
    service.previewDeleteTestResults(mockWorkspaceId, { scope: 'filteredPersons' }).subscribe(result);
    const req = httpMock.expectOne(`${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/delete-preview`);
    expect(req.request.context.get(SUPPRESS_GLOBAL_HTTP_ERROR)).toBe(true);
    req.flush('Error', { status: 500, statusText: 'Server Error' });
    expect(result).toHaveBeenCalledWith(null);
  });

  describe('getFlatResponses', () => {
    it('should fetch flat responses with parameters', () => {
      const mockResponse = {
        data: [], total: 0, page: 1, limit: 10
      };
      const options = {
        page: 1,
        limit: 10,
        code: 'code1',
        group: 'group1',
        regexSearch: true,
        logAnomalies: 'critical',
        includeLogAnomalies: 'true'
      };

      service
        .getFlatResponses(
          mockWorkspaceId,
          options,
          { suppressGlobalHttpError: true }
        )
        .subscribe(res => {
          expect(res).toEqual(mockResponse);
        });

      const req = httpMock.expectOne(request => request.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/flat-responses` &&
        request.params.get('page') === '1' &&
        request.params.get('code') === 'code1' &&
        request.params.get('regexSearch') === 'true' &&
        request.params.get('logAnomalies') === 'critical' &&
        request.params.get('includeLogAnomalies') === 'true'
      );
      expect(req.request.method).toBe('GET');
      expect(req.request.context.get(SUPPRESS_GLOBAL_HTTP_ERROR)).toBe(true);
      req.flush(mockResponse);
    });

    it('should propagate errors', done => {
      const options = { page: 1, limit: 10 };

      service.getFlatResponses(mockWorkspaceId, options).subscribe({
        next: () => {
          done.fail('Expected flat response loading to fail');
        },
        error: error => {
          expect(error.status).toBe(500);
          done();
        }
      });

      const req = httpMock.expectOne(`${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/flat-responses?page=1&limit=10`);
      expect(req.request.context.get(SUPPRESS_GLOBAL_HTTP_ERROR)).toBe(false);
      req.flush('Error', { status: 500, statusText: 'Server Error' });
    });
  });

  describe('getLogAnomalySummary', () => {
    it('should fetch log anomaly summary with threshold parameters', () => {
      const mockResponse = {
        totalBooklets: 10,
        affectedBooklets: 2,
        criticalBooklets: 1,
        warningBooklets: 1,
        infoBooklets: 0,
        totalAnomalyRules: 3,
        totalAnomalyEvents: 4,
        byCode: { controller_error: 1 }
      };

      service.getLogAnomalySummary(mockWorkspaceId, {
        longLoadingThresholdMs: '8000'
      }).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(request => request.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/log-anomaly-summary` &&
        request.params.get('longLoadingThresholdMs') === '8000'
      );
      expect(req.request.method).toBe('GET');
      req.flush(mockResponse);
    });

    it('should propagate summary load errors', done => {
      service.getLogAnomalySummary(mockWorkspaceId).subscribe({
        next: () => {
          throw new Error('Expected log anomaly summary request to fail');
        },
        error: error => {
          expect(error.status).toBe(500);
          done();
        }
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/log-anomaly-summary`
      );
      req.flush('Error', { status: 500, statusText: 'Server Error' });
    });
  });

  describe('getLogAnomalyDetails', () => {
    it('should fetch log anomaly details with limit parameter', () => {
      const mockResponse = {
        total: 1,
        data: []
      };

      service.getLogAnomalyDetails(mockWorkspaceId, {
        limit: '20'
      }).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(request => request.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/log-anomaly-details` &&
        request.params.get('limit') === '20'
      );
      expect(req.request.method).toBe('GET');
      req.flush(mockResponse);
    });

    it('should propagate details load errors', done => {
      service.getLogAnomalyDetails(mockWorkspaceId).subscribe({
        next: () => {
          throw new Error('Expected log anomaly details request to fail');
        },
        error: error => {
          expect(error.status).toBe(500);
          done();
        }
      });

      const req = httpMock.expectOne(
        `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/log-anomaly-details`
      );
      req.flush('Error', { status: 500, statusText: 'Server Error' });
    });
  });

  describe('requestFlatResponseFilters', () => {
    it('should emit forced log anomaly table requests', done => {
      service.flatResponseFilterRequests$.subscribe(request => {
        expect(request).toEqual({
          workspaceId: mockWorkspaceId,
          filters: { logAnomalies: 'any' },
          forceShowLogAnomalies: true
        });
        done();
      });

      service.requestFlatResponseFilters(
        mockWorkspaceId,
        { logAnomalies: 'any' },
        { forceShowLogAnomalies: true }
      );
    });
  });

  describe('quickSearch', () => {
    it('requests the bounded preview only for response searches', () => {
      service.quickSearch(mockWorkspaceId, '01', 8, 'response').subscribe();
      const request = httpMock.expectOne(req => req.params.get('q') === '01' &&
        req.params.get('kind') === 'response' &&
        req.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/quick-search`);
      expect(request.request.params.get('responsePreview')).toBe('true');
      request.flush({});
    });

    it('should fetch quick search results', () => {
      const mockResponse = {
        query: 'unit',
        limit: 8,
        persons: [],
        booklets: [],
        units: [{
          kind: 'unit' as const,
          id: 4,
          label: 'Unit 1',
          unitId: 4
        }],
        responses: [],
        totals: {
          person: 0,
          booklet: 0,
          unit: 1,
          response: 0
        }
      };

      service.quickSearch(mockWorkspaceId, 'unit', 8).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(request => request.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results/quick-search` &&
        request.params.get('q') === 'unit' &&
        request.params.get('limit') === '8'
      );
      expect(req.request.method).toBe('GET');
      req.flush(mockResponse);
    });
  });

  describe('invalidateCache', () => {
    it('should call cache service and emit subject', () => {
      let emittedId: number | undefined;
      service.workspaceCacheInvalidated$.subscribe(id => {
        emittedId = id;
      });

      service.invalidateCache(mockWorkspaceId);

      expect(cacheServiceMock.invalidateWorkspaceCache).toHaveBeenCalledWith(mockWorkspaceId);
      expect(emittedId).toBe(mockWorkspaceId);
    });
  });
});
