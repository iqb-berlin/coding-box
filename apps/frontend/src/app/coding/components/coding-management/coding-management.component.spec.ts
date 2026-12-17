import { By } from '@angular/platform-browser';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  ActivatedRoute, convertToParamMap, ParamMap, Router
} from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog } from '@angular/material/dialog';
import {
  BehaviorSubject,
  of,
  Subject,
  throwError
} from 'rxjs';
import { PageEvent } from '@angular/material/paginator';
import { CodingStatusDataFacade } from './services/coding-status-data.facade';
import { CodingStatusPanelComponent } from './coding-status-panel.component';
import { GermanTranslationsTestingModule, translateGerman } from '../../../../testing/german-translations';
import { CodingPermissionsService } from '../../services/coding-permissions.service';
import { CodingManagementComponent } from './coding-management.component';
import { CodingFreshnessPollingFacade } from './services/coding-freshness-polling.facade';
import { CodingManagementService } from '../../services/coding-management.service';
import { CodingManagementUiService } from './services/coding-management-ui.service';
import { AppService } from '../../../core/services/app.service';
import { WorkspaceSettingsService } from '../../../shared/services/workspace/workspace-settings.service';
import {
  TestPersonCodingService,
  TestResultsChangedEvent
} from '../../services/test-person-coding.service';
import {
  CodingBackgroundJobsService,
  CodingStatusGuardClearedEvent
} from '../../services/coding-background-jobs.service';
import { SERVER_URL } from '../../../injection-tokens';
import { environment } from '../../../../environments/environment';
import { Success } from '../../models/success.model';
import { TestPersonCodingDialogComponent } from '../test-person-coding-dialog/test-person-coding-dialog.component';
import { CodingFreshnessJobResultDto } from '../../../../../../../api-dto/coding/coding-freshness.dto';
import {
  ResetVersionDialogComponent,
  ResetVersionDialogResult
} from './reset-version-dialog/reset-version-dialog.component';

