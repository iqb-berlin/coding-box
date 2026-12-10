import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  EMPTY, Observable, of, Subject, throwError
} from 'rxjs';
import { ManualCodingExportWorkflowFacade } from './manual-coding-export-workflow.facade';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { ManualCodingAnalysisFacade } from './manual-coding-analysis.facade';
import { ManualCodingRefreshWorkflowFacade } from './manual-coding-refresh-workflow.facade';
import { CodingBackgroundJobsService } from '../../services/coding-background-jobs.service';
import type {
  ManualCodeAvailabilityWarningDto
} from '../../../../../../../api-dto/coding/manual-code-availability.dto';
import { environment } from '../../../../environments/environment';
import { AppService } from '../../../core/services/app.service';
import { SERVER_URL } from '../../../injection-tokens';
import {
  createReplayAuthTokenError,
  ExportJobService
} from '../../../shared/services/file/export-job.service';
import { ResponseMatchingFlag, WorkspaceSettingsService } from '../../../shared/services/workspace/workspace-settings.service';
import { CoderService } from '../../services/coder.service';
import { CodingJobBackendService } from '../../services/coding-job-backend.service';
import { DoubleCodedReviewApiService } from '../../services/double-coded-review-api.service';
import type { ManualCodingPlanningSnapshot } from '../../services/manual-coding-planning-snapshot.model';
import { AggregationSettingsResponse, TestPersonCodingService } from '../../services/test-person-coding.service';
import { CohensKappaStatisticsComponent } from '../cohens-kappa-statistics/cohens-kappa-statistics.component';
import { DoubleCodedReviewComponent } from '../double-coded-review/double-coded-review.component';
import { ManualCodingExportDialogComponent } from '../manual-coding-export-dialog/manual-coding-export-dialog.component';
import { ManualCodingCompletionFacade } from './manual-coding-completion.facade';
import { CodingManagementManualComponent } from './coding-management-manual.component';
import { ManualCodingAggregationFacade } from './manual-coding-aggregation.facade';
import { ManualCodingExportScopeFacade } from './manual-coding-export-scope.facade';
import { ManualCodingJobsRefreshFacade } from './manual-coding-jobs-refresh.facade';
import { ManualCodingPlanningFacade } from './manual-coding-planning.facade';
import { ManualCodingSettingsFacade } from './manual-coding-settings.facade';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';

type VariableCoverageOverview = NonNullable<
  ReturnType<CodingManagementManualComponent['variableCoverageOverview']>
>;
type CaseCoverageOverview = NonNullable<
  ReturnType<CodingManagementManualComponent['caseCoverageOverview']>
>;
type CodingProgressOverview = NonNullable<
  ReturnType<CodingManagementManualComponent['codingProgressOverview']>
>;
type ManualAppliedResultsOverview = NonNullable<
  ReturnType<CodingManagementManualComponent['appliedResultsOverview']>
>;

const createManualCodeAvailabilityWarning = (
  unitName: string,
  variableId: string
): ManualCodeAvailabilityWarningDto => ({
  unitName,
  variableId,
  responseCount: 5,
  casesInJobs: 0,
  availableCases: 5,
  uniqueCasesAfterAggregation: 5,
  regularCodeCount: 2,
  selectableRegularCodeCount: 0,
  onlySpecialOptionsAvailable: true,
  message: 'Variable hat keine regulären Codes mit manueller Instruktion.'
});

