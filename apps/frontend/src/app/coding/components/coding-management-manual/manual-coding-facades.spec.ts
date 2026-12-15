import { Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { MissingsProfilesDto } from '../../../../../../../api-dto/coding/missings-profiles.dto';
import { GermanTranslationsTestingModule, translateGerman } from '../../../../testing/german-translations';
import type { CodingFreshnessSummaryDto } from '../../../../../../../api-dto/coding/coding-freshness.dto';
import { ResponseAnalysisDto } from '../../../../../../../api-dto/coding/response-analysis.dto';
import { AppService } from '../../../core/services/app.service';
import { ResponseMatchingFlag, WorkspaceSettingsService } from '../../../shared/services/workspace/workspace-settings.service';
import { CodingBackgroundJobsService } from '../../services/coding-background-jobs.service';
import { CodingJobBackendService } from '../../services/coding-job-backend.service';
import { CodingStatisticsService } from '../../services/coding-statistics.service';
import { DoubleCodedReviewApiService } from '../../services/double-coded-review-api.service';
import { ManualCodingVariableCoverageOverview } from '../../services/manual-coding-planning-snapshot.model';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import { MissingsProfileService } from '../../services/missings-profile.service';
import { ManualCodingAnalysisFacade } from './manual-coding-analysis.facade';
import { ManualCodingPlanningFacade } from './manual-coding-planning.facade';
import { ManualCodingSettingsFacade } from './manual-coding-settings.facade';
import { ManualCodingSummaryFacade } from './manual-coding-summary.facade';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';

@Component({
  standalone: true,
  template: '<span class="count">{{statistics.variableCoverageOverview()?.totalVariables}}</span><span class="analysis">{{analysis.responseAnalysis()?.analysisTimestamp}}</span>',
  providers: [ManualCodingStatisticsFacade, ManualCodingSettingsFacade, ManualCodingAnalysisFacade, ManualCodingPlanningFacade, ManualCodingSummaryFacade]
})
class ManualFacadeHost {
  readonly planning = inject(ManualCodingPlanningFacade);
  readonly statistics = inject(ManualCodingStatisticsFacade);
  readonly settings = inject(ManualCodingSettingsFacade);
  readonly analysis = inject(ManualCodingAnalysisFacade);
  constructor() {
    this.analysis.setViewActivity(() => true);
    this.analysis.reloadRequested$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => this.analysis.loadResponseAnalysis());
  }
}

const coverage = (totalVariables: number): ManualCodingVariableCoverageOverview => ({
  totalVariables,
  coveredVariables: 0,
  coveredByDraft: 0,
  coveredByPendingReview: 0,
  coveredByApproved: 0,
  conflictedVariables: 0,
  missingVariables: totalVariables,
  coveragePercentage: 0,
  variableCaseCounts: [],
  coverageByStatus: {
    draft: [], pending_review: [], approved: [], conflicted: []
  }
});
const analysisValue = (isCalculating = false): ResponseAnalysisDto => ({
  isCalculating,
  analysisTimestamp: 'current',
  emptyResponses: { total: 0, totalUncoded: 0, items: [] },
  duplicateValues: {
    total: 0, totalResponses: 0, groups: [], isAggregationApplied: false
  }
} as ResponseAnalysisDto);