describe('CodingManagementComponent', () => {
  let component: CodingManagementComponent;
  let fixture: ComponentFixture<CodingManagementComponent>;

  const statusData = (view = fixture) => view.debugElement.injector.get(CodingStatusDataFacade);

  function statusPanel(view = fixture): CodingStatusPanelComponent {
    view.detectChanges();
    return view.debugElement.query(By.directive(CodingStatusPanelComponent)).componentInstance;
  }

  let mockCodingManagementService: jest.Mocked<Partial<CodingManagementService>>;
  let mockUiService: jest.Mocked<Partial<CodingManagementUiService>>;
  let mockDialog: jest.Mocked<Partial<MatDialog>>;
  let mockAppService: jest.Mocked<Partial<AppService>>;
  let mockWorkspaceSettingsService: jest.Mocked<Partial<WorkspaceSettingsService>>;
  let mockTestPersonCodingService: jest.Mocked<Partial<TestPersonCodingService>>;
  let mockCodingBackgroundJobsService: jest.Mocked<Partial<CodingBackgroundJobsService>>;
  let mockRouter: jest.Mocked<Partial<Router>>;
  let mockSnackBar: jest.Mocked<Partial<MatSnackBar>>;
  let autoCodingCompletedSubject: Subject<{ jobId?: string }>;
  let testResultsChangedSubject: Subject<TestResultsChangedEvent>;
  let statusGuardClearedSubject: Subject<CodingStatusGuardClearedEvent>;
  let resetProgressSubject: Subject<number | null>;
  let queryParamMapSubject: BehaviorSubject<ParamMap>;
  let fakeActivatedRoute: ActivatedRoute;

  beforeEach(async () => {
    // Mock window.open
    window.open = jest.fn();

    // Create mocks
    mockCodingManagementService = {
      codingStatistics$: of({ totalResponses: 100, statusCounts: { 200: 50, 300: 50 } }),
      referenceStatistics$: of(null),
      referenceVersion$: of(null),
      isLoadingStatistics$: of(false),
      resetProgress$: (resetProgressSubject = new Subject<number | null>()).asObservable() as never,
      downloadProgress$: new BehaviorSubject<number | null>(null),
      codingListDownloadProgress$: new BehaviorSubject<number | null>(null),
      fetchCodingStatistics: jest.fn(),
      searchResponses: jest.fn().mockReturnValue(of({ data: [], total: 0 })),
      resetCodingVersion: jest.fn().mockReturnValue(of({ message: 'Success' })),
      downloadCodingResults: jest.fn().mockReturnValue(Promise.resolve()),
      hasGeogebraResponses: jest.fn().mockReturnValue(of(false)),
      downloadCodingList: jest.fn(),
      cancelCodingListDownload: jest.fn(),
      checkActiveResetJob: jest.fn(),
      cancelViewBoundStatisticsFetches: jest.fn()
    };

    mockUiService = {
      openReplayForResponse: jest.fn().mockReturnValue(of('http://replay.url')),
      getCodingSchemeFromUnit: jest.fn().mockReturnValue(of('test-scheme')),
      showCodingSchemeDialog: jest.fn(),
      showUnitXmlDialog: jest.fn()
    };

    const mockDialogRef = {
      afterClosed: jest.fn().mockReturnValue(of(null)),
      close: jest.fn()
    };

    mockDialog = {
      open: jest.fn().mockReturnValue(mockDialogRef),
      openDialogs: [],
      afterOpened: new Subject(),
      afterAllClosed: new Subject()
    } as unknown as MatDialog;

    mockAppService = {
      selectedWorkspaceId: 1,
      selectedWorkspaceId$: new Subject<number>(),
      loggedUser: { sub: 'test-user' }
    };

    mockWorkspaceSettingsService = {
      getAutoFetchCodingStatistics: jest.fn().mockReturnValue(of(false)),
      getEnableRegexSearch: jest.fn().mockReturnValue(of(false)),
      getAutoRefreshManualCodingJobs: jest.fn().mockReturnValue(of(true)),
      getEvaluationMode: jest.fn().mockReturnValue(of(false))
    };
    autoCodingCompletedSubject = new Subject<{ jobId?: string }>();
    testResultsChangedSubject = new Subject<TestResultsChangedEvent>();
    queryParamMapSubject = new BehaviorSubject<ParamMap>(convertToParamMap({}));
    fakeActivatedRoute = {
      snapshot: {
        data: {},
        queryParamMap: queryParamMapSubject.value
      },
      queryParamMap: queryParamMapSubject.asObservable()
    } as unknown as ActivatedRoute;

    mockTestPersonCodingService = {
      autoCodingCompleted$: autoCodingCompletedSubject.asObservable(),
      testResultsChanged$: testResultsChangedSubject.asObservable(),
      consumePendingStatisticsVersion: jest.fn().mockReturnValue(null),
      getCodingFreshness: jest.fn().mockReturnValue(of({
        workspaceId: 1,
        currentRevision: 0,
        items: []
      })),
      getCachedCodingStatusOverview: jest.fn().mockReturnValue(null),
      getCachedAutocodingReadiness: jest.fn().mockReturnValue(of(null)),
      getAutocodingReadiness: jest.fn().mockReturnValue(of({
        workspaceId: 1,
        autoCoderRun: 1,
        readiness: 'READY',
        blockers: [],
        rawResponsesTotal: 0,
        rawResponsesWithRelevantStatus: 0,
        resultUnitsTotal: 0,
        resultUnitKeysTotal: 0,
        matchedUnitFiles: 0,
        missingUnitFiles: [],
        matchedCodingSchemes: 0,
        missingCodingSchemes: [],
        invalidCodingSchemes: [],
        validVariablePairs: 0,
        validResponses: 0,
        codeableResponses: 0,
        invalidVariableSamples: []
      })),
      getCodingFreshnessScope: jest.fn().mockReturnValue(of({
        workspaceId: 1,
        currentRevision: 0,
        versions: ['v1', 'v2', 'v3'],
        states: ['PENDING', 'STALE', 'MANUAL_REVIEW_REQUIRED'],
        unitCount: 0,
        personCount: 0,
        groupCount: 0,
        affectedResponseCount: 0,
        unitIds: [],
        personIds: [],
        groupNames: [],
        groups: []
      })),
      getAppliedResultsOverview: jest.fn().mockReturnValue(of({
        totalIncompleteResponses: 0,
        appliedResponses: 0,
        remainingResponses: 0,
        completionPercentage: 0,
        rawTotalIncompleteResponses: 0,
        rawAppliedResponses: 0,
        rawCompletionPercentage: 0,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      })),
      invalidateCodingStatusCache: jest.fn(),
      startFreshnessCoding: jest.fn().mockReturnValue(of({
        totalResponses: 0,
        statusCounts: {},
        unitCount: 0,
        personCount: 0,
        groupNames: []
      })),
      getJobStatus: jest.fn(),
      trackFreshnessCodingGuardUntilComplete: jest.fn(),
      notifyAutoCodingCompleted: jest.fn()
    };

    statusGuardClearedSubject = new Subject<CodingStatusGuardClearedEvent>();
    mockCodingBackgroundJobsService = {
      isStatusCheckGuardActive: jest.fn().mockReturnValue(false),
      setJobRunning: jest.fn(),
      statusGuardCleared$: statusGuardClearedSubject.asObservable()
    };

    mockRouter = {
      navigate: jest.fn()
    };

    mockSnackBar = {
      open: jest.fn()
    };

    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, TranslateModule.forRoot(), CodingManagementComponent],
      providers: [
        {
          provide: CodingPermissionsService,
          useValue: {
            load: jest.fn(), canCreate: true, canApply: true, canEdit: jest.fn(() => true)
          }
        },
        provideHttpClient(),
        {
          provide: SERVER_URL,
          useValue: environment.backendUrl
        },
        {
          provide: ActivatedRoute,
          useValue: fakeActivatedRoute
        },
        {
          provide: MatSnackBar,
          useValue: mockSnackBar
        },
        {
          provide: CodingManagementService,
          useValue: mockCodingManagementService
        },
        {
          provide: CodingManagementUiService,
          useValue: mockUiService
        },
        {
          provide: MatDialog,
          useValue: mockDialog
        },
        {
          provide: AppService,
          useValue: mockAppService
        },
        {
          provide: WorkspaceSettingsService,
          useValue: mockWorkspaceSettingsService
        },
        {
          provide: TestPersonCodingService,
          useValue: mockTestPersonCodingService
        },
        {
          provide: CodingBackgroundJobsService,
          useValue: mockCodingBackgroundJobsService
        },
        {
          provide: Router,
          useValue: mockRouter
        }
      ]

    }).compileComponents();

    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('de', {
      close: 'Schließen',
      'coding-management': {
        actions: {
          close: 'Schließen'
        },
        descriptions: {
          'no-results': 'Keine Ergebnisse für {{status}}',
          'coding-list-progress': 'Kodierliste wird erstellt... {{progress}}%'
        },
        statistics: {
          'uncoded-responses-title': 'Unkodierte Antworten'
        },
        readiness: {
          'title-load-failed': 'Auto-Coding-Prüfung nicht verfügbar',
          'title-blocked': 'Auto-Coding 1 nicht möglich',
          'title-not-started': 'Kodierung noch nicht gestartet',
          'title-manual-coding-open': 'Manuelle Kodierung abschließen',
          'title-not-checked': 'Kodierstand nicht automatisch geprüft',
          checking: 'Zustand wird geprüft...',
          'manual-refresh-required': 'Der vollständige Kodierstand wurde noch nicht geprüft. Aktualisieren Sie den Status bei Bedarf manuell.',
          summary: '{{rawResponsesTotal}} Rohantworten vorhanden, {{rawResponsesWithRelevantStatus}} mit relevantem Antwortstatus, aber {{codeableResponses}} kodierbare Antworten.',
          'details-result-units': '{{count}} Ergebnis-Units',
          'details-unit-files': '{{count}} passende Unit-Dateien',
          'details-coding-schemes': '{{count}} passende Kodierschemata',
          'details-valid-responses': '{{count}} Antworten mit passender Kodier-Variable',
          'additional-items': '+{{count}} weitere',
          'second-autocoding-waits-summary': 'Auto-Coding 2 ist der nächste Schritt, sobald die manuelle Kodierung abgeschlossen ist. Schließen Sie zuerst die offenen manuellen Kodierfälle ab und übernehmen Sie die Ergebnisse.{{remaining}}',
          'second-autocoding-waits-remaining': ' Es sind noch {{count}} manuelle Kodierergebnisse offen.',
          'manual-results-overview-load-failed': 'Der Stand der manuellen Kodierung konnte nicht geprüft werden. Auto-Coding 2 bleibt gesperrt, bis die Prüfung erfolgreich aktualisiert wurde.',
          'second-autocoding-waits-help': 'Der Start von Auto-Coding 2 bleibt bis dahin gesperrt. {{taskResultHelp}}',
          'second-autocoding-waits-chip': '{{version}}: {{count}} wartet',
          'second-autocoding-waits-snackbar': 'Schließen Sie zuerst die manuelle Kodierung ab und übernehmen Sie die Ergebnisse.',
          'starting-freshness-coding': 'Auto-Coding wird gestartet...',
          'refresh-status': 'Status aktualisieren',
          'open-manual-review': 'Manuelle Kodierung öffnen'
        }
      }
    }, true);
    translateService.use('de');

    fixture = TestBed.createComponent(CodingManagementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('keeps all five read-only overview actions visible for level 2', () => {
    Object.assign(component.permissions, { canApply: false });
    fixture.componentRef.setInput('hideActionButtons', true);
    fixture.detectChanges();
    const icons = Array.from(fixture.nativeElement.querySelectorAll('.action-buttons-toolbar button mat-icon'))
      .map(icon => (icon as HTMLElement).textContent?.trim());
    expect(icons).toEqual(['list', 'book', 'list_alt', 'analytics', 'list_alt']);
    expect(icons).not.toContain('auto_fix_high');
    expect(icons).not.toContain('keyboard');
  });

  it('keeps the coding list cancellable while reporting progress in the toolbar', () => {
    const toolbar = fixture.nativeElement.querySelector('.action-buttons-toolbar') as HTMLElement;
    mockCodingManagementService.codingListDownloadProgress$?.next(35);
    fixture.detectChanges();

    expect(toolbar.querySelector('[role="status"]')?.textContent).toContain('35%');
    toolbar.querySelector<HTMLButtonElement>('.coding-list-progress button')?.click();
    expect(mockCodingManagementService.cancelCodingListDownload).toHaveBeenCalledTimes(1);

    mockCodingManagementService.codingListDownloadProgress$?.next(null);
    fixture.detectChanges();
    expect(toolbar.querySelector('[role="status"]')).toBeNull();
    expect(toolbar.querySelector('.tool-group button mat-icon')?.textContent).toBe('list');
  });

  describe('Component Initialization', () => {
    it('should subscribe to coding statistics on init', () => {
      expect(component.codingStatistics()).toEqual({
        totalResponses: 100,
        statusCounts: { 200: 50, 300: 50 }
      });
      expect(component.statisticsLoaded()).toBe(true);
    });

    it('should check auto-fetch setting on init', () => {
      expect(mockWorkspaceSettingsService.getAutoFetchCodingStatistics).toHaveBeenCalledWith(1);
    });

    it('should check evaluation mode setting on init', () => {
      expect(mockWorkspaceSettingsService.getEvaluationMode).toHaveBeenCalledWith(1);
    });

    it('should check regex search setting on init', () => {
      expect(mockWorkspaceSettingsService.getEnableRegexSearch).toHaveBeenCalledWith(1);
    });

    it('should check manual coding auto-refresh setting on init', () => {
      expect(mockWorkspaceSettingsService.getAutoRefreshManualCodingJobs).toHaveBeenCalledWith(1);
    });

    it('should cancel view-bound statistics fetches on destroy', () => {
      component.ngOnDestroy();

      expect(mockCodingManagementService.cancelViewBoundStatisticsFetches).toHaveBeenCalledWith(1);
    });

    it('should only load lightweight coding freshness on init when auto-refresh is enabled', () => {
      expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledWith(1);
      expect(mockTestPersonCodingService.getCachedAutocodingReadiness).toHaveBeenCalledWith(1, 1);
      expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();
    });

    it('should not show full-check loading copy during the lightweight initial refresh', () => {
      fixture.destroy();
      const codingFreshnessSubject = new Subject<{
        workspaceId: number;
        currentRevision: number;
        items: never[];
      }>();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock)
        .mockReturnValueOnce(codingFreshnessSubject.asObservable());

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      isolatedFixture.detectChanges();

      const text = isolatedFixture.nativeElement.textContent;
      expect(statusData(isolatedFixture).isLoadingCodingFreshness()).toBe(true);
      expect(statusData(isolatedFixture).isLoadingAutocodingReadiness()).toBe(false);
      expect(text).toContain('Der vollständige Kodierstand wurde noch nicht geprüft');
      expect(text).not.toContain('Zustand wird geprüft');
      expect(isolatedFixture.nativeElement.querySelector('.coding-freshness-state-spinner')).toBeNull();

      codingFreshnessSubject.next({
        workspaceId: 1,
        currentRevision: 0,
        items: []
      });
      codingFreshnessSubject.complete();
      isolatedFixture.destroy();
    });

    it('should restore a complete cached coding status overview on init', () => {
      fixture.destroy();
      (mockTestPersonCodingService.getCachedCodingStatusOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCachedAutocodingReadiness as jest.Mock).mockClear();
      (mockWorkspaceSettingsService.getAutoRefreshManualCodingJobs as jest.Mock)
        .mockReturnValueOnce(of(false));
      (mockTestPersonCodingService.getCachedCodingStatusOverview as jest.Mock)
        .mockReturnValueOnce({
          codingFreshness: {
            workspaceId: 1,
            currentRevision: 0,
            items: []
          },
          autocodingReadiness: {
            workspaceId: 1,
            autoCoderRun: 1,
            readiness: 'READY',
            blockers: [],
            rawResponsesTotal: 10,
            rawResponsesWithRelevantStatus: 10,
            resultUnitsTotal: 2,
            resultUnitKeysTotal: 2,
            matchedUnitFiles: 2,
            missingUnitFiles: [],
            matchedCodingSchemes: 1,
            missingCodingSchemes: [],
            invalidCodingSchemes: [],
            validVariablePairs: 1,
            validResponses: 10,
            codeableResponses: 10,
            invalidVariableSamples: [],
            fromCache: true
          },
          appliedResultsOverview: {
            totalIncompleteResponses: 0,
            appliedResponses: 0,
            remainingResponses: 0,
            completionPercentage: 100,
            rawTotalIncompleteResponses: 0,
            rawAppliedResponses: 0,
            rawCompletionPercentage: 100,
            aggregationActive: false,
            aggregationThreshold: null,
            aggregatedDuplicateCases: 0
          }
        });

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      const isolatedComponent = isolatedFixture.componentInstance;
      isolatedFixture.detectChanges();

      expect(isolatedComponent.autoRefreshManualCodingJobs()).toBe(false);
      expect(mockTestPersonCodingService.getCachedCodingStatusOverview).toHaveBeenCalledWith(1, 1);
      expect(mockTestPersonCodingService.getCachedAutocodingReadiness).not.toHaveBeenCalled();
      expect(statusData(isolatedFixture).autocodingReadiness()?.readiness).toBe('READY');
      expect(isolatedComponent.hasLoadedFullCodingStatusOverview()).toBe(true);
      expect(statusPanel(isolatedFixture).isCodingStatusOverviewPendingManualRefresh).toBe(false);

      isolatedFixture.destroy();
    });

    it('should keep the full status pending when only cached readiness is available', () => {
      fixture.destroy();
      (mockTestPersonCodingService.getCachedAutocodingReadiness as jest.Mock)
        .mockReturnValueOnce(of({
          workspaceId: 1,
          autoCoderRun: 1,
          readiness: 'READY',
          blockers: [],
          rawResponsesTotal: 10,
          rawResponsesWithRelevantStatus: 10,
          resultUnitsTotal: 2,
          resultUnitKeysTotal: 2,
          matchedUnitFiles: 2,
          missingUnitFiles: [],
          matchedCodingSchemes: 1,
          missingCodingSchemes: [],
          invalidCodingSchemes: [],
          validVariablePairs: 1,
          validResponses: 10,
          codeableResponses: 10,
          invalidVariableSamples: [],
          fromCache: true
        }));

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      const isolatedComponent = isolatedFixture.componentInstance;
      isolatedFixture.detectChanges();

      expect(mockTestPersonCodingService.getCachedCodingStatusOverview).toHaveBeenCalledWith(1, 1);
      expect(mockTestPersonCodingService.getCachedAutocodingReadiness).toHaveBeenCalledWith(1, 1);
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();
      expect(statusData(isolatedFixture).autocodingReadiness()?.readiness).toBe('READY');
      expect(isolatedComponent.shouldShowManualCodingStatusRefresh()).toBe(true);
      expect(statusPanel(isolatedFixture).isCodingStatusOverviewPendingManualRefresh).toBe(true);

      isolatedFixture.destroy();
    });

    it('should keep the manual full status refresh available after the initial light load', () => {
      expect(component.shouldShowManualCodingStatusRefresh()).toBe(true);
      expect(statusPanel().isCodingStatusOverviewPendingManualRefresh).toBe(true);

      component.refreshCodingStatusOverview();

      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledWith(1, 1, true);
      expect(component.shouldShowManualCodingStatusRefresh()).toBe(false);
      expect(statusPanel().isCodingStatusOverviewPendingManualRefresh).toBe(false);
    });

    it('should load manual applied results on init when second auto-coding freshness is open', () => {
      fixture.destroy();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock)
        .mockReturnValueOnce(of({
          workspaceId: 1,
          currentRevision: 2,
          items: [{
            version: 'v3',
            state: 'PENDING',
            unitCount: 12,
            affectedResponseCount: 34
          }]
        }));
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshnessScope as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      isolatedFixture.detectChanges();

      expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledWith(1);
      expect(mockTestPersonCodingService.getCodingFreshnessScope).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

      isolatedFixture.destroy();
    });

    it('should defer autocoding readiness until a forced coding status refresh', () => {
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

      component.refreshCodingStatusOverview();

      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledWith(1, 1, true);
    });

    it('should show full-check loading copy during a manual status refresh', () => {
      const autocodingReadinessSubject = new Subject<never>();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock)
        .mockReturnValueOnce(autocodingReadinessSubject.asObservable());

      component.refreshCodingStatusOverview();
      fixture.detectChanges();

      expect(statusData().isLoadingAutocodingReadiness()).toBe(true);
      expect(fixture.nativeElement.textContent).toContain('Zustand wird geprüft');
      expect(fixture.nativeElement.querySelector('.coding-freshness-state-spinner')).not.toBeNull();

      autocodingReadinessSubject.complete();
    });

    it('should refresh coding status overview when requested by query param', () => {
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      queryParamMapSubject.next(convertToParamMap({
        refreshCodingFreshness: '1'
      }));

      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalled();
      expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledWith(1);
      expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledWith(1);
      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledWith(1, 1, true);
    });

    it('should defer manual coding status refresh while a guarded background job is running', () => {
      (mockCodingBackgroundJobsService.isStatusCheckGuardActive as jest.Mock)
        .mockReturnValue(true);
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      component.refreshCodingStatusOverview();

      expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getCodingFreshness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

      (mockCodingBackgroundJobsService.isStatusCheckGuardActive as jest.Mock)
        .mockReturnValue(false);
      statusGuardClearedSubject.next({ workspaceId: 1 });

      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledWith(1);
      expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledWith(1);
      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledWith(1, 1, true);
    });

    it('replaces a scheduled automatic update with a manual refresh and still handles later changes', () => {
      jest.useFakeTimers();
      try {
        const fetch = mockCodingManagementService.fetchCodingStatistics as jest.Mock;
        fetch.mockClear();
        autoCodingCompletedSubject.next({});
        component.refreshCodingStatusOverview();
        expect(fetch).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(250);
        expect(fetch).toHaveBeenCalledTimes(1);

        autoCodingCompletedSubject.next({});
        jest.advanceTimersByTime(250);
        expect(fetch).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should defer automatic coding status refresh while a guarded background job is running', () => {
      jest.useFakeTimers();
      try {
        (mockCodingBackgroundJobsService.isStatusCheckGuardActive as jest.Mock)
          .mockReturnValue(true);
        (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
        (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

        autoCodingCompletedSubject.next({});

        expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();
        expect(mockTestPersonCodingService.getCodingFreshness).not.toHaveBeenCalled();
        expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
        expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

        (mockCodingBackgroundJobsService.isStatusCheckGuardActive as jest.Mock)
          .mockReturnValue(false);
        statusGuardClearedSubject.next({ workspaceId: 1 });
        jest.advanceTimersByTime(250);

        expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
        expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledWith(1);
        expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledWith(1);
        expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('should not refresh twice when freshness completion clears a pending guarded refresh', () => {
      let guardActive = true;
      (mockCodingBackgroundJobsService.isStatusCheckGuardActive as jest.Mock)
        .mockImplementation(() => guardActive);
      (mockCodingBackgroundJobsService.setJobRunning as jest.Mock)
        .mockImplementation(() => {
          guardActive = false;
          statusGuardClearedSubject.next({ workspaceId: 1 });
        });
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      component.refreshCodingStatusOverview();
      fixture.debugElement.injector.get(CodingFreshnessPollingFacade).track('freshness-job-1', 1, null);
      autoCodingCompletedSubject.next({ jobId: 'freshness-job-1' });

      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledTimes(1);
    });

    it('should not refresh twice when a child freshness dialog clears the guard before completion is emitted', () => {
      let guardActive = true;
      (mockCodingBackgroundJobsService.isStatusCheckGuardActive as jest.Mock)
        .mockImplementation(() => guardActive);
      (mockCodingBackgroundJobsService.setJobRunning as jest.Mock)
        .mockImplementation((_workspaceId, _kind, isRunning, jobId) => {
          if (!isRunning && guardActive) {
            guardActive = false;
            statusGuardClearedSubject.next({
              workspaceId: 1,
              kind: 'freshness-coding',
              jobId
            });
          }
        });
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      component.refreshCodingStatusOverview();
      fixture.debugElement.injector.get(CodingFreshnessPollingFacade).track('freshness-job-1', 1, null);
      mockCodingBackgroundJobsService.setJobRunning?.(
        1,
        'freshness-coding',
        false,
        'freshness-job-1'
      );
      autoCodingCompletedSubject.next({ jobId: 'freshness-job-1' });

      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledTimes(1);
      expect(component.activeFreshnessJobId()).toBeNull();
    });

    it('should not refresh twice when reset progress clears after a guarded pending refresh was handled', () => {
      let guardActive = true;
      (mockCodingBackgroundJobsService.isStatusCheckGuardActive as jest.Mock)
        .mockImplementation(() => guardActive);
      resetProgressSubject.next(50);
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      component.refreshCodingStatusOverview();

      expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();

      guardActive = false;
      statusGuardClearedSubject.next({
        workspaceId: 1,
        kind: 'autocoder-reset',
        jobId: 'reset-job-1'
      });
      resetProgressSubject.next(null);

      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledTimes(1);
      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledTimes(1);
    });

    it('should still auto-fetch coding statistics when status auto-refresh is disabled', () => {
      fixture.destroy();
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();
      (mockWorkspaceSettingsService.getAutoFetchCodingStatistics as jest.Mock)
        .mockReturnValueOnce(of(true));
      (mockWorkspaceSettingsService.getAutoRefreshManualCodingJobs as jest.Mock)
        .mockReturnValueOnce(of(false));

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      const isolatedComponent = isolatedFixture.componentInstance;
      isolatedFixture.detectChanges();

      expect(isolatedComponent.autoRefreshManualCodingJobs()).toBe(false);
      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledWith('v1');
      expect(mockTestPersonCodingService.getCodingFreshness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

      isolatedFixture.destroy();
    });

    it('should suppress automatic coding status loads when evaluation mode is active', () => {
      fixture.destroy();
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCachedAutocodingReadiness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();
      (mockWorkspaceSettingsService.getEvaluationMode as jest.Mock)
        .mockReturnValueOnce(of(true));
      (mockWorkspaceSettingsService.getAutoFetchCodingStatistics as jest.Mock)
        .mockReturnValueOnce(of(true));
      (mockWorkspaceSettingsService.getAutoRefreshManualCodingJobs as jest.Mock)
        .mockReturnValueOnce(of(true));

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      const isolatedComponent = isolatedFixture.componentInstance;
      isolatedFixture.detectChanges();

      expect(isolatedComponent.evaluationMode()).toBe(true);
      expect(isolatedComponent.autoRefreshManualCodingJobs()).toBe(false);
      expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getCodingFreshness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getCachedAutocodingReadiness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

      isolatedFixture.destroy();
    });

    it('should suppress pending statistics auto-fetch when evaluation mode is active', () => {
      fixture.destroy();
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.consumePendingStatisticsVersion as jest.Mock)
        .mockReturnValueOnce('v2');
      (mockWorkspaceSettingsService.getEvaluationMode as jest.Mock)
        .mockReturnValueOnce(of(true));
      (mockWorkspaceSettingsService.getAutoFetchCodingStatistics as jest.Mock)
        .mockReturnValueOnce(of(false));
      (mockWorkspaceSettingsService.getAutoRefreshManualCodingJobs as jest.Mock)
        .mockReturnValueOnce(of(false));

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      const isolatedComponent = isolatedFixture.componentInstance;
      isolatedFixture.detectChanges();

      expect(isolatedComponent.selectedStatisticsVersion()).toBe('v2');
      expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();

      isolatedFixture.destroy();
    });

    it('should not refresh coding status changes before auto-refresh setting is loaded', () => {
      fixture.destroy();
      const manualRefreshSetting$ = new Subject<boolean>();
      (mockWorkspaceSettingsService.getAutoFetchCodingStatistics as jest.Mock)
        .mockReturnValueOnce(of(true));
      (mockWorkspaceSettingsService.getAutoRefreshManualCodingJobs as jest.Mock)
        .mockReturnValueOnce(manualRefreshSetting$.asObservable());
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      const isolatedFixture = TestBed.createComponent(CodingManagementComponent);
      isolatedFixture.detectChanges();
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

      autoCodingCompletedSubject.next({});
      testResultsChangedSubject.next({ workspaceId: 1, statisticsVersion: 'v2' });
      resetProgressSubject.next(50);
      resetProgressSubject.next(null);

      expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getCodingFreshness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

      manualRefreshSetting$.next(false);

      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledWith('v2');
      expect(mockTestPersonCodingService.getCodingFreshness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();

      isolatedFixture.destroy();
    });
  });

  describe('Autocoding Readiness', () => {
    it('should treat blocked readiness as coding attention with diagnostic text', () => {
      statusData().autocodingReadiness.set({
        workspaceId: 1,
        autoCoderRun: 1,
        readiness: 'BLOCKED',
        blockers: ['NO_VALID_VARIABLE_MATCHES'],
        rawResponsesTotal: 18787,
        rawResponsesWithRelevantStatus: 18000,
        resultUnitsTotal: 33,
        resultUnitKeysTotal: 33,
        matchedUnitFiles: 6,
        missingUnitFiles: ['UNIT_A', 'UNIT_B', 'UNIT_C', 'UNIT_D', 'UNIT_E', 'UNIT_F'],
        matchedCodingSchemes: 2,
        missingCodingSchemes: ['SCHEME_A'],
        invalidCodingSchemes: ['SCHEME_B'],
        validVariablePairs: 0,
        validResponses: 0,
        codeableResponses: 0,
        invalidVariableSamples: [{
          unitName: 'UNIT_A',
          responseCount: 12,
          sampleVariableIds: ['VAR_A', 'VAR_B', 'VAR_C', 'VAR_D', 'VAR_E'],
          knownVariableIds: ['KNOWN_A']
        }]
      });

      expect(statusPanel().hasCodingFreshnessAttention).toBe(true);
      expect(statusPanel().codingFreshnessPanelTitle).toBe('Auto-Coding 1 nicht möglich');
      expect(statusPanel().autocodingReadinessSummaryText).toContain('18787 Rohantworten vorhanden');
      expect(statusPanel().autocodingReadinessDetailsText).toContain('0 Antworten mit passender Kodier-Variable');
      expect(statusPanel().autocodingReadinessMissingUnitPreview).toBe('UNIT_A, UNIT_B, UNIT_C, UNIT_D, UNIT_E +1');
      expect(statusPanel().autocodingReadinessInvalidCodingSchemePreview).toBe('SCHEME_B');
      expect(statusPanel().autocodingReadinessInvalidVariablePreview).toBe('UNIT_A: VAR_A, VAR_B, VAR_C, VAR_D +1');
    });

    it('should expose readiness load failures as attention', () => {
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock)
        .mockReturnValueOnce(throwError(() => new Error('readiness failed')));

      component.loadAutocodingReadiness();

      expect(statusData().autocodingReadinessLoadFailed()).toBe(true);
      expect(statusPanel().hasCodingFreshnessAttention).toBe(true);
      expect(statusPanel().codingFreshnessPanelTitle).toBe('Auto-Coding-Prüfung nicht verfügbar');
    });

    it('should force-refresh autocoding readiness when requested', () => {
      component.refreshAutocodingReadiness();

      expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenLastCalledWith(1, 1, true);
    });
  });

  describe('Coding Freshness', () => {
    it('should show pending manual status refresh as an attention state', () => {
      component.autoRefreshManualCodingJobs.set(false);
      component.hasLoadedFullCodingStatusOverview.set(false);

      expect(statusPanel().isCodingStatusOverviewPendingManualRefresh).toBe(true);
      expect(statusPanel().hasCodingFreshnessAttention).toBe(true);
      expect(statusPanel().codingFreshnessPanelTitle).toBe('Kodierstand nicht automatisch geprüft');

      fixture.detectChanges();
      const freshnessPanel = fixture.nativeElement.querySelector(
        '.coding-freshness-panel'
      ) as HTMLElement;
      const stateIcon = freshnessPanel.querySelector('mat-icon') as HTMLElement;
      expect(freshnessPanel.classList.contains('is-current')).toBe(false);
      expect(stateIcon.textContent?.trim()).toBe('warning');
    });

    it('should keep second auto-coding waiting while manual coding results are still open', () => {
      statusData().codingFreshnessSummary.set({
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
      });
      statusData().manualAppliedResultsOverview.set({
        totalIncompleteResponses: 671,
        appliedResponses: 210,
        remainingResponses: 461,
        completionPercentage: 31,
        rawTotalIncompleteResponses: 5098,
        rawAppliedResponses: 4637,
        rawCompletionPercentage: 91,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      });

      expect(statusPanel().hasCodingFreshnessWarnings()).toBe(true);
      expect(statusPanel().codingFreshnessPanelTitle).toBe('Manuelle Kodierung abschließen');
      expect(statusPanel().codingFreshnessSummaryText).toContain('Auto-Coding 2 ist der nächste Schritt');
      expect(statusPanel().codingFreshnessSummaryText).toContain('461 manuelle Kodierergebnisse offen');
      expect(statusPanel().hasFreshnessAutoCodingWork('v3')).toBe(false);
      expect(statusPanel().hasManualCodingFreshnessAction()).toBe(true);
      expect(statusPanel().codingFreshnessChipWarnings()).toHaveLength(1);
      expect(statusPanel().getFreshnessChipLabel(statusPanel().codingFreshnessChipWarnings()[0])).toBe(
        'Auto-Coding 2: 671 Aufgabenbearbeitungen wartet'
      );

      fixture.detectChanges();
      const manualActionButton = Array.from(
        fixture.nativeElement.querySelectorAll(
          '.coding-freshness-actions button'
        ) as NodeListOf<HTMLButtonElement>
      )
        .find(button => button.textContent?.includes('Manuelle Kodierung öffnen')) as HTMLButtonElement | undefined;
      expect(manualActionButton).toBeTruthy();

      manualActionButton?.click();

      expect(mockRouter.navigate).toHaveBeenCalledWith(
        ['/workspace-admin/1/coding/manual'],
        { queryParams: { focus: 'manual-freshness' } }
      );
    });

    it('should keep earlier coding freshness warnings visible while second auto-coding waits', () => {
      statusData().codingFreshnessSummary.set({
        workspaceId: 1,
        currentRevision: 2,
        items: [
          {
            version: 'v1',
            state: 'PENDING',
            unitCount: 10,
            affectedResponseCount: 50
          },
          {
            version: 'v3',
            state: 'PENDING',
            unitCount: 671,
            affectedResponseCount: 5098
          }
        ]
      });
      statusData().manualAppliedResultsOverview.set({
        totalIncompleteResponses: 671,
        appliedResponses: 210,
        remainingResponses: 461,
        completionPercentage: 31,
        rawTotalIncompleteResponses: 5098,
        rawAppliedResponses: 4637,
        rawCompletionPercentage: 91,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      });

      expect(statusPanel().codingFreshnessPanelTitle).toBe('Auto-Coding starten');
      expect(statusPanel().codingFreshnessSummaryText).toBe(
        '10 Aufgabenbearbeitungen benötigen Auto-Coding 1. ' +
        'Dabei werden 50 Antwortwerte berücksichtigt.'
      );
      expect(statusPanel().hasFreshnessAutoCodingWork('v1')).toBe(true);
      expect(statusPanel().hasFreshnessAutoCodingWork('v3')).toBe(false);
      expect(statusPanel().codingFreshnessChipWarnings()).toEqual([
        expect.objectContaining({ version: 'v1' })
      ]);
    });

    it('should expose second auto-coding work after manual coding results are complete', () => {
      statusData().codingFreshnessSummary.set({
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
      });
      statusData().manualAppliedResultsOverview.set({
        totalIncompleteResponses: 671,
        appliedResponses: 671,
        remainingResponses: 0,
        completionPercentage: 100,
        rawTotalIncompleteResponses: 5098,
        rawAppliedResponses: 5098,
        rawCompletionPercentage: 100,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      });

      expect(statusPanel().hasCodingFreshnessWarnings()).toBe(true);
      expect(statusPanel().hasFreshnessAutoCodingWork('v3')).toBe(true);
      expect(statusPanel().codingFreshnessSummaryText).toBe(
        '671 Aufgabenbearbeitungen benötigen Auto-Coding 2. ' +
        'Dabei werden 5098 Antwortwerte berücksichtigt.'
      );
    });

    it('should keep second auto-coding blocked when manual result overview cannot be loaded', () => {
      statusData().codingFreshnessSummary.set({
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
      });
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockReturnValueOnce(of(null));

      component.loadManualAppliedResultsOverview();

      expect(statusData().manualAppliedResultsOverview()).toBeNull();
      expect(statusData().manualAppliedResultsOverviewLoadFailed()).toBe(true);
      expect(statusPanel().hasFreshnessAutoCodingWork('v3')).toBe(false);
      expect(statusPanel().codingFreshnessSummaryText).toContain('konnte nicht geprüft werden');
    });

    it('should not start second auto-coding while manual coding results are still open', () => {
      statusData().codingFreshnessSummary.set({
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
      });
      statusData().manualAppliedResultsOverview.set({
        totalIncompleteResponses: 671,
        appliedResponses: 210,
        remainingResponses: 461,
        completionPercentage: 31,
        rawTotalIncompleteResponses: 5098,
        rawAppliedResponses: 4637,
        rawCompletionPercentage: 91,
        aggregationActive: false,
        aggregationThreshold: null,
        aggregatedDuplicateCases: 0
      });
      (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockClear();

      component.startFreshnessCoding('v3');

      expect(mockTestPersonCodingService.startFreshnessCoding).not.toHaveBeenCalled();
      expect(mockSnackBar.open).toHaveBeenCalledWith(
        'Schließen Sie zuerst die manuelle Kodierung ab und übernehmen Sie die Ergebnisse.',
        'Schließen',
        { duration: 6000 }
      );
    });

    it('should show a start indicator while the freshness coding request is pending', () => {
      const startRequest$ = new Subject<never>();
      (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(startRequest$);
      statusData().codingFreshnessSummary.set({
        workspaceId: 1,
        currentRevision: 2,
        items: [
          {
            version: 'v1',
            state: 'PENDING',
            unitCount: 7,
            affectedResponseCount: 42
          }
        ]
      });

      component.startFreshnessCoding('v1');
      fixture.detectChanges();

      const status = fixture.nativeElement.querySelector('.coding-freshness-job') as HTMLElement | null;
      expect(status?.textContent).toContain('Auto-Coding wird gestartet...');
      expect(status?.querySelector('mat-spinner')).toBeTruthy();
      expect(fixture.nativeElement.querySelector('.coding-freshness-actions')).toBeNull();
    });

    it.each(['workspace-return', 'destroy'])('ignores a delayed freshness start after %s', end => {
      const pending = new Subject<CodingFreshnessJobResultDto>();
      (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(pending);
      (mockDialog.open as jest.Mock).mockClear();
      (mockSnackBar.open as jest.Mock).mockClear();
      (mockCodingBackgroundJobsService.setJobRunning as jest.Mock).mockClear();
      component.startFreshnessCoding('v1');

      if (end === 'destroy') fixture.destroy();
      else {
        mockAppService.selectedWorkspaceId = 2;
        (mockAppService.selectedWorkspaceId$ as Subject<number>).next(2);
        mockAppService.selectedWorkspaceId = 1;
        (mockAppService.selectedWorkspaceId$ as Subject<number>).next(1);
      }
      pending.next({
        jobId: 'late-job', totalResponses: 42, statusCounts: {}, unitCount: 7, personCount: 3, groupNames: ['TG1']
      });

      expect(pending.observed).toBe(false);
      expect(mockDialog.open).not.toHaveBeenCalled();
      expect(mockSnackBar.open).not.toHaveBeenCalled();
      expect(mockCodingBackgroundJobsService.setJobRunning).not.toHaveBeenCalled();
    });

    it('should open the test person coding dialog with the started freshness job', () => {
      jest.useFakeTimers();
      try {
        (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
          totalResponses: 42,
          statusCounts: {},
          jobId: 'freshness-job-1',
          message: 'Processing in background',
          unitCount: 7,
          personCount: 3,
          groupNames: ['TG1']
        }));

        component.startFreshnessCoding('v1');

        expect(mockDialog.open).toHaveBeenCalledWith(
          TestPersonCodingDialogComponent,
          expect.objectContaining({
            height: '90vh',
            maxWidth: '100vw',
            maxHeight: '100vh',
            data: {
              initialJobId: 'freshness-job-1',
              initialAutoCoderRun: 1
            }
          })
        );
      } finally {
        component.ngOnDestroy();
        jest.useRealTimers();
      }
    });

    it('should resume parent freshness polling only after the job dialog closes', () => {
      jest.useFakeTimers();
      const afterClosed$ = new Subject<void>();
      const dialogRef = {
        afterClosed: jest.fn().mockReturnValue(afterClosed$),
        close: jest.fn()
      };

      try {
        (mockDialog.open as jest.Mock).mockReturnValueOnce(dialogRef);
        (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
          totalResponses: 42,
          statusCounts: {},
          jobId: 'freshness-job-1',
          message: 'Processing in background',
          unitCount: 7,
          personCount: 3,
          groupNames: ['TG1']
        }));

        component.startFreshnessCoding('v1');

        expect(fixture.debugElement.injector.get(CodingFreshnessPollingFacade).isPolling()).toBe(false);

        afterClosed$.next();
        afterClosed$.complete();

        expect(fixture.debugElement.injector.get(CodingFreshnessPollingFacade).isPolling()).toBe(true);
      } finally {
        component.ngOnDestroy();
        jest.useRealTimers();
      }
    });

    it('should keep tracking an active freshness job guard after destroy', () => {
      (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
        totalResponses: 42,
        statusCounts: {},
        jobId: 'freshness-job-1',
        message: 'Processing in background',
        unitCount: 7,
        personCount: 3,
        groupNames: ['TG1']
      }));

      component.startFreshnessCoding('v1');
      component.ngOnDestroy();

      expect(mockTestPersonCodingService.trackFreshnessCodingGuardUntilComplete)
        .toHaveBeenCalledWith(1, 'freshness-job-1');
    });

    it.each(['failed', 'not-found'] as const)('ends tracking when the dialog reports %s for the started job', jobStatus => {
      jest.useFakeTimers();
      const afterClosed$ = new Subject<{ initialJobId: string; jobId: string; jobStatus: typeof jobStatus }>();
      const dialogRef = {
        afterClosed: jest.fn().mockReturnValue(afterClosed$),
        close: jest.fn()
      };

      try {
        (mockDialog.open as jest.Mock).mockReturnValueOnce(dialogRef);
        (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
          totalResponses: 42,
          statusCounts: {},
          jobId: 'freshness-job-1',
          message: 'Processing in background',
          unitCount: 7,
          personCount: 3,
          groupNames: ['TG1']
        }));

        component.startFreshnessCoding('v1');
        afterClosed$.next({
          initialJobId: 'freshness-job-1',
          jobId: 'freshness-job-1',
          jobStatus
        });
        afterClosed$.complete();

        expect(fixture.debugElement.injector.get(CodingFreshnessPollingFacade).isPolling()).toBe(false);
        expect(component.activeFreshnessJobId()).toBeNull();
      } finally {
        component.ngOnDestroy();
        jest.useRealTimers();
      }
    });

    it('should refresh status overview when parent freshness polling observes a failed job', () => {
      jest.useFakeTimers();
      const afterClosed$ = new Subject<void>();
      const dialogRef = {
        afterClosed: jest.fn().mockReturnValue(afterClosed$),
        close: jest.fn()
      };

      try {
        (mockDialog.open as jest.Mock).mockReturnValueOnce(dialogRef);
        (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
          totalResponses: 42,
          statusCounts: {},
          jobId: 'freshness-job-1',
          message: 'Processing in background',
          unitCount: 7,
          personCount: 3,
          groupNames: ['TG1']
        }));
        (mockTestPersonCodingService.getJobStatus as jest.Mock).mockReturnValue(of({
          status: 'failed',
          progress: 100,
          error: 'failed'
        }));

        component.startFreshnessCoding('v1');
        afterClosed$.next();
        afterClosed$.complete();
        (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
        (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

        jest.advanceTimersByTime(2000);

        expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
        expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledWith(1);
        expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledWith(1);
        expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledWith(1, 1, true);
      } finally {
        component.ngOnDestroy();
        jest.useRealTimers();
      }
    });

    it('should keep the freshness guard active after a transient parent polling error', () => {
      jest.useFakeTimers();
      const afterClosed$ = new Subject<void>();
      const dialogRef = {
        afterClosed: jest.fn().mockReturnValue(afterClosed$),
        close: jest.fn()
      };

      try {
        (mockDialog.open as jest.Mock).mockReturnValueOnce(dialogRef);
        (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
          totalResponses: 42,
          statusCounts: {},
          jobId: 'freshness-job-1',
          message: 'Processing in background',
          unitCount: 7,
          personCount: 3,
          groupNames: ['TG1']
        }));
        (mockTestPersonCodingService.getJobStatus as jest.Mock)
          .mockReturnValueOnce(of({ error: 'temporary status error' }))
          .mockReturnValueOnce(of({
            status: 'completed',
            progress: 100
          }));

        component.startFreshnessCoding('v1');
        afterClosed$.next();
        afterClosed$.complete();
        (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
        (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

        jest.advanceTimersByTime(2000);

        expect(mockCodingBackgroundJobsService.setJobRunning).not.toHaveBeenCalledWith(
          1,
          'freshness-coding',
          false,
          'freshness-job-1'
        );
        expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();

        jest.advanceTimersByTime(2000);

        expect(mockCodingBackgroundJobsService.setJobRunning).toHaveBeenLastCalledWith(
          1,
          'freshness-coding',
          false,
          'freshness-job-1'
        );
        expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
        expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledWith(1);
        expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledWith(1);
        expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledWith(1, 1, true);
      } finally {
        component.ngOnDestroy();
        jest.useRealTimers();
      }
    });

    it('should refresh completed freshness jobs once even when automatic refresh is disabled', () => {
      jest.useFakeTimers();
      const afterClosed$ = new Subject<void>();
      const dialogRef = {
        afterClosed: jest.fn().mockReturnValue(afterClosed$),
        close: jest.fn()
      };

      try {
        component.autoRefreshManualCodingJobs.set(false);
        (mockDialog.open as jest.Mock).mockReturnValueOnce(dialogRef);
        (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
          totalResponses: 42,
          statusCounts: {},
          jobId: 'freshness-job-1',
          message: 'Processing in background',
          unitCount: 7,
          personCount: 3,
          groupNames: ['TG1']
        }));
        (mockTestPersonCodingService.getJobStatus as jest.Mock).mockReturnValue(of({
          status: 'completed',
          progress: 100
        }));
        (mockTestPersonCodingService.notifyAutoCodingCompleted as jest.Mock)
          .mockImplementation(jobId => autoCodingCompletedSubject.next({ jobId }));

        component.startFreshnessCoding('v1');
        afterClosed$.next();
        afterClosed$.complete();
        (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
        (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
        (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();

        jest.advanceTimersByTime(2000);

        expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledTimes(1);
        expect(mockTestPersonCodingService.getCodingFreshness).toHaveBeenCalledTimes(1);
        expect(mockTestPersonCodingService.getAppliedResultsOverview).toHaveBeenCalledTimes(1);
        expect(mockTestPersonCodingService.getAutocodingReadiness).toHaveBeenCalledTimes(1);
      } finally {
        component.ngOnDestroy();
        jest.useRealTimers();
      }
    });

    it('should resume parent freshness polling when the dialog reports a status for another job', () => {
      jest.useFakeTimers();
      const afterClosed$ = new Subject<{ initialJobId: string; jobId: string; jobStatus: 'failed' }>();
      const dialogRef = {
        afterClosed: jest.fn().mockReturnValue(afterClosed$),
        close: jest.fn()
      };

      try {
        (mockDialog.open as jest.Mock).mockReturnValueOnce(dialogRef);
        (mockTestPersonCodingService.startFreshnessCoding as jest.Mock).mockReturnValueOnce(of({
          totalResponses: 42,
          statusCounts: {},
          jobId: 'freshness-job-1',
          message: 'Processing in background',
          unitCount: 7,
          personCount: 3,
          groupNames: ['TG1']
        }));

        component.startFreshnessCoding('v1');
        afterClosed$.next({
          initialJobId: 'freshness-job-1',
          jobId: 'other-job',
          jobStatus: 'failed'
        });
        afterClosed$.complete();

        expect(fixture.debugElement.injector.get(CodingFreshnessPollingFacade).isPolling()).toBe(true);
      } finally {
        component.ngOnDestroy();
        jest.useRealTimers();
      }
    });

    it('should keep active freshness tracking when a different auto-coding job completes', () => {
      fixture.debugElement.injector.get(CodingFreshnessPollingFacade).track('freshness-job-1', 1, 42);

      autoCodingCompletedSubject.next({ jobId: 'other-job' });

      expect(component.activeFreshnessJobId()).toBe('freshness-job-1');
      expect(statusPanel().activeFreshnessJobProgress()).toBe(42);

      autoCodingCompletedSubject.next({ jobId: 'freshness-job-1' });

      expect(component.activeFreshnessJobId()).toBeNull();
      expect(statusPanel().activeFreshnessJobProgress()).toBeNull();
    });
  });

  describe('Statistics Card Integration', () => {
    it('should handle version change from statistics card', () => {
      component.onVersionChange('v2');

      expect(component.selectedStatisticsVersion()).toBe('v2');
      expect(component.filterParams().version).toBe('v2');
      expect(component.data).toEqual([]);
      expect(component.totalRecords()).toBe(0);
    });

    it('should fetch statistics when statistics card emits loadStatistics', () => {
      component.fetchCodingStatistics();

      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledWith('v1');
    });

    it('should switch to changed statistics version when test results change', () => {
      jest.useFakeTimers();
      try {
        (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();

        testResultsChangedSubject.next({ workspaceId: 1, statisticsVersion: 'v2' });

        expect(component.selectedStatisticsVersion()).toBe('v2');
        expect(component.filterParams().version).toBe('v2');
        expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();

        jest.advanceTimersByTime(250);

        expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledWith('v2');
      } finally {
        jest.useRealTimers();
      }
    });

    it('should ignore changed test results from a different workspace', () => {
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();

      testResultsChangedSubject.next({ workspaceId: 2, statisticsVersion: 'v2' });

      expect(component.selectedStatisticsVersion()).toBe('v1');
      expect(component.filterParams().version).toBe('v1');
      expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();
    });

    it('should not refresh coding status after a reset completes when auto-refresh is disabled', () => {
      component.autoRefreshManualCodingJobs.set(false);
      component.hasLoadedFullCodingStatusOverview.set(true);
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.getCodingFreshness as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAppliedResultsOverview as jest.Mock).mockClear();
      (mockTestPersonCodingService.getAutocodingReadiness as jest.Mock).mockClear();
      (mockTestPersonCodingService.invalidateCodingStatusCache as jest.Mock)
        .mockClear();

      resetProgressSubject.next(50);
      resetProgressSubject.next(null);

      expect(mockCodingManagementService.fetchCodingStatistics).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getCodingFreshness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.getAutocodingReadiness).not.toHaveBeenCalled();
      expect(mockTestPersonCodingService.invalidateCodingStatusCache)
        .toHaveBeenCalledWith(1);
      expect(component.hasLoadedFullCodingStatusOverview()).toBe(false);
    });

    it('should consume a pending statistics version when opened after results changed', () => {
      fixture.destroy();
      (mockCodingManagementService.fetchCodingStatistics as jest.Mock).mockClear();
      (mockTestPersonCodingService.consumePendingStatisticsVersion as jest.Mock).mockClear();
      (mockTestPersonCodingService.consumePendingStatisticsVersion as jest.Mock)
        .mockReturnValueOnce('v2');

      fixture = TestBed.createComponent(CodingManagementComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();

      expect(component.selectedStatisticsVersion()).toBe('v2');
      expect(component.filterParams().version).toBe('v2');
      expect(mockTestPersonCodingService.consumePendingStatisticsVersion).toHaveBeenCalledWith(1);
      expect(mockCodingManagementService.fetchCodingStatistics).toHaveBeenCalledWith('v2');
    });

    it('should handle status click from statistics card through the normal table filter', () => {
      component.filterParams.update(value => ({ ...value, group: 'ID26010601' }));

      component.onStatusClick('200');

      expect(component.filterParams()).toEqual(expect.objectContaining({
        codedStatus: '200',
        group: 'ID26010601',
        responseSource: 'all',
        version: 'v1'
      }));
      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledWith(
        expect.objectContaining({ ...component.filterParams(), regexSearch: false }),
        1,
        100,
        undefined,
        undefined
      );
    });
  });

  describe('Response Filters Integration', () => {
    it('clears stale results and reports a failed search without claiming there were no matches', () => {
      component.data = [{ id: 1 } as Success];
      component.totalRecords.set(1);
      (mockCodingManagementService.searchResponses as jest.Mock).mockReturnValueOnce(
        throwError(() => new Error('Search timed out'))
      );
      (mockSnackBar.open as jest.Mock).mockClear();

      component.onStatusClick('5');

      expect(component.data).toEqual([]);
      expect(component.totalRecords()).toBe(0);
      fixture.detectChanges();
      const alert = fixture.nativeElement.querySelector('.data-section [role="alert"]');
      expect(alert).not.toBeNull();
      expect(mockSnackBar.open).not.toHaveBeenCalled();
      alert.querySelector('button').click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.data-section [role="alert"]')).toBeNull();
      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledTimes(2);
    });

    it.each(['before', 'after'])('discards a filter error arriving %s a coding run change', timing => {
      const firstRunSearch = new Subject<never>();
      (mockCodingManagementService.searchResponses as jest.Mock).mockReturnValueOnce(firstRunSearch);
      const alert = () => fixture.nativeElement.querySelector('.data-section [role="alert"]');
      component.onStatusClick('5');

      if (timing === 'before') {
        firstRunSearch.error(new Error('V1 search failed'));
        fixture.detectChanges();
        expect(alert()).not.toBeNull();
      }

      component.onVersionChange('v2');
      if (timing === 'after') {
        expect(firstRunSearch.observed).toBe(false);
        firstRunSearch.error(new Error('V1 search failed'));
      }

      fixture.detectChanges();
      expect(alert()).toBeNull();
      expect(fixture.nativeElement.querySelector('.data-section mat-spinner')).toBeNull();
      expect(component.filterParams()).toMatchObject({ version: 'v2', codedStatus: '5' });
    });

    it('reports no matches after a successful empty search', () => {
      component.onStatusClick('5');

      expect(mockSnackBar.open).toHaveBeenCalledWith(
        translateGerman('ui-text.coding-management.no-filter-matches'), 'Schließen', expect.anything()
      );
    });

    it('should handle filter change from filters component', () => {
      const filterParams = {
        unitName: 'test',
        codedStatus: '200',
        version: 'v1' as const,
        code: '',
        group: '',
        bookletName: '',
        variableId: '',
        geogebra: false,
        responseSource: 'all' as const,
        personLogin: ''
      };

      component.onFilterChange(filterParams);

      expect(component.filterParams()).toEqual(filterParams);
    });

    it('should keep filter version aligned with selected statistics version', () => {
      component.selectedStatisticsVersion.set('v2');

      component.onFilterChange({
        unitName: 'test',
        codedStatus: '200',
        version: 'v1',
        code: '',
        group: '',
        bookletName: '',
        variableId: '',
        geogebra: false,
        responseSource: 'all',
        personLogin: ''
      });

      expect(component.filterParams().version).toBe('v2');
      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledWith(
        expect.objectContaining({ ...component.filterParams(), regexSearch: false }),
        1,
        100,
        undefined,
        undefined
      );
    });

    it('should normalize GeoGebra filter changes to base responses', () => {
      component.onFilterChange({
        unitName: '',
        codedStatus: '',
        version: 'v1',
        code: '',
        group: '',
        bookletName: '',
        variableId: '',
        geogebra: true,
        responseSource: 'all',
        personLogin: ''
      });

      expect(component.filterParams().responseSource).toBe('base');
      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledWith(
        expect.objectContaining({ ...component.filterParams(), regexSearch: false }),
        1,
        100,
        undefined,
        undefined
      );
    });

    it('should clear data when filter status is empty', () => {
      component.data = [{ id: 1 } as Success];
      component.totalRecords.set(10);

      const filterParams = {
        unitName: '',
        codedStatus: '',
        version: 'v1' as const,
        code: '',
        group: '',
        bookletName: '',
        variableId: '',
        geogebra: false,
        responseSource: 'all' as const,
        personLogin: ''
      };

      component.onFilterChange(filterParams);

      expect(component.data).toEqual([]);
      expect(component.totalRecords()).toBe(0);
      expect(mockCodingManagementService.searchResponses).not.toHaveBeenCalled();
    });

    it('should apply derived response source when derived statistics are clicked', () => {
      component.selectedStatisticsVersion.set('v2');

      component.onDerivedClick();

      expect(component.filterParams()).toEqual({
        value: '',
        unitName: '',
        codedStatus: '',
        version: 'v2',
        code: '',
        codingCode: '',
        score: '',
        group: '',
        bookletName: '',
        variableId: '',
        geogebra: false,
        responseSource: 'derived',
        personLogin: ''
      });
      expect(component.pageIndex()).toBe(0);
      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledWith(
        expect.objectContaining({ ...component.filterParams(), regexSearch: false }),
        1,
        100,
        undefined,
        undefined
      );
    });

    it('should handle clear filters event', () => {
      component.selectedStatisticsVersion.set('v3');
      component.filterParams.set({
        ...component.filterParams(),
        version: 'v3',
        unitName: 'test'
      });
      component.data = [{ id: 1 } as Success];

      component.onClearFilters();

      expect(component.filterParams().unitName).toBe('');
      expect(component.filterParams().version).toBe('v3');
      expect(component.filterParams().responseSource).toBe('all');
      expect(component.data).toEqual([]);
      expect(component.totalRecords()).toBe(0);
    });
  });

  describe('Response Table Integration', () => {
    it('keeps the status and group across paging, sorting and refresh and ignores a late page', () => {
      const search = mockCodingManagementService.searchResponses as jest.Mock;
      const page = (responseId: number) => ({ data: [{ responseId, unitName: 'U', variableId: 'v' }], total: 400 });
      const latePage = new Subject<ReturnType<typeof page>>();
      component.onFilterChange({ ...component.filterParams(), group: 'G' });
      search.mockClear();
      search.mockReturnValueOnce(of(page(1))).mockReturnValueOnce(latePage)
        .mockReturnValueOnce(of(page(2))).mockReturnValueOnce(of(page(3)));

      component.onStatusClick('200');
      component.onPageChange({ pageIndex: 1, pageSize: 200, length: 400 } as PageEvent);
      expect(component.pageIndex()).toBe(1);
      expect(latePage.observed).toBe(true);
      component.onSortChange({ active: 'score', direction: 'desc' });
      expect(latePage.observed).toBe(false);
      latePage.next(page(99));
      latePage.complete();
      expect(component.data[0].id).toBe(2);
      component.refreshCodingStatusOverview();

      const filter = expect.objectContaining({ group: 'G', codedStatus: '200', version: 'v1' });
      expect(search.mock.calls).toEqual([
        [filter, 1, 100, undefined, undefined],
        [filter, 2, 200, undefined, undefined],
        [filter, 1, 200, 'score', 'desc'],
        [filter, 1, 200, 'score', 'desc']
      ]);
      expect(component.data[0].id).toBe(3);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.data-section [role="alert"]')).toBeNull();
    });

    it('should reset to the first page and reload data when sorting changes', () => {
      component.filterParams.set({
        ...component.filterParams(),
        codedStatus: '200'
      });
      component.pageIndex.set(2);

      component.onSortChange({ active: 'score', direction: 'desc' });

      expect(component.sortBy()).toBe('score');
      expect(component.sortDirection()).toBe('desc');
      expect(component.pageIndex()).toBe(0);
      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledWith(
        expect.objectContaining({ ...component.filterParams(), regexSearch: false }),
        1,
        100,
        'score',
        'desc'
      );
    });

    it('should handle replay click from table component', () => {
      const response = { id: 123 } as Success;

      component.onReplayClick(response);

      expect(mockUiService.openReplayForResponse).toHaveBeenCalledWith(response);
    });

    it('should handle show coding scheme from table component', () => {
      component.onShowCodingScheme('MMV031');

      expect(mockUiService.getCodingSchemeFromUnit).toHaveBeenCalledWith('MMV031');
    });

    it('should handle show unit XML from table component', () => {
      component.onShowUnitXml('MMV031');

      expect(mockUiService.showUnitXmlDialog).toHaveBeenCalledWith('MMV031', expect.anything());
    });

    it('should load all filtered responses before opening the review dialog', () => {
      (mockDialog.open as jest.Mock).mockClear();
      component.filterParams.set({
        ...component.filterParams(),
        geogebra: true
      });
      component.data = [{ id: 1 } as Success];
      component.totalRecords.set(2);
      mockCodingManagementService.searchResponses = jest.fn().mockReturnValue(of({
        total: 2,
        data: [
          {
            responseId: 1,
            unitId: 10,
            variableId: 'v1',
            value: 'UEsD',
            status: 'VALUE_CHANGED',
            unitName: 'Unit1',
            unitAlias: null,
            bookletId: 20,
            bookletName: 'Booklet1',
            personId: 30,
            personLogin: 'login1',
            personCode: 'code1',
            personGroup: 'group1'
          },
          {
            responseId: 2,
            unitId: 11,
            variableId: 'v2',
            value: 'UEsD',
            status: 'VALUE_CHANGED',
            unitName: 'Unit2',
            unitAlias: null,
            bookletId: 21,
            bookletName: 'Booklet2',
            personId: 31,
            personLogin: 'login2',
            personCode: 'code2',
            personGroup: 'group2'
          }
        ]
      }));

      component.onReviewClick();

      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledWith(
        expect.objectContaining({ ...component.filterParams(), regexSearch: false }),
        1,
        2,
        undefined,
        undefined
      );
      expect(mockDialog.open).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          data: expect.objectContaining({
            responses: expect.arrayContaining([
              expect.objectContaining({ id: 1, unitname: 'Unit1' }),
              expect.objectContaining({ id: 2, unitname: 'Unit2' })
            ])
          })
        })
      );
    });

    it.each([false, true])('keeps one sort order across review pages (reverse during load: %s)', reverse => {
      (mockDialog.open as jest.Mock).mockClear();
      component.filterParams.set({ ...component.filterParams(), geogebra: true });
      component.data = [{ id: 1 } as Success];
      component.totalRecords.set(501);
      component.sortBy.set('score');
      component.sortDirection.set('asc');

      const firstPage = new Subject<{ data: { responseId: number; score: number; value: string }[]; total: number }>();
      const all = Array.from({ length: 501 }, (_, i) => ({ responseId: i + 1, score: i + 1, value: 'UEsD' }));
      mockCodingManagementService.searchResponses = jest.fn().mockImplementation(
        (_params, page: number, limit: number, _sortBy, direction) => {
          if (limit === 500 && page === 1) return firstPage.asObservable();
          const ordered = direction === 'desc' ? [...all].reverse() : all;
          return of({ data: ordered.slice((page - 1) * limit, page * limit), total: all.length });
        }
      );

      component.onReviewClick();
      if (reverse) component.onSortChange({ active: 'score', direction: 'desc' });
      firstPage.next({ data: all.slice(0, 500), total: all.length });
      firstPage.complete();

      const options = (mockDialog.open as jest.Mock).mock.calls[0][1];
      const ids = options.data.responses.map((row: Success) => row.id);
      expect(ids).toEqual(all.map(row => row.responseId));
    });

    it('should load review responses in batches for large filtered result sets', () => {
      (mockDialog.open as jest.Mock).mockClear();
      component.filterParams.set({
        ...component.filterParams(),
        geogebra: true
      });
      component.data = [{ id: 1 } as Success];
      component.totalRecords.set(1200);
      mockCodingManagementService.searchResponses = jest.fn().mockImplementation(
        (_params, page: number) => of({
          total: 1200,
          data: [{
            responseId: page,
            unitId: page,
            variableId: `v${page}`,
            value: 'UEsD',
            status: 'VALUE_CHANGED',
            unitName: `Unit${page}`,
            unitAlias: null,
            bookletId: page,
            bookletName: `Booklet${page}`,
            personId: page,
            personLogin: `login${page}`,
            personCode: `code${page}`,
            personGroup: `group${page}`
          }]
        })
      );

      component.onReviewClick();

      expect(mockCodingManagementService.searchResponses).toHaveBeenCalledTimes(3);
      expect(mockCodingManagementService.searchResponses).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ geogebra: true }),
        1,
        500,
        undefined,
        undefined
      );
      expect(mockCodingManagementService.searchResponses).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ geogebra: true }),
        2,
        500,
        undefined,
        undefined
      );
      expect(mockCodingManagementService.searchResponses).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ geogebra: true }),
        3,
        500,
        undefined,
        undefined
      );
      expect(mockDialog.open).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          data: expect.objectContaining({
            responses: expect.arrayContaining([
              expect.objectContaining({ id: 1, unitname: 'Unit1' }),
              expect.objectContaining({ id: 2, unitname: 'Unit2' }),
              expect.objectContaining({ id: 3, unitname: 'Unit3' })
            ])
          })
        })
      );
    });

    it('should not start a review for result sets beyond the review limit', () => {
      (mockCodingManagementService.searchResponses as jest.Mock).mockClear();
      (mockSnackBar.open as jest.Mock).mockClear();
      (mockDialog.open as jest.Mock).mockClear();
      component.filterParams.set({
        ...component.filterParams(),
        geogebra: true
      });
      component.data = [{ id: 1 } as Success];
      component.totalRecords.set(5001);

      component.onReviewClick();

      expect(mockCodingManagementService.searchResponses).not.toHaveBeenCalled();
      expect(mockDialog.open).not.toHaveBeenCalled();
      expect(mockSnackBar.open).toHaveBeenCalledWith(
        translateGerman('coding-management.messages.review-too-many-results', { count: 5001, max: 5000 }),
        'Schließen',
        { duration: 7000 }
      );
    });
  });

  describe('Dialog Methods', () => {
    it.each([
      { unitFilters: ['DHB003'], variableFilters: [] },
      { unitFilters: ['DHB003'], variableFilters: ['V1'] },
      { unitFilters: [], variableFilters: ['V1'] },
      { unitFilters: [], variableFilters: [] }
    ])('forwards the confirmed reset scope %j', result => {
      mockDialog.open!.mockReturnValue({ afterClosed: () => of(result) } as never);
      fixture.nativeElement.querySelector('.reset-version-button').click();

      expect(mockDialog.open).toHaveBeenCalledWith(ResetVersionDialogComponent, expect.objectContaining({
        data: expect.objectContaining({ version: 'v1', cascadeVersions: ['v2', 'v3'] })
      }));
      expect(mockCodingManagementService.resetCodingVersion).toHaveBeenCalledWith('v1', result.unitFilters, result.variableFilters);
    });

    it.each([
      ['v1', ['v2', 'v3']],
      ['v2', ['v3']],
      ['v3', []]
    ] as const)('describes the cascade for %s', (version, cascadeVersions) => {
      component.selectedStatisticsVersion.set(version);
      fixture.nativeElement.querySelector('.reset-version-button').click();

      expect(mockDialog.open).toHaveBeenCalledWith(ResetVersionDialogComponent, expect.objectContaining({
        data: expect.objectContaining({ version, cascadeVersions })
      }));
    });

    it('does not start a reset when the dialog is cancelled or dismissed', () => {
      mockDialog.open!.mockReturnValue({ afterClosed: () => of(undefined) } as never);
      fixture.nativeElement.querySelector('.reset-version-button').click();

      expect(mockCodingManagementService.resetCodingVersion).not.toHaveBeenCalled();
    });

    it('resets the version shown when the dialog was opened', () => {
      const result = new Subject<ResetVersionDialogResult>();
      mockDialog.open!.mockReturnValue({ afterClosed: () => result } as never);
      fixture.nativeElement.querySelector('.reset-version-button').click();
      component.selectedStatisticsVersion.set('v3');
      result.next({ unitFilters: ['DHB003'], variableFilters: [] });

      expect(mockCodingManagementService.resetCodingVersion).toHaveBeenCalledWith('v1', ['DHB003'], []);
    });

    it('does not reset a different workspace after the dialog was opened', () => {
      const result = new Subject<ResetVersionDialogResult>();
      mockDialog.open!.mockReturnValue({ afterClosed: () => result } as never);
      fixture.nativeElement.querySelector('.reset-version-button').click();
      mockAppService.selectedWorkspaceId = 2;
      result.next({ unitFilters: ['DHB003'], variableFilters: [] });

      expect(mockCodingManagementService.resetCodingVersion).not.toHaveBeenCalled();
    });

    it('should navigate to manual coding route', () => {
      component.openManualCoding();

      expect(mockRouter.navigate).toHaveBeenCalledWith(
        ['/workspace-admin/1/coding/manual'],
        undefined
      );
    });

    it('should navigate to focused manual coding route for freshness work', () => {
      component.openManualCoding(true);

      expect(mockRouter.navigate).toHaveBeenCalledWith(
        ['/workspace-admin/1/coding/manual'],
        { queryParams: { focus: 'manual-freshness' } }
      );
    });

    it('should navigate to test files route', () => {
      component.openTestFiles();

      expect(mockRouter.navigate).toHaveBeenCalledWith([
        '/workspace-admin/1/test-files'
      ]);
    });
  });

  describe('Data Fetching', () => {
    it('should get available statuses from coding statistics', () => {
      component.codingStatistics.set({
        totalResponses: 103,
        statusCounts: {
          4: 3,
          200: 50,
          300: 50
        }
      });

      const statuses = component.getAvailableStatuses();

      expect(statuses).toEqual(['4', '200', '300']);
    });
  });

  describe('Component Cleanup', () => {
    it('should unsubscribe on destroy', () => {
      const componentWithPrivate = component as unknown as { destroy$: Subject<void> };
      const destroySpy = jest.spyOn(componentWithPrivate.destroy$, 'next');
      const completeSpy = jest.spyOn(componentWithPrivate.destroy$, 'complete');

      component.ngOnDestroy();

      expect(destroySpy).toHaveBeenCalled();
      expect(completeSpy).toHaveBeenCalled();
    });
  });

  it.each([[10, 55, 100], [55, 10, 100], [0, 100]])(
    'renders successive reset progress events %j without another action', async (...values: number[]) => {
      fixture.autoDetectChanges();
      await fixture.whenStable();
      await new Promise<void>(resolve => { setTimeout(resolve, 30); });
      for (const value of values) {
        resetProgressSubject.next(value);
        await fixture.whenStable();
        expect(fixture.nativeElement.querySelector('.reset-progress-label')?.textContent).toContain(`${value}%`);
      }
      resetProgressSubject.next(null);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.reset-progress-label')).toBeNull();
    }
  );
});