describe('CodingManagementManualComponent', () => {
  const statisticsFacade = () => fixture.debugElement.injector.get(ManualCodingStatisticsFacade);
  const analysisFacade = () => fixture.debugElement.injector.get(ManualCodingAnalysisFacade);
  const pendingStatistics = new Map<string, () => void>();
  const setStatisticLoading = (name: string, loading: boolean): void => {
    if (!loading) { pendingStatistics.get(name)?.(); return; }
    const reply = new Subject<never>();
    pendingStatistics.set(name, () => reply.complete());
    const api = TestBed.inject(TestPersonCodingService);
    const backend = TestBed.inject(CodingJobBackendService);
    const statistics = statisticsFacade();
    if (name === 'isLoadingCodingProgress') {
      jest.spyOn(api, 'getCodingProgressOverview').mockReturnValueOnce(reply);
      statistics.loadCodingProgressOverview();
    } else if (name === 'isLoadingAppliedResultsOverview') {
      jest.spyOn(api, 'getAppliedResultsOverview').mockReturnValueOnce(reply);
      statistics.loadAppliedResultsOverview();
    } else if (name === 'isLoadingCodingIncompleteVariables') {
      const variables = new Subject<ReturnType<CodingManagementManualComponent['codingIncompleteVariables']>>();
      pendingStatistics.set(name, () => { variables.next([]); variables.complete(); });
      // The overview follows the variable request; keep that next stage pending too.
      jest.spyOn(api, 'getAppliedResultsOverview').mockReturnValueOnce(new Subject<never>());
      jest.spyOn(backend, 'getManualCodingScopeSummary').mockReturnValueOnce(EMPTY);
      jest.spyOn(backend, 'getManualCodeAvailabilityWarnings').mockReturnValueOnce(EMPTY);
      jest.spyOn(backend, 'getCodingIncompleteVariables').mockReturnValueOnce(variables);
      statistics.loadCodingIncompleteVariables();
    } else if (name === 'isLoadingManualFreshnessJobSummary') {
      jest.spyOn(backend, 'getCodingJobs').mockReturnValueOnce(reply);
      statistics.loadManualFreshnessJobSummary();
    } else if (name === 'isLoadingDoubleCodingConflictSummary') {
      jest.spyOn(TestBed.inject(DoubleCodedReviewApiService), 'getDoubleCodedVariablesForReview').mockReturnValueOnce(reply);
      statistics.loadOpenDoubleCodingConflictSummary();
    }
  };
  const settingsFacade = () => fixture.debugElement.injector.get(ManualCodingSettingsFacade);
  const planningFacade = () => fixture.debugElement.injector.get(ManualCodingPlanningFacade);
  const aggregationFacade = () => fixture.debugElement.injector.get(ManualCodingAggregationFacade);
  const setPersistedMatchingFlags = (flags: ResponseMatchingFlag[]): void => {
    const settings = settingsFacade();
    const localFlags = [...settings.responseMatchingFlags()];
    settings.restoreSettings({ threshold: settings.duplicateAggregationThreshold(), flags }, localFlags);
  };
  let component: CodingManagementManualComponent;
  let fixture: ComponentFixture<CodingManagementManualComponent>;

  const fakeActivatedRoute = {
    snapshot: { data: {}, queryParamMap: convertToParamMap({}) }
  } as ActivatedRoute;

  beforeEach(async () => {
    pendingStatistics.clear();
    const dialogMock = { open: jest.fn().mockReturnValue({ afterClosed: () => of(undefined) }) };
    await TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: fakeActivatedRoute
        },
        {
          provide: SERVER_URL,
          useValue: environment.backendUrl
        },
        {
          provide: MatSnackBar,
          useValue: { open: jest.fn() }
        },
        {
          provide: MatDialog,
          useValue: dialogMock
        },
        {
          provide: CoderService,
          useValue: {
            getCoders: jest.fn().mockReturnValue(of([])),
            getCodersForExport: jest.fn().mockReturnValue(of([]))
          }
        },
        {
          provide: ExportJobService,
          useValue: {
            startJob: jest.fn().mockReturnValue(of({ jobId: 'export-1' })),
            estimateJob: jest.fn().mockReturnValue(of({
              exportType: 'by-variable',
              unitVariableCount: 12,
              worksheetLimit: 1000,
              exceedsWorksheetLimit: false
            }))
          }
        },
        {
          provide: Router,
          useValue: { navigate: jest.fn() }
        },
        { provide: WorkspaceSettingsService, useValue: { getAutoRefreshManualCodingJobs: jest.fn().mockReturnValue(of(false)) } },
        provideHttpClient(),
        provideHttpClientTesting()
      ],
      imports: [GermanTranslationsTestingModule, CodingManagementManualComponent, TranslateModule.forRoot()]
    }).overrideComponent(CodingManagementManualComponent, {
      add: { providers: [{ provide: MatDialog, useValue: dialogMock }] }
    }).compileComponents();

    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('de', {
      'coding-management-manual': {
        'coding-progress': {
          'info-tooltip':
            'Erklärung zur Berechnung der Fortschrittswerte anzeigen',
          'info-total-title': 'Gesamt zu kodierende Fälle',
          'info-total-desc': 'Zählt die Basisanzahl eindeutiger Antworten.',
          'info-completed-title': 'Abgeschlossene Fälle',
          'info-completed-desc':
            'Zählt die Anzahl der eindeutigen abgeschlossenen Fälle.',
          'info-aggregation-title': 'Antwortwert-Aggregation, falls aktiv',
          'info-aggregation-desc':
            'Wenn Antwortwert-Aggregation aktiv ist, werden gleiche Antwortwerte pro Aufgabe/Variable gruppiert. Pro Gruppe wird ein Repräsentant in den Kodierjob gegeben; die Kodierung gilt anschließend für die zugehörigen Rohantworten. Abgeleitete Variablen werden nicht aggregiert.',
          'aggregation-note':
            'Antwortwert-Aggregation ist aktiv: {{rawCases}} Rohantworten werden zu {{effectiveCases}} effektiven Kodierfällen zusammengefasst. Dadurch müssen bei Schwelle {{threshold}} {{collapsedCases}} gleichwertige Rohantworten nicht separat manuell kodiert werden.',
          'analysis-aggregation-note':
            'Antwort-Analyse: {{rawCases}} Rohantworten ergeben {{effectiveCases}} effektive Kodierfälle.',
          'analysis-aggregation-savings':
            '{{collapsedCases}} gleichwertige Rohantworten werden in dieser Analyse nicht separat als Kodierfälle gezählt.'
        },
        freshness: {
          'second-autocoding-ready-title': 'Auto-Coding 2 bereit',
          'second-autocoding-ready-summary':
            'Die manuelle Kodierung ist abgeschlossen. Auto-Coding 2 kann nun für {{taskResults}} gestartet oder aktualisiert werden. Das betrifft {{responses}}.',
          'second-autocoding-ready-help':
            'Starten Sie Auto-Coding 2 in der Kodierübersicht. {{taskResultHelp}}'
        },
        'completed-jobs': {
          'readonly-note': 'Nur lesbar'
        },
        'response-analysis': {
          'outdated-note':
            'Diese Antwort-Analyse basiert auf {{analysisRawCases}} Rohantworten. Der aktuelle manuelle Vorbereitungsbestand umfasst {{referenceRawCases}} Rohantworten. Bitte neu berechnen; deshalb kann die hier gezeigte Einsparung von den Fortschrittswerten abweichen.',
          'rest-scope-note':
            'Diese Antwort-Analyse basiert auf {{analysisRawCases}} vorbereiteten Rohantworten. Der aktuelle manuelle Arbeitsumfang umfasst {{currentRawManualResponses}} Rohantworten, weil nicht alle analysierten Antworten in der aktuellen manuellen Planung berücksichtigt werden.'
        },
        errors: {
          'replay-auth-token-failed':
            'Replay-Links konnten nicht vorbereitet werden, weil kein Auth-Token erstellt werden konnte. Exportjob wurde nicht gestartet.'
        },
        buttons: {
          'show-more-manual-code-warnings': '+{{count}} weitere anzeigen',
          'show-fewer-manual-code-warnings': 'Weniger anzeigen'
        }
      }
    }, true);
    translateService.use('de');

    jest.spyOn(TestBed.inject(TestPersonCodingService), 'getAggregationSettings').mockReturnValue(of({
      flags: [], threshold: 2, aggregationActive: false, success: true, revertedResponses: 0, message: ''
    }));
    fixture = TestBed.createComponent(CodingManagementManualComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should keep tracking the response-analysis guard after destroy while analysis is calculating', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        setResponseAnalysisGuardRunning: (
          workspaceId: number,
          isRunning: boolean
        ) => void;
        trackResponseAnalysisGuardUntilComplete: (
          workspaceId: number,
          threshold?: number
        ) => void;
      };
      setResponseAnalysisGuardActive: (isActive: boolean) => void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const setGuardSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'setResponseAnalysisGuardRunning')
      .mockImplementation(() => undefined);
    const trackGuardSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'trackResponseAnalysisGuardUntilComplete')
      .mockImplementation(() => undefined);

    componentInternals.setResponseAnalysisGuardActive(true);
    fixture.destroy();

    expect(setGuardSpy).toHaveBeenCalledWith(5, true);
    expect(trackGuardSpy).toHaveBeenCalledWith(5, 2);
  });

  it('should not clear the response-analysis guard on destroy when it is not owned by this component', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        setResponseAnalysisGuardRunning: (
          workspaceId: number,
          isRunning: boolean
        ) => void;
      };
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const setGuardSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'setResponseAnalysisGuardRunning')
      .mockImplementation(() => undefined);

    fixture.destroy();

    expect(setGuardSpy).not.toHaveBeenCalledWith(5, false);
  });

  it('should keep the response-analysis guard active after a transient polling error', () => {
    jest.useFakeTimers();
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        getResponseAnalysis: jest.Mock;
        setResponseAnalysisGuardRunning: (
          workspaceId: number,
          isRunning: boolean
        ) => void;
      };
      setResponseAnalysisGuardActive: (isActive: boolean) => void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const setGuardSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'setResponseAnalysisGuardRunning')
      .mockImplementation(() => undefined);
    const getResponseAnalysisSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'getResponseAnalysis')
      .mockReturnValueOnce(throwError(() => new Error('temporary polling error')))
      .mockReturnValueOnce(of({
        emptyResponses: { total: 0, totalUncoded: 0, items: [] },
        duplicateValues: { total: 0, totalResponses: 0, groups: [] },
        matchingFlags: [],
        isCalculating: false
      }));

    try {
      componentInternals.setResponseAnalysisGuardActive(true);
      setGuardSpy.mockClear();

      component.loadResponseAnalysis();

      expect(getResponseAnalysisSpy).toHaveBeenCalledTimes(1);
      expect(setGuardSpy).not.toHaveBeenCalledWith(5, false);

      jest.advanceTimersByTime(5000);

      expect(getResponseAnalysisSpy).toHaveBeenCalledTimes(2);
      expect(setGuardSpy).toHaveBeenLastCalledWith(5, false);
    } finally {
      fixture.destroy();
      jest.useRealTimers();
    }
  });

  it('should discard a pending snapshot when leaving the planning flow', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      hasLoadedPlanningDataBundle: boolean;
      isPlanningDataBundleLoadPending: boolean;
      planningDataBundleCacheGeneration: number | null;
      testPersonCodingService: {
        beginManualCodingPlanningSnapshot(): number;
        saveManualCodingPlanningSnapshot: jest.Mock;
        getResponseAnalysis: jest.Mock;
        getVariableCoverageOverview: jest.Mock;
        setResponseAnalysisGuardRunning: (
          workspaceId: number,
          isRunning: boolean
        ) => void;
      };
      trySavePlanningDataBundleSnapshot(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    component.selectedManualTabIndex.set(1);
    planningFacade().markPlanningDataAvailable();
    planningFacade().beginPlanningDataRefresh();
    let responseAnalysisUnsubscribed = false;
    const saveSnapshotSpy = jest
      .spyOn(
        componentInternals.testPersonCodingService,
        'saveManualCodingPlanningSnapshot'
      )
      .mockImplementation();
    jest
      .spyOn(componentInternals.testPersonCodingService, 'setResponseAnalysisGuardRunning')
      .mockImplementation(() => undefined);
    jest
      .spyOn(componentInternals.testPersonCodingService, 'getResponseAnalysis')
      .mockReturnValue(new Observable(() => (
        () => {
          responseAnalysisUnsubscribed = true;
        }
      )));

    const variableCoverage = new Subject<never>();
    jest.spyOn(componentInternals.testPersonCodingService, 'getVariableCoverageOverview').mockReturnValue(variableCoverage);
    statisticsFacade().loadVariableCoverageOverview();
    expect(variableCoverage.observed).toBe(true);
    component.loadResponseAnalysis();
    expect(component.isLoadingResponseAnalysis()).toBe(true);

    component.onManualTabChanged(2);
    componentInternals.trySavePlanningDataBundleSnapshot();

    expect(variableCoverage.observed).toBe(false);
    expect(responseAnalysisUnsubscribed).toBe(true);
    expect(component.isLoadingResponseAnalysis()).toBe(false);
    expect(componentInternals.hasLoadedPlanningDataBundle).toBe(false);
    expect(planningFacade().isRefreshPending).toBe(false);
    expect(saveSnapshotSpy).not.toHaveBeenCalled();
  });

  it('should discard a pending planning snapshot before destroy finalizers run', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      hasLoadedPlanningDataBundle: boolean;
      isPlanningDataBundleLoadPending: boolean;
      planningDataBundleCacheGeneration: number | null;
      testPersonCodingService: {
        beginManualCodingPlanningSnapshot(): number;
        saveManualCodingPlanningSnapshot: jest.Mock;
      };
      trySavePlanningDataBundleSnapshot(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    planningFacade().markPlanningDataAvailable();
    planningFacade().beginPlanningDataRefresh();
    const saveSnapshotSpy = jest
      .spyOn(
        componentInternals.testPersonCodingService,
        'saveManualCodingPlanningSnapshot'
      )
      .mockImplementation();

    const planning = planningFacade();
    fixture.destroy();
    componentInternals.trySavePlanningDataBundleSnapshot();

    expect(componentInternals.hasLoadedPlanningDataBundle).toBe(false);
    expect(planning.isRefreshPending).toBe(false);
    expect(saveSnapshotSpy).not.toHaveBeenCalled();
  });

  it('should hand off the response-analysis guard when leaving the preparation flow while analysis is calculating', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        setResponseAnalysisGuardRunning: (
          workspaceId: number,
          isRunning: boolean
        ) => void;
        trackResponseAnalysisGuardUntilComplete: (
          workspaceId: number,
          threshold?: number
        ) => void;
      };
      setResponseAnalysisGuardActive: (isActive: boolean) => void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    component.selectedManualTabIndex.set(0);
    const setGuardSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'setResponseAnalysisGuardRunning')
      .mockImplementation(() => undefined);
    const trackGuardSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'trackResponseAnalysisGuardUntilComplete')
      .mockImplementation(() => undefined);

    componentInternals.setResponseAnalysisGuardActive(true);
    setGuardSpy.mockClear();

    component.onManualTabChanged(2);
    fixture.destroy();

    expect(trackGuardSpy).toHaveBeenCalledTimes(1);
    expect(trackGuardSpy).toHaveBeenCalledWith(5, 2);
    expect(setGuardSpy).not.toHaveBeenCalledWith(5, false);
  });

  it('should run pending manual state and forced freshness refresh after a background guard clears', () => {
    component.selectedManualTabIndex.set(1);
    TestBed.inject(AppService).selectedWorkspaceId = 5;
    const jobs = TestBed.inject(CodingBackgroundJobsService);
    const workflow = fixture.debugElement.injector.get(ManualCodingRefreshWorkflowFacade);
    jobs.setJobRunning(5, 'freshness-coding', true);
    workflow.refreshAllStatistics();
    workflow.loadCodingFreshness({ force: true });
    const componentInternals = component as unknown as {
      loadManualTabData(tab: string, options?: { reloadCodingJobs?: boolean }): void;
    };
    const loadManualTabDataSpy = jest.spyOn(componentInternals, 'loadManualTabData').mockImplementation();
    const loadCodingFreshnessSpy = jest.spyOn(workflow, 'loadCodingFreshness').mockImplementation();

    jobs.setJobRunning(5, 'freshness-coding', false);

    expect(loadManualTabDataSpy).toHaveBeenCalledWith('planning', { reloadCodingJobs: false });
    expect(loadCodingFreshnessSpy).toHaveBeenCalledWith({ force: true });
  });

  it('should keep a suppressed manual refresh forced after a background guard clears', () => {
    component.selectedManualTabIndex.set(3);
    TestBed.inject(AppService).selectedWorkspaceId = 5;
    const jobs = TestBed.inject(CodingBackgroundJobsService);
    jobs.setJobRunning(5, 'freshness-coding', true);
    component.refreshManualCodingPlanning();
    const componentInternals = component as unknown as {
      loadManualTabData(tab: string, options?: { reloadCodingJobs?: boolean; forceRefresh?: boolean }): void;
    };
    const loadManualTabDataSpy = jest.spyOn(componentInternals, 'loadManualTabData').mockImplementation();
    const loadCodingFreshnessSpy = jest.spyOn(
      fixture.debugElement.injector.get(ManualCodingRefreshWorkflowFacade), 'loadCodingFreshness'
    ).mockImplementation();

    jobs.setJobRunning(5, 'freshness-coding', false);

    expect(loadManualTabDataSpy).toHaveBeenCalledWith('execution', {
      reloadCodingJobs: false,
      forceRefresh: true
    });
    expect(loadCodingFreshnessSpy).toHaveBeenCalledWith({ force: true });
  });

  it('should flag duplicate findings as diagnostic when aggregation is disabled', () => {
    analysisFacade().restoreAnalysis({
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: {
        total: 2,
        totalResponses: 5,
        groups: [],
        isAggregationApplied: false
      },
      aggregationSummary: {
        duplicateGroups: 2,
        duplicateResponses: 5,
        collapsedCases: 0,
        rawCases: 10,
        effectiveCases: 10,
        threshold: 2,
        aggregationActive: false
      },
      matchingFlags: ['NO_AGGREGATION'],
      analysisTimestamp: new Date().toISOString()
    });

    expect(component.hasDuplicateFindingsWithoutAggregation()).toBe(true);
    expect(component.hasPreparationWarnings()).toBe(true);
  });

  it('keeps response matching option changes local until aggregation is started', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        saveAggregationSettings: (...args: unknown[]) => Observable<unknown>;
      };
      codingJobBackendService: {
        triggerResponseAnalysis: (...args: unknown[]) => Observable<void>;
      };
    };
    const appService = componentInternals.appService;
    const testPersonCodingService = componentInternals.testPersonCodingService;
    const codingJobBackendService = componentInternals.codingJobBackendService;

    appService.selectedWorkspaceId = 5;
    settingsFacade().updateLocalMatchingFlags([ResponseMatchingFlag.NO_AGGREGATION]);

    const saveSpy = jest
      .spyOn(testPersonCodingService, 'saveAggregationSettings')
      .mockReturnValue(of({ success: true }));
    const triggerSpy = jest
      .spyOn(codingJobBackendService, 'triggerResponseAnalysis')
      .mockReturnValue(of(undefined));

    component.toggleMatchingFlag(ResponseMatchingFlag.IGNORE_CASE);
    component.toggleMatchingFlag(ResponseMatchingFlag.IGNORE_WHITESPACE);

    expect(component.responseMatchingFlags()).toEqual([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE,
      ResponseMatchingFlag.IGNORE_WHITESPACE
    ]);
    expect(component.hasPendingAggregationOptionsWithoutAggregation()).toBe(true);
    expect(saveSpy).not.toHaveBeenCalled();
    expect(triggerSpy).not.toHaveBeenCalled();
  });

  it('preserves pending response matching options when the aggregation threshold is saved', () => {
    jest.useFakeTimers();
    try {
      const componentInternals = component as unknown as {
        appService: { selectedWorkspaceId: number };
        persistedResponseMatchingFlags: ResponseMatchingFlag[];
        testPersonCodingService: {
          saveAggregationSettings: (...args: unknown[]) => Observable<unknown>;
        };
        refreshAggregationDependentViews: (
          includeResponseAnalysis?: boolean
        ) => void;
      };
      const appService = componentInternals.appService;
      const testPersonCodingService = componentInternals.testPersonCodingService;

      appService.selectedWorkspaceId = 5;
      settingsFacade().updateThreshold(2);
      settingsFacade().updateLocalMatchingFlags([
        ResponseMatchingFlag.NO_AGGREGATION,
        ResponseMatchingFlag.IGNORE_CASE,
        ResponseMatchingFlag.IGNORE_WHITESPACE
      ]);
      setPersistedMatchingFlags([
        ResponseMatchingFlag.NO_AGGREGATION
      ]);

      const saveSpy = jest
        .spyOn(testPersonCodingService, 'saveAggregationSettings')
        .mockReturnValue(
          of({
            success: true,
            threshold: 3,
            flags: [ResponseMatchingFlag.NO_AGGREGATION],
            aggregationActive: false,
            revertedResponses: 0,
            message: 'saved'
          })
        );
      jest
        .spyOn(componentInternals, 'refreshAggregationDependentViews')
        .mockImplementation(() => undefined);

      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);

      expect(saveSpy).toHaveBeenCalledWith(5, 3, [
        ResponseMatchingFlag.NO_AGGREGATION
      ]);
      expect(component.responseMatchingFlags()).toEqual([
        ResponseMatchingFlag.NO_AGGREGATION,
        ResponseMatchingFlag.IGNORE_CASE,
        ResponseMatchingFlag.IGNORE_WHITESPACE
      ]);
      expect(componentInternals.persistedResponseMatchingFlags).toEqual([
        ResponseMatchingFlag.NO_AGGREGATION
      ]);
      expect(component.hasPendingAggregationOptionsWithoutAggregation()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('aggregation threshold saves', () => {
    let requests: { threshold: number; reply: Subject<AggregationSettingsResponse> }[];
    let refreshSpy: jest.SpyInstance;

    beforeEach(() => {
      jest.useFakeTimers();
      requests = [];
      TestBed.inject(AppService).selectedWorkspaceId = 5;
      settingsFacade().updateLocalMatchingFlags([ResponseMatchingFlag.NO_AGGREGATION]);
      jest.spyOn(TestBed.inject(TestPersonCodingService), 'saveAggregationSettings')
        .mockImplementation((_workspaceId, threshold) => {
          const reply = new Subject<AggregationSettingsResponse>();
          requests.push({ threshold, reply });
          return reply;
        });
      refreshSpy = jest.spyOn(component as unknown as {
        refreshAggregationDependentViews: () => void;
      }, 'refreshAggregationDependentViews').mockImplementation(() => undefined);
    });

    afterEach(() => {
      fixture.destroy();
      jest.useRealTimers();
    });

    function completeRequest(index: number): void {
      requests[index].reply.next({
        success: true,
        threshold: requests[index].threshold,
        flags: [ResponseMatchingFlag.NO_AGGREGATION],
        aggregationActive: false,
        revertedResponses: 0,
        message: 'saved'
      });
      requests[index].reply.complete();
    }

    it('serializes writes and applies only the newest input', () => {
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      component.onThresholdChanged(4);
      jest.advanceTimersByTime(1000);

      expect(requests.map(request => request.threshold)).toEqual([3]);
      completeRequest(0);
      expect(requests.map(request => request.threshold)).toEqual([3, 4]);
      expect(component.duplicateAggregationThreshold()).toBe(4);
      expect(component.isApplyingDuplicateAggregation()).toBe(true);
      expect(refreshSpy).not.toHaveBeenCalled();

      completeRequest(1);
      expect(component.duplicateAggregationThreshold()).toBe(4);
      expect(component.isApplyingDuplicateAggregation()).toBe(false);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves newer input and the saving indicator during its debounce period', () => {
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      component.onThresholdChanged(4);
      jest.advanceTimersByTime(500);
      completeRequest(0);

      expect(component.duplicateAggregationThreshold()).toBe(4);
      expect(component.isApplyingDuplicateAggregation()).toBe(true);
      expect(refreshSpy).not.toHaveBeenCalled();
      jest.advanceTimersByTime(500);
      expect(requests.map(request => request.threshold)).toEqual([3, 4]);
      completeRequest(1);
      expect(component.isApplyingDuplicateAggregation()).toBe(false);
    });

    it('continues with a queued change after a failed older write', () => {
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      component.onThresholdChanged(4);
      jest.advanceTimersByTime(1000);
      requests[0].reply.error(new Error('save failed'));

      expect(requests.map(request => request.threshold)).toEqual([3, 4]);
      expect(component.duplicateAggregationThreshold()).toBe(4);
      expect(component.isApplyingDuplicateAggregation()).toBe(true);
      completeRequest(1);
      expect(component.isApplyingDuplicateAggregation()).toBe(false);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('skips queued values superseded by input still being debounced', () => {
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      component.onThresholdChanged(4);
      jest.advanceTimersByTime(1000);
      component.onThresholdChanged(5);
      completeRequest(0);

      expect(requests.map(request => request.threshold)).toEqual([3]);
      expect(component.duplicateAggregationThreshold()).toBe(5);
      expect(component.isApplyingDuplicateAggregation()).toBe(true);
      jest.advanceTimersByTime(1000);
      expect(requests.map(request => request.threshold)).toEqual([3, 5]);
      completeRequest(1);
      expect(component.isApplyingDuplicateAggregation()).toBe(false);
    });

    it('does not start a threshold write while matching mode is being saved', () => {
      jest.spyOn(settingsFacade(), 'isSavingMatchingMode').mockReturnValue(true);
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);

      expect(requests).toEqual([]);
      expect(component.duplicateAggregationThreshold()).toBe(2);
      expect(component.isApplyingDuplicateAggregation()).toBe(false);
    });

    it('uses matching options available when the queued write starts', () => {
      component.onThresholdChanged(3);
      settingsFacade().updateLocalMatchingFlags([
        ResponseMatchingFlag.NO_AGGREGATION, ResponseMatchingFlag.IGNORE_CASE
      ]);
      jest.advanceTimersByTime(1000);
      expect(TestBed.inject(TestPersonCodingService).saveAggregationSettings)
        .toHaveBeenCalledWith(5, 3, [ResponseMatchingFlag.NO_AGGREGATION]);
      completeRequest(0);
      expect(component.responseMatchingFlags()).toEqual([
        ResponseMatchingFlag.NO_AGGREGATION, ResponseMatchingFlag.IGNORE_CASE
      ]);
    });

    it.each(['http', 'response'])('allows retrying the same threshold after a %s failure', failure => {
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      if (failure === 'http') {
        requests[0].reply.error(new Error('save failed'));
      } else {
        requests[0].reply.next({
          success: false,
          threshold: 2,
          flags: [],
          aggregationActive: false,
          revertedResponses: 0,
          message: 'save failed'
        });
        requests[0].reply.complete();
      }
      expect(component.isApplyingDuplicateAggregation()).toBe(false);

      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      expect(requests.map(request => request.threshold)).toEqual([3, 3]);
      completeRequest(1);
      expect(component.isApplyingDuplicateAggregation()).toBe(false);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('discards queued writes and late replies when destroyed', () => {
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      component.onThresholdChanged(4);
      jest.advanceTimersByTime(1000);
      fixture.destroy();

      expect(requests[0].reply.observed).toBe(false);
      completeRequest(0);
      jest.advanceTimersByTime(1000);
      expect(requests.map(request => request.threshold)).toEqual([3]);
      expect(refreshSpy).not.toHaveBeenCalled();
    });

    it('does not save queued changes into another workspace or apply old replies there', () => {
      component.onThresholdChanged(3);
      jest.advanceTimersByTime(1000);
      component.onThresholdChanged(4);
      jest.advanceTimersByTime(1000);
      TestBed.inject(AppService).selectedWorkspaceId = 6;
      completeRequest(0);

      expect(requests.map(request => request.threshold)).toEqual([3]);
      expect(component.duplicateAggregationThreshold()).toBe(2);
      expect(component.isApplyingDuplicateAggregation()).toBe(false);
      expect(refreshSpy).not.toHaveBeenCalled();
    });
  });

  it('ignores response matching changes while aggregation settings are saving', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
    };

    componentInternals.appService.selectedWorkspaceId = 5;
    settingsFacade().updateLocalMatchingFlags([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    jest.spyOn(aggregationFacade(), 'isApplyingDuplicateAggregation').mockReturnValue(true);

    component.toggleMatchingFlag(ResponseMatchingFlag.IGNORE_WHITESPACE);
    component.onAggregationModeChanged(true);

    expect(component.responseMatchingFlags()).toEqual([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE
    ]);
  });

  it('starts aggregation once with selected response matching options', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      persistedResponseMatchingFlags: ResponseMatchingFlag[];
      testPersonCodingService: {
        saveAggregationSettings: (...args: unknown[]) => Observable<unknown>;
      };
      codingJobBackendService: {
        triggerResponseAnalysis: (...args: unknown[]) => Observable<void>;
      };
      refreshAggregationDependentViews: (
        includeResponseAnalysis?: boolean
      ) => void;
    };
    const appService = componentInternals.appService;
    const testPersonCodingService = componentInternals.testPersonCodingService;
    const codingJobBackendService = componentInternals.codingJobBackendService;

    appService.selectedWorkspaceId = 5;
    settingsFacade().updateThreshold(2);
    settingsFacade().updateLocalMatchingFlags([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE,
      ResponseMatchingFlag.IGNORE_WHITESPACE
    ]);
    setPersistedMatchingFlags([
      ResponseMatchingFlag.NO_AGGREGATION
    ]);

    const saveSpy = jest
      .spyOn(testPersonCodingService, 'saveAggregationSettings')
      .mockReturnValue(
        of({
          success: true,
          threshold: 2,
          flags: [
            ResponseMatchingFlag.IGNORE_CASE,
            ResponseMatchingFlag.IGNORE_WHITESPACE
          ],
          aggregationActive: true,
          revertedResponses: 0,
          message: 'saved'
        })
      );
    const triggerSpy = jest
      .spyOn(codingJobBackendService, 'triggerResponseAnalysis')
      .mockReturnValue(of(undefined));
    const refreshSpy = jest
      .spyOn(componentInternals, 'refreshAggregationDependentViews')
      .mockImplementation(() => undefined);
    const loadSpy = jest
      .spyOn(fixture.debugElement.injector.get(ManualCodingAnalysisFacade), 'loadResponseAnalysis')
      .mockImplementation(() => undefined);

    component.onAggregationModeChanged(true);

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).toHaveBeenCalledWith(5, 2, [
      ResponseMatchingFlag.IGNORE_CASE,
      ResponseMatchingFlag.IGNORE_WHITESPACE
    ]);
    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(5, 2);
    expect(component.responseMatchingFlags()).toEqual([
      ResponseMatchingFlag.IGNORE_CASE,
      ResponseMatchingFlag.IGNORE_WHITESPACE
    ]);
    expect(componentInternals.persistedResponseMatchingFlags).toEqual([
      ResponseMatchingFlag.IGNORE_CASE,
      ResponseMatchingFlag.IGNORE_WHITESPACE
    ]);
    expect(refreshSpy).toHaveBeenCalledWith(false);
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it('rolls response matching flags back when starting aggregation fails', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      persistedResponseMatchingFlags: ResponseMatchingFlag[];
      testPersonCodingService: {
        saveAggregationSettings: (...args: unknown[]) => Observable<unknown>;
      };
      codingJobBackendService: {
        triggerResponseAnalysis: (...args: unknown[]) => Observable<void>;
      };
    };
    const appService = componentInternals.appService;
    const testPersonCodingService = componentInternals.testPersonCodingService;
    const codingJobBackendService = componentInternals.codingJobBackendService;

    appService.selectedWorkspaceId = 5;
    settingsFacade().updateLocalMatchingFlags([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    setPersistedMatchingFlags([
      ResponseMatchingFlag.NO_AGGREGATION
    ]);

    jest
      .spyOn(testPersonCodingService, 'saveAggregationSettings')
      .mockReturnValue(throwError(() => new Error('save failed')));
    const triggerSpy = jest
      .spyOn(codingJobBackendService, 'triggerResponseAnalysis')
      .mockReturnValue(of(undefined));

    component.onAggregationModeChanged(true);

    expect(component.responseMatchingFlags()).toEqual([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    expect(triggerSpy).not.toHaveBeenCalled();
  });

  it('allows retrying aggregation start after a failed save', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      persistedResponseMatchingFlags: ResponseMatchingFlag[];
      testPersonCodingService: {
        saveAggregationSettings: (...args: unknown[]) => Observable<unknown>;
      };
      codingJobBackendService: {
        triggerResponseAnalysis: (...args: unknown[]) => Observable<void>;
      };
      refreshAggregationDependentViews: (
        includeResponseAnalysis?: boolean
      ) => void;
    };
    const appService = componentInternals.appService;
    const testPersonCodingService = componentInternals.testPersonCodingService;
    const codingJobBackendService = componentInternals.codingJobBackendService;

    appService.selectedWorkspaceId = 5;
    settingsFacade().updateThreshold(2);
    settingsFacade().updateLocalMatchingFlags([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    setPersistedMatchingFlags([
      ResponseMatchingFlag.NO_AGGREGATION
    ]);

    const saveSpy = jest
      .spyOn(testPersonCodingService, 'saveAggregationSettings')
      .mockReturnValueOnce(throwError(() => new Error('save failed')))
      .mockReturnValueOnce(
        of({
          success: true,
          threshold: 2,
          flags: [ResponseMatchingFlag.IGNORE_CASE],
          aggregationActive: true,
          revertedResponses: 0,
          message: 'saved'
        })
      );
    const triggerSpy = jest
      .spyOn(codingJobBackendService, 'triggerResponseAnalysis')
      .mockReturnValue(of(undefined));
    jest
      .spyOn(componentInternals, 'refreshAggregationDependentViews')
      .mockImplementation(() => undefined);
    jest
      .spyOn(fixture.debugElement.injector.get(ManualCodingAnalysisFacade), 'loadResponseAnalysis')
      .mockImplementation(() => undefined);

    component.onAggregationModeChanged(true);

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(component.responseMatchingFlags()).toEqual([
      ResponseMatchingFlag.NO_AGGREGATION,
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    expect(triggerSpy).not.toHaveBeenCalled();

    component.onAggregationModeChanged(true);

    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(saveSpy).toHaveBeenLastCalledWith(5, 2, [
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    expect(component.responseMatchingFlags()).toEqual([
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });

  it('should not block preparation for duplicates when aggregation is active', () => {
    analysisFacade().restoreAnalysis({
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: {
        total: 2,
        totalResponses: 5,
        groups: [],
        isAggregationApplied: true
      },
      aggregationSummary: {
        duplicateGroups: 2,
        duplicateResponses: 5,
        collapsedCases: 3,
        rawCases: 10,
        effectiveCases: 7,
        threshold: 2,
        aggregationActive: true
      },
      matchingFlags: [],
      analysisTimestamp: new Date().toISOString()
    });

    expect(component.hasDuplicateFindingsWithoutAggregation()).toBe(false);
    expect(component.hasPreparationWarnings()).toBe(false);
    expect(component.isPreparationReady()).toBe(true);
  });

  it('should flag response analysis as outdated when the analysis candidate count changed', () => {
    analysisFacade().restoreAnalysis({
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: {
        total: 16,
        totalResponses: 49,
        groups: [],
        isAggregationApplied: false
      },
      aggregationSummary: {
        duplicateGroups: 16,
        duplicateResponses: 49,
        collapsedCases: 33,
        rawCases: 628,
        effectiveCases: 595,
        threshold: 2,
        aggregationActive: true
      },
      matchingFlags: [],
      analysisTimestamp: new Date().toISOString()
    });
    setAppliedResults(897, 8, 889);
    component.appliedResultsOverview()!.rawTotalIncompleteResponses = 973;
    setCodingProgress(973, 8);
    component.codingProgressOverview()!.statusTotalCasesToCode = 973;
    component.codingProgressOverview()!.responseAnalysisRawCases = 973;

    expect(component.getCurrentRawManualResponses()).toBe(973);
    expect(component.getResponseAnalysisReferenceRawCases()).toBe(973);
    expect(component.isResponseAnalysisOutdated()).toBe(true);
  });

  it('should not require preparation refresh when only the applied result rest scope is smaller', () => {
    analysisFacade().restoreAnalysis({
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: {
        total: 840,
        totalResponses: 5840,
        groups: [],
        isAggregationApplied: true
      },
      aggregationSummary: {
        duplicateGroups: 840,
        duplicateResponses: 5840,
        collapsedCases: 5000,
        rawCases: 21606,
        effectiveCases: 16606,
        threshold: 2,
        aggregationActive: true
      },
      matchingFlags: [],
      analysisTimestamp: new Date().toISOString()
    });
    setCodingProgress(16606, 12000);
    component.codingProgressOverview()!.rawTotalCasesToCode = 17705;
    component.codingProgressOverview()!.statusTotalCasesToCode = 21948;
    component.codingProgressOverview()!.responseAnalysisRawCases = 21606;
    setAppliedResults(17705, 3901, 13804);

    expect(component.getCurrentRawManualResponses()).toBe(17705);
    expect(component.getManualStatusPoolCount()).toBe(21948);
    expect(component.getResponseAnalysisReferenceRawCases()).toBe(21606);
    expect(component.isResponseAnalysisOutdated()).toBe(false);
    expect(component.hasResponseAnalysisRestScopeDifference()).toBe(true);
    expect(component.hasPreparationWarnings()).toBe(false);
    expect(component.isPreparationReady()).toBe(true);

    fixture.detectChanges();
    const pageText = fixture.nativeElement.textContent as string;
    expect(pageText).toContain(
      'Der aktuelle manuelle Arbeitsumfang umfasst 17705 Rohantworten'
    );
    expect(pageText).not.toContain(
      'Der aktuelle manuelle Vorbereitungsbestand umfasst'
    );
  });

  it('should describe completed coding jobs as ready to apply', () => {
    statisticsFacade().acceptCompletedJobs([
      {
        id: 1,
        workspace_id: 1,
        name: 'Job 1',
        status: 'completed',
        created_at: new Date(),
        updated_at: new Date(),
        assignedCoders: [],
        totalUnits: 5,
        codedUnits: 5
      }
    ]);

    expect(component.hasCompletedJobsReadyForApply()).toBe(true);
    expect(component.getCompletionActionTitle()).toContain('1 abgeschlossene');
    expect(
      component.getCodingJobResultSummary(
        component.completedJobsReadyForApply()[0]
      )
    ).toBe('5/5 Ergebnisse kodiert');
  });

  it('should hide completed job apply actions without study-manager permission', () => {
    statisticsFacade().acceptCompletedJobs([
      {
        id: 1,
        workspace_id: 1,
        name: 'Job 1',
        status: 'completed',
        created_at: new Date(),
        updated_at: new Date(),
        assignedCoders: [],
        totalUnits: 5,
        codedUnits: 5
      }
    ]);
    jest.spyOn(component, 'productiveCodingJobsComponent').mockReturnValue({
      canApplyResults: signal(false)
    } as unknown as ReturnType<CodingManagementManualComponent['productiveCodingJobsComponent']>);

    expect(component.canShowCompletedJobApplyActions()).toBe(false);

    jest.spyOn(component, 'productiveCodingJobsComponent').mockReturnValue({
      canApplyResults: signal(true)
    } as unknown as ReturnType<CodingManagementManualComponent['productiveCodingJobsComponent']>);

    expect(component.canShowCompletedJobApplyActions()).toBe(true);
  });

  it('should explain bulk apply keeps coding issue reviews open', () => {
    const dialogOpen = jest.fn().mockReturnValue({
      afterClosed: () => of(undefined)
    });
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      dialog: { open: jest.Mock };
    };
    const staleBulkApplySkipMessage = [
      'Jobs mit Kodierungsproblemen',
      'werden übersprungen'
    ].join(' ');
    componentInternals.appService.selectedWorkspaceId = 5;
    (fixture.debugElement.injector.get(ManualCodingCompletionFacade) as unknown as { dialog: { open: jest.Mock } }).dialog = { open: dialogOpen };
    statisticsFacade().acceptCompletedJobs([
      {
        id: 1,
        workspace_id: 1,
        name: 'Job 1',
        status: 'completed',
        created_at: new Date(),
        updated_at: new Date(),
        assignedCoders: [],
        totalUnits: 5,
        codedUnits: 5
      }
    ]);
    jest.spyOn(component, 'canApplyCompletedJobResults').mockReturnValue(true);

    component.applyAllCompletedJobResults();

    expect(dialogOpen).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({
          message: expect.stringContaining('offenen Kodierungshinweisen')
        })
      })
    );
    expect(dialogOpen).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({
          message: expect.stringContaining(staleBulkApplySkipMessage)
        })
      })
    );
  });

  it('should keep completed and review jobs with review issues ready for bulk apply', () => {
    const jobs = [
      {
        id: 1,
        workspace_id: 5,
        name: 'Job mit Hinweis',
        status: 'completed',
        created_at: new Date(),
        updated_at: new Date(),
        assignedCoders: [],
        totalUnits: 5,
        codedUnits: 5
      },
      {
        id: 2,
        workspace_id: 5,
        name: 'Job ohne Hinweis',
        status: 'review',
        created_at: new Date(),
        updated_at: new Date(),
        assignedCoders: [],
        totalUnits: 3,
        codedUnits: 3
      }
    ];
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      codingJobBackendService: {
        getCodingJobs: jest.Mock;
        getBulkCodingProgress: jest.Mock;
      };
    };
    jest.spyOn(TestBed.inject(WorkspaceSettingsService), 'getAutoRefreshManualCodingJobs').mockReturnValue(of(true));
    componentInternals.appService.selectedWorkspaceId = 5;
    component.canApplyManualCodingResults.set(true);
    const loadIncompleteVariables = jest.spyOn(statisticsFacade(), 'loadCodingIncompleteVariables').mockImplementation();
    Object.assign(TestBed.inject(CodingJobBackendService), {
      getCodingJobs: jest.fn().mockReturnValue(of({ data: jobs })),
      getBulkCodingProgress: jest.fn().mockReturnValue(of({
        1: {
          'person@code@booklet::booklet::UNIT::VAR': {
            id: -2
          }
        },
        2: {
          'person@code@booklet::booklet::UNIT::VAR': {
            id: 1
          }
        }
      }))
    });

    component.goToManualTab('completion');

    expect(loadIncompleteVariables).toHaveBeenCalledTimes(1);
    expect(component.completedJobsReadyForApply()).toHaveLength(2);
    expect(component.completedJobsReadyForApply().map(job => job.id)).toEqual([1, 2]);
    expect(component.completedJobsReadyForApply()[0].hasIssues).toBe(true);
    expect(component.completedJobsBlockedForReview().map(job => job.id)).toEqual([1]);
    expect(component.getCompletionActionTitle()).toContain('1 mit offenen Hinweisen');
  });

  it('should use parent apply permission when the coding jobs table is not rendered', () => {
    statisticsFacade().acceptCompletedJobs([
      {
        id: 1,
        workspace_id: 1,
        name: 'Job 1',
        status: 'completed',
        created_at: new Date(),
        updated_at: new Date(),
        assignedCoders: [],
        totalUnits: 5,
        codedUnits: 5
      }
    ]);
    jest.spyOn(component, 'codingJobsComponent').mockReturnValue(undefined);

    component.canApplyManualCodingResults.set(false);
    expect(component.canShowCompletedJobApplyActions()).toBe(false);

    component.canApplyManualCodingResults.set(true);
    expect(component.canShowCompletedJobApplyActions()).toBe(true);
  });

  it('should hide the completion tab without study-manager permission', () => {
    component.canApplyManualCodingResults.set(false);
    component.selectedManualTabIndex.set(4);
    setAppliedResults(5, 0, 5);
    statisticsFacade().acceptCompletedJobs([
      {
        id: 1,
        workspace_id: 1,
        name: 'Job 1',
        status: 'completed',
        created_at: new Date(),
        updated_at: new Date(),
        assignedCoders: [],
        totalUnits: 5,
        codedUnits: 5
      }
    ]);
    jest.spyOn(component, 'canApplyCompletedJobResults').mockReturnValue(false);

    fixture.detectChanges();

    expect(component.visibleManualCodingTabs).not.toContain('completion');
    expect(component.activeManualTab).toBe('preparation');

    const row = fixture.nativeElement.querySelector(
      '.completed-job-apply-row'
    ) as HTMLElement | null;
    const pageText = fixture.nativeElement.textContent as string;

    expect(row).toBeNull();
    expect(pageText).not.toContain('Abschluss');
    expect(pageText).not.toContain('Job 1');
  });

  it('should keep the completion tab available with study-manager permission', () => {
    component.canApplyManualCodingResults.set(true);

    expect(component.visibleManualCodingTabs).toContain('completion');

    component.goToManualTab('completion');

    expect(component.activeManualTab).toBe('completion');
  });

  it('blocks transfer action without coding-manager permission', () => {
    const openTransferCodingCasesDialog = jest.fn();
    const snackBar = TestBed.inject(MatSnackBar);
    (snackBar.open as jest.Mock).mockClear();
    component.canApplyManualCodingResults.set(false);
    component.canManageManualCodingJobs.set(false);
    jest.spyOn(component, 'productiveCodingJobsComponent').mockReturnValue({
      openTransferCodingCasesDialog
    } as unknown as ReturnType<CodingManagementManualComponent['productiveCodingJobsComponent']>);

    component.openExecutionTransferCases();

    expect(openTransferCodingCasesDialog).not.toHaveBeenCalled();
    expect(snackBar.open).toHaveBeenCalledWith(
      'Keine Berechtigung zum Verwalten von Kodierjobs.',
      'Schließen',
      {
        duration: 5000,
        panelClass: ['error-snackbar']
      }
    );
  });

  it('hides the execution transfer button without coding-manager permission', () => {
    component.selectedManualTabIndex.set(3);
    component.canManageManualCodingJobs.set(false);

    fixture.detectChanges();

    const actionLabels = Array.from(
      fixture.nativeElement.querySelectorAll('.manual-tab-actions button')
    ).map(button => (button as HTMLButtonElement).textContent?.trim() ?? '');

    expect(actionLabels.some(label => label.includes('Export'))).toBe(true);
    expect(
      actionLabels.some(label => label.includes('Fälle übertragen'))
    ).toBe(false);
  });

  it('allows transfer action for coding managers without study-manager apply permission', () => {
    const openTransferCodingCasesDialog = jest.fn();
    const snackBar = TestBed.inject(MatSnackBar);
    (snackBar.open as jest.Mock).mockClear();
    component.canManageManualCodingJobs.set(true);
    component.canApplyManualCodingResults.set(false);
    jest.spyOn(component, 'productiveCodingJobsComponent').mockReturnValue({
      openTransferCodingCasesDialog
    } as unknown as ReturnType<CodingManagementManualComponent['productiveCodingJobsComponent']>);

    component.openExecutionTransferCases();

    expect(openTransferCodingCasesDialog).toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('should describe complete planning with open coding work as ready for execution', () => {
    setCompletePlanningState();
    setCodingProgress(10, 4);
    setAppliedResults(10, 0, 10);

    expect(component.planningView().status.className).toBe('status-ready');
    expect(component.planningView().status.icon).toBe('play_circle');
    expect(component.planningView().status.title).toBe(
      'Bereit für die Durchführung'
    );
    expect(component.planningView().status.description).toBe(
      'Die Planung ist vollständig. Bearbeiten Sie nun die offenen Kodierfälle im Abschnitt Durchführung.'
    );
  });

  it('shows a neutral status before planning data has been checked', () => {
    component.selectedManualTabIndex.set(0);
    jest.spyOn(settingsFacade(), 'isLoadingMatchingMode').mockReturnValue(true);
    analysisFacade().beginAnalysis();
    analysisFacade().restoreAnalysis(null);

    expect(component.planningView().status.className).toBe('status-ready');
    expect(component.planningView().status.icon).toBe('help_outline');
    expect(component.planningView().status.title).toBe('Kodierstand nicht geprüft');
    expect(component.planningView().status.description).toBe(
      'Öffnen oder aktualisieren Sie die Planung, um den aktuellen Kodierstand zu prüfen.'
    );
    expect(component.planningView().nextStep.actionLabel).toBe('Zur Planung');
  });

  it('should describe loading planning data as an updating status', () => {
    setCompletePlanningState();
    setCodingProgress(10, 4);
    setStatisticLoading('isLoadingCodingProgress', true);

    expect(component.planningView().status.className).toBe('status-ready');
    expect(component.planningView().status.icon).toBe('sync');
    expect(component.planningView().status.title).toBe('Status wird aktualisiert');
    expect(component.planningView().status.description).toBe(
      'Die Planungs- und Kodierfortschritte werden geladen.'
    );
  });

  it('should keep the planning status stable while polling an existing response analysis', () => {
    setCompletePlanningState();
    statisticsFacade().restorePlanningSnapshot({
      variableCoverageOverview: {
        ...component.variableCoverageOverview()!,
        missingVariables: 1
      }
    });
    analysisFacade().restoreAnalysis({
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: {
        total: 0,
        totalResponses: 0,
        groups: [],
        isAggregationApplied: true
      },
      aggregationSummary: {
        duplicateGroups: 0,
        duplicateResponses: 0,
        collapsedCases: 0,
        rawCases: 10,
        effectiveCases: 10,
        threshold: 2,
        aggregationActive: true
      },
      matchingFlags: [],
      analysisTimestamp: new Date().toISOString(),
      isCalculating: true
    });
    analysisFacade().beginAnalysis();

    expect(component.planningView().status.title).toBe('Planung noch unvollständig');
    expect(component.planningView().status.icon).toBe('assignment_late');
  });

  it('should show an updating status while the initial response analysis is loading', () => {
    component.selectedManualTabIndex.set(1);
    analysisFacade().restoreAnalysis(null);
    analysisFacade().beginAnalysis();

    expect(component.planningView().status.title).toBe('Status wird aktualisiert');
  });

  it('should ask for an explicit planning data refresh before loading planning snapshots', () => {
    component.selectedManualTabIndex.set(1);
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      refreshManualCodingPlanning(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const refreshManualCodingPlanningSpy = jest
      .spyOn(componentInternals, 'refreshManualCodingPlanning')
      .mockImplementation();

    expect(component.planningView().status.className).toBe('status-ready');
    expect(component.planningView().status.icon).toBe('refresh');
    expect(component.planningView().status.title).toBe('Planungsdaten aktualisieren');
    expect(component.planningView().nextStep.actionLabel).toBe('Aktualisieren');

    component.performPlanningNextStep();

    expect(refreshManualCodingPlanningSpy).toHaveBeenCalled();
  });

  it('should not describe remaining applied results as open execution work without coding progress', () => {
    setCompletePlanningState();
    setAppliedResults(10, 0, 10);

    expect(component.planningView().status.className).toBe('status-attention');
    expect(component.planningView().status.icon).toBe('sync_problem');
    expect(component.planningView().status.title).toBe(
      'Kodierfortschritt nicht verfügbar'
    );
    expect(component.planningView().status.description).toBe(
      'Die Planung ist vollständig, der aktuelle Kodierfortschritt konnte aber nicht ermittelt werden. Aktualisieren Sie die Ansicht oder prüfen Sie die Kodierjobs.'
    );
  });

  it('should describe completed coding with pending applied results as ready for completion', () => {
    component.canApplyManualCodingResults.set(true);
    setCompletePlanningState();
    setCodingProgress(582, 582);
    setAppliedResults(581, 0, 581);

    expect(component.planningView().status.className).toBe('status-attention');
    expect(component.planningView().status.icon).toBe('published_with_changes');
    expect(component.planningView().status.title).toBe('Bereit für den Abschluss');
    expect(component.planningView().status.description).toBe(
      'Alle Kodierfälle sind abgeschlossen. Übernehmen Sie nun die Kodierergebnisse in den Datenbestand.'
    );
    expect(component.planningView().nextStep.title).toBe('Ergebnisse übernehmen');
    expect(component.planningView().nextStep.description).toBe(
      'Alle Kodierfälle sind bearbeitet. Übernehmen Sie jetzt die abgeschlossenen Ergebnisse in den Datenbestand.'
    );
  });

  it('should describe completed coding as read-only for coding managers', () => {
    component.canApplyManualCodingResults.set(false);
    setCompletePlanningState();
    setCodingProgress(582, 582);
    setAppliedResults(581, 0, 581);

    expect(component.planningView().status.className).toBe('status-attention');
    expect(component.planningView().status.icon).toBe('published_with_changes');
    expect(component.planningView().status.title).toBe('Kodierfälle abgeschlossen');
    expect(component.planningView().status.description).toBe(
      'Alle Kodierfälle sind abgeschlossen. Die Übernahme der Ergebnisse in den Datenbestand bleibt Studienmanager:innen vorbehalten.'
    );
    expect(component.planningView().nextStep.title).toBe('Kodierjobs prüfen');
    expect(component.planningView().nextStep.description).toBe(
      'Alle Kodierfälle sind bearbeitet. Sie können die abgeschlossenen Kodierjobs in der Durchführung einsehen.'
    );
  });

  it('should not describe empty progress snapshots as ready for completion', () => {
    setEmptyPlanningSnapshots();

    expect(component.planningView().status.className).toBe('status-ready');
    expect(component.planningView().status.icon).toBe('route');
    expect(component.planningView().status.title).toBe('Bereit für die Planung');
    expect(component.planningView().status.description).toBe(
      'Prüfen Sie die Antwortanalyse und erstellen Sie danach passende Kodierjob-Definitionen.'
    );
    expect(component.planningView().nextStep.title).toBe(
      'Jobdefinition erstellen'
    );
    expect(component.planningView().nextStep.target.tab).toBe('planning');

    statisticsFacade().restorePlanningSnapshot({
      appliedResultsOverview: {
        ...component.appliedResultsOverview()!,
        completionPercentage: 100,
        rawCompletionPercentage: 100
      } satisfies ManualAppliedResultsOverview
    });

    expect(component.planningView().status.title).toBe('Bereit für die Planung');
    expect(component.planningView().status.description).toBe(
      'Prüfen Sie die Antwortanalyse und erstellen Sie danach passende Kodierjob-Definitionen.'
    );
  });

  it('should describe applied results as complete', () => {
    setCompletePlanningState();
    setCodingProgress(582, 582);
    setAppliedResults(581, 581, 0);

    expect(component.planningView().status.className).toBe('status-complete');
    expect(component.planningView().status.icon).toBe('check_circle');
    expect(component.planningView().status.title).toBe(
      'Manuelle Kodierung abgeschlossen'
    );
  });

  it('should warn when manual variables have no regular selectable codes', () => {
    setCompletePlanningState();
    setCodingProgress(10, 4);
    setAppliedResults(10, 0, 10);
    statisticsFacade().restorePlanningSnapshot({
      manualCodeAvailabilityWarnings: [
        createManualCodeAvailabilityWarning('UNIT1', 'VAR1')
      ]
    });

    expect(component.planningView().warnings.visible).toHaveLength(1);
    expect(component.hasPlanningWarnings()).toBe(true);
    expect(component.planningView().status.className).toBe('status-attention');
    expect(component.planningView().status.icon).toBe('warning');
    expect(component.planningView().status.title).toBe(
      'Reguläre Codes für manuelle Kodierung prüfen'
    );
    expect(component.planningView().nextStep.title).toBe('Reguläre Codes ergänzen');
    expect(component.planningView().nextStep.actionLabel).toBe(
      'Betroffene Variablen ansehen'
    );
    expect(component.planningView().nextStep.target.sectionId).toBe(
      'manual-variable-coverage'
    );

    fixture.detectChanges();

    const removedDuplicateBanner = fixture.nativeElement.querySelector(
      '.manual-code-availability-banner'
    ) as HTMLElement | null;
    const statusBanner = fixture.nativeElement.querySelector(
      '.planning-status-banner'
    ) as HTMLElement | null;
    expect(removedDuplicateBanner).toBeNull();
    expect(statusBanner?.textContent).toContain('UNIT1 / VAR1');
    expect(statusBanner?.textContent).toContain(
      'Reguläre Codes für manuelle Kodierung prüfen'
    );
  });

  it('should expand all manual code availability warnings from the status banner', () => {
    setCompletePlanningState();
    statisticsFacade().restorePlanningSnapshot({
      manualCodeAvailabilityWarnings: [
        createManualCodeAvailabilityWarning('UNIT1', 'VAR1'),
        createManualCodeAvailabilityWarning('UNIT2', 'VAR2'),
        createManualCodeAvailabilityWarning('UNIT3', 'VAR3'),
        createManualCodeAvailabilityWarning('UNIT4', 'VAR4'),
        createManualCodeAvailabilityWarning('UNIT5', 'VAR5'),
        createManualCodeAvailabilityWarning('UNIT6', 'VAR6'),
        createManualCodeAvailabilityWarning('UNIT7', 'VAR7')
      ]
    });

    fixture.detectChanges();

    const statusBanner = fixture.nativeElement.querySelector(
      '.planning-status-banner'
    ) as HTMLElement;
    const toggleButton = statusBanner.querySelector(
      '.manual-code-availability-toggle'
    ) as HTMLButtonElement;

    expect(statusBanner.textContent).toContain('UNIT1 / VAR1');
    expect(statusBanner.textContent).toContain('UNIT5 / VAR5');
    expect(statusBanner.textContent).not.toContain('UNIT6 / VAR6');
    expect(toggleButton.textContent).toContain('+2 weitere anzeigen');
    expect(toggleButton.getAttribute('aria-expanded')).toBe('false');

    toggleButton.click();
    fixture.detectChanges();

    expect(statusBanner.textContent).toContain('UNIT6 / VAR6');
    expect(statusBanner.textContent).toContain('UNIT7 / VAR7');
    expect(toggleButton.textContent).toContain('Weniger anzeigen');
    expect(toggleButton.getAttribute('aria-expanded')).toBe('true');
  });

  it('should keep the affected variables scroll target while coverage is loading', () => {
    component.selectedManualTabIndex.set(component.manualCodingTabs.indexOf('planning'));
    statisticsFacade().restorePlanningSnapshot({ variableCoverageOverview: null });
    statisticsFacade().restorePlanningSnapshot({
      manualCodeAvailabilityWarnings: [
        createManualCodeAvailabilityWarning('UNIT1', 'VAR1')
      ]
    });

    fixture.detectChanges();

    expect(component.planningView().nextStep.target.sectionId).toBe(
      'manual-variable-coverage'
    );
    expect(
      fixture.nativeElement.querySelector('#manual-variable-coverage')
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('.variable-coverage-section')
    ).toBeNull();
  });

  it('should explain raw status responses versus effective manual cases', () => {
    setCompletePlanningState();
    setCodingProgress(145, 25);
    statisticsFacade().restorePlanningSnapshot({
      codingProgressOverview: {
        ...component.codingProgressOverview()!,
        statusTotalCasesToCode: 193
      }
    });

    expect(component.getManualCaseScopeSummaryText()).toContain(
      '193 Rohantworten im Statuspool -> 145 effektive Arbeitsfälle'
    );
    expect(component.getManualCaseScopeSummaryText()).toContain(
      'davon 120 offen'
    );
    expect(component.getManualCaseScopeSummaryText()).toContain(
      '48 Rohantworten'
    );
  });

  it('should keep conflicts visually stronger than manual code availability warnings', () => {
    setCompletePlanningState();
    statisticsFacade().restorePlanningSnapshot({
      variableCoverageOverview: {
        ...component.variableCoverageOverview()!,
        conflictedVariables: 1,
        coverageByStatus: {
          ...component.variableCoverageOverview()!.coverageByStatus,
          conflicted: [
            {
              variableKey: 'UNIT1:VAR1',
              conflictingDefinitions: [
                { id: 1, status: 'approved' },
                { id: 2, status: 'approved' }
              ]
            }
          ]
        }
      }
    });
    statisticsFacade().restorePlanningSnapshot({
      manualCodeAvailabilityWarnings: [
        createManualCodeAvailabilityWarning('UNIT1', 'VAR1')
      ]
    });

    expect(component.planningView().status.className).toBe('status-warning');
    expect(component.planningView().status.title).toBe('Konflikte prüfen');
    expect(component.planningView().status.description).toContain(
      '1 Variablenkonflikte'
    );
    expect(component.planningView().nextStep.title).toBe(
      'Konflikte zuerst klären'
    );
    expect(component.planningView().nextStep.actionLabel).toBe(
      'Zu den Jobdefinitionen'
    );
    expect(component.planningView().nextStep.target.sectionId).toBe(
      'manual-planning'
    );
  });

  it('should hide second auto-coding work while manual coding is still open', () => {
    statisticsFacade().restorePlanningSnapshot({
      codingFreshnessSummary: {
        workspaceId: 1,
        currentRevision: 2,
        items: [
          {
            version: 'v1',
            state: 'PENDING',
            unitCount: 671,
            affectedResponseCount: 5098
          },
          {
            version: 'v3',
            state: 'PENDING',
            unitCount: 671,
            affectedResponseCount: 5098
          }
        ]
      }
    });

    expect(component.hasCodingFreshnessWarnings).toBe(true);
    expect(component.manualCodingFreshnessPanelTitle).toBe(
      'Auto-Coding starten'
    );
    expect(component.manualCodingFreshnessSummaryText).toBe(
      '671 Aufgabenbearbeitungen benötigen Auto-Coding 1. ' +
        'Dabei werden 5098 Antwortwerte berücksichtigt.'
    );
    expect(component.codingFreshnessWarnings).toHaveLength(1);
    expect(
      component.getManualFreshnessChipLabel(
        component.codingFreshnessWarnings[0]
      )
    ).toBe('Auto-Coding 1: 671 Aufgabenbearbeitungen starten');
  });

  it('should not show second auto-coding as a manual planning warning before completion', () => {
    statisticsFacade().restorePlanningSnapshot({
      codingFreshnessSummary: {
        workspaceId: 1,
        currentRevision: 2,
        items: [
          {
            version: 'v3',
            state: 'PENDING',
            unitCount: 671,
            affectedResponseCount: 5098
          }
        ]
      }
    });

    expect(component.hasCodingFreshnessWarnings).toBe(false);
    expect(component.manualCodingFreshnessPanelTitle).toBe(
      'Kodierstand aktuell'
    );
  });

  it('should show second auto-coding as the next step after manual coding is complete', () => {
    setCompletePlanningState();
    setCodingProgress(671, 671);
    setAppliedResults(5098, 5098, 0);
    statisticsFacade().restorePlanningSnapshot({
      codingFreshnessSummary: {
        workspaceId: 1,
        currentRevision: 2,
        items: [
          {
            version: 'v3',
            state: 'PENDING',
            unitCount: 671,
            affectedResponseCount: 5098
          }
        ]
      }
    });

    expect(component.hasCodingFreshnessWarnings).toBe(true);
    expect(component.manualCodingFreshnessPanelTitle).toBe(
      'Auto-Coding 2 bereit'
    );
    expect(component.manualCodingFreshnessSummaryText).toBe(
      'Die manuelle Kodierung ist abgeschlossen. ' +
        'Auto-Coding 2 kann nun für 671 Aufgabenbearbeitungen gestartet oder aktualisiert werden. ' +
        'Das betrifft 5098 Antwortwerte.'
    );
    expect(component.manualCodingFreshnessExplanationText).toContain(
      'Starten Sie Auto-Coding 2 in der Kodierübersicht.'
    );
    expect(
      component.getManualFreshnessChipLabel(
        component.codingFreshnessWarnings[0]
      )
    ).toBe('Auto-Coding 2: 671 Aufgabenbearbeitungen starten');
  });

  it('should ignore zero-count freshness warnings in the manual banner', () => {
    statisticsFacade().restorePlanningSnapshot({
      codingFreshnessSummary: {
        workspaceId: 1,
        currentRevision: 2,
        items: [
          {
            version: 'v1',
            state: 'PENDING',
            unitCount: 0,
            affectedResponseCount: 0
          }
        ]
      }
    });

    expect(component.hasCodingFreshnessWarnings).toBe(false);
    expect(component.manualCodingFreshnessPanelTitle).toBe(
      'Kodierstand aktuell'
    );
  });

  it('should refresh coding freshness after applying coding results', () => {
    const componentInternals = component as unknown as {
      refreshAfterApplyingCodingResults(): void;
      loadCodingFreshness(): void;
      refreshAllStatistics(): void;
      loadResponseAnalysis(): void;
      refreshCodingJobsAfterDataChange(reloadScope: string): void;
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        notifyTestResultsChanged: jest.Mock;
      };
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const notifyTestResultsChangedSpy = jest
      .spyOn(componentInternals.testPersonCodingService, 'notifyTestResultsChanged')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    const refreshAllStatisticsSpy = jest
      .spyOn(componentInternals, 'refreshAllStatistics')
      .mockImplementation();
    const refreshCodingJobsAfterDataChangeSpy = jest
      .spyOn(componentInternals, 'refreshCodingJobsAfterDataChange')
      .mockImplementation();
    const loadResponseAnalysisSpy = jest
      .spyOn(componentInternals, 'loadResponseAnalysis')
      .mockImplementation();

    componentInternals.refreshAfterApplyingCodingResults();

    expect(notifyTestResultsChangedSpy).toHaveBeenCalledWith({
      workspaceId: 5,
      statisticsVersion: 'v2'
    });
    expect(refreshAllStatisticsSpy).toHaveBeenCalled();
    expect(loadResponseAnalysisSpy).toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).toHaveBeenCalled();
    expect(refreshCodingJobsAfterDataChangeSpy).toHaveBeenCalledWith('productive');
  });

  it('should load bundled planning data once when planning is first opened', () => {
    component.selectedManualTabIndex.set(1);
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(true);
    const componentInternals = component as unknown as {
      hasLoadedPlanningDataBundle: boolean;
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        getManualCodingPlanningSnapshot(workspaceId: number): unknown;
      };
      loadManualTabData(tab: 'planning'): void;
      loadVariableCoverageOverview(): void;
      loadCaseCoverageOverview(): void;
      loadCodingProgressOverview(): void;
      loadCodingIncompleteVariables(): void;
      loadManualFreshnessDecisionData(): void;
      loadCodingFreshness(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const statistics = fixture.debugElement.injector.get(ManualCodingStatisticsFacade);
    const variableCoverageSpy = jest
      .spyOn(statistics, 'loadVariableCoverageOverview')
      .mockImplementation();
    const caseCoverageSpy = jest
      .spyOn(statistics, 'loadCaseCoverageOverview')
      .mockImplementation();
    const codingProgressSpy = jest
      .spyOn(statistics, 'loadCodingProgressOverview')
      .mockImplementation();
    const incompleteVariablesSpy = jest
      .spyOn(statistics, 'loadCodingIncompleteVariables')
      .mockImplementation();
    const manualFreshnessDecisionSpy = jest
      .spyOn(statistics, 'loadManualFreshnessDecisionData')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    const loadResponseAnalysisSpy = jest
      .spyOn(analysisFacade(), 'loadResponseAnalysis')
      .mockImplementation();

    componentInternals.loadManualTabData('planning');

    expect(variableCoverageSpy).toHaveBeenCalledTimes(1);
    expect(caseCoverageSpy).toHaveBeenCalledTimes(1);
    expect(codingProgressSpy).toHaveBeenCalledTimes(1);
    expect(incompleteVariablesSpy).toHaveBeenCalledTimes(1);
    expect(manualFreshnessDecisionSpy).toHaveBeenCalledTimes(1);
    expect(loadCodingFreshnessSpy).toHaveBeenCalledTimes(1);
    expect(loadResponseAnalysisSpy).toHaveBeenCalledTimes(1);
    expect(componentInternals.testPersonCodingService
      .getManualCodingPlanningSnapshot(5)).not.toBeNull();
    expect(component.shouldRenderManualTabData('planning')).toBe(true);
    expect(component.shouldShowManualRefreshButton()).toBe(true);
  });

  it('should defer a forced planning reload until the current load completes', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      isLoadingCodingProgress: WritableSignal<boolean>;
      trySavePlanningDataBundleSnapshot(): void;
      loadVariableCoverageOverview(): void;
      loadCaseCoverageOverview(): void;
      loadCodingProgressOverview(): void;
      loadCodingIncompleteVariables(): void;
      loadManualFreshnessDecisionData(): void;
      loadCodingFreshness(
        options?: { force?: boolean; invalidateCache?: boolean }
      ): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    setStatisticLoading('isLoadingCodingProgress', true);
    const statistics = fixture.debugElement.injector.get(ManualCodingStatisticsFacade);
    const variableCoverageSpy = jest
      .spyOn(statistics, 'loadVariableCoverageOverview')
      .mockImplementation();
    jest.spyOn(statistics, 'loadCaseCoverageOverview')
      .mockImplementation();
    jest.spyOn(statistics, 'loadCodingProgressOverview')
      .mockImplementation();
    jest.spyOn(statistics, 'loadCodingIncompleteVariables')
      .mockImplementation();
    jest.spyOn(statistics, 'loadManualFreshnessDecisionData')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    jest.spyOn(analysisFacade(), 'loadResponseAnalysis')
      .mockImplementation();

    planningFacade().loadPlanningDataBundle(true);

    expect(variableCoverageSpy).not.toHaveBeenCalled();

    setStatisticLoading('isLoadingCodingProgress', false);
    componentInternals.trySavePlanningDataBundleSnapshot();

    expect(variableCoverageSpy).toHaveBeenCalledTimes(1);
    expect(loadCodingFreshnessSpy).toHaveBeenCalledWith({
      force: true,
      invalidateCache: false
    });
  });

  it('should not cache a planning bundle after response analysis failed', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      responseAnalysisError: WritableSignal<string | null>;
      isPlanningDataBundleLoadPending: boolean;
      planningDataBundleCacheGeneration: number | null;
      testPersonCodingService: {
        beginManualCodingPlanningSnapshot(): number;
        saveManualCodingPlanningSnapshot: jest.Mock;
      };
      trySavePlanningDataBundleSnapshot(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    analysisFacade().restoreAnalysis(component.responseAnalysis(), 'Analyse fehlgeschlagen');
    planningFacade().beginPlanningDataRefresh();
    const saveSnapshotSpy = jest
      .spyOn(
        componentInternals.testPersonCodingService,
        'saveManualCodingPlanningSnapshot'
      )
      .mockImplementation();

    componentInternals.trySavePlanningDataBundleSnapshot();

    expect(saveSnapshotSpy).not.toHaveBeenCalled();
    expect(planningFacade().isRefreshPending).toBe(false);
  });

  it('should not cache a planning bundle after another bundle request failed', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      planningDataBundleLoadFailed: boolean;
      isPlanningDataBundleLoadPending: boolean;
      planningDataBundleCacheGeneration: number | null;
      testPersonCodingService: {
        beginManualCodingPlanningSnapshot(): number;
        saveManualCodingPlanningSnapshot: jest.Mock;
      };
      trySavePlanningDataBundleSnapshot(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    planningFacade().beginPlanningDataRefresh();
    const saveSnapshotSpy = jest
      .spyOn(
        componentInternals.testPersonCodingService,
        'saveManualCodingPlanningSnapshot'
      )
      .mockImplementation();

    planningFacade().markPlanningDataBundleLoadFailed();
    componentInternals.trySavePlanningDataBundleSnapshot();

    expect(saveSnapshotSpy).not.toHaveBeenCalled();
    expect(planningFacade().isRefreshPending).toBe(false);
  });

  it.each(['preparation', 'planning'] as const)('restores planning data without requests when opening %s', tab => {
    const componentInternals = component as unknown as {
      hasLoadedPlanningDataBundle: boolean;
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        beginManualCodingPlanningSnapshot(): number;
        saveManualCodingPlanningSnapshot(
          workspaceId: number,
          snapshot: ManualCodingPlanningSnapshot,
          cacheGeneration: number
        ): void;
      };
      invalidateCodingStatusCache(): void;
      loadManualTabData(tab: 'preparation' | 'planning'): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    planningFacade().resetPlanningDataBundleState();
    const responseAnalysis = {
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: {
        total: 0,
        totalResponses: 0,
        groups: [],
        isAggregationApplied: false
      },
      aggregationSummary: {
        duplicateGroups: 0,
        duplicateResponses: 0,
        collapsedCases: 0,
        rawCases: 10,
        effectiveCases: 10,
        threshold: 2,
        aggregationActive: false
      },
      matchingFlags: [],
      analysisTimestamp: '2026-07-30T12:00:00.000Z',
      isCalculating: false
    };
    const cacheGeneration = componentInternals.testPersonCodingService
      .beginManualCodingPlanningSnapshot();
    componentInternals.testPersonCodingService.saveManualCodingPlanningSnapshot(
      5,
      {
        responseAnalysis,
        codingProgressOverview: null,
        variableCoverageOverview: null,
        caseCoverageOverview: null,
        codingIncompleteVariables: [],
        manualCodingScopeSummary: null,
        manualCodeAvailabilityWarnings: [],
        appliedResultsOverview: null,
        manualFreshnessJobSummary: null,
        openDoubleCodingConflictCount: 0,
        codingFreshnessSummary: {
          workspaceId: 5,
          currentRevision: 0,
          items: []
        }
      },
      cacheGeneration
    );
    fixture.destroy();
    fixture = TestBed.createComponent(CodingManagementManualComponent);
    component = fixture.componentInstance;
    component.selectedManualTabIndex.set(component.manualCodingTabs.indexOf(tab));
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(false);
    const restoredComponentInternals = component as unknown as typeof componentInternals;
    restoredComponentInternals.appService.selectedWorkspaceId = 5;
    const loadBundle = jest.spyOn(planningFacade(), 'loadPlanningDataBundle');
    const loadAnalysis = jest.spyOn(analysisFacade(), 'loadResponseAnalysis');

    restoredComponentInternals.loadManualTabData(tab);

    expect(component.responseAnalysis()).toBe(responseAnalysis);
    expect(loadBundle).not.toHaveBeenCalled();
    expect(loadAnalysis).not.toHaveBeenCalled();
    expect(component.shouldRenderManualTabData(tab)).toBe(true);
    expect(component.planningView().status.title).not.toBe(
      'Planungsdaten aktualisieren'
    );

    restoredComponentInternals.invalidateCodingStatusCache();

    expect(restoredComponentInternals.hasLoadedPlanningDataBundle).toBe(false);
    component.selectedManualTabIndex.set(component.manualCodingTabs.indexOf('planning'));
    expect(component.planningView().status.title).toBe(
      'Planungsdaten aktualisieren'
    );
  });

  it('should skip automatic planning metrics when auto-refresh is disabled', () => {
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(false);
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      loadManualTabData(tab: 'planning'): void;
      loadVariableCoverageOverview(): void;
      loadCaseCoverageOverview(): void;
      loadCodingProgressOverview(): void;
      loadCodingIncompleteVariables(): void;
      loadManualFreshnessDecisionData(): void;
      loadCodingFreshness(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const variableCoverageSpy = jest
      .spyOn(componentInternals, 'loadVariableCoverageOverview')
      .mockImplementation();
    const caseCoverageSpy = jest
      .spyOn(componentInternals, 'loadCaseCoverageOverview')
      .mockImplementation();
    const codingProgressSpy = jest
      .spyOn(componentInternals, 'loadCodingProgressOverview')
      .mockImplementation();
    const incompleteVariablesSpy = jest
      .spyOn(componentInternals, 'loadCodingIncompleteVariables')
      .mockImplementation();
    const manualFreshnessDecisionSpy = jest
      .spyOn(componentInternals, 'loadManualFreshnessDecisionData')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    const loadResponseAnalysisSpy = jest
      .spyOn(analysisFacade(), 'loadResponseAnalysis')
      .mockImplementation();

    componentInternals.loadManualTabData('planning');

    expect(variableCoverageSpy).not.toHaveBeenCalled();
    expect(caseCoverageSpy).not.toHaveBeenCalled();
    expect(codingProgressSpy).not.toHaveBeenCalled();
    expect(incompleteVariablesSpy).not.toHaveBeenCalled();
    expect(manualFreshnessDecisionSpy).not.toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();
    expect(loadResponseAnalysisSpy).not.toHaveBeenCalled();
    expect(component.shouldRenderManualTabData('planning')).toBe(false);
  });

  it('should load planning metrics through the manual refresh when auto-refresh is disabled', () => {
    component.selectedManualTabIndex.set(1);
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(false);
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      loadVariableCoverageOverview(): void;
      loadCaseCoverageOverview(): void;
      loadCodingProgressOverview(): void;
      loadCodingIncompleteVariables(): void;
      loadManualFreshnessDecisionData(): void;
      loadCodingFreshness(options?: { force?: boolean }): void;
      loadJobDefinitionsForExport(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    const statistics = fixture.debugElement.injector.get(ManualCodingStatisticsFacade);
    const variableCoverageSpy = jest
      .spyOn(statistics, 'loadVariableCoverageOverview')
      .mockImplementation();
    const caseCoverageSpy = jest
      .spyOn(statistics, 'loadCaseCoverageOverview')
      .mockImplementation();
    const codingProgressSpy = jest
      .spyOn(statistics, 'loadCodingProgressOverview')
      .mockImplementation();
    const incompleteVariablesSpy = jest
      .spyOn(statistics, 'loadCodingIncompleteVariables')
      .mockImplementation();
    const manualFreshnessDecisionSpy = jest
      .spyOn(statistics, 'loadManualFreshnessDecisionData')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadJobDefinitionsForExport')
      .mockImplementation();
    jest
      .spyOn(analysisFacade(), 'loadResponseAnalysis')
      .mockImplementation();

    component.refreshManualCodingPlanning();

    expect(variableCoverageSpy).toHaveBeenCalled();
    expect(caseCoverageSpy).toHaveBeenCalled();
    expect(codingProgressSpy).toHaveBeenCalled();
    expect(incompleteVariablesSpy).toHaveBeenCalled();
    expect(manualFreshnessDecisionSpy).toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).toHaveBeenCalledWith({
      force: true,
      invalidateCache: false
    });
    expect(component.shouldRenderManualTabData('planning')).toBe(true);
  });

  it('should not refresh after auto coding completes before auto-refresh setting is loaded', () => {
    const componentInternals = component as unknown as {
      hasLoadedPlanningDataBundle: boolean;
      testPersonCodingService: {
        notifyAutoCodingCompleted(jobId?: string): void;
      };
      refreshAllStatistics(): void;
      loadCodingFreshness(): void;
      loadResponseAnalysis(): void;
      refreshCodingJobsAfterDataChange(scope: string): void;
      loadJobDefinitionsForExport(): void;
    };
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(null);
    planningFacade().markPlanningDataAvailable();
    const refreshAllStatisticsSpy = jest
      .spyOn(componentInternals, 'refreshAllStatistics')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    const loadResponseAnalysisSpy = jest
      .spyOn(componentInternals, 'loadResponseAnalysis')
      .mockImplementation();
    const refreshCodingJobsAfterDataChangeSpy = jest
      .spyOn(componentInternals, 'refreshCodingJobsAfterDataChange')
      .mockImplementation();
    const loadJobDefinitionsForExportSpy = jest
      .spyOn(componentInternals, 'loadJobDefinitionsForExport')
      .mockImplementation();

    componentInternals.testPersonCodingService.notifyAutoCodingCompleted();

    expect(componentInternals.hasLoadedPlanningDataBundle).toBe(false);
    expect(refreshAllStatisticsSpy).not.toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();
    expect(loadResponseAnalysisSpy).not.toHaveBeenCalled();
    expect(refreshCodingJobsAfterDataChangeSpy).not.toHaveBeenCalled();
    expect(loadJobDefinitionsForExportSpy).not.toHaveBeenCalled();
  });

  it('should not reload planning job definitions after auto coding completes in planning', () => {
    component.selectedManualTabIndex.set(1);
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(true);
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        notifyAutoCodingCompleted(jobId?: string): void;
      };
      refreshAllStatistics(): void;
      loadCodingFreshness(): void;
      loadResponseAnalysis(): void;
      refreshCodingJobsAfterDataChange(scope: string): void;
      loadJobDefinitionsForExport(): void;
    };
    const refreshJobDefinitionsSpy = jest.fn();
    jest.spyOn(component, 'codingJobDefinitionsComponent').mockReturnValue({
      refresh: refreshJobDefinitionsSpy
    } as unknown as ReturnType<CodingManagementManualComponent['codingJobDefinitionsComponent']>);
    componentInternals.appService.selectedWorkspaceId = 5;
    setCompletePlanningState();
    expect(component.shouldShowPlanningOverview()).toBe(true);
    const refreshAllStatisticsSpy = jest
      .spyOn(componentInternals, 'refreshAllStatistics')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    const loadResponseAnalysisSpy = jest
      .spyOn(componentInternals, 'loadResponseAnalysis')
      .mockImplementation();
    const refreshCodingJobsAfterDataChangeSpy = jest
      .spyOn(componentInternals, 'refreshCodingJobsAfterDataChange')
      .mockImplementation();
    const loadJobDefinitionsForExportSpy = jest
      .spyOn(componentInternals, 'loadJobDefinitionsForExport')
      .mockImplementation();

    componentInternals.testPersonCodingService.notifyAutoCodingCompleted();

    expect(refreshAllStatisticsSpy).not.toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();
    expect(loadResponseAnalysisSpy).not.toHaveBeenCalled();
    expect(refreshCodingJobsAfterDataChangeSpy).toHaveBeenCalledWith('rendered');
    expect(loadJobDefinitionsForExportSpy).not.toHaveBeenCalled();
    expect(refreshJobDefinitionsSpy).not.toHaveBeenCalled();
    expect(component.shouldShowPlanningOverview()).toBe(false);
    expect(component.planningView().status.title).toBe('Planungsdaten aktualisieren');
  });

  it('should wait for the auto-refresh setting before loading initial coding freshness', () => {
    const manualRefreshSetting$ = new Subject<boolean>();
    const isolatedFixture = TestBed.createComponent(CodingManagementManualComponent);
    const isolatedComponent = isolatedFixture.componentInstance;
    const componentInternals = isolatedComponent as unknown as {
      appService: { selectedWorkspaceId: number };
      loadCodersForExport(): void;
      loadJobDefinitionsForExport(): void;
      loadInitialManualCodingState(): void;
      loadManualCodingApplyPermission(): void;
      loadCodingFreshness(): void;
    };
    const previousWorkspaceId = componentInternals.appService.selectedWorkspaceId;
    const getSettingSpy = jest
      .spyOn(TestBed.inject(WorkspaceSettingsService), 'getAutoRefreshManualCodingJobs')
      .mockReturnValue(manualRefreshSetting$.asObservable());
    jest.spyOn(componentInternals, 'loadCodersForExport').mockImplementation();
    jest.spyOn(componentInternals, 'loadJobDefinitionsForExport').mockImplementation();
    jest.spyOn(componentInternals, 'loadInitialManualCodingState').mockImplementation();
    jest.spyOn(componentInternals, 'loadManualCodingApplyPermission').mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();

    try {
      componentInternals.appService.selectedWorkspaceId = 5;

      isolatedComponent.ngOnInit();

      expect(getSettingSpy).toHaveBeenCalledWith(5);
      expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();

      manualRefreshSetting$.next(true);

      expect(loadCodingFreshnessSpy).toHaveBeenCalledTimes(1);
    } finally {
      isolatedFixture.destroy();
      componentInternals.appService.selectedWorkspaceId = previousWorkspaceId;
      getSettingSpy.mockRestore();
    }
  });

  it('should skip initial coding freshness when auto-refresh is disabled', () => {
    const manualRefreshSetting$ = new Subject<boolean>();
    const isolatedFixture = TestBed.createComponent(CodingManagementManualComponent);
    const isolatedComponent = isolatedFixture.componentInstance;
    const componentInternals = isolatedComponent as unknown as {
      appService: { selectedWorkspaceId: number };
      loadCodersForExport(): void;
      loadJobDefinitionsForExport(): void;
      loadInitialManualCodingState(): void;
      loadManualCodingApplyPermission(): void;
      loadCodingFreshness(): void;
    };
    const previousWorkspaceId = componentInternals.appService.selectedWorkspaceId;
    const getSettingSpy = jest
      .spyOn(TestBed.inject(WorkspaceSettingsService), 'getAutoRefreshManualCodingJobs')
      .mockReturnValue(manualRefreshSetting$.asObservable());
    jest.spyOn(componentInternals, 'loadCodersForExport').mockImplementation();
    jest.spyOn(componentInternals, 'loadJobDefinitionsForExport').mockImplementation();
    jest.spyOn(componentInternals, 'loadInitialManualCodingState').mockImplementation();
    jest.spyOn(componentInternals, 'loadManualCodingApplyPermission').mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();

    try {
      componentInternals.appService.selectedWorkspaceId = 5;

      isolatedComponent.ngOnInit();
      manualRefreshSetting$.next(false);

      expect(getSettingSpy).toHaveBeenCalledWith(5);
      expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();
      expect(isolatedFixture.debugElement.injector.get(ManualCodingSettingsFacade).autoRefreshSetting()).toBe(false);
    } finally {
      isolatedFixture.destroy();
      componentInternals.appService.selectedWorkspaceId = previousWorkspaceId;
      getSettingSpy.mockRestore();
    }
  });

  it.each([true, false])('loads the visible preparation with the new workspace threshold once (aggregation first: %s)', aggregationFirst => {
    const app = TestBed.inject(AppService);
    const api = TestBed.inject(TestPersonCodingService);
    const settings = (threshold: number) => ({
      flags: [], threshold, aggregationActive: true, success: true, revertedResponses: 0, message: ''
    });
    const newAggregation = new Subject<ReturnType<typeof settings>>();
    const newRefresh = new Subject<boolean>();
    const aggregation = jest.spyOn(api, 'getAggregationSettings')
      .mockReturnValueOnce(of(settings(9))).mockReturnValueOnce(newAggregation);
    jest.spyOn(TestBed.inject(WorkspaceSettingsService), 'getAutoRefreshManualCodingJobs')
      .mockReturnValueOnce(of(false)).mockReturnValueOnce(newRefresh);
    const analysis = jest.spyOn(api, 'getResponseAnalysis').mockReturnValue(new Subject());
    app.selectedWorkspaceId = 5;
    app.selectedWorkspaceId = 6;
    if (aggregationFirst) newAggregation.next(settings(3));
    else newRefresh.next(true);
    expect(analysis).not.toHaveBeenCalled();
    if (aggregationFirst) newRefresh.next(true);
    else newAggregation.next(settings(3));
    expect(aggregation.mock.calls).toEqual([[5], [6]]);
    expect(analysis.mock.calls.map(([workspace, threshold]) => [workspace, threshold])).toEqual([[6, 3]]);
  });

  it('loads the last requested tab after the setting settles and ignores obsolete workspace replies', () => {
    const app = TestBed.inject(AppService);
    const old = new Subject<boolean>();
    const current = new Subject<boolean>();
    const setting = jest.spyOn(TestBed.inject(WorkspaceSettingsService), 'getAutoRefreshManualCodingJobs')
      .mockReturnValueOnce(old).mockReturnValueOnce(of(false)).mockReturnValueOnce(current);
    app.selectedWorkspaceId = 5;
    app.selectedWorkspaceId = 6;
    app.selectedWorkspaceId = 5;
    const loadJobs = jest.spyOn(fixture.debugElement.injector.get(ManualCodingJobsRefreshFacade), 'reloadPendingForTab')
      .mockImplementation();
    component.goToManualTab('execution');
    component.goToManualTab('training');
    old.next(false);
    expect(settingsFacade().autoRefreshSetting()).toBeNull();
    expect(loadJobs).not.toHaveBeenCalled();
    current.error(new Error('setting unavailable'));
    expect(settingsFacade().autoRefreshSetting()).toBe(true);
    expect(loadJobs.mock.calls).toEqual([['training']]);
    expect(setting.mock.calls.slice(-3)).toEqual([[5], [6], [5]]);
  });

  it('should ignore duplicate tab change events for the active manual tab', () => {
    component.selectedManualTabIndex.set(1);
    const componentInternals = component as unknown as {
      loadManualTabData(tab: 'planning'): void;
    };
    const loadManualTabDataSpy = jest
      .spyOn(componentInternals, 'loadManualTabData')
      .mockImplementation();

    component.onManualTabChanged(1);

    expect(loadManualTabDataSpy).not.toHaveBeenCalled();
  });

  it('scrolls within the active tab without loading it twice after navigation', () => {
    jest.useFakeTimers();
    try {
      component.selectedManualTabIndex.set(0);
      const internals = component as unknown as {
        loadManualTabData(tab: 'execution'): void;
        stopResponseAnalysisView(): void;
      };
      const load = jest.spyOn(internals, 'loadManualTabData').mockImplementation();
      const leaveAnalysis = jest.spyOn(internals, 'stopResponseAnalysisView').mockImplementation();
      const scroll = jest.spyOn(component, 'scrollToSection').mockImplementation();

      component.goToManualTab('execution');
      component.onManualTabChanged(component.selectedManualTabIndex());
      component.goToManualTab('execution', 'manual-execution');
      jest.runOnlyPendingTimers();

      expect(leaveAnalysis).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledWith('execution');
      expect(scroll).toHaveBeenCalledWith('manual-execution');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not reload coding jobs when switching to the execution tab', () => {
    component.selectedManualTabIndex.set(1);
    const componentInternals = component as unknown as {
      loadCodingProgressOverview(): void;
      loadCaseCoverageOverview(): void;
      reloadCodingJobsList(): void;
    };
    jest
      .spyOn(componentInternals, 'loadCodingProgressOverview')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCaseCoverageOverview')
      .mockImplementation();
    jest
      .spyOn(statisticsFacade(), 'loadWorkspaceKappaSummary')
      .mockImplementation();
    const reloadCodingJobsListSpy = jest
      .spyOn(componentInternals, 'reloadCodingJobsList')
      .mockImplementation();

    component.onManualTabChanged(3);

    expect(component.selectedManualTabIndex()).toBe(3);
    expect(component.renderedManualTabs().execution).toBe(true);
    expect(reloadCodingJobsListSpy).not.toHaveBeenCalled();
  });

  it('should reload coding jobs when execution data is manually refreshed', () => {
    component.selectedManualTabIndex.set(3);
    const componentInternals = component as unknown as {
      loadCodingProgressOverview(): void;
      loadCaseCoverageOverview(): void;
      loadCodingFreshness(options?: { force?: boolean }): void;
      reloadCodingJobsList(reloadScope?: string): void;
      loadJobDefinitionsForExport(): void;
    };
    jest
      .spyOn(componentInternals, 'loadCodingProgressOverview')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCaseCoverageOverview')
      .mockImplementation();
    jest
      .spyOn(statisticsFacade(), 'loadWorkspaceKappaSummary')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadJobDefinitionsForExport')
      .mockImplementation();
    const reloadCodingJobsListSpy = jest
      .spyOn(componentInternals, 'reloadCodingJobsList')
      .mockImplementation();

    component.refreshManualCodingPlanning();

    expect(reloadCodingJobsListSpy).toHaveBeenCalledTimes(1);
    expect(reloadCodingJobsListSpy).toHaveBeenCalledWith('active');
  });

  it('should still reveal execution data when a background guard suppresses status checks', () => {
    component.selectedManualTabIndex.set(3);
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(false);
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      loadCodingProgressOverview(): void;
      loadCaseCoverageOverview(): void;
      loadCodingFreshness(options?: { force?: boolean }): void;
      reloadCodingJobsList(reloadScope?: string): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    TestBed.inject(CodingBackgroundJobsService).setJobRunning(5, 'freshness-coding', true);
    const codingProgressSpy = jest
      .spyOn(componentInternals, 'loadCodingProgressOverview')
      .mockImplementation();
    const caseCoverageSpy = jest
      .spyOn(componentInternals, 'loadCaseCoverageOverview')
      .mockImplementation();
    const kappaSummarySpy = jest
      .spyOn(statisticsFacade(), 'loadWorkspaceKappaSummary')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    const reloadCodingJobsListSpy = jest
      .spyOn(componentInternals, 'reloadCodingJobsList')
      .mockImplementation();

    component.refreshManualCodingPlanning();

    expect(component.shouldRenderManualTabData('execution')).toBe(true);
    expect(codingProgressSpy).not.toHaveBeenCalled();
    expect(caseCoverageSpy).not.toHaveBeenCalled();
    expect(kappaSummarySpy).not.toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();
    expect(reloadCodingJobsListSpy).toHaveBeenCalledWith('active');
  });

  it('should still reveal training data when a background guard suppresses status checks', () => {
    component.selectedManualTabIndex.set(2);
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(false);
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      reloadCodingJobsList(reloadScope?: string): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    TestBed.inject(CodingBackgroundJobsService).setJobRunning(5, 'freshness-coding', true);
    const reloadCodingJobsListSpy = jest
      .spyOn(componentInternals, 'reloadCodingJobsList')
      .mockImplementation();

    component.refreshManualCodingPlanning();

    expect(component.shouldRenderManualTabData('training')).toBe(true);
    expect(component.shouldShowManualTabLoadHint('training')).toBe(false);
    expect(reloadCodingJobsListSpy).toHaveBeenCalledWith('active');
  });

  it('should show a manual load hint for preparation data', () => {
    component.selectedManualTabIndex.set(0);
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(false);
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      loadedManualTabData: Record<string, boolean>;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    componentInternals.loadedManualTabData.preparation = false;

    expect(component.shouldShowManualTabLoadHint('preparation')).toBe(true);
  });

  it('should reload only the targeted coding jobs table', () => {
    const productiveLoadCodingJobs = jest.fn();
    const trainingLoadCodingJobs = jest.fn();
    const loadCoderTrainings = jest.fn();
    jest.spyOn(component, 'productiveCodingJobsComponent').mockReturnValue({
      loadCodingJobs: productiveLoadCodingJobs
    } as unknown as ReturnType<CodingManagementManualComponent['productiveCodingJobsComponent']>);
    jest.spyOn(component, 'trainingCodingJobsComponent').mockReturnValue({
      loadCodingJobs: trainingLoadCodingJobs
    } as unknown as ReturnType<CodingManagementManualComponent['trainingCodingJobsComponent']>);
    jest.spyOn(component, 'coderTrainingsListComponent').mockReturnValue({
      loadCoderTrainings
    } as unknown as ReturnType<CodingManagementManualComponent['coderTrainingsListComponent']>);

    component.reloadCodingJobsList('productive');

    expect(productiveLoadCodingJobs).toHaveBeenCalledTimes(1);
    expect(trainingLoadCodingJobs).not.toHaveBeenCalled();
    expect(loadCoderTrainings).not.toHaveBeenCalled();

    productiveLoadCodingJobs.mockClear();

    component.reloadCodingJobsList('training');

    expect(productiveLoadCodingJobs).not.toHaveBeenCalled();
    expect(trainingLoadCodingJobs).toHaveBeenCalledTimes(1);
    expect(loadCoderTrainings).toHaveBeenCalledTimes(1);
  });

  it('should reload only the active coding jobs table by default', () => {
    const productiveLoadCodingJobs = jest.fn();
    const trainingLoadCodingJobs = jest.fn();
    jest.spyOn(component, 'productiveCodingJobsComponent').mockReturnValue({
      loadCodingJobs: productiveLoadCodingJobs
    } as unknown as ReturnType<CodingManagementManualComponent['productiveCodingJobsComponent']>);
    jest.spyOn(component, 'trainingCodingJobsComponent').mockReturnValue({
      loadCodingJobs: trainingLoadCodingJobs
    } as unknown as ReturnType<CodingManagementManualComponent['trainingCodingJobsComponent']>);

    component.selectedManualTabIndex.set(3);
    component.reloadCodingJobsList();

    expect(productiveLoadCodingJobs).toHaveBeenCalledTimes(1);
    expect(trainingLoadCodingJobs).not.toHaveBeenCalled();

    productiveLoadCodingJobs.mockClear();

    component.selectedManualTabIndex.set(2);
    component.reloadCodingJobsList();

    expect(productiveLoadCodingJobs).not.toHaveBeenCalled();
    expect(trainingLoadCodingJobs).toHaveBeenCalledTimes(1);
  });

  it('should defer coding jobs reloads for hidden tabs after aggregation changes', () => {
    component.selectedManualTabIndex.set(1);
    const productiveLoadCodingJobs = jest.fn();
    const trainingLoadCodingJobs = jest.fn();
    jest.spyOn(component, 'productiveCodingJobsComponent').mockReturnValue({
      loadCodingJobs: productiveLoadCodingJobs
    } as unknown as ReturnType<CodingManagementManualComponent['productiveCodingJobsComponent']>);
    jest.spyOn(component, 'trainingCodingJobsComponent').mockReturnValue({
      loadCodingJobs: trainingLoadCodingJobs
    } as unknown as ReturnType<CodingManagementManualComponent['trainingCodingJobsComponent']>);
    const componentInternals = component as unknown as {
      refreshAggregationDependentViews(includeResponseAnalysis?: boolean): void;
      loadManualTabData(tab: 'execution' | 'training'): void;
      loadVariableCoverageOverview(): void;
      loadCaseCoverageOverview(): void;
      loadCodingProgressOverview(): void;
      loadCodingIncompleteVariables(): void;
      loadStatusDistributionV2(): void;
      loadJobDefinitionsForExport(): void;
    };
    jest
      .spyOn(componentInternals, 'loadVariableCoverageOverview')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCaseCoverageOverview')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCodingProgressOverview')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCodingIncompleteVariables')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadStatusDistributionV2')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadJobDefinitionsForExport')
      .mockImplementation();
    jest
      .spyOn(statisticsFacade(), 'loadWorkspaceKappaSummary')
      .mockImplementation();

    componentInternals.refreshAggregationDependentViews(false);

    expect(productiveLoadCodingJobs).not.toHaveBeenCalled();
    expect(trainingLoadCodingJobs).not.toHaveBeenCalled();

    component.selectedManualTabIndex.set(3);
    componentInternals.loadManualTabData('execution');

    expect(productiveLoadCodingJobs).toHaveBeenCalledTimes(1);
    expect(trainingLoadCodingJobs).not.toHaveBeenCalled();

    productiveLoadCodingJobs.mockClear();

    componentInternals.loadManualTabData('execution');

    expect(productiveLoadCodingJobs).not.toHaveBeenCalled();

    component.selectedManualTabIndex.set(2);
    componentInternals.loadManualTabData('training');

    expect(trainingLoadCodingJobs).toHaveBeenCalledTimes(1);
  });

  it('should not refresh planning data when the window regains focus', () => {
    component.selectedManualTabIndex.set(1);
    const componentInternals = component as unknown as {
      loadManualTabData(tab: 'planning', options?: { reloadCodingJobs?: boolean }): void;
      loadCodingFreshness(): void;
      reloadCodingJobsList(): void;
    };
    const loadManualTabDataSpy = jest
      .spyOn(componentInternals, 'loadManualTabData')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();
    const reloadCodingJobsListSpy = jest
      .spyOn(componentInternals, 'reloadCodingJobsList')
      .mockImplementation();

    window.dispatchEvent(new Event('focus'));

    expect(loadManualTabDataSpy).not.toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();
    expect(reloadCodingJobsListSpy).not.toHaveBeenCalled();
  });

  it('should not refresh manual workflow tabs on focus when auto-refresh is disabled', () => {
    component.selectedManualTabIndex.set(1);
    jest.spyOn(settingsFacade(), 'autoRefreshSetting').mockReturnValue(false);
    const componentInternals = component as unknown as {
      loadManualTabData(tab: 'planning', options?: { reloadCodingJobs?: boolean }): void;
      loadCodingFreshness(): void;
    };
    const loadManualTabDataSpy = jest
      .spyOn(componentInternals, 'loadManualTabData')
      .mockImplementation();
    const loadCodingFreshnessSpy = jest
      .spyOn(componentInternals, 'loadCodingFreshness')
      .mockImplementation();

    window.dispatchEvent(new Event('focus'));

    expect(loadManualTabDataSpy).not.toHaveBeenCalled();
    expect(loadCodingFreshnessSpy).not.toHaveBeenCalled();
  });

  it('should not reload coding jobs twice when execution regains focus', () => {
    component.selectedManualTabIndex.set(3);
    const componentInternals = component as unknown as {
      loadCodingFreshness(): void;
      loadCodingProgressOverview(): void;
      loadCaseCoverageOverview(): void;
      reloadCodingJobsList(): void;
    };
    const loadCodingFreshnessSpy = jest
      .spyOn(fixture.debugElement.injector.get(ManualCodingRefreshWorkflowFacade), 'loadCodingFreshness')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCodingProgressOverview')
      .mockImplementation();
    jest
      .spyOn(componentInternals, 'loadCaseCoverageOverview')
      .mockImplementation();
    jest
      .spyOn(statisticsFacade(), 'loadWorkspaceKappaSummary')
      .mockImplementation();
    const reloadCodingJobsListSpy = jest
      .spyOn(componentInternals, 'reloadCodingJobsList')
      .mockImplementation();

    window.dispatchEvent(new Event('focus'));

    expect(loadCodingFreshnessSpy).toHaveBeenCalled();
    expect(reloadCodingJobsListSpy).not.toHaveBeenCalled();
  });

  it('should not refresh preparation on window focus', () => {
    component.selectedManualTabIndex.set(0);
    const componentInternals = component as unknown as {
      loadManualTabData(tab: string): void;
    };
    const refreshSpy = jest
      .spyOn(componentInternals, 'loadManualTabData')
      .mockImplementation();

    window.dispatchEvent(new Event('focus'));

    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it('should open training reliability with available coder trainings', () => {
    const dialog = { open: jest.fn() };
    (component as unknown as { dialog: typeof dialog }).dialog = dialog;
    const training = { id: 7 };
    jest.spyOn(component, 'coderTrainingsListComponent').mockReturnValue({
      originalData: signal([training]),
      coderTrainings: signal([]),
      openResultsComparison: jest.fn()
    } as unknown as ReturnType<CodingManagementManualComponent['coderTrainingsListComponent']>);

    component.openTrainingReliability();

    expect(dialog.open).toHaveBeenCalledWith(
      CohensKappaStatisticsComponent,
      expect.objectContaining({
        data: {
          excludeTrainings: false,
          availableCoderTrainings: [training]
        }
      })
    );
  });

  it('should open execution reliability with cached job definitions when planning tab is not rendered', () => {
    const dialog = { open: jest.fn() };
    const componentInternals = component as unknown as {
      dialog: typeof dialog;
      appService: { selectedWorkspaceId: number };
    };
    Object.assign(TestBed.inject(MatDialog), dialog);
    componentInternals.appService.selectedWorkspaceId = 5;
    jest.spyOn(fixture.debugElement.injector.get(ManualCodingExportScopeFacade), 'getDefinitions').mockReturnValue([
      {
        id: 11,
        status: 'approved',
        assignedVariables: [],
        assignedVariableBundles: []
      }
    ]);
    jest.spyOn(fixture.debugElement.injector.get(ManualCodingExportScopeFacade), 'ensureDefinitionsReady').mockReturnValue(true);
    jest.spyOn(component, 'codingJobDefinitionsComponent').mockReturnValue(undefined);

    component.openExecutionReliability();

    expect(dialog.open).toHaveBeenCalledWith(
      CohensKappaStatisticsComponent,
      expect.objectContaining({
        data: {
          excludeTrainings: true,
          scope: { jobDefinitionIds: [11] }
        }
      })
    );
  });

  it('should start execution exports with cached job definition scope when no explicit result scope is provided', () => {
    const exportJobService = TestBed.inject(ExportJobService);
    const dialog = {
      open: jest.fn().mockReturnValue({
        afterClosed: () => of({
          exportType: 'detailed',
          includeReplayUrl: true,
          includeResponseValues: true
        })
      })
    };
    const componentInternals = component as unknown as {
      dialog: typeof dialog;
      appService: {
        selectedWorkspaceId: number;
        updateAuthData(authData: unknown): void;
      };
    };
    Object.assign(TestBed.inject(MatDialog), dialog);
    componentInternals.appService.selectedWorkspaceId = 5;
    componentInternals.appService.updateAuthData({ userId: 9 });
    jest.spyOn(fixture.debugElement.injector.get(ManualCodingExportScopeFacade), 'getDefinitions').mockReturnValue([
      {
        id: 11,
        status: 'approved',
        assignedVariables: [],
        assignedVariableBundles: []
      }
    ]);
    jest.spyOn(fixture.debugElement.injector.get(ManualCodingExportScopeFacade), 'ensureDefinitionsReady').mockReturnValue(true);
    fixture.debugElement.injector.get(ManualCodingExportScopeFacade).loadCodersForExport();
    jest.spyOn(component, 'codingJobDefinitionsComponent').mockReturnValue(undefined);

    component.openExecutionExport();

    expect(dialog.open).toHaveBeenCalledWith(
      ManualCodingExportDialogComponent,
      expect.objectContaining({
        data: expect.objectContaining({
          jobDefinitions: [
            expect.objectContaining({
              id: 11
            })
          ]
        })
      })
    );
    expect(exportJobService.startJob).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        exportType: 'detailed',
        userId: 9,
        includeReplayUrl: true,
        includeResponseValues: true,
        excludeAutoCoded: true,
        jobDefinitionIds: [11]
      })
    );
  });

  it('should label manual review exports by their double-coding method', () => {
    const exportJobService = TestBed.inject(ExportJobService) as unknown as {
      startJob: jest.Mock;
      estimateJob: jest.Mock;
    };
    const componentInternals = component as unknown as {
      appService: {
        selectedWorkspaceId: number;
        updateAuthData(authData: unknown): void;
      };
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    componentInternals.appService.updateAuthData({ userId: 9 });
    exportJobService.startJob.mockClear();

    [
      {
        method: 'most-frequent' as const,
        displayLabelKey: 'export-toast.types.manual-review-most-frequent',
        downloadFilePrefix: 'manual-review-most-frequent'
      },
      {
        method: 'new-column-per-coder' as const,
        displayLabelKey: 'export-toast.types.manual-review-new-column-per-coder',
        downloadFilePrefix: 'manual-review-new-column-per-coder'
      },
      {
        method: 'new-row-per-variable' as const,
        displayLabelKey: 'export-toast.types.manual-review-new-row-per-variable',
        downloadFilePrefix: 'manual-review-new-row-per-variable'
      }
    ].forEach(({ method }) => {
      fixture.debugElement.injector.get(ManualCodingExportWorkflowFacade).start('execution', {
        exportType: 'aggregated',
        doubleCodingMethod: method,
        jobDefinitionIds: [11]
      });
    });

    expect(exportJobService.startJob).toHaveBeenNthCalledWith(
      1,
      5,
      expect.objectContaining({
        exportType: 'aggregated',
        doubleCodingMethod: 'most-frequent',
        displayLabelKey: 'export-toast.types.manual-review-most-frequent',
        downloadFilePrefix: 'manual-review-most-frequent'
      })
    );
    expect(exportJobService.startJob).toHaveBeenNthCalledWith(
      2,
      5,
      expect.objectContaining({
        exportType: 'aggregated',
        doubleCodingMethod: 'new-column-per-coder',
        displayLabelKey: 'export-toast.types.manual-review-new-column-per-coder',
        downloadFilePrefix: 'manual-review-new-column-per-coder'
      })
    );

    expect(exportJobService.estimateJob).toHaveBeenCalledTimes(1);
    expect(exportJobService.estimateJob).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        exportType: 'by-variable',
        excludeAutoCoded: true,
        jobDefinitionIds: [11]
      })
    );
    expect(exportJobService.startJob).toHaveBeenNthCalledWith(
      3,
      5,
      expect.objectContaining({
        exportType: 'aggregated',
        doubleCodingMethod: 'new-row-per-variable',
        displayLabelKey: 'export-toast.types.manual-review-new-row-per-variable',
        downloadFilePrefix: 'manual-review-new-row-per-variable'
      })
    );
  });

  it('warns before starting oversized new-row-per-variable exports', () => {
    const exportJobService = TestBed.inject(ExportJobService) as unknown as {
      startJob: jest.Mock;
      estimateJob: jest.Mock;
    };
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    const componentInternals = component as unknown as {
      dialog: typeof dialog;
      appService: {
        selectedWorkspaceId: number;
        updateAuthData(authData: unknown): void;
      };
    };
    Object.assign(TestBed.inject(MatDialog), dialog);
    componentInternals.appService.selectedWorkspaceId = 5;
    componentInternals.appService.updateAuthData({ userId: 9 });
    exportJobService.estimateJob.mockReturnValue(of({
      exportType: 'by-variable',
      unitVariableCount: 2791,
      worksheetLimit: 1000,
      exceedsWorksheetLimit: true
    }));
    dialog.open.mockReturnValue({ afterClosed: () => of(false) });
    exportJobService.startJob.mockClear();

    fixture.debugElement.injector.get(ManualCodingExportWorkflowFacade).start('execution', {
      exportType: 'aggregated',
      doubleCodingMethod: 'new-row-per-variable',
      jobDefinitionIds: [11]
    });

    expect(exportJobService.startJob).not.toHaveBeenCalled();
    expect(dialog.open).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        data: expect.objectContaining({
          alternativeButtonValue: 'compact'
        })
      })
    );
  });

  it('starts the compact by-variable export from the oversized export warning', () => {
    const exportJobService = TestBed.inject(ExportJobService) as unknown as {
      startJob: jest.Mock;
      estimateJob: jest.Mock;
    };
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    const componentInternals = component as unknown as {
      dialog: typeof dialog;
      appService: {
        selectedWorkspaceId: number;
        updateAuthData(authData: unknown): void;
      };
    };
    Object.assign(TestBed.inject(MatDialog), dialog);
    componentInternals.appService.selectedWorkspaceId = 5;
    componentInternals.appService.updateAuthData({ userId: 9 });
    exportJobService.estimateJob.mockReturnValue(of({
      exportType: 'by-variable',
      unitVariableCount: 2791,
      worksheetLimit: 1000,
      exceedsWorksheetLimit: true
    }));
    dialog.open.mockReturnValue({ afterClosed: () => of('compact') });
    exportJobService.startJob.mockClear();

    fixture.debugElement.injector.get(ManualCodingExportWorkflowFacade).start('execution', {
      exportType: 'aggregated',
      doubleCodingMethod: 'new-row-per-variable',
      jobDefinitionIds: [11]
    });

    expect(exportJobService.startJob).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        exportType: 'by-variable-compact',
        displayLabelKey: 'export-toast.types.by-variable-compact',
        downloadFilePrefix: 'manual-review-by-variable-compact',
        excludeAutoCoded: true,
        jobDefinitionIds: [11]
      })
    );
  });

  it('releases manual export startup without duplicating replay token error feedback', () => {
    const exportJobService = TestBed.inject(ExportJobService) as unknown as {
      startJob: jest.Mock;
    };
    const snackBar = TestBed.inject(MatSnackBar) as unknown as {
      open: jest.Mock;
    };
    const componentInternals = component as unknown as {
      appService: {
        selectedWorkspaceId: number;
        updateAuthData(authData: unknown): void;
      };
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    componentInternals.appService.updateAuthData({ userId: 9 });
    exportJobService.startJob.mockReturnValue(
      throwError(() => createReplayAuthTokenError())
    );

    fixture.debugElement.injector.get(ManualCodingExportWorkflowFacade).start('execution', {
      exportType: 'detailed',
      includeReplayUrl: true,
      jobDefinitionIds: [11]
    });

    expect(snackBar.open).not.toHaveBeenCalled();
    expect(component.isStartingManualExport()).toBe(false);
  });

  it('should wait for coder scope before opening execution export dialog', () => {
    const dialog = { open: jest.fn() };
    const componentInternals = component as unknown as {
      dialog: typeof dialog;
      isLoadingCodersForExport: () => boolean;
      appService: {
        selectedWorkspaceId: number;
      };
    };
    Object.assign(TestBed.inject(MatDialog), dialog);
    componentInternals.appService.selectedWorkspaceId = 5;
    jest.spyOn(fixture.debugElement.injector.get(ManualCodingExportScopeFacade), 'getDefinitions').mockReturnValue([
      {
        id: 11,
        status: 'approved',
        assignedVariables: [],
        assignedVariableBundles: []
      }
    ]);
    jest.spyOn(fixture.debugElement.injector.get(ManualCodingExportScopeFacade), 'ensureDefinitionsReady').mockReturnValue(true);
    expect(componentInternals.isLoadingCodersForExport()).toBe(false);
    jest.spyOn(component, 'codingJobDefinitionsComponent').mockReturnValue(undefined);

    component.openExecutionExport();

    expect(dialog.open).not.toHaveBeenCalled();
    expect(fixture.debugElement.injector.get(ManualCodingExportScopeFacade).ensureCodersReady()).toBe(true);
  });

  it('should open training discussion in within-training mode', () => {
    const openResultsComparison = jest.fn();
    jest.spyOn(component, 'coderTrainingsListComponent').mockReturnValue({
      originalData: [],
      coderTrainings: signal([]),
      openResultsComparison
    } as unknown as ReturnType<CodingManagementManualComponent['coderTrainingsListComponent']>);

    component.openTrainingDiscussion();

    expect(openResultsComparison).toHaveBeenCalledWith(
      undefined,
      'within-training'
    );
  });

  it('should open training comparison in between-trainings mode', () => {
    const openResultsComparison = jest.fn();
    jest.spyOn(component, 'coderTrainingsListComponent').mockReturnValue({
      openResultsComparison
    } as unknown as ReturnType<CodingManagementManualComponent['coderTrainingsListComponent']>);

    component.openTrainingComparison();

    expect(openResultsComparison).toHaveBeenCalledWith(
      undefined,
      'between-trainings'
    );
  });

  it('should switch to the execution tab before scrolling to execution work', () => {
    jest.useFakeTimers();
    try {
      setCompletePlanningState();
      setCodingProgress(10, 4);
      setAppliedResults(10, 0, 10);
      component.selectedManualTabIndex.set(1);

      const componentInternals = component as unknown as {
        loadManualTabData(tab: 'execution'): void;
      };
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      component.performPlanningNextStep();

      expect(component.planningView().nextStep.target.tab).toBe('execution');
      expect(component.selectedManualTabIndex()).toBe(3);
      expect(loadManualTabDataSpy).toHaveBeenCalledWith('execution');
      expect(scrollToSectionSpy).not.toHaveBeenCalled();

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-execution');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should switch to the completion tab before scrolling to completion work', () => {
    jest.useFakeTimers();
    try {
      component.canApplyManualCodingResults.set(true);
      setCompletePlanningState();
      setCodingProgress(582, 582);
      setAppliedResults(581, 0, 581);
      component.selectedManualTabIndex.set(1);

      const componentInternals = component as unknown as {
        loadManualTabData(tab: 'completion'): void;
      };
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      component.performPlanningNextStep();

      expect(component.planningView().nextStep.target.tab).toBe('completion');
      expect(component.selectedManualTabIndex()).toBe(4);
      expect(loadManualTabDataSpy).toHaveBeenCalledWith('completion');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-completion');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should focus manual freshness work on execution when open coding cases remain', () => {
    jest.useFakeTimers();
    try {
      setCompletePlanningState();
      setCodingProgress(10, 4);
      setAppliedResults(10, 0, 10);
      component.selectedManualTabIndex.set(0);

      const componentInternals = component as unknown as {
        pendingManualFreshnessFocus: boolean;
        manualFreshnessPlanningRequested: boolean;
        requestManualFreshnessFocusIfNeeded(): void;
        loadManualTabData(tab: 'planning' | 'execution'): void;
      };
      componentInternals.pendingManualFreshnessFocus = true;
      componentInternals.manualFreshnessPlanningRequested = false;
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      componentInternals.requestManualFreshnessFocusIfNeeded();

      expect(component.selectedManualTabIndex()).toBe(3);
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(1, 'planning');
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(2, 'execution');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-execution');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should wait for explicit planning data before following manual freshness focus', () => {
    jest.useFakeTimers();
    try {
      const componentInternals = component as unknown as {
        appService: { selectedWorkspaceId: number };
        pendingManualFreshnessFocus: boolean;
        manualFreshnessPlanningRequested: boolean;
        requestManualFreshnessFocusIfNeeded(): void;
        focusManualFreshnessTargetIfReady(): void;
        loadManualTabData(tab: 'planning' | 'execution'): void;
      };
      componentInternals.appService.selectedWorkspaceId = 5;
      componentInternals.pendingManualFreshnessFocus = true;
      componentInternals.manualFreshnessPlanningRequested = false;
      component.selectedManualTabIndex.set(0);
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      componentInternals.requestManualFreshnessFocusIfNeeded();

      expect(component.selectedManualTabIndex()).toBe(1);
      expect(loadManualTabDataSpy).toHaveBeenCalledWith('planning');
      expect(scrollToSectionSpy).not.toHaveBeenCalled();
      expect(componentInternals.pendingManualFreshnessFocus).toBe(true);
      expect(component.planningView().status.title).toBe('Planungsdaten aktualisieren');

      setCompletePlanningState();
      setCodingProgress(10, 4);
      setAppliedResults(10, 0, 10);
      componentInternals.focusManualFreshnessTargetIfReady();

      expect(componentInternals.pendingManualFreshnessFocus).toBe(false);
      expect(component.selectedManualTabIndex()).toBe(3);
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(2, 'execution');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-execution');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should keep manual freshness focus pending after leaving planning before data is loaded', () => {
    jest.useFakeTimers();
    try {
      const componentInternals = component as unknown as {
        appService: { selectedWorkspaceId: number };
        pendingManualFreshnessFocus: boolean;
        manualFreshnessPlanningRequested: boolean;
        requestManualFreshnessFocusIfNeeded(): void;
        focusManualFreshnessTargetIfReady(): void;
        loadManualTabData(tab: 'planning' | 'execution'): void;
      };
      componentInternals.appService.selectedWorkspaceId = 5;
      componentInternals.pendingManualFreshnessFocus = true;
      componentInternals.manualFreshnessPlanningRequested = false;
      component.selectedManualTabIndex.set(0);
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      componentInternals.requestManualFreshnessFocusIfNeeded();
      component.selectedManualTabIndex.set(2);
      componentInternals.focusManualFreshnessTargetIfReady();

      expect(component.selectedManualTabIndex()).toBe(2);
      expect(componentInternals.pendingManualFreshnessFocus).toBe(true);
      expect(loadManualTabDataSpy).toHaveBeenCalledTimes(1);
      expect(scrollToSectionSpy).not.toHaveBeenCalled();

      setCompletePlanningState();
      setCodingProgress(10, 4);
      setAppliedResults(10, 0, 10);
      componentInternals.focusManualFreshnessTargetIfReady();

      expect(componentInternals.pendingManualFreshnessFocus).toBe(false);
      expect(component.selectedManualTabIndex()).toBe(3);
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(2, 'execution');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-execution');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should focus manual freshness work on completion when all cases are coded', () => {
    jest.useFakeTimers();
    try {
      component.canApplyManualCodingResults.set(true);
      setCompletePlanningState();
      setCodingProgress(10, 10);
      setAppliedResults(10, 0, 10);
      component.selectedManualTabIndex.set(0);

      const componentInternals = component as unknown as {
        pendingManualFreshnessFocus: boolean;
        manualFreshnessPlanningRequested: boolean;
        requestManualFreshnessFocusIfNeeded(): void;
        loadManualTabData(tab: 'planning' | 'completion'): void;
      };
      componentInternals.pendingManualFreshnessFocus = true;
      componentInternals.manualFreshnessPlanningRequested = false;
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      componentInternals.requestManualFreshnessFocusIfNeeded();

      expect(component.selectedManualTabIndex()).toBe(4);
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(1, 'planning');
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(2, 'completion');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-completion');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should wait for applied results before focusing completed manual freshness work', () => {
    jest.useFakeTimers();
    try {
      component.canApplyManualCodingResults.set(true);
      setCompletePlanningState();
      setCodingProgress(10, 10);
      statisticsFacade().restorePlanningSnapshot({ appliedResultsOverview: null });
      setStatisticLoading('isLoadingAppliedResultsOverview', true);
      component.selectedManualTabIndex.set(0);

      const componentInternals = component as unknown as {
        pendingManualFreshnessFocus: boolean;
        manualFreshnessPlanningRequested: boolean;
        requestManualFreshnessFocusIfNeeded(): void;
        focusManualFreshnessTargetIfReady(): void;
        loadManualTabData(tab: 'planning' | 'completion'): void;
      };
      componentInternals.pendingManualFreshnessFocus = true;
      componentInternals.manualFreshnessPlanningRequested = false;
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      componentInternals.requestManualFreshnessFocusIfNeeded();

      expect(component.selectedManualTabIndex()).toBe(1);
      expect(loadManualTabDataSpy).toHaveBeenCalledTimes(1);
      expect(loadManualTabDataSpy).toHaveBeenCalledWith('planning');
      expect(scrollToSectionSpy).not.toHaveBeenCalled();

      setAppliedResults(10, 0, 10);
      setStatisticLoading('isLoadingAppliedResultsOverview', false);
      componentInternals.focusManualFreshnessTargetIfReady();

      expect(component.selectedManualTabIndex()).toBe(4);
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(2, 'completion');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-completion');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should wait for incomplete variables before focusing completed manual freshness work', () => {
    jest.useFakeTimers();
    try {
      component.canApplyManualCodingResults.set(true);
      setCompletePlanningState();
      setCodingProgress(10, 10);
      statisticsFacade().restorePlanningSnapshot({ appliedResultsOverview: null });
      setStatisticLoading('isLoadingCodingIncompleteVariables', true);
      setStatisticLoading('isLoadingAppliedResultsOverview', false);
      component.selectedManualTabIndex.set(0);

      const componentInternals = component as unknown as {
        pendingManualFreshnessFocus: boolean;
        manualFreshnessPlanningRequested: boolean;
        requestManualFreshnessFocusIfNeeded(): void;
        focusManualFreshnessTargetIfReady(): void;
        loadManualTabData(tab: 'planning' | 'completion'): void;
      };
      componentInternals.pendingManualFreshnessFocus = true;
      componentInternals.manualFreshnessPlanningRequested = false;
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      componentInternals.requestManualFreshnessFocusIfNeeded();

      expect(component.selectedManualTabIndex()).toBe(1);
      expect(loadManualTabDataSpy).toHaveBeenCalledTimes(1);
      expect(loadManualTabDataSpy).toHaveBeenCalledWith('planning');
      expect(scrollToSectionSpy).not.toHaveBeenCalled();

      setStatisticLoading('isLoadingCodingIncompleteVariables', false);
      setStatisticLoading('isLoadingAppliedResultsOverview', true);
      componentInternals.focusManualFreshnessTargetIfReady();

      expect(component.selectedManualTabIndex()).toBe(1);
      expect(loadManualTabDataSpy).toHaveBeenCalledTimes(1);
      expect(scrollToSectionSpy).not.toHaveBeenCalled();

      setAppliedResults(10, 0, 10);
      setStatisticLoading('isLoadingAppliedResultsOverview', false);
      componentInternals.focusManualFreshnessTargetIfReady();

      expect(component.selectedManualTabIndex()).toBe(4);
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(2, 'completion');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-completion');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should route manual freshness targets by the detailed priority order', () => {
    component.canApplyManualCodingResults.set(true);
    setCompletePlanningState();
    setCodingProgress(10, 10);
    setAppliedResults(10, 0, 10);
    setManualFreshnessJobSummary({
      activeTrainingJobs: 1,
      openProductiveJobs: 1,
      completedProductiveJobs: 1,
      staleSourceJobs: 1
    }, 3);
    analysisFacade().restoreAnalysis({
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: {
        total: 1,
        totalResponses: 2,
        groups: [],
        isAggregationApplied: false
      },
      aggregationSummary: {
        duplicateGroups: 1,
        duplicateResponses: 2,
        collapsedCases: 0,
        rawCases: 10,
        effectiveCases: 10,
        threshold: 2,
        aggregationActive: false
      },
      matchingFlags: ['NO_AGGREGATION'],
      analysisTimestamp: new Date().toISOString()
    });

    expect(component.planningView().nextStep.target.tab).toBe('preparation');
    expect(component.planningView().nextStep.target.sectionId).toBe('manual-preparation');

    analysisFacade().restoreAnalysis(null);
    statisticsFacade().restorePlanningSnapshot({
      caseCoverageOverview: {
        ...component.caseCoverageOverview()!,
        effectiveUnassignedCases: 2
      }
    });

    expect(component.planningView().nextStep.target.tab).toBe('planning');
    expect(component.planningView().nextStep.target.sectionId).toBe('manual-planning');

    statisticsFacade().restorePlanningSnapshot({
      caseCoverageOverview: {
        ...component.caseCoverageOverview()!,
        effectiveUnassignedCases: 0
      }
    });

    expect(component.planningView().nextStep.target.tab).toBe('training');
    expect(component.planningView().nextStep.target.sectionId).toBe('manual-support');

    setManualFreshnessJobSummary({
      activeTrainingJobs: 0,
      openProductiveJobs: 1,
      completedProductiveJobs: 1,
      staleSourceJobs: 1
    }, 3);

    expect(component.planningView().nextStep.target.tab).toBe('execution');
    expect(component.planningView().nextStep.actionLabel).toBe('Zu den Kodierjobs');

    setManualFreshnessJobSummary({
      activeTrainingJobs: 0,
      openProductiveJobs: 0,
      completedProductiveJobs: 1,
      staleSourceJobs: 1
    }, 3);

    expect(component.planningView().nextStep.target.tab).toBe('execution');
    expect(component.planningView().nextStep.actionLabel).toBe(
      'Doppelkodierungsreview öffnen'
    );

    setManualFreshnessJobSummary({
      activeTrainingJobs: 0,
      openProductiveJobs: 0,
      completedProductiveJobs: 1,
      staleSourceJobs: 1
    }, 0);

    expect(component.planningView().nextStep.target.tab).toBe('execution');
    expect(component.planningView().nextStep.actionLabel).toBe(
      'Veraltete Jobs prüfen'
    );

    setManualFreshnessJobSummary({
      activeTrainingJobs: 0,
      openProductiveJobs: 0,
      completedProductiveJobs: 1,
      staleSourceJobs: 0
    }, 0);

    expect(component.planningView().nextStep.target.tab).toBe('completion');
    expect(component.planningView().nextStep.target.sectionId).toBe('manual-completion');
  });

  it('should open the double-coding review dialog for the freshness target', () => {
    jest.useFakeTimers();
    try {
      component.canApplyManualCodingResults.set(true);
      setCompletePlanningState();
      setCodingProgress(10, 10);
      setAppliedResults(10, 0, 10);
      setManualFreshnessJobSummary({
        activeTrainingJobs: 0,
        openProductiveJobs: 0,
        completedProductiveJobs: 1,
        staleSourceJobs: 0
      }, 2);
      component.selectedManualTabIndex.set(component.manualCodingTabs.indexOf('planning'));

      const dialog = {
        open: jest.fn().mockReturnValue({ afterClosed: () => of(undefined) })
      };
      (component as unknown as { dialog: typeof dialog }).dialog = dialog;
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      component.performPlanningNextStep();

      expect(component.selectedManualTabIndex()).toBe(3);
      expect(scrollToSectionSpy).not.toHaveBeenCalled();

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-execution');
      expect(dialog.open).toHaveBeenCalledWith(
        DoubleCodedReviewComponent,
        expect.objectContaining({
          width: '98vw',
          height: '95vh'
        })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('should wait for manual freshness job data before focusing the detailed target', () => {
    jest.useFakeTimers();
    try {
      setCompletePlanningState();
      setCodingProgress(10, 10);
      setAppliedResults(10, 0, 10);
      component.selectedManualTabIndex.set(0);
      setStatisticLoading('isLoadingManualFreshnessJobSummary', true);

      const componentInternals = component as unknown as {
        pendingManualFreshnessFocus: boolean;
        manualFreshnessPlanningRequested: boolean;
        requestManualFreshnessFocusIfNeeded(): void;
        focusManualFreshnessTargetIfReady(): void;
        loadManualTabData(tab: 'planning' | 'training'): void;
      };
      componentInternals.pendingManualFreshnessFocus = true;
      componentInternals.manualFreshnessPlanningRequested = false;
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      componentInternals.requestManualFreshnessFocusIfNeeded();

      expect(component.selectedManualTabIndex()).toBe(1);
      expect(loadManualTabDataSpy).toHaveBeenCalledTimes(1);
      expect(scrollToSectionSpy).not.toHaveBeenCalled();

      setManualFreshnessJobSummary({
        activeTrainingJobs: 1,
        openProductiveJobs: 0,
        completedProductiveJobs: 0,
        staleSourceJobs: 0
      }, 0);
      setStatisticLoading('isLoadingManualFreshnessJobSummary', false);
      componentInternals.focusManualFreshnessTargetIfReady();

      expect(component.selectedManualTabIndex()).toBe(2);
      expect(loadManualTabDataSpy).toHaveBeenNthCalledWith(2, 'training');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-support');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should skip double-coding summary while productive manual jobs are open', () => {
    const getDoubleCodedVariablesForReview = jest.fn().mockReturnValue(of({
      data: [],
      total: 5
    }));
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      codingJobBackendService: {
        getCodingJobs: jest.Mock;
      };
      doubleCodedReviewApi: {
        getDoubleCodedVariablesForReview: jest.Mock;
      };
      openDoubleCodingConflictCount: number;
      loadManualFreshnessDecisionData(): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    Object.assign(TestBed.inject(CodingJobBackendService), {
      getCodingJobs: jest.fn().mockReturnValue(of({
        data: [{
          id: 1,
          workspace_id: 5,
          name: 'Offener produktiver Job',
          status: 'open',
          created_at: new Date(),
          updated_at: new Date(),
          assignedCoders: [],
          totalUnits: 10,
          openUnits: 2,
          codedUnits: 8
        }]
      }))
    });
    Object.assign(TestBed.inject(DoubleCodedReviewApiService), {
      getDoubleCodedVariablesForReview
    });
    setStatisticLoading('isLoadingDoubleCodingConflictSummary', true);
    getDoubleCodedVariablesForReview.mockClear();
    statisticsFacade().restorePlanningSnapshot({ openDoubleCodingConflictCount: 4 });

    componentInternals.loadManualFreshnessDecisionData();

    expect(getDoubleCodedVariablesForReview).not.toHaveBeenCalled();
    expect(component.isLoadingManualFreshnessJobSummary()).toBe(false);
    expect(component.isLoadingDoubleCodingConflictSummary()).toBe(false);
    expect(componentInternals.openDoubleCodingConflictCount).toBe(0);
  });

  it('should not keep response analysis loading during initial settings load', () => {
    const componentInternals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: {
        getAggregationSettings: jest.Mock;
      };
      loadInitialManualCodingState(): void;
      loadManualTabData(tab: 'preparation' | 'planning' | 'training' | 'execution' | 'completion'): void;
    };
    componentInternals.appService.selectedWorkspaceId = 5;
    Object.assign(TestBed.inject(TestPersonCodingService), {
      getAggregationSettings: jest.fn().mockReturnValue(of({
        flags: [ResponseMatchingFlag.NO_AGGREGATION],
        threshold: 2
      }))
    });
    jest.spyOn(componentInternals, 'loadManualTabData').mockImplementation();

    analysisFacade().analysisStartFailed();
    componentInternals.loadInitialManualCodingState();

    expect(component.isLoadingMatchingMode()).toBe(false);
    expect(component.isLoadingResponseAnalysis()).toBe(false);
  });

  it('should count pending jobs with assigned units as active manual freshness jobs', () => {
    const buildManualFreshnessJobSummary = (
      component as unknown as {
        buildManualFreshnessJobSummary(jobs: Array<{
          status: string;
          totalUnits?: number;
          openUnits?: number;
          codedUnits?: number;
          training_id?: number;
        }>): {
          activeTrainingJobs: number;
          openProductiveJobs: number;
          completedProductiveJobs: number;
          staleSourceJobs: number;
        };
      }
    ).buildManualFreshnessJobSummary.bind(component);

    const summary = buildManualFreshnessJobSummary([
      {
        status: 'pending',
        totalUnits: 3,
        openUnits: 0,
        codedUnits: 0,
        training_id: 1
      },
      {
        status: 'pending',
        totalUnits: 4,
        openUnits: 0,
        codedUnits: 0
      },
      {
        status: 'results_applied',
        totalUnits: 5,
        openUnits: 0,
        codedUnits: 5
      }
    ]);

    expect(summary).toEqual({
      activeTrainingJobs: 1,
      openProductiveJobs: 1,
      completedProductiveJobs: 0,
      staleSourceJobs: 0
    });
  });

  it('should keep coding managers away from the hidden completion tab', () => {
    jest.useFakeTimers();
    try {
      component.canApplyManualCodingResults.set(false);
      setCompletePlanningState();
      setCodingProgress(582, 582);
      setAppliedResults(581, 0, 581);
      component.selectedManualTabIndex.set(1);

      const componentInternals = component as unknown as {
        loadManualTabData(tab: 'execution'): void;
      };
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      expect(component.visibleManualCodingTabs).not.toContain('completion');
      expect(component.planningView().nextStep.target.tab).toBe('execution');
      expect(component.planningView().nextStep.actionLabel).toBe('Zu den Kodierjobs');

      component.performPlanningNextStep();

      expect(component.selectedManualTabIndex()).toBe(3);
      expect(loadManualTabDataSpy).toHaveBeenCalledWith('execution');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-execution');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should switch from completion to execution when navigating to coding jobs', () => {
    jest.useFakeTimers();
    try {
      component.canApplyManualCodingResults.set(true);
      component.selectedManualTabIndex.set(4);

      const componentInternals = component as unknown as {
        loadManualTabData(tab: 'execution'): void;
      };
      const loadManualTabDataSpy = jest
        .spyOn(componentInternals, 'loadManualTabData')
        .mockImplementation();
      const scrollToSectionSpy = jest
        .spyOn(component, 'scrollToSection')
        .mockImplementation();

      component.goToManualTab('execution', 'manual-execution');

      expect(component.selectedManualTabIndex()).toBe(3);
      expect(loadManualTabDataSpy).toHaveBeenCalledWith('execution');

      jest.runOnlyPendingTimers();

      expect(scrollToSectionSpy).toHaveBeenCalledWith('manual-execution');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not treat stale-source coding jobs as ready to apply', () => {
    const isCodingJobReadyForApply = (
      component as unknown as {
        isCodingJobReadyForApply(job: {
          status: string;
          freshnessStatus?: string;
          training?: { id?: number };
          training_id?: number;
        }): boolean;
      }
    ).isCodingJobReadyForApply.bind(component);

    expect(
      isCodingJobReadyForApply({
        status: 'completed',
        freshnessStatus: 'review_required'
      })
    ).toBe(true);
    expect(
      isCodingJobReadyForApply({
        status: 'completed',
        freshnessStatus: 'stale_source'
      })
    ).toBe(false);
  });

  it('should calculate cases available for new job definitions separately from effective open cases', () => {
    statisticsFacade().restorePlanningSnapshot({
      codingIncompleteVariables: [
        {
          unitName: 'Unit 1',
          variableId: 'Var 1',
          responseCount: 100,
          uniqueCasesAfterAggregation: 80,
          availableCases: 78
        },
        {
          unitName: 'Unit 2',
          variableId: 'Var 2',
          responseCount: 5,
          uniqueCasesAfterAggregation: 5,
          availableCases: 0
        }
      ]
    });

    expect(component.getAvailableCasesForNewJobs()).toBe(78);
    expect(component.getUnavailableCasesForNewJobs()).toBe(7);
  });

  it('should not show cached available cases when all effective cases are already assigned', () => {
    setCompletePlanningState();
    statisticsFacade().restorePlanningSnapshot({
      codingIncompleteVariables: [
        {
          unitName: 'Unit 1',
          variableId: 'Var 1',
          responseCount: 1215,
          uniqueCasesAfterAggregation: 1106,
          availableCases: 511
        }
      ]
    });

    expect(component.caseCoverageOverview()?.effectiveUnassignedCases).toBe(0);
    expect(component.getAvailableCasesForNewJobs()).toBe(0);
  });

  it('explains aggregation savings as avoided separate manual coding', () => {
    component.selectedManualTabIndex.set(3);
    setCompletePlanningState();
    setCodingProgress(16606, 12000);
    statisticsFacade().restorePlanningSnapshot({
      codingProgressOverview: {
        ...component.codingProgressOverview()!,
        rawTotalCasesToCode: 21606,
        aggregationActive: true,
        aggregationThreshold: 2,
        aggregatedDuplicateCases: 5000
      }
    });
    component.showProgressInfo.set(true);

    fixture.detectChanges();

    const pageText = fixture.nativeElement.textContent as string;
    expect(pageText).toContain(
      'Antwortwert-Aggregation ist aktiv: 21606 Rohantworten werden zu 16606 effektiven Kodierfällen zusammengefasst.'
    );
    expect(pageText).toContain(
      'Dadurch müssen bei Schwelle 2 5000 gleichwertige Rohantworten nicht separat manuell kodiert werden.'
    );
    expect(pageText).toContain(
      'Abgeleitete Variablen werden nicht aggregiert.'
    );
    expect(pageText).not.toContain('Kodierungen eingespart');
  });

  it('shows aggregation savings in the completion overview as a positive count', () => {
    component.canApplyManualCodingResults.set(true);
    component.selectedManualTabIndex.set(4);
    setCompletePlanningState();
    setAppliedResults(543, 415, 128);
    statisticsFacade().restorePlanningSnapshot({
      appliedResultsOverview: {
        ...component.appliedResultsOverview()!,
        rawTotalIncompleteResponses: 546,
        aggregationActive: true,
        aggregationThreshold: 4,
        aggregatedDuplicateCases: 3
      }
    });

    fixture.detectChanges();

    const pageText = fixture.nativeElement.textContent as string;
    expect(pageText).toContain('3');
    expect(pageText).not.toContain('-3');
  });

  it('should guide users from incomplete planning to job definitions with available-case context', () => {
    setCompletePlanningState();
    statisticsFacade().restorePlanningSnapshot({
      caseCoverageOverview: {
        ...component.caseCoverageOverview()!,
        effectiveCasesInJobs: 7,
        effectiveUnassignedCases: 3,
        coveragePercentage: 70
      }
    });
    statisticsFacade().restorePlanningSnapshot({
      codingIncompleteVariables: [
        {
          unitName: 'Unit 1',
          variableId: 'Var 1',
          responseCount: 10,
          uniqueCasesAfterAggregation: 10,
          availableCases: 8
        }
      ]
    });

    expect(component.planningView().nextStep.title).toBe(
      'Kodierfälle in Jobs verteilen'
    );
    expect(component.planningView().nextStep.actionLabel).toBe(
      'Zu den Jobdefinitionen'
    );
    expect(component.planningView().nextStep.target.sectionId).toBe(
      'manual-planning'
    );
    expect(component.planningView().nextStep.description).toContain(
      '3 Fälle sind noch nicht in Kodierjobs'
    );
    expect(component.planningView().nextStep.description).toContain(
      '8 Fälle verfügbar'
    );
    expect(component.planningView().nextStep.description).toContain(
      '2 Fälle sind bereits in Jobs verteilt oder durch andere Definitionen reserviert'
    );
  });

  function setCompletePlanningState(): void {
    TestBed.inject(AppService).selectedWorkspaceId = 5;
    planningFacade().markPlanningDataAvailable();
    statisticsFacade().restorePlanningSnapshot({
      variableCoverageOverview: {
        totalVariables: 2,
        coveredVariables: 2,
        coveredByDraft: 0,
        coveredByPendingReview: 0,
        coveredByApproved: 2,
        conflictedVariables: 0,
        missingVariables: 0,
        partiallyAbgedeckteVariablen: 0,
        fullyAbgedeckteVariablen: 2,
        coveragePercentage: 100,
        variableCaseCounts: [],
        coverageByStatus: {
          draft: [],
          pending_review: [],
          approved: ['unit:variable'],
          conflicted: []
        }
      } satisfies VariableCoverageOverview
    });

    statisticsFacade().restorePlanningSnapshot({
      caseCoverageOverview: {
        totalCasesToCode: 10,
        effectiveTotalCasesToCode: 10,
        casesInJobs: 10,
        effectiveCasesInJobs: 10,
        doubleCodedCases: 0,
        singleCodedCases: 10,
        unassignedCases: 0,
        effectiveUnassignedCases: 0,
        coveragePercentage: 100,
        rawCoveragePercentage: 100,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      } satisfies CaseCoverageOverview
    });
  }

  function setManualFreshnessJobSummary(
    summary: {
      activeTrainingJobs?: number;
      openProductiveJobs?: number;
      completedProductiveJobs?: number;
      staleSourceJobs?: number;
    },
    openDoubleCodingConflictCount = 0
  ): void {
    statisticsFacade().restorePlanningSnapshot({
      manualFreshnessJobSummary: {
        activeTrainingJobs: summary.activeTrainingJobs ?? 0,
        openProductiveJobs: summary.openProductiveJobs ?? 0,
        completedProductiveJobs: summary.completedProductiveJobs ?? 0,
        staleSourceJobs: summary.staleSourceJobs ?? 0
      }
    });
    statisticsFacade().restorePlanningSnapshot({ openDoubleCodingConflictCount });
  }

  function setEmptyPlanningSnapshots(): void {
    planningFacade().markPlanningDataAvailable();
    statisticsFacade().restorePlanningSnapshot({
      variableCoverageOverview: {
        totalVariables: 0,
        coveredVariables: 0,
        coveredByDraft: 0,
        coveredByPendingReview: 0,
        coveredByApproved: 0,
        conflictedVariables: 0,
        missingVariables: 0,
        partiallyAbgedeckteVariablen: 0,
        fullyAbgedeckteVariablen: 0,
        coveragePercentage: 0,
        variableCaseCounts: [],
        coverageByStatus: {
          draft: [],
          pending_review: [],
          approved: [],
          conflicted: []
        }
      } satisfies VariableCoverageOverview
    });

    statisticsFacade().restorePlanningSnapshot({
      caseCoverageOverview: {
        totalCasesToCode: 0,
        effectiveTotalCasesToCode: 0,
        casesInJobs: 0,
        effectiveCasesInJobs: 0,
        doubleCodedCases: 0,
        singleCodedCases: 0,
        unassignedCases: 0,
        effectiveUnassignedCases: 0,
        coveragePercentage: 0,
        rawCoveragePercentage: 0,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      } satisfies CaseCoverageOverview
    });

    statisticsFacade().restorePlanningSnapshot({
      codingProgressOverview: {
        totalCasesToCode: 0,
        completedCases: 0,
        completionPercentage: 0,
        rawTotalCasesToCode: 0,
        rawCompletedCases: 0,
        rawCompletionPercentage: 0,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      } satisfies CodingProgressOverview
    });

    statisticsFacade().restorePlanningSnapshot({
      appliedResultsOverview: {
        totalIncompleteResponses: 0,
        appliedResponses: 0,
        remainingResponses: 0,
        completionPercentage: 0,
        rawTotalIncompleteResponses: 0,
        rawAppliedResponses: 0,
        rawCompletionPercentage: 0,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0,
        totalIncompleteVariables: 0,
        finalStatusBreakdown: {
          codingComplete: 0,
          invalid: 0,
          codingError: 0,
          other: 0
        }
      } satisfies ManualAppliedResultsOverview
    });
  }

  function setCodingProgress(totalCases: number, completedCases: number): void {
    const completionPercentage =
      totalCases > 0 ? (completedCases / totalCases) * 100 : 100;

    statisticsFacade().restorePlanningSnapshot({
      codingProgressOverview: {
        totalCasesToCode: totalCases,
        completedCases,
        completionPercentage,
        rawTotalCasesToCode: totalCases,
        rawCompletedCases: completedCases,
        rawCompletionPercentage: completionPercentage,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      } satisfies CodingProgressOverview
    });
  }

  function setAppliedResults(
    totalResponses: number,
    appliedResponses: number,
    remainingResponses: number,
    deriveErrorResponses: {
      total: number;
      applied: number;
      remaining: number;
    } = { total: 0, applied: 0, remaining: 0 }
  ): void {
    const completionPercentage =
      totalResponses > 0 ? (appliedResponses / totalResponses) * 100 : 100;

    statisticsFacade().restorePlanningSnapshot({
      appliedResultsOverview: {
        totalIncompleteResponses: totalResponses,
        appliedResponses,
        remainingResponses,
        completionPercentage,
        rawTotalIncompleteResponses: totalResponses,
        rawAppliedResponses: appliedResponses,
        rawCompletionPercentage: completionPercentage,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0,
        deriveErrorTotalResponses: deriveErrorResponses.total,
        deriveErrorAppliedResponses: deriveErrorResponses.applied,
        deriveErrorRemainingResponses: deriveErrorResponses.remaining,
        deriveErrorRawTotalResponses: deriveErrorResponses.total,
        deriveErrorRawAppliedResponses: deriveErrorResponses.applied,
        totalIncompleteVariables: 1,
        finalStatusBreakdown: {
          codingComplete: appliedResponses,
          invalid: 0,
          codingError: 0,
          other: 0
        }
      } satisfies ManualAppliedResultsOverview
    });
  }

  it('should expose DERIVE_ERROR additional manual progress separately', () => {
    setAppliedResults(5, 3, 2, { total: 2, applied: 1, remaining: 1 });

    expect(component.hasDeriveErrorManualCases()).toBe(true);
    expect(component.deriveErrorManualCases()).toBe(2);
    expect(component.deriveErrorAppliedCases()).toBe(1);
    expect(component.deriveErrorRemainingCases()).toBe(1);
    expect(component.isCompletionComplete()).toBe(false);
  });

  it('renders a delayed coding-progress response in the execution tab', async () => {
    const internals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: { getCodingProgressOverview: (id: number) => Observable<CodingProgressOverview | null> };
      loadCodingProgressOverview: () => void;
    };
    const response = new Subject<CodingProgressOverview | null>();
    jest.spyOn(internals.testPersonCodingService, 'getCodingProgressOverview').mockReturnValue(response);
    setCompletePlanningState();
    setCodingProgress(10, 1);
    component.selectedManualTabIndex.set(component.manualCodingTabs.indexOf('execution'));
    internals.appService.selectedWorkspaceId = 5;
    internals.loadCodingProgressOverview();
    fixture.changeDetectorRef.markForCheck();
    fixture.autoDetectChanges();
    await fixture.whenStable();
    await new Promise<void>(resolve => { setTimeout(resolve, 30); });
    const overview = { ...component.codingProgressOverview()!, completedCases: 7, completionPercentage: 70 };
    response.next(overview);
    response.complete();
    await fixture.whenStable();
    const section: HTMLElement = fixture.nativeElement.querySelector('.coding-progress-section');
    expect(section).not.toBeNull();
    expect(section.classList.contains('blurred-content')).toBe(false);
    expect(section.textContent).toContain('70');
  });
  it.each(['older-first', 'newer-first', 'old-error-last'] as const)(
    'keeps the latest coding progress with response order %s', async order => {
      const internals = component as unknown as {
        appService: { selectedWorkspaceId: number };
        testPersonCodingService: { getCodingProgressOverview: (id: number) => Observable<CodingProgressOverview | null> };
        loadCodingProgressOverview: () => void;
      };
      const older = new Subject<CodingProgressOverview | null>();
      const newer = new Subject<CodingProgressOverview | null>();
      jest.spyOn(internals.testPersonCodingService, 'getCodingProgressOverview')
        .mockReturnValueOnce(older).mockReturnValueOnce(newer);
      setCompletePlanningState();
      setCodingProgress(10, 1);
      const initial = component.codingProgressOverview()!;
      component.selectedManualTabIndex.set(component.manualCodingTabs.indexOf('execution'));
      internals.appService.selectedWorkspaceId = 5;
      internals.loadCodingProgressOverview();
      internals.loadCodingProgressOverview();
      fixture.changeDetectorRef.markForCheck();
      fixture.autoDetectChanges();
      await fixture.whenStable();
      if (order === 'older-first') {
        older.next({ ...initial, completedCases: 2, completionPercentage: 20 });
        older.complete();
        await fixture.whenStable();
      }
      newer.next({ ...initial, completedCases: 7, completionPercentage: 70 });
      newer.complete();
      await fixture.whenStable();
      if (order === 'newer-first') {
        older.next({ ...initial, completedCases: 2, completionPercentage: 20 });
        older.complete();
      } else if (order === 'old-error-last') {
        older.error(new Error('stale failure'));
      }
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.coding-progress-section').textContent).toContain('70');
      expect(component.codingProgressOverview()?.completionPercentage).toBe(70);
    });

  it.each(['empty', 'error'] as const)('clears delayed %s progress and renders a retry', async outcome => {
    const internals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: { getCodingProgressOverview: (id: number) => Observable<CodingProgressOverview | null> };
      loadCodingProgressOverview: () => void;
    };
    const first = new Subject<CodingProgressOverview | null>();
    const retry = new Subject<CodingProgressOverview | null>();
    jest.spyOn(internals.testPersonCodingService, 'getCodingProgressOverview')
      .mockReturnValueOnce(first).mockReturnValueOnce(retry);
    setCompletePlanningState();
    setCodingProgress(10, 1);
    const initial = component.codingProgressOverview()!;
    component.selectedManualTabIndex.set(component.manualCodingTabs.indexOf('execution'));
    internals.appService.selectedWorkspaceId = 5;
    internals.loadCodingProgressOverview();
    fixture.changeDetectorRef.markForCheck();
    fixture.autoDetectChanges();
    await fixture.whenStable();
    if (outcome === 'error') first.error(new Error('failed'));
    else { first.next(null); first.complete(); }
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.coding-progress-section')).toBeNull();
    expect(component.isLoadingCodingProgress()).toBe(false);
    internals.loadCodingProgressOverview();
    retry.next({ ...initial, completedCases: 7, completionPercentage: 70 });
    retry.complete();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.coding-progress-section').textContent).toContain('70');
  });

  it.each(['workspace', 'destroy'] as const)('ignores progress after %s changes', async change => {
    const internals = component as unknown as {
      appService: { selectedWorkspaceId: number };
      testPersonCodingService: { getCodingProgressOverview: (id: number) => Observable<CodingProgressOverview | null> };
      loadCodingProgressOverview: () => void;
      focusManualFreshnessTargetIfReady: () => void;
    };
    const response = new Subject<CodingProgressOverview | null>();
    jest.spyOn(internals.testPersonCodingService, 'getCodingProgressOverview').mockReturnValue(response);
    const focus = jest.spyOn(internals, 'focusManualFreshnessTargetIfReady');
    setCompletePlanningState();
    setCodingProgress(10, 1);
    const initial = component.codingProgressOverview()!;
    internals.appService.selectedWorkspaceId = 5;
    internals.loadCodingProgressOverview();
    if (change === 'workspace') internals.appService.selectedWorkspaceId = 6;
    else fixture.destroy();
    focus.mockClear();
    response.next({ ...initial, completedCases: 7, completionPercentage: 70 });
    response.complete();
    expect(component.codingProgressOverview()).toBe(initial);
    expect(focus).not.toHaveBeenCalled();
  });
});
