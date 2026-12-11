import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { ResponseService } from './response.service';
import { TestResultService } from '../test-result/test-result.service';
import { SERVER_URL } from '../../../injection-tokens';
import { ValidationTaskStateService } from '../validation/validation-task-state.service';

describe('ResponseService', () => {
  let service: ResponseService;
  let httpMock: HttpTestingController;
  let testResultServiceMock: jest.Mocked<TestResultService>;
  let validationTaskStateServiceMock: { invalidateWorkspace: jest.Mock };

  const mockServerUrl = 'http://localhost/api/';
  const mockWorkspaceId = 1;

  beforeEach(() => {
    testResultServiceMock = {
      invalidateCache: jest.fn()
    } as unknown as jest.Mocked<TestResultService>;
    validationTaskStateServiceMock = {
      invalidateWorkspace: jest.fn()
    };

    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: jest.fn().mockReturnValue('mock-token')
      },
      writable: true
    });

    TestBed.configureTestingModule({
      providers: [
        ResponseService,
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        { provide: TestResultService, useValue: testResultServiceMock },
        {
          provide: ValidationTaskStateService,
          useValue: validationTaskStateServiceMock
        },
        { provide: SERVER_URL, useValue: mockServerUrl }
      ]
    });

    service = TestBed.inject(ResponseService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('deleteMultipleResponses', () => {
    it('should batch delete and invalidate cache on success', () => {
      const responseIds = [1, 2];
      const mockResult = { success: true, report: { deletedResponse: 1, warnings: [] } };

      service.deleteMultipleResponses(mockWorkspaceId, responseIds).subscribe(res => {
        expect(res.success).toBe(true);
      });

      const req1 = httpMock.expectOne(`${mockServerUrl}admin/workspace/${mockWorkspaceId}/responses/1`);
      const req2 = httpMock.expectOne(`${mockServerUrl}admin/workspace/${mockWorkspaceId}/responses/2`);

      req1.flush(mockResult);
      req2.flush(mockResult);

      // Should have been called because at least one succeeded
      expect(testResultServiceMock.invalidateCache).toHaveBeenCalledWith(mockWorkspaceId);
    });
  });

  describe('searchResponses', () => {
    it('propagates search failures instead of returning an empty page', () => {
      const next = jest.fn();
      const error = jest.fn();
      service.searchResponses(mockWorkspaceId, { codedStatus: '5' }).subscribe({ next, error });

      httpMock.expectOne(request => request.url.endsWith('/responses/search'))
        .flush({ message: 'Search timed out' }, { status: 400, statusText: 'Bad Request' });

      expect(next).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ status: 400 }));
    });

    it('should build query params correctly', () => {
      const searchParams = {
        version: 'v1' as const,
        value: 'test',
        codingCode: '12',
        score: '1',
        responseSource: 'all' as const,
        regexSearch: true
      };
      const mockResponse = { data: [], total: 0 };

      service.searchResponses(mockWorkspaceId, searchParams).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(request => request.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/responses/search` &&
        request.params.get('version') === 'v1' &&
        request.params.get('value') === 'test' &&
        request.params.get('codingCode') === '12' &&
        request.params.get('score') === '1' &&
        request.params.get('responseSource') === 'all' &&
        request.params.get('regexSearch') === 'true'
      );
      req.flush(mockResponse);
    });

    it('should include sort params when searching responses', () => {
      const searchParams = {
        version: 'v2' as const,
        responseSource: 'all' as const,
        sortBy: 'person_login' as const,
        sortDirection: 'desc' as const
      };
      const mockResponse = { data: [], total: 0 };

      service.searchResponses(mockWorkspaceId, searchParams, 2, 50).subscribe(res => {
        expect(res).toEqual(mockResponse);
      });

      const req = httpMock.expectOne(request => request.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/responses/search` &&
        request.params.get('version') === 'v2' &&
        request.params.get('responseSource') === 'all' &&
        request.params.get('sortBy') === 'person_login' &&
        request.params.get('sortDirection') === 'desc' &&
        request.params.get('page') === '2' &&
        request.params.get('limit') === '50'
      );
      req.flush(mockResponse);
    });
  });
  describe('deleteTestPersons', () => {
    it.each([200, 400, 403, 500, 0])('invalidates caches only after successful deletion (HTTP %s)', status => {
      const received: boolean[] = [];
      service.deleteTestPersons(mockWorkspaceId, [7, 8]).subscribe(result => received.push(result));
      const request = httpMock.expectOne(req => req.url === `${mockServerUrl}admin/workspace/${mockWorkspaceId}/test-results`);
      expect(request.request.params.get('testPersons')).toBe('7,8');
      if (status === 0) request.error(new ProgressEvent('error'));
      else request.flush(null, { status, statusText: status === 200 ? 'OK' : 'Failed' });
      expect(received).toEqual([status === 200]);
      expect(testResultServiceMock.invalidateCache).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
      expect(validationTaskStateServiceMock.invalidateWorkspace).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    });
  });
});