describe('manual coding feature lifetimes in native zoneless mode', () => {
  let fixture: ComponentFixture<ManualFacadeHost>;
  let host: ManualFacadeHost;
  let app: { selectedWorkspaceId: number; selectedWorkspaceId$: BehaviorSubject<number> };
  let api: {
    getCodingFreshness: jest.Mock;
    getVariableCoverageOverview: jest.Mock; getResponseAnalysis: jest.Mock; saveAggregationSettings: jest.Mock;
    setResponseAnalysisGuardRunning: jest.Mock; trackResponseAnalysisGuardUntilComplete: jest.Mock;
    saveManualCodingPlanningSnapshot: jest.Mock; beginManualCodingPlanningSnapshot?: jest.Mock;
  };
  let snack: { open: jest.Mock };
  const changeWorkspace = (id: number): void => { app.selectedWorkspaceId = id; app.selectedWorkspaceId$.next(id); };

  beforeEach(() => {
    app = { selectedWorkspaceId: 5, selectedWorkspaceId$: new BehaviorSubject(5) };
    api = {
      getCodingFreshness: jest.fn(),
      getVariableCoverageOverview: jest.fn(),
      getResponseAnalysis: jest.fn(),
      saveAggregationSettings: jest.fn(),
      setResponseAnalysisGuardRunning: jest.fn(),
      trackResponseAnalysisGuardUntilComplete: jest.fn(),
      saveManualCodingPlanningSnapshot: jest.fn()
    };
    snack = { open: jest.fn() };
    TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, ManualFacadeHost],
      providers: [
        { provide: MissingsProfileService, useValue: { getMissingsProfileDetails: jest.fn().mockReturnValue(of(null)) } },
        { provide: WorkspaceSettingsService, useValue: {} },
        { provide: AppService, useValue: app }, { provide: TestPersonCodingService, useValue: api },
        { provide: CodingJobBackendService, useValue: {} }, { provide: CodingStatisticsService, useValue: {} },
        { provide: DoubleCodedReviewApiService, useValue: {} }, { provide: CodingBackgroundJobsService, useValue: {} },
        { provide: MatSnackBar, useValue: snack }, { provide: TranslateService, useValue: { instant: translateGerman } }
      ]
    });
    fixture = TestBed.createComponent(ManualFacadeHost);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });
  afterEach(() => { fixture.destroy(); jest.useRealTimers(); });

  it('discards old missing codes across workspace switches and distinguishes missing from null scores', () => {
    const profiles = jest.mocked(TestBed.inject(MissingsProfileService));
    const pending = new Subject<null>();
    const profile = (score?: string | number | null, code: number | null = -18) => Object.assign(new MissingsProfilesDto(), {
      label: 'IQB-Standard', missings: JSON.stringify([{ id: 'mir', code, score }])
    });
    const details = profiles.getMissingsProfileDetails;
    details.mockReturnValueOnce(pending).mockReturnValueOnce(of(profile(null)))
      .mockReturnValueOnce(of(profile())).mockReturnValueOnce(of(profile('2')))
      .mockReturnValueOnce(of(profile(0, null)))
      .mockReturnValueOnce(of(profile(0)));
    changeWorkspace(6);
    changeWorkspace(5);
    expect(host.settings.emptyResponseMissing()).toEqual({ code: -18, score: null });
    pending.next(null);
    expect(host.settings.emptyResponseMissing()?.code).toBe(-18);
    changeWorkspace(6);
    expect(host.settings.emptyResponseMissing()).toBeNull();
    changeWorkspace(5);
    expect(host.settings.emptyResponseMissing()).toEqual({ code: -18, score: 2 });
    changeWorkspace(6);
    expect(host.settings.emptyResponseMissing()).toBeNull();
    changeWorkspace(5);
    expect(host.settings.emptyResponseMissing()).toEqual({ code: -18, score: 0 });
    expect(details).toHaveBeenLastCalledWith(5, 'IQB-Standard');
  });

  it('exposes read-only settings and event streams and owns restored snapshots', () => {
    const flags = [ResponseMatchingFlag.NO_AGGREGATION];
    const localFlags = [ResponseMatchingFlag.NO_AGGREGATION, ResponseMatchingFlag.IGNORE_CASE];
    host.settings.restoreSettings({ flags, threshold: 1 }, localFlags);
    flags.push(ResponseMatchingFlag.IGNORE_WHITESPACE);
    localFlags.length = 0;
    expect(host.settings.persistedResponseMatchingFlags).toEqual([ResponseMatchingFlag.NO_AGGREGATION]);
    expect(host.settings.responseMatchingFlags()).toEqual([ResponseMatchingFlag.NO_AGGREGATION, ResponseMatchingFlag.IGNORE_CASE]);
    expect(host.settings.duplicateAggregationThreshold()).toBe(2);
    expect('set' in host.settings.responseMatchingFlags).toBe(false);
    expect('set' in host.settings.duplicateAggregationThreshold).toBe(false);
    expect('next' in host.settings.thresholdSaved$).toBe(false);
    expect('next' in host.planning.restored$).toBe(false);
    expect('next' in host.planning.freshnessRefreshRequested$).toBe(false);
  });

  it('exposes statistics, analysis and loading state without writable signal APIs', () => {
    for (const state of [
      host.statistics.variableCoverageOverview, host.statistics.codingProgressOverview,
      host.statistics.isLoadingVariableCoverage, host.statistics.isLoadingManualCodingScopeSummary,
      host.analysis.responseAnalysis, host.analysis.responseAnalysisError,
      host.analysis.emptyPageIndex, host.analysis.isLoadingResponseAnalysis
    ]) {
      expect('set' in state).toBe(false);
      expect('update' in state).toBe(false);
    }
    host.analysis.changeEmptyPage(2, 25);
    host.analysis.changeDuplicatePage(3, 50);
    expect(host.analysis.emptyPageIndex()).toBe(2);
    host.analysis.resetPages();
    expect(host.analysis.emptyPageIndex()).toBe(0);
    expect(host.analysis.duplicatePageIndex()).toBe(0);
    expect(host.analysis.emptyPageSize()).toBe(25);
    host.statistics.restorePlanningSnapshot({ variableCoverageOverview: coverage(4) });
    expect(host.statistics.variableCoverageOverview()?.totalVariables).toBe(4);
  });

  it.each([
    ['missing', false, false, 0, true],
    ['calculating', true, true, 3, true],
    ['empty', true, false, 0, true],
    ['outdated', true, false, 3, true],
    ['current', true, false, 3, false]
  ] as const)('loads the %s planning analysis only when needed', (state, exists, calculating, rawCases, expected) => {
    host.analysis.restoreAnalysis(exists ? {
      ...analysisValue(calculating),
      aggregationSummary: {
        duplicateGroups: 0,
        duplicateResponses: 0,
        collapsedCases: 0,
        rawCases,
        effectiveCases: rawCases,
        threshold: null,
        aggregationActive: false
      }
    } : null);
    const pending = new Subject<ResponseAnalysisDto>();
    api.getResponseAnalysis.mockReturnValue(pending);
    host.analysis.loadForPlanningIfNeeded(state === 'outdated');
    host.analysis.loadForPlanningIfNeeded(state === 'outdated');
    expect(api.getResponseAnalysis).toHaveBeenCalledTimes(expected ? 1 : 0);
  });

  it('throttles freshness within a workspace and saves only the new workspace summary after switching', () => {
    const first: CodingFreshnessSummaryDto = {
      workspaceId: 5,
      currentRevision: 10,
      items: [{
        version: 'v2',
        state: 'MANUAL_REVIEW_REQUIRED',
        unitCount: 17,
        affectedResponseCount: 901
      }]
    };
    const second: CodingFreshnessSummaryDto = { workspaceId: 6, currentRevision: 1, items: [] };
    const pending = new Subject<CodingFreshnessSummaryDto>();
    api.getCodingFreshness.mockReturnValueOnce(of(first)).mockReturnValueOnce(pending);
    api.beginManualCodingPlanningSnapshot = jest.fn(() => 1);

    host.statistics.loadCodingFreshness();
    host.statistics.loadCodingFreshness();
    expect(api.getCodingFreshness.mock.calls).toEqual([[5]]);
    expect(host.statistics.codingFreshnessSummary()).toEqual(first);

    changeWorkspace(6);
    expect(host.statistics.codingFreshnessSummary()).toBeNull();
    host.planning.beginPlanningDataRefresh();
    host.statistics.loadCodingFreshness();
    expect(api.getCodingFreshness.mock.calls).toEqual([[5], [6]]);
    host.planning.trySavePlanningDataBundleSnapshot();
    expect(api.saveManualCodingPlanningSnapshot).not.toHaveBeenCalled();

    pending.next(second);
    pending.complete();
    expect(api.saveManualCodingPlanningSnapshot).toHaveBeenCalledWith(
      6, expect.objectContaining({ codingFreshnessSummary: second }), 1
    );
  });

  it('renders a delayed statistic and cancels its superseded request', async () => {
    const old = new Subject<ManualCodingVariableCoverageOverview>();
    const latest = new Subject<ManualCodingVariableCoverageOverview>();
    api.getVariableCoverageOverview.mockReturnValueOnce(old).mockReturnValueOnce(latest);
    host.statistics.loadVariableCoverageOverview();
    host.statistics.loadVariableCoverageOverview();
    expect(old.observed).toBe(false);
    latest.next(coverage(7)); latest.complete();
    old.next(coverage(99));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.count').textContent).toBe('7');
    expect(host.statistics.isLoadingVariableCoverage()).toBe(false);
  });

  it.each(['workspace', 'destroy'] as const)('unsubscribes statistics on %s and ignores late results', target => {
    const pending = new Subject<ManualCodingVariableCoverageOverview>();
    api.getVariableCoverageOverview.mockReturnValue(pending);
    host.statistics.loadVariableCoverageOverview();
    if (target === 'workspace') { changeWorkspace(6); changeWorkspace(5); } else fixture.destroy();
    expect(pending.observed).toBe(false);
    pending.next(coverage(99));
    expect(host.statistics.variableCoverageOverview()).toBeNull();
  });

  it('releases failed statistics and renders a later retry without detectChanges', async () => {
    const failed = new Subject<ManualCodingVariableCoverageOverview>();
    api.getVariableCoverageOverview.mockReturnValueOnce(failed).mockReturnValueOnce(of(coverage(3)));
    host.statistics.loadVariableCoverageOverview();
    failed.error(new Error('offline'));
    expect(host.statistics.isLoadingVariableCoverage()).toBe(false);
    host.statistics.loadVariableCoverageOverview();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.count').textContent).toBe('3');
  });

  it('retains the background guard on a polling error and retries once the timer elapses', () => {
    jest.useFakeTimers();
    const first = new Subject<ResponseAnalysisDto>();
    const failed = new Subject<ResponseAnalysisDto>();
    api.getResponseAnalysis.mockReturnValueOnce(first).mockReturnValueOnce(failed).mockReturnValue(of(analysisValue()));
    host.analysis.loadResponseAnalysis(); first.next(analysisValue(true)); first.complete();
    jest.advanceTimersByTime(5000); failed.error(new Error('temporary'));
    expect(host.analysis.responseAnalysisGuardActive).toBe(true);
    expect(snack.open).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(5000);
    expect(api.getResponseAnalysis).toHaveBeenCalledTimes(3);
    expect(host.analysis.responseAnalysisGuardActive).toBe(false);
    jest.advanceTimersByTime(15000);
    expect(api.getResponseAnalysis).toHaveBeenCalledTimes(3);
  });

  it('never caches a planning bundle between a failed analysis and its error state update', () => {
    const pending = new Subject<ResponseAnalysisDto>();
    api.getResponseAnalysis.mockReturnValue(pending);
    api.beginManualCodingPlanningSnapshot = jest.fn(() => 1);
    host.planning.beginPlanningDataRefresh();
    host.analysis.loadResponseAnalysis();
    pending.error(new Error('offline'));
    expect(api.saveManualCodingPlanningSnapshot).not.toHaveBeenCalled();
    expect(host.planning.isRefreshPending).toBe(false);
    expect(host.analysis.responseAnalysisError()).toContain('offline');
  });

  it('hands off calculating work when leaving the analysis view and removes its timer', () => {
    jest.useFakeTimers();
    api.getResponseAnalysis.mockReturnValue(of(analysisValue(true)));
    host.analysis.loadResponseAnalysis();
    host.analysis.setViewActivity(() => false);
    host.analysis.stop();
    expect(api.trackResponseAnalysisGuardUntilComplete).toHaveBeenCalledWith(5, 2);
    jest.advanceTimersByTime(15000);
    expect(api.getResponseAnalysis).toHaveBeenCalledTimes(1);
  });

  it('serializes threshold saves and keeps the newest threshold while an earlier save finishes', () => {
    jest.useFakeTimers();
    const first = new Subject<unknown>(); const second = new Subject<unknown>();
    api.saveAggregationSettings.mockReturnValueOnce(first).mockReturnValueOnce(second);
    host.settings.updateLocalMatchingFlags([ResponseMatchingFlag.NO_AGGREGATION, ResponseMatchingFlag.IGNORE_CASE]);
    host.settings.updateThreshold(3); host.settings.saveThreshold(3);
    jest.advanceTimersByTime(1000);
    host.settings.updateThreshold(4); host.settings.saveThreshold(4);
    jest.advanceTimersByTime(1000);
    expect(api.saveAggregationSettings).toHaveBeenCalledTimes(1);
    first.next({ success: true, flags: [ResponseMatchingFlag.NO_AGGREGATION], threshold: 3 }); first.complete();
    expect(host.settings.duplicateAggregationThreshold()).toBe(4);
    expect(api.saveAggregationSettings).toHaveBeenLastCalledWith(5, 4, [ResponseMatchingFlag.NO_AGGREGATION]);
    expect(host.settings.responseMatchingFlags()).toContain(ResponseMatchingFlag.IGNORE_CASE);
    second.next({ success: true, flags: [ResponseMatchingFlag.NO_AGGREGATION], threshold: 4 }); second.complete();
    expect(host.settings.isSavingThreshold()).toBe(false);
  });

  it('does not submit a queued threshold after an A to B to A workspace change', () => {
    jest.useFakeTimers();
    host.settings.saveThreshold(3);
    changeWorkspace(6); changeWorkspace(5);
    jest.advanceTimersByTime(1000);
    expect(api.saveAggregationSettings).not.toHaveBeenCalled();
  });

  it('keeps the newest threshold busy and suppresses old errors during debounce', () => {
    jest.useFakeTimers();
    const old = new Subject<unknown>();
    api.saveAggregationSettings.mockReturnValueOnce(old).mockReturnValue(of({ success: true, flags: [], threshold: 4 }));
    host.settings.saveThreshold(3);
    expect(host.settings.isSavingThreshold()).toBe(true);
    jest.advanceTimersByTime(1000);
    host.settings.updateThreshold(4);
    host.settings.saveThreshold(4);
    old.error(new Error('old failure'));
    expect(snack.open).not.toHaveBeenCalled();
    expect(host.settings.duplicateAggregationThreshold()).toBe(4);
    expect(host.settings.isSavingThreshold()).toBe(true);
    jest.advanceTimersByTime(1000);
    expect(host.settings.isSavingThreshold()).toBe(false);
    expect(api.saveAggregationSettings).toHaveBeenCalledTimes(2);
  });

  it('allows retrying the same threshold after a failed save', () => {
    jest.useFakeTimers();
    const failed = new Subject<unknown>();
    api.saveAggregationSettings.mockReturnValueOnce(failed).mockReturnValue(of({ success: true, flags: [], threshold: 3 }));
    host.settings.saveThreshold(3); jest.advanceTimersByTime(1000); failed.error(new Error('offline'));
    host.settings.saveThreshold(3); jest.advanceTimersByTime(1000);
    expect(api.saveAggregationSettings).toHaveBeenCalledTimes(2);
    expect(host.settings.duplicateAggregationThreshold()).toBe(3);
    expect(host.settings.isSavingThreshold()).toBe(false);
  });
});
