import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, NEVER, of } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { AuthService } from '../../../core/services/auth.service';
import { SERVER_URL } from '../../../injection-tokens';
import { CodingBackgroundJobsService } from '../../services/coding-background-jobs.service';
import { CodingJobBackendService } from '../../services/coding-job-backend.service';
import { CodingReliabilityService } from '../../services/coding-reliability.service';
import { CodingStatisticsService } from '../../services/coding-statistics.service';
import { DoubleCodedReviewApiService } from '../../services/double-coded-review-api.service';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import { ManualCodingAnalysisFacade } from './manual-coding-analysis.facade';
import { ManualCodingPlanningFacade } from './manual-coding-planning.facade';
import { ManualCodingSettingsFacade } from './manual-coding-settings.facade';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';
import { ManualCodingSummaryFacade } from './manual-coding-summary.facade';

// Keep the real HTTP service, statistics, planning coordinator and snapshot cache together.
describe('Manual planning HTTP results and snapshot consistency', () => {
  const workspaceId = 1;
  const base = '/api/admin/workspace/1/coding/';
  const responses = {
    'variable-coverage-overview': { totalVariables: 3 },
    'case-coverage-overview': { totalCasesToCode: 11 },
    'progress-overview': { totalResponses: 11 },
    'applied-results-overview': { totalIncompleteResponses: 11 }
  };
  type Endpoint = keyof typeof responses;
  const endpoints = Object.keys(responses) as Endpoint[];
  let http: HttpTestingController;
  let service: TestPersonCodingService;
  let planning: ManualCodingPlanningFacade;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        TestPersonCodingService,
        ManualCodingStatisticsFacade,
        ManualCodingPlanningFacade,
        { provide: SERVER_URL, useValue: '/api/' },
        {
          provide: AppService,
          useValue: {
            selectedWorkspaceId: workspaceId,
            selectedWorkspaceId$: new BehaviorSubject(workspaceId)
          }
        },
        {
          provide: CodingJobBackendService,
          useValue: {
            getCodingIncompleteVariables: () => of([]),
            getManualCodingScopeSummary: () => of({}),
            getManualCodeAvailabilityWarnings: () => of({ warnings: [] }),
            getCodingJobs: () => of({ data: [] })
          }
        },
        {
          provide: DoubleCodedReviewApiService,
          useValue: {
            getDoubleCodedVariablesForReview: () => of({ total: 0 })
          }
        },
        { provide: CodingBackgroundJobsService, useValue: { isStatusCheckGuardActive: () => false } },
        {
          provide: ManualCodingAnalysisFacade,
          useValue: {
            settled$: NEVER,
            failed$: NEVER,
            responseAnalysis: () => null,
            responseAnalysisError: () => false,
            isLoadingResponseAnalysis: () => false,
            loadForPlanningIfNeeded: () => undefined
          }
        },
        { provide: ManualCodingSettingsFacade, useValue: { settled$: NEVER, isLoadingMatchingMode: () => false } },
        { provide: ManualCodingSummaryFacade, useValue: { isResponseAnalysisOutdated: () => false } },
        { provide: CodingStatisticsService, useValue: {} },
        { provide: CodingReliabilityService, useValue: {} },
        { provide: AuthService, useValue: {} }
      ]
    });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(TestPersonCodingService);
    planning = TestBed.inject(ManualCodingPlanningFacade);
  });

  afterEach(() => http.verify());

  function refresh(failure?: Endpoint, empty = false) {
    planning.loadPlanningDataBundle(true);
    for (const endpoint of endpoints) {
      if (endpoint === failure) continue;
      if (endpoint === 'applied-results-overview') {
        // The applied-results cache can satisfy subsequent loads without another request.
        const requests = http.match({ method: 'GET', url: base + endpoint });
        requests.forEach(request => request.flush(empty ? { totalIncompleteResponses: 0 } : responses[endpoint]));
        continue;
      }
      const body = responses[endpoint];
      const data = empty ? Object.fromEntries(Object.keys(body).map(key => [key, 0])) : body;
      http.expectOne({ method: 'GET', url: base + endpoint }).flush(data);
    }
    if (failure) {
      http.expectOne({ method: 'GET', url: base + failure })
        .flush({}, { status: 503, statusText: 'Service Unavailable' });
    }
    expect(planning.isRefreshPending).toBe(false);
    return service.getManualCodingPlanningSnapshot(workspaceId);
  }

  it.each([false, true])('caches a successful result, empty = %s', empty => {
    const snapshot = refresh(undefined, empty);
    expect(snapshot?.variableCoverageOverview?.totalVariables).toBe(empty ? 0 : 3);
    expect(snapshot?.caseCoverageOverview?.totalCasesToCode).toBe(empty ? 0 : 11);
  });

  it.each(['variable-coverage-overview', 'case-coverage-overview'] as const)(
    'preserves the last good snapshot when %s fails', endpoint => {
      const previous = refresh();
      expect(previous?.caseCoverageOverview?.totalCasesToCode).toBe(11);
      const statistics = TestBed.inject(ManualCodingStatisticsFacade);
      expect(refresh(endpoint, true)).toBe(previous);
      expect(statistics.coverageUnavailable()).toBe(true);
      expect(refresh(undefined, true)?.caseCoverageOverview?.totalCasesToCode).toBe(0);
      expect(statistics.coverageUnavailable()).toBe(false);
    }
  );

  it('keeps the warning until both failed requests have recovered', () => {
    const statistics = TestBed.inject(ManualCodingStatisticsFacade);
    statistics.loadCaseCoverageOverview();
    statistics.loadVariableCoverageOverview();
    for (const kind of ['case', 'variable']) {
      http.expectOne(`${base}${kind}-coverage-overview`).flush({}, { status: 503, statusText: 'Unavailable' });
    }
    statistics.loadVariableCoverageOverview();
    http.expectOne(`${base}variable-coverage-overview`).flush(responses['variable-coverage-overview']);
    expect(statistics.coverageUnavailable()).toBe(true);
    statistics.loadCaseCoverageOverview();
    http.expectOne(`${base}case-coverage-overview`).flush(responses['case-coverage-overview']);
    expect(statistics.coverageUnavailable()).toBe(false);
  });

  it.each(endpoints)('does not cache a partial snapshot after HTTP 503 for %s', endpoint => {
    expect(refresh(endpoint)).toBeNull();
    expect(refresh()?.variableCoverageOverview?.totalVariables).toBe(3);
  });
});
