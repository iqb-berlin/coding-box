import { DeferBlockBehavior, ComponentFixture, TestBed } from '@angular/core/testing';

import { computed, provideZonelessChangeDetection, WritableSignal } from '@angular/core';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTableModule } from '@angular/material/table';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { provideHttpClient } from '@angular/common/http';
import {
  NEVER, Subject, of, throwError
} from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { TestResultsTablePreferences } from './test-results-table-preferences.service';
import { TestResultsDeletionFacade } from './test-results-deletion.facade';
import { TestResultsStatisticsFacade } from './test-results-statistics.facade';
import { environment } from '../../../../environments/environment';
import { TestResultsComponent } from './test-results.component';
import { TestCenterImportComponent } from '../test-center-import/test-center-import.component';
import { TestResultsImportProgressDialogComponent } from './test-results-import-progress-dialog.component';
import { TestResultsUploadResultDialogComponent } from './test-results-upload-result-dialog.component';
import { SERVER_URL } from '../../../injection-tokens';
import { TestResultBackendService } from '../../../shared/services/test-result/test-result-backend.service';
import { ValidationService } from '../../../shared/services/validation/validation.service';
import { UnitNoteService } from '../../../shared/services/unit/unit-note.service';
import { FileService } from '../../../shared/services/file/file.service';
import { ResponseService } from '../../../shared/services/response/response.service';
import { UnitService } from '../../../shared/services/unit/unit.service';
import { CodingStatisticsService } from '../../../coding/services/coding-statistics.service';
import { TestPersonCodingService } from '../../../coding/services/test-person-coding.service';
import { VariableAnalysisService } from '../../../shared/services/response/variable-analysis.service';
import { AppService } from '../../../core/services/app.service';
import { TestResultService } from '../../../shared/services/test-result/test-result.service';
import { ValidationTaskStateService } from '../../../shared/services/validation/validation-task-state.service';
import { UnitsReplayService } from '../../../replay/services/units-replay.service';
import { WorkspaceSettingsService } from '../../../shared/services/workspace/workspace-settings.service';
import { TestResultsUploadStateService } from '../../services/test-results-upload-state.service';

describe('TestResultsComponent', () => {
  const statisticsFacade = () => fixture.debugElement.injector.get(TestResultsStatisticsFacade);
  let component: TestResultsComponent;
  let controls: {
    setDeleteMode(enabled: boolean): void;
    changeDeleteOption(option: 'allPages' | 'wholeGroups', enabled: boolean): void;
    applyFilter(event: Event): void;
    deleteMode(): boolean;
    allPages: WritableSignal<boolean>;
    wholeGroups: WritableSignal<boolean>;
    previewPersons(): void;
    masterToggle(): void;
    isAllSelected(): boolean;
    selection: TestResultsComponent['selection'];
    clearSearch(): void;
  };
  let fixture: ComponentFixture<TestResultsComponent>;
  let unitsReplayService: { getUnitsFromFileUpload: jest.Mock };
  let appService: { selectedWorkspaceId: number; selectedWorkspaceId$: Subject<number>; loggedUser: { sub: string }; createOwnToken: jest.Mock };

  it('keeps the latest person and cancels notes belonging to an earlier selection', async () => {
    const oldPerson = new Subject<unknown[]>();
    const secondPerson = new Subject<unknown[]>();
    const latestPerson = new Subject<unknown[]>();
    const oldNotes = new Subject<unknown>();
    const results = TestBed.inject(TestResultService);
    results.getPersonTestResults = jest.fn().mockReturnValueOnce(oldPerson)
      .mockReturnValueOnce(secondPerson).mockReturnValueOnce(latestPerson);
    TestBed.inject(UnitNoteService).getNotesForMultipleUnits = jest.fn(() => oldNotes) as never;
    const row = (id: number) => ({
      id, code: String(id), group: 'g', login: 'l', uploaded_at: new Date()
    });
    component.onRowClick(row(1));
    component.onRowClick(row(2));
    expect(oldPerson.observed).toBe(false);
    oldPerson.next([{ id: 1, name: 'OLD', units: [] }]);
    secondPerson.next([{ id: 2, name: 'SECOND', units: [{ id: 20 }] }]);
    secondPerson.complete();
    expect(oldNotes.observed).toBe(true);
    component.onRowClick(row(3));
    expect(oldNotes.observed).toBe(false);
    oldNotes.next({ 20: [{ note: 'OLD NOTE' }] });
    latestPerson.next([]);
    latestPerson.complete();
    await fixture.whenStable();
    expect(component.testPerson()?.id).toBe(3);
    expect(component.booklets()).toEqual([]);
    expect(component.unitNotesMap().size).toBe(0);
    expect(component.isLoadingBooklets()).toBe(false);
  });

  it('cancels a pending person read across a workspace change and return', async () => {
    const response = new Subject<unknown[]>();
    TestBed.inject(TestResultService).getPersonTestResults = jest.fn(() => response) as never;
    component.onRowClick({
      id: 1, code: 'p', group: 'g', login: 'l', uploaded_at: new Date()
    });
    appService.selectedWorkspaceId = 2;
    appService.selectedWorkspaceId$.next(2);
    appService.selectedWorkspaceId = 1;
    appService.selectedWorkspaceId$.next(1);
    expect(response.observed).toBe(false);
    response.next([{ id: 1, name: 'OLD', units: [] }]);
    await fixture.whenStable();
    expect(component.booklets()).toEqual([]);
    expect(component.testPerson()).toBeNull();
  });

  it('ignores an import choice from a dialog opened before a workspace change', () => {
    const closed = new Subject<{ type: string }>();
    jest.mocked(TestBed.inject(MatDialog).open).mockReturnValue({ afterClosed: () => closed } as never);
    const startImport = jest.spyOn(component, 'testCenterImport').mockResolvedValue();
    component.openImportDialog();
    appService.selectedWorkspaceId = 2;
    appService.selectedWorkspaceId$.next(2);
    appService.selectedWorkspaceId = 1;
    appService.selectedWorkspaceId$.next(1);
    expect(closed.observed).toBe(false);
    closed.next({ type: 'testcenter' });
    expect(startImport).not.toHaveBeenCalled();
  });

  it('hands accepted chunked upload jobs to the root tracker after its view closes', () => {
    const acceptedJobs = new Subject<unknown[]>();
    TestBed.inject(FileService).uploadTestResultsChunked = jest.fn(() => acceptedJobs) as never;
    const optionsClosed = new Subject<unknown>();
    const progressRef = { close: jest.fn() };
    jest.mocked(TestBed.inject(MatDialog).open)
      .mockReturnValueOnce({ beforeClosed: () => optionsClosed } as never)
      .mockReturnValueOnce(progressRef as never);
    const registerBatch = jest.spyOn(TestBed.inject(TestResultsUploadStateService), 'registerBatch')
      .mockImplementation(() => undefined);
    const input = document.createElement('input');
    Object.defineProperty(input, 'files', { value: [new File(['data'], 'results.csv')] });
    component.onFileSelected(input, 'responses');
    optionsClosed.next({ overwriteMode: 'skip', scope: 'person' });
    optionsClosed.complete();
    fixture.destroy();
    appService.selectedWorkspaceId = 2;
    appService.selectedWorkspaceId$.next(2);
    expect(acceptedJobs.observed).toBe(true);
    acceptedJobs.next([{ jobId: 'accepted-job' }]);
    acceptedJobs.complete();
    expect(registerBatch).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 1, jobIds: ['accepted-job'] }),
      expect.objectContaining({ dialogRef: progressRef })
    );
  });

  it('cleans up a failed background upload even after the starting view closes', () => {
    const acceptedJobs = new Subject<unknown[]>();
    TestBed.inject(FileService).uploadTestResultsChunked = jest.fn(() => acceptedJobs) as never;
    const progressRef = { close: jest.fn() };
    const dialog = TestBed.inject(MatDialog);
    jest.mocked(dialog.open)
      .mockReturnValueOnce({ beforeClosed: () => of({ overwriteMode: 'skip', scope: 'person' }) } as never)
      .mockReturnValueOnce(progressRef as never);
    const input = document.createElement('input');
    Object.defineProperty(input, 'files', { value: [new File(['data'], 'results.csv')] });
    component.onFileSelected(input, 'responses');
    const progressState = (jest.mocked(dialog.open).mock.calls[1][1]?.data as {
      state$: Subject<unknown>;
    }).state$;
    fixture.destroy();
    acceptedJobs.error(new Error('Upload failed'));
    expect(progressRef.close).toHaveBeenCalled();
    expect(progressState.isStopped).toBe(true);
    expect(TestBed.inject(MatSnackBar).open).toHaveBeenCalledWith(
      'Fehler beim Upload-Start: Upload failed', 'Fehler', { duration: 5000 }
    );
  });

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      deferBlockBehavior: DeferBlockBehavior.Playthrough,
      imports: [GermanTranslationsTestingModule,
        MatCheckboxModule,
        MatTooltipModule,
        MatIconModule,
        MatTableModule,
        TranslateModule.forRoot()
      ],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideRouter([]),
        {
          provide: SERVER_URL,
          useValue: environment.backendUrl
        },
        {
          provide: MatSnackBar,
          useValue: { open: jest.fn().mockReturnValue({ dismiss: jest.fn() }) }
        },
        {
          provide: MatDialog,
          useValue: { open: jest.fn(), closeAll: jest.fn() }
        },
        {
          provide: TestResultBackendService,
          useValue: {
            getTestResults: jest.fn().mockReturnValue(of([])),
            getTestResultsOverview: jest.fn().mockReturnValue(of({})),
            getExportTestResultsJobs: jest.fn().mockReturnValue(of([]))
          }
        },
        {
          provide: ValidationService,
          useValue: {
            getValidationStatus: jest.fn().mockReturnValue(of({})),
            getValidationTask: jest.fn(),
            getValidationResults: jest.fn()
          }
        },
        {
          provide: UnitNoteService,
          useValue: { getUnitNotes: jest.fn().mockReturnValue(of([])) }
        },
        {
          provide: FileService,
          useValue: { getBookletInfo: jest.fn(), getUnitInfo: jest.fn(), getFilesList: jest.fn().mockReturnValue(of({ data: [] })) }
        },
        {
          provide: ResponseService,
          useValue: {
            getResponses: jest.fn().mockReturnValue(of([])),
            deleteResponse: jest.fn().mockReturnValue(of({
              success: true,
              report: { deletedResponse: 1, warnings: [] }
            }))
          }
        },
        {
          provide: UnitService,
          useValue: {
            getUnits: jest.fn().mockReturnValue(of([])),
            deleteUnit: jest.fn().mockReturnValue(of({
              success: true,
              report: { deletedUnit: 1, warnings: [] }
            }))
          }
        },
        {
          provide: CodingStatisticsService,
          useValue: {
            getCodingStatistics: jest.fn().mockReturnValue(of({})),
            getCodingFreshness: jest.fn().mockReturnValue(of({
              workspaceId: 1,
              currentRevision: 0,
              items: []
            }))
          }
        },
        {
          provide: TestPersonCodingService,
          useValue: {
            notifyTestResultsChanged: jest.fn(),
            invalidateCodingStatusCache: jest.fn(),
            getAppliedResultsOverview: jest.fn().mockReturnValue(of({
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
            }))
          }
        },
        {
          provide: VariableAnalysisService,
          useValue: { getVariableAnalysis: jest.fn().mockReturnValue(of([])) }
        },
        {
          provide: AppService,
          useValue: {
            selectedWorkspaceId: 1,
            selectedWorkspaceId$: new Subject<number>(),
            loggedUser: { sub: 'user' },
            createOwnToken: jest.fn().mockReturnValue(of('token'))
          }
        },
        {
          provide: WorkspaceSettingsService,
          useValue: {
            getShowTestResultsLogAnomalies: jest.fn().mockReturnValue(of(false)),
            getEnableRegexSearch: jest.fn().mockReturnValue(of(true)),
            getAutoRefreshManualCodingJobs: jest.fn().mockReturnValue(of(true))
          }
        },
        {
          provide: TestResultService,
          useValue: {
            getTestResults: jest.fn().mockReturnValue(of({
              data: [],
              total: 0
            })),
            getWorkspaceOverview: jest.fn().mockReturnValue(of({})),
            getLogAnomalySummary: jest.fn().mockReturnValue(of({
              totalBooklets: 0,
              affectedBooklets: 0,
              criticalBooklets: 0,
              warningBooklets: 0,
              infoBooklets: 0,
              totalAnomalyRules: 0,
              totalAnomalyEvents: 0,
              byCode: {}
            })),
            getLogAnomalyDetails: jest.fn().mockReturnValue(of({
              total: 0,
              data: []
            })),
            invalidateCache: jest.fn(),
            flatResponseFilterRequests$: of(),
            workspaceCacheInvalidated$: of(),
            getFlatResponseFilterOptions: jest.fn().mockReturnValue(of({
              codes: [],
              groups: [],
              logins: [],
              booklets: [],
              units: [],
              responses: [],
              responseStatuses: [],
              tags: [],
              processingDurations: [],
              unitProgresses: [],
              sessionBrowsers: [],
              sessionOs: [],
              sessionScreens: [],
              sessionIds: []
            })),
            getFlatResponses: jest.fn().mockReturnValue(of({
              data: [], total: 0, page: 1, limit: 100
            })),
            previewDeleteTestResults: jest.fn().mockReturnValue(of(null)),
            createDeleteTestResultsJob: jest.fn(),
            previewDeleteTestLogs: jest.fn().mockReturnValue(of(null)),
            createDeleteTestLogsJob: jest.fn()
          }
        },
        {
          provide: ValidationTaskStateService,
          useValue: {
            getValidationStatus: jest.fn().mockReturnValue(of({})),
            invalidateWorkspace: jest.fn(),
            getAllTaskIds: jest.fn().mockReturnValue({}),
            getAllValidationResults: jest.fn().mockReturnValue({}),
            observeTaskIds: jest.fn().mockReturnValue(of({})),
            observeValidationResults: jest.fn().mockReturnValue(of({})),
            observeBatchState: jest.fn().mockReturnValue(of({ status: 'idle' }))
          }
        },
        {
          provide: UnitsReplayService,
          useValue: { getUnitsFromFileUpload: jest.fn().mockReturnValue(of(null)) }
        }
      ]
    }).compileComponents();

    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('de', {
      'coding-management': {
        readiness: {
          'title-manual-coding-open': 'Manuelle Kodierung abschließen',
          'second-autocoding-waits-summary': 'Auto-Coding 2 ist der nächste Schritt, sobald die manuelle Kodierung abgeschlossen ist. Schließen Sie zuerst die offenen manuellen Kodierfälle ab und übernehmen Sie die Ergebnisse.{{remaining}}',
          'second-autocoding-waits-remaining': ' Es sind noch {{count}} manuelle Kodierergebnisse offen.',
          'manual-results-overview-load-failed': 'Der Stand der manuellen Kodierung konnte nicht geprüft werden. Auto-Coding 2 bleibt gesperrt, bis die Prüfung erfolgreich aktualisiert wurde.',
          'second-autocoding-waits-help': 'Der Start von Auto-Coding 2 bleibt bis dahin gesperrt. {{taskResultHelp}}',
          'second-autocoding-waits-chip': '{{version}}: {{count}} wartet'
        }
      },
      'response-status': {
        tooltips: {
          DERIVE_ERROR: 'DERIVE_ERROR bedeutet: Ableitung/Solver fehlgeschlagen, z. B. Typkonflikt im Kodierschema. Keine inhaltlich falsche Antwort.'
        }
      },
      'test-results-page': {
        loading: 'Testergebnisse werden geladen...',
        retry: 'Wiederholen',
        'coding-status': {
          'manual-title': 'Kodierstatus wird manuell aktualisiert',
          'manual-text': 'Automatische Statusprüfungen sind für diesen Arbeitsbereich deaktiviert. Aktualisieren Sie den Kodierstatus nur bei Bedarf.',
          refresh: 'Kodierstatus aktualisieren'
        }
      },
      'search-filter': {
        'test-results-load-error': 'Testergebnisse konnten nicht geladen werden.'
      }
    }, true);
    translateService.use('de');

    fixture = TestBed.createComponent(TestResultsComponent);
    component = fixture.componentInstance;
    controls = component as unknown as typeof controls;
    unitsReplayService = TestBed.inject(UnitsReplayService) as unknown as { getUnitsFromFileUpload: jest.Mock };
    appService = TestBed.inject(AppService) as unknown as { selectedWorkspaceId: number; loggedUser: { sub: string }; createOwnToken: jest.Mock };
    fixture.detectChanges();
  });

  it('uses row clicks for marking only in delete mode and clears the selection on cancel', () => {
    const service = TestBed.inject(TestResultService);
    const person = {
      id: 1, code: 'P1', group: 'G1', login: 'L1', uploaded_at: new Date()
    };
    jest.mocked(service.getTestResults).mockReturnValueOnce(of({ data: [person], total: 1 }) as never);
    component.createTestResultsList();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const click = (selector: string) => {
      root.querySelector<HTMLElement>(selector)?.click();
      fixture.detectChanges();
    };
    expect(root.querySelector('.persons-table mat-checkbox')).toBeNull();
    click('.delete-mode-toggle');
    expect(root.querySelector<HTMLButtonElement>('.preview-persons')?.disabled).toBe(true);
    click('.persons-table mat-row');
    expect(component.testPerson()).toBeNull();
    expect(root.querySelector<HTMLInputElement>('mat-row input')?.checked).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('.preview-persons')?.disabled).toBe(false);
    click('.delete-mode-toggle');
    expect(root.querySelector('.persons-table mat-checkbox')).toBeNull();
    click('.delete-mode-toggle');
    expect(root.querySelector<HTMLInputElement>('mat-row input')?.checked).toBe(false);
    expect(service.previewDeleteTestResults).not.toHaveBeenCalled();
  });

  it.each(['row', 'page selection', 'scope', 'target', 'filter', 'clear', 'page', 'exit'])(
    'invalidates a failed person preview when changing the %s', change => {
      const service = TestBed.inject(TestResultService);
      const deletion = fixture.debugElement.injector.get(TestResultsDeletionFacade);
      const person = {
        id: 1, code: 'P1', group: 'G1', login: 'L1', uploaded_at: new Date()
      };
      jest.mocked(service.getTestResults).mockReturnValue(of({ data: [person], total: 51 }) as never);
      component.createTestResultsList(0, 50, 'G1');
      controls.setDeleteMode(true);
      controls.masterToggle();
      controls.previewPersons();
      expect(deletion.canRetry()).toBe(true);

      if (change === 'row') component.onRowClick(person);
      if (change === 'page selection') controls.masterToggle();
      if (change === 'scope') controls.changeDeleteOption('allPages', true);
      if (change === 'target') controls.changeDeleteOption('wholeGroups', true);
      if (change === 'filter') controls.applyFilter({ target: { value: 'G2' } } as unknown as Event);
      if (change === 'clear') controls.clearSearch();
      if (change === 'page') component.createTestResultsList(1, 50, 'G1');
      if (change === 'exit') controls.setDeleteMode(false);

      expect(deletion.canRetry()).toBe(false);
      deletion.retry();
      expect(service.previewDeleteTestResults).toHaveBeenCalledTimes(1);
      expect(service.createDeleteTestResultsJob).not.toHaveBeenCalled();
    }
  );

  it('never expands a filtered group deletion to the workspace when clearing the search', () => {
    const service = TestBed.inject(TestResultService);
    jest.mocked(service.getTestResults).mockReturnValue(of({ data: [], total: 10 }) as never);
    component.createTestResultsList(0, 50, 'G1');
    controls.setDeleteMode(true);
    controls.allPages.set(true);
    controls.wholeGroups.set(true);
    controls.clearSearch();
    expect(controls.allPages()).toBe(false);
    expect(controls.wholeGroups()).toBe(false);
    controls.previewPersons();
    expect(service.previewDeleteTestResults).not.toHaveBeenCalled();
  });

  it('resets page selection across 130 persons and sends the complete filter for group deletion', () => {
    const rows = Array.from({ length: 130 }, (_, index) => ({
      id: index + 1,
      code: `P${index + 1}`,
      group: index % 2 ? 'G1' : 'G2',
      login: 'login',
      uploaded_at: new Date()
    }));
    const results = TestBed.inject(TestResultService);
    results.getTestResults = jest.fn((_workspace, page, limit) => of({
      data: rows.slice(page * limit, (page + 1) * limit), total: rows.length
    })) as never;
    controls.setDeleteMode(true);
    const preview = jest.mocked(results.previewDeleteTestResults);
    component.createTestResultsList(0, 50, 'needle');
    controls.masterToggle();
    expect(controls.isAllSelected()).toBe(true);
    expect(controls.selection.selected).toHaveLength(50);
    controls.wholeGroups.set(true);
    controls.previewPersons();
    expect(preview).toHaveBeenLastCalledWith(1, { scope: 'groups', groups: ['G2', 'G1'] });
    component.createTestResultsList(1, 50, 'needle');
    expect(controls.selection.selected).toHaveLength(0);
    expect(controls.isAllSelected()).toBe(false);
    controls.masterToggle();
    expect(controls.selection.selected).toHaveLength(50);
    component.createTestResultsList(0, 100, 'needle');
    expect(controls.selection.selected).toHaveLength(0);
    controls.allPages.set(true);
    controls.wholeGroups.set(true);
    controls.previewPersons();
    expect(preview).toHaveBeenLastCalledWith(1, { scope: 'filteredGroups', searchText: 'needle' });
    controls.wholeGroups.set(false);
    controls.previewPersons();
    expect(preview).toHaveBeenLastCalledWith(1, { scope: 'filteredPersons', searchText: 'needle' });
    component.createTestResultsList(0, 500, 'different');
    expect(controls.isAllSelected()).toBe(false);
    controls.allPages.set(true);
    controls.wholeGroups.set(true);
    controls.previewPersons();
    expect(preview).toHaveBeenLastCalledWith(1, { scope: 'filteredGroups', searchText: 'different' });
    component.createTestResultsList(0, 50, '');
    controls.allPages.set(true);
    controls.wholeGroups.set(true);
    controls.previewPersons();
    expect(preview).toHaveBeenLastCalledWith(1, { scope: 'filteredGroups', searchText: '' });
  });

  it('unblocks deletion when an edit returns to the active filter before debounce', () => {
    component.createTestResultsList(0, 50, 'needle');
    const view = component as unknown as { applyFilter(event: Event): void };
    view.applyFilter({ target: { value: 'different' } } as unknown as Event);
    expect(component.isSearching()).toBe(true);
    view.applyFilter({ target: { value: 'needle' } } as unknown as Event);
    expect(component.isSearching()).toBe(false);
  });

  it.each(['', 'G1'])('keeps deletion blocked when a response for "%s" arrives before the new filter is requested', searchText => {
    const pending = new Subject<{ data: Array<Record<string, unknown>>; total: number }>();
    const latest = new Subject<{ data: Array<Record<string, unknown>>; total: number }>();
    const results = TestBed.inject(TestResultService);
    jest.mocked(results.getTestResults).mockReturnValueOnce(pending as never).mockReturnValueOnce(latest as never);
    component.createTestResultsList(0, 50, searchText);
    const view = component as unknown as {
      applyFilter(event: Event): void;
      isPersonListCurrent(): boolean;
    };
    const input = fixture.nativeElement.querySelector('.search-input') as HTMLInputElement;
    input.value = 'G2';
    view.applyFilter({ target: input } as unknown as Event);
    pending.next({
      data: [{
        id: 1, code: 'P1', group: 'G1', login: 'login'
      }],
      total: 130
    });
    pending.complete();
    fixture.detectChanges();
    expect(component.isLoading()).toBe(false);
    expect(component.isSearching()).toBe(true);
    expect(view.isPersonListCurrent()).toBe(false);
    expect(fixture.nativeElement.querySelector('.delete-mode-toggle').disabled).toBe(true);
    controls.setDeleteMode(true);
    controls.allPages.set(true);
    controls.wholeGroups.set(true);
    controls.previewPersons();
    controls.wholeGroups.set(false);
    controls.previewPersons();
    expect(results.previewDeleteTestResults).not.toHaveBeenCalled();

    component.createTestResultsList(0, 50, 'G2');
    expect(view.isPersonListCurrent()).toBe(false);
    latest.next({
      data: [{
        id: 2, code: 'P2', group: 'G2', login: 'login'
      }],
      total: 65
    });
    latest.complete();
    fixture.detectChanges();
    expect(view.isPersonListCurrent()).toBe(true);
    expect(component.isSearching()).toBe(false);
    controls.allPages.set(true);
    controls.wholeGroups.set(true);
    controls.previewPersons();
    expect(results.previewDeleteTestResults).toHaveBeenLastCalledWith(1, { scope: 'filteredGroups', searchText: 'G2' });
    controls.wholeGroups.set(false);
    controls.previewPersons();
    expect(results.previewDeleteTestResults).toHaveBeenLastCalledWith(1, { scope: 'filteredPersons', searchText: 'G2' });
  });

  it('cancels a queued filter on clear and can reapply the previous filter', () => {
    jest.useFakeTimers();
    try {
      const results = TestBed.inject(TestResultService);
      jest.mocked(results.getTestResults).mockClear();
      const view = component as unknown as {
        applyFilter(event: Event): void;
        clearSearch(): void;
        isPersonListCurrent(): boolean;
      };
      const input = fixture.nativeElement.querySelector('.search-input') as HTMLInputElement;
      const type = (value: string) => {
        input.value = value;
        view.applyFilter({ target: input } as unknown as Event);
      };
      type('G1');
      jest.advanceTimersByTime(800);
      type('G2');
      view.clearSearch();
      jest.advanceTimersByTime(800);
      expect(results.getTestResults).toHaveBeenLastCalledWith(1, 0, 50, '');
      type('G1');
      jest.advanceTimersByTime(800);
      expect(jest.mocked(results.getTestResults).mock.calls.map(call => call[3])).toEqual(['G1', '', 'G1']);
      expect(view.isPersonListCurrent()).toBe(true);
    } finally {
      fixture.destroy();
      jest.useRealTimers();
    }
  });

  it('leaves an empty page unchecked', () => {
    const view = component as unknown as { isAllSelected(): boolean };
    expect(view.isAllSelected()).toBe(false);
  });

  it('renders delayed initial errors and retries through native zoneless notifications', async () => {
    fixture.destroy();
    const service = TestBed.inject(TestResultService);
    const first = new Subject<{ data: []; total: number }>();
    const retry = new Subject<{ data: { id: number; code: string; group: string; login: string }[]; total: number }>();
    jest.mocked(service.getTestResults).mockClear();
    jest.mocked(service.getTestResults).mockReturnValueOnce(first).mockReturnValueOnce(retry);
    fixture = TestBed.createComponent(TestResultsComponent);
    component = fixture.componentInstance;
    fixture.autoDetectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Testergebnisse werden geladen...');
    first.error(new Error('temporary failure'));
    await fixture.whenStable();
    const notice = fixture.nativeElement.querySelector('.test-results-load-error') as HTMLElement;
    expect(notice.textContent).toContain('Testergebnisse konnten nicht geladen werden.');
    expect(fixture.nativeElement.textContent).not.toContain('Keine Testergebnisse vorhanden');
    (notice.querySelector('button') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.test-results-load-error')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Testergebnisse werden geladen...');
    retry.next({
      data: [{
        id: 1, code: 'P1', group: 'G1', login: 'recovered-person'
      }],
      total: 1
    });
    retry.complete();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('recovered-person');
    expect(component.isLoading()).toBe(false);
    expect(component.testResultsLoadFailed()).toBe(false);
  });

  it('does not present a previous empty list as the outcome of a pending or failed search', async () => {
    fixture.autoDetectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.data-card .empty-state-container')).not.toBeNull();
    const response = new Subject<{ data: []; total: number }>();
    jest.mocked(TestBed.inject(TestResultService).getTestResults).mockReturnValueOnce(response);
    component.isSearching.set(true);
    component.createTestResultsList(0, 50, 'query');
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.data-card .empty-state-container')).toBeNull();
    response.error(new Error('search failed'));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.test-results-load-error')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.data-card .empty-state-container')).toBeNull();
    component.retryTestResultsLoad();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.test-results-load-error')).toBeNull();
    expect(fixture.nativeElement.querySelector('.data-card .empty-state-container')).not.toBeNull();
  });

  it('keeps the newest delayed search visible when the older request fails later', async () => {
    const older = new Subject<{ data: []; total: number }>();
    const latest = new Subject<{ data: { id: number; code: string; group: string; login: string }[]; total: number }>();
    jest.mocked(TestBed.inject(TestResultService).getTestResults).mockReturnValueOnce(older).mockReturnValueOnce(latest);
    fixture.autoDetectChanges();
    component.createTestResultsList(0, 50, 'older');
    component.createTestResultsList(0, 50, 'latest');
    latest.next({
      data: [{
        id: 2, code: 'P2', group: 'G1', login: 'current-person'
      }],
      total: 1
    });
    latest.complete();
    await fixture.whenStable();
    older.error(new Error('obsolete failure'));
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('current-person');
    expect(fixture.nativeElement.querySelector('.test-results-load-error')).toBeNull();
    expect(component.isLoading()).toBe(false);
  });

  it('cancels the pending person list across a workspace change and return', async () => {
    const response = new Subject<{ data: []; total: number }>();
    jest.mocked(TestBed.inject(TestResultService).getTestResults).mockReturnValueOnce(response);
    component.createTestResultsList();
    appService.selectedWorkspaceId = 2;
    appService.selectedWorkspaceId$.next(2);
    appService.selectedWorkspaceId = 1;
    appService.selectedWorkspaceId$.next(1);
    expect(response.observed).toBe(false);
    response.next({ data: [], total: 10 });
    await fixture.whenStable();
    expect(component.totalRecords()).toBe(0);
    expect(component.testResultsLoadFailed()).toBe(false);
  });

  it('shows an initial load error and reloads results through the visible retry action', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getTestResults: jest.Mock;
    };
    fixture.destroy();
    testResultService.getTestResults.mockClear();
    testResultService.getTestResults.mockReturnValueOnce(
      throwError(() => new Error('temporary failure'))
    );
    fixture = TestBed.createComponent(TestResultsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    expect(component.isLoading()).toBe(false);
    expect(component.dataSource).toBeUndefined();
    expect(component.testResultsLoadFailed()).toBe(true);
    const errorNotice: HTMLElement = fixture.nativeElement.querySelector('.test-results-load-error');
    expect(errorNotice.textContent).toContain('Testergebnisse konnten nicht geladen werden.');
    expect(fixture.nativeElement.textContent).not.toContain('Keine Testergebnisse vorhanden');
    const retryButton = errorNotice.querySelector('button') as HTMLButtonElement;
    expect(retryButton.textContent).toContain('Wiederholen');

    const retryResponse = new Subject<{
      data: { id: number; code: string; group: string; login: string }[];
      total: number;
    }>();
    testResultService.getTestResults.mockReturnValueOnce(retryResponse);
    retryButton.click();
    fixture.detectChanges();

    expect(testResultService.getTestResults).toHaveBeenNthCalledWith(2, 1, 0, 50, '');
    expect(component.isLoading()).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Testergebnisse werden geladen...');
    expect(fixture.nativeElement.textContent).not.toContain('Keine Testergebnisse vorhanden');

    retryResponse.next({
      data: [{
        id: 1,
        code: 'P1',
        group: 'G1',
        login: 'person-1'
      }],
      total: 1
    });
    retryResponse.complete();
    fixture.detectChanges();

    expect(component.isLoading()).toBe(false);
    expect(component.testResultsLoadFailed()).toBe(false);
    expect(component.dataSource.data).toHaveLength(1);
    expect(component.totalRecords()).toBe(1);
    expect(fixture.nativeElement.querySelector('.test-results-load-error')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('person-1');
  });

  it('ends a failed search without replacing existing results and permits a retry', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getTestResults: jest.Mock;
    };
    testResultService.getTestResults.mockReturnValueOnce(of({
      data: [{
        id: 1,
        code: 'P1',
        group: 'G1',
        login: 'person-1'
      }],
      total: 1
    }));
    component.createTestResultsList();
    const previousDataSource = component.dataSource;
    testResultService.getTestResults.mockReturnValueOnce(
      throwError(() => new Error('temporary failure'))
    );
    component.isSearching.set(true);

    component.createTestResultsList(0, 50, 'person');

    expect(component.isLoading()).toBe(false);
    expect(component.isSearching()).toBe(false);
    expect(component.testResultsLoadFailed()).toBe(true);
    expect(component.dataSource).toBe(previousDataSource);
    expect(component.totalRecords()).toBe(1);

    testResultService.getTestResults.mockReturnValueOnce(of({ data: [], total: 0 }));
    component.retryTestResultsLoad();

    expect(testResultService.getTestResults).toHaveBeenLastCalledWith(1, 0, 50, 'person');
    expect(component.testResultsLoadFailed()).toBe(false);
    expect(component.dataSource.data).toEqual([]);
    expect(component.totalRecords()).toBe(0);
  });

  it.each(['before', 'after'])(
    'ignores an older search error arriving %s the latest search succeeds',
    errorOrder => {
      const testResultService = TestBed.inject(TestResultService) as unknown as {
        getTestResults: jest.Mock;
      };
      const olderResponse = new Subject<{ data: []; total: number }>();
      const latestResponse = new Subject<{
        data: { id: number; code: string; group: string; login: string }[];
        total: number;
      }>();
      testResultService.getTestResults
        .mockReturnValueOnce(olderResponse)
        .mockReturnValueOnce(latestResponse);
      component.createTestResultsList(0, 50, 'older');
      component.isSearching.set(true);
      component.createTestResultsList(0, 50, 'latest');

      if (errorOrder === 'before') {
        olderResponse.error(new Error('outdated failure'));
        expect(component.isLoading()).toBe(true);
        expect(component.isSearching()).toBe(true);
        expect(component.testResultsLoadFailed()).toBe(false);
      }
      latestResponse.next({
        data: [{
          id: 2, code: 'P2', group: 'G2', login: 'latest-person'
        }],
        total: 1
      });
      latestResponse.complete();
      if (errorOrder === 'after') {
        olderResponse.error(new Error('outdated failure'));
      }
      fixture.detectChanges();

      expect(component.isLoading()).toBe(false);
      expect(component.isSearching()).toBe(false);
      expect(component.testResultsLoadFailed()).toBe(false);
      expect(component.dataSource.data[0].login).toBe('latest-person');
      expect(component.totalRecords()).toBe(1);
      expect(fixture.nativeElement.querySelector('.test-results-load-error')).toBeNull();
      expect(fixture.nativeElement.textContent).toContain('latest-person');
    }
  );

  it('preserves the latest search failure when an older search succeeds later', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getTestResults: jest.Mock;
    };
    const olderResponse = new Subject<{
      data: { id: number; code: string; group: string; login: string }[];
      total: number;
    }>();
    const latestResponse = new Subject<{ data: []; total: number }>();
    const previousDataSource = component.dataSource;
    testResultService.getTestResults
      .mockReturnValueOnce(olderResponse)
      .mockReturnValueOnce(latestResponse);
    component.createTestResultsList(0, 50, 'older');
    component.createTestResultsList(0, 50, 'latest');
    latestResponse.error(new Error('current failure'));

    olderResponse.next({
      data: [{
        id: 1, code: 'P1', group: 'G1', login: 'outdated-person'
      }],
      total: 1
    });
    olderResponse.complete();
    fixture.detectChanges();

    expect(component.dataSource).toBe(previousDataSource);
    expect(component.totalRecords()).toBe(0);
    expect(component.testResultsLoadFailed()).toBe(true);
    expect(fixture.nativeElement.querySelector('.test-results-load-error')).not.toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('outdated-person');
    component.retryTestResultsLoad();
    expect(testResultService.getTestResults).toHaveBeenLastCalledWith(1, 0, 50, 'latest');
  });

  it.each(['success', 'error'])(
    'ignores a pending request %s after switching workspaces',
    outcome => {
      const testResultService = TestBed.inject(TestResultService) as unknown as {
        getTestResults: jest.Mock;
      };
      const pendingResponse = new Subject<{ data: []; total: number }>();
      const previousDataSource = component.dataSource;
      testResultService.getTestResults.mockReturnValueOnce(pendingResponse);
      component.createTestResultsList();
      appService.selectedWorkspaceId = 2;

      if (outcome === 'success') {
        pendingResponse.next({ data: [], total: 10 });
        pendingResponse.complete();
      } else {
        pendingResponse.error(new Error('previous workspace failure'));
      }

      expect(component.dataSource).toBe(previousDataSource);
      expect(component.totalRecords()).toBe(0);
      expect(component.testResultsLoadFailed()).toBe(false);
      expect(component.isLoading()).toBe(true);
    }
  );

  it.each(['success', 'error'])(
    'ignores a pending request %s after destroying the component',
    outcome => {
      const testResultService = TestBed.inject(TestResultService) as unknown as {
        getTestResults: jest.Mock;
      };
      const pendingResponse = new Subject<{ data: []; total: number }>();
      const previousDataSource = component.dataSource;
      testResultService.getTestResults.mockReturnValueOnce(pendingResponse);
      component.createTestResultsList();
      fixture.destroy();

      if (outcome === 'success') {
        pendingResponse.next({ data: [], total: 10 });
        pendingResponse.complete();
      } else {
        pendingResponse.error(new Error('late failure'));
      }

      expect(component.dataSource).toBe(previousDataSource);
      expect(component.totalRecords()).toBe(0);
      expect(component.testResultsLoadFailed()).toBe(false);
      expect(component.isLoading()).toBe(true);
    }
  );

  it.each(['pending', 'failed'])(
    'loads the flat table independently of a %s initial person-list request',
    async personListState => {
      const testResultService = TestBed.inject(TestResultService) as unknown as {
        getTestResults: jest.Mock;
        getFlatResponses: jest.Mock;
      };
      fixture.destroy();
      const pendingResponse = new Subject<{ data: []; total: number }>();
      testResultService.getTestResults.mockReturnValueOnce(pendingResponse);
      fixture = TestBed.createComponent(TestResultsComponent);
      component = fixture.componentInstance;
      fixture.detectChanges();
      if (personListState === 'failed') {
        pendingResponse.error(new Error('person-list failure'));
        fixture.detectChanges();
      }
      expect(component.dataSource).toBeUndefined();

      const viewToggle = Array.from(
        fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>
      ).find(button => button.textContent?.includes('Tabellenansicht')) as HTMLButtonElement;
      viewToggle.click();
      fixture.detectChanges();

      await fixture.whenStable();
      expect(component.isTableView()).toBe(true);
      expect(fixture.nativeElement.querySelector('coding-box-test-results-flat-table')).not.toBeNull();
      expect(testResultService.getFlatResponses).toHaveBeenCalledWith(
        1, expect.objectContaining({ page: 1, limit: 100 }), { suppressGlobalHttpError: true }
      );
      expect(fixture.nativeElement.querySelector('.test-results-load-error')).toBeNull();
      expect(fixture.nativeElement.textContent).not.toContain('Testergebnisse werden geladen...');
      expect(fixture.nativeElement.textContent).not.toContain('Keine Testergebnisse vorhanden');

      viewToggle.click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('coding-box-test-results-flat-table')).toBeNull();
      if (personListState === 'failed') {
        expect(fixture.nativeElement.querySelector('.test-results-load-error')).not.toBeNull();
      } else {
        expect(fixture.nativeElement.textContent).toContain('Testergebnisse werden geladen...');
        pendingResponse.complete();
      }
    }
  );

  it('should not load log anomaly summary automatically on init', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getLogAnomalySummary: jest.Mock;
    };

    expect(testResultService.getLogAnomalySummary).not.toHaveBeenCalled();
    expect(component.logAnomalySummaryRequested()).toBe(false);
  });

  it('should load the workspace regex setting for the flat table', () => {
    expect(component.enableRegexSearch()).toBe(true);
  });

  it('should not show manual coding status controls on the test results page', () => {
    (component as unknown as {
      setAutoRefreshCodingStatus: (enabled: boolean) => void;
    }).setAutoRefreshCodingStatus(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain(
      'Kodierstatus wird manuell aktualisiert'
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      'test-results-page.coding-status.manual-title'
    );
  });

  it('starts collapsed and keeps the requested log summary across toggles', () => {
    const service = TestBed.inject(TestResultService);
    statisticsFacade().setShowTestResultsLogAnomalies(true);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const panel = root.querySelector<HTMLDetailsElement>('details.log-quality-card')!;
    const header = panel.querySelector('summary')!;
    expect(panel.open).toBe(false);
    header.click();
    expect(panel.open).toBe(true);
    expect(service.getLogAnomalySummary).not.toHaveBeenCalled();

    panel.querySelector<HTMLButtonElement>('.log-quality-note button')!.click();
    fixture.detectChanges();
    expect(service.getLogAnomalySummary).toHaveBeenCalledWith(1, expect.objectContaining({
      longLoadingThresholdMs: '30000', repeatedStartThreshold: '3'
    }));
    header.click();
    expect(panel.open).toBe(false);
    header.click();
    expect(panel.querySelector('.log-quality-grid')).not.toBeNull();
    expect(service.getLogAnomalySummary).toHaveBeenCalledTimes(1);

    jest.mocked(TestBed.inject(WorkspaceSettingsService).getShowTestResultsLogAnomalies)
      .mockReturnValue(of(true));
    appService.selectedWorkspaceId = 2;
    appService.selectedWorkspaceId$.next(2);
    fixture.detectChanges();
    expect(root.querySelector<HTMLDetailsElement>('details.log-quality-card')!.open).toBe(false);
    expect(component.logAnomalySummary()).toBeNull();
    expect(component.logAnomalySummaryRequested()).toBe(false);
  });

  it('keeps thresholds in sync without storage and cancels outdated summary and detail requests', () => {
    const stats = statisticsFacade();
    const service = jest.mocked(TestBed.inject(TestResultService));
    const prefs = fixture.debugElement.injector.get(TestResultsTablePreferences);
    const save = (ms: number) => prefs.save({
      ...prefs.value(),
      focusLostThresholdMs: ms,
      sessionBrowsersAllowlist: [],
      sessionOsAllowlist: [],
      sessionScreensAllowlist: []
    });
    const storage = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    try {
      stats.setShowTestResultsLogAnomalies(true);
      save(400000);
      expect(service.getLogAnomalySummary).not.toHaveBeenCalled();
      const pending = new Subject<never>();
      service.getLogAnomalySummary.mockReturnValueOnce(pending);
      stats.loadLogAnomalySummary();
      expect(pending.observed).toBe(true);
      save(600000);
      expect(pending.observed).toBe(false);
      expect(service.getLogAnomalySummary).toHaveBeenLastCalledWith(1, expect.objectContaining({ focusLostThresholdMs: '600000' }));
      save(600000);
      expect(service.getLogAnomalySummary).toHaveBeenCalledTimes(2);
      const detail = new Subject<never>();
      service.getLogAnomalyDetails.mockReturnValueOnce(detail);
      (component as unknown as { openLogAnomalyDetailsDialog(filter: string): void }).openLogAnomalyDetailsDialog('focus_lost_long');
      expect(service.getLogAnomalyDetails).toHaveBeenCalledWith(1, expect.objectContaining({ focusLostThresholdMs: '600000' }));
      expect(detail.observed).toBe(true);
      save(300000);
      expect(detail.observed).toBe(false);
      stats.setShowTestResultsLogAnomalies(false);
      save(400000);
      expect(service.getLogAnomalySummary).toHaveBeenCalledTimes(3);
    } finally {
      storage.mockRestore();
    }
  });

  it('should hide log quality when disabled by workspace setting', () => {
    expect(component.showTestResultsLogAnomalies()).toBe(false);
    expect(fixture.nativeElement.querySelector('.log-quality-card')).toBeNull();
  });

  it('should use centralized DERIVE_ERROR tooltip text', () => {
    expect(component.getResponseStatusTooltip('DERIVE_ERROR'))
      .toBe('DERIVE_ERROR bedeutet: Ableitung/Solver fehlgeschlagen, z. B. Typkonflikt im Kodierschema. Keine inhaltlich falsche Antwort.');
  });

  it('should show clearer overview labels and formatted counts without translating technical statuses', () => {
    statisticsFacade().acceptWorkspaceOverview({
      testPersons: 135,
      testGroups: 6,
      uniqueBooklets: 48,
      uniqueUnits: 338,
      uniqueResponses: 63653,
      responseStatusCounts: {
        DISPLAYED: 40962,
        VALUE_CHANGED: 16681,
        NOT_REACHED: 3726,
        UNSET: 2284
      },
      sessionBrowserCounts: {},
      sessionOsCounts: {},
      sessionScreenCounts: {}
    });

    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Testergebnis-Übersicht');
    expect(text).toContain('Verschiedene Aufgaben');
    expect(text).toContain('Verschiedene Testhefte');
    expect(text).toContain('Antwortwerte gesamt');
    expect(text).toMatch(/63[.,]653/);
    expect(text).toContain('DISPLAYED');
    expect(text).toMatch(/64[.,]4%/);
    expect(text).not.toContain('Angezeigt');
  });

  it('should open the flat table filtered by the selected technical response status', () => {
    statisticsFacade().acceptWorkspaceOverview({
      testPersons: 135,
      testGroups: 6,
      uniqueBooklets: 48,
      uniqueUnits: 338,
      uniqueResponses: 63653,
      responseStatusCounts: {
        DISPLAYED: 40962
      },
      sessionBrowserCounts: {},
      sessionOsCounts: {},
      sessionScreenCounts: {}
    });
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const statusButton = Array.from(
      root.querySelectorAll('.status-chip') as NodeListOf<HTMLButtonElement>
    ).find(button => button.textContent?.includes('DISPLAYED')) as HTMLButtonElement;

    statusButton.click();

    expect(component.quickSearchTableFilters()).toEqual({ responseStatus: 'DISPLAYED' });
    expect(component.forceShowLogAnomalyTableColumn()).toBe(false);
    expect(component.isTableView()).toBe(true);
  });

  it('should show log quality when enabled by workspace setting', () => {
    statisticsFacade().setShowTestResultsLogAnomalies(true);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Technische Auffälligkeiten');
  });

  it('should reload workspace overview after deleting a unit', () => {
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    const unitService = TestBed.inject(UnitService) as unknown as {
      deleteUnit: jest.Mock;
    };
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getWorkspaceOverview: jest.Mock;
    };
    const testPersonCodingService = TestBed.inject(TestPersonCodingService) as unknown as {
      notifyTestResultsChanged: jest.Mock;
    };
    const unit = { id: 7, alias: 'Unit 7', name: 'Unit 7' };
    const booklet = { units: [unit] };

    testResultService.getWorkspaceOverview.mockClear();
    dialog.open.mockReturnValue({ afterClosed: () => of(true) });
    unitService.deleteUnit.mockReturnValue(of({
      success: true,
      report: { deletedUnit: 7, warnings: [] }
    }));

    component.deleteUnit(unit as never, booklet as never);

    expect(testResultService.getWorkspaceOverview).toHaveBeenCalledWith(1);
    expect(testPersonCodingService.notifyTestResultsChanged).toHaveBeenCalled();
  });

  it('updates derived unit order without mutating booklet snapshots', () => {
    const units = [
      { id: 7, alias: 'Z', name: 'Unit 7' },
      { id: 8, alias: '', name: 'A' }
    ];
    component.booklets.set([{ id: 1, name: 'Booklet', units }] as never);
    const originalBooklets = component.booklets();
    const unitOrder = computed(() => component.booklets().map(
      booklet => booklet.units.map(unit => unit.id)
    ));
    expect(unitOrder()).toEqual([[7, 8]]);

    component.sortBookletUnits();

    expect(unitOrder()).toEqual([[8, 7]]);
    expect(originalBooklets[0].units.map(unit => unit.id)).toEqual([7, 8]);
    expect(component.booklets()[0]).not.toBe(originalBooklets[0]);
    expect(component.booklets()[0].units).not.toBe(originalBooklets[0].units);
  });

  it('updates derived units after delayed deletion without mutating booklet snapshots', async () => {
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    const unitService = TestBed.inject(UnitService) as unknown as { deleteUnit: jest.Mock };
    const deleteResponse = new Subject<{
      success: boolean;
      report: { deletedUnit: number; warnings: string[] };
    }>();
    const unit = { id: 7, alias: 'Unit 7', name: 'Unit 7' };
    const booklet = {
      id: 1, name: 'Booklet 1', navigationStatus: 'incomplete', units: [unit, { id: 8, alias: 'Unit 8', name: 'Unit 8' }]
    };
    const otherBooklet = { id: 2, name: 'Booklet 2', units: [{ id: 9, alias: 'Unit 9', name: 'Unit 9' }] };
    TestBed.inject(TestResultService).getPersonTestResults = jest.fn().mockReturnValue(of([
      { ...booklet, navigationStatus: 'complete', units: [booklet.units[1]] }, otherBooklet
    ]));
    component.testPerson.set({
      id: 1, code: 'P1', group: 'G', login: 'L', uploaded_at: new Date()
    });
    component.booklets.set([booklet, otherBooklet] as never);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.incomplete-warning')).toBeTruthy();
    const originalBooklets = component.booklets();
    const unitIds = computed(() => component.booklets().map(
      current => current.units.map(currentUnit => currentUnit.id)
    ));
    expect(unitIds()).toEqual([[7, 8], [9]]);
    dialog.open.mockReturnValue({ afterClosed: () => of(true) });
    unitService.deleteUnit.mockReturnValue(deleteResponse.asObservable());

    component.deleteUnit(unit as never, booklet as never);
    await fixture.whenStable();
    expect(unitIds()).toEqual([[7, 8], [9]]);

    deleteResponse.next({ success: true, report: { deletedUnit: 7, warnings: [] } });
    deleteResponse.complete();
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.incomplete-warning')).toBeNull();
    expect(unitIds()).toEqual([[8], [9]]);
    expect(originalBooklets[0].units.map(current => current.id)).toEqual([7, 8]);
    expect(component.booklets()[0]).not.toBe(originalBooklets[0]);
    expect(component.booklets()[1]).toBe(originalBooklets[1]);
  });

  it('updates derived expanded responses without mutating response snapshots', () => {
    component.responses.set([
      { id: 13, variableid: 'VAR_1', expanded: false },
      { id: 14, variableid: 'VAR_2', expanded: false }
    ] as never);
    const originalResponses = component.responses();
    const expandedIds = computed(() => component.responses()
      .filter(response => response.expanded).map(response => response.id));
    expect(expandedIds()).toEqual([]);

    component.toggleResponseExpansion(13);
    const expandedResponses = component.responses();
    expect(expandedIds()).toEqual([13]);
    expect(originalResponses[0].expanded).toBe(false);
    expect(expandedResponses[1]).toBe(originalResponses[1]);

    component.toggleResponseExpansion(13);
    expect(expandedIds()).toEqual([]);
    expect(expandedResponses[0].expanded).toBe(true);
  });

  it('should reload workspace overview after deleting a response', () => {
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    const responseService = TestBed.inject(ResponseService) as unknown as {
      deleteResponse: jest.Mock;
    };
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getWorkspaceOverview: jest.Mock;
    };
    const testPersonCodingService = TestBed.inject(TestPersonCodingService) as unknown as {
      notifyTestResultsChanged: jest.Mock;
    };
    const response = { id: 13, variableid: 'VAR_1' };

    component.responses.set([response] as never);
    testResultService.getWorkspaceOverview.mockClear();
    dialog.open.mockReturnValue({ afterClosed: () => of(true) });
    responseService.deleteResponse.mockReturnValue(of({
      success: true,
      report: { deletedResponse: 13, warnings: [] }
    }));

    component.deleteResponse(response as never);

    expect(component.responses()).toEqual([]);
    expect(testResultService.getWorkspaceOverview).toHaveBeenCalledWith(1);
    expect(testPersonCodingService.notifyTestResultsChanged).toHaveBeenCalled();
  });

  it('clears selection without requesting workspace zero when the workspace is deselected', () => {
    const service = TestBed.inject(TestResultService) as unknown as { getTestResults: jest.Mock };
    service.getTestResults.mockClear(); appService.selectedWorkspaceId = 0; appService.selectedWorkspaceId$.next(0);
    expect(service.getTestResults).not.toHaveBeenCalled(); expect(component.selection.selected).toEqual([]);
    expect(component.dataSource.data).toEqual([]); expect(component.testPerson()).toBeNull();
  });

  it('clears old workspace rows and selection and blocks deletion until the new list is loaded', () => {
    const service = TestBed.inject(TestResultService) as unknown as { getTestResults: jest.Mock; previewDeleteTestResults: jest.Mock };
    const oldPerson = {
      id: 7, code: 'OLD', group: 'G1', login: 'L1', uploaded_at: new Date()
    };
    const newPerson = { ...oldPerson, id: 99, code: 'NEW' };
    service.getTestResults.mockReturnValueOnce(of({ data: [oldPerson], total: 1 }));
    component.createTestResultsList(0, 50, 'old filter');
    controls.setDeleteMode(true);
    controls.selection.select(component.dataSource.data[0]);
    component.testPerson.set(oldPerson);
    const pending = new Subject<{ data: typeof newPerson[]; total: number }>();
    service.getTestResults.mockReturnValueOnce(pending); service.previewDeleteTestResults = jest.fn().mockReturnValue(of(null));
    appService.selectedWorkspaceId = 2; appService.selectedWorkspaceId$.next(2);
    expect(component.selection.selected).toEqual([]); expect(component.dataSource.data).toEqual([]); expect(component.testPerson()).toBeNull();
    expect(service.getTestResults).toHaveBeenLastCalledWith(2, 0, 50, '');
    expect(controls.deleteMode()).toBe(false);
    controls.previewPersons(); expect(service.previewDeleteTestResults).not.toHaveBeenCalled();
    pending.next({ data: [newPerson], total: 1 }); pending.complete();
    controls.setDeleteMode(true);
    controls.selection.select(component.dataSource.data[0]);
    controls.previewPersons(); expect(service.previewDeleteTestResults).toHaveBeenCalledWith(2, { scope: 'persons', personIds: [99] });
  });

  it('should refresh overview and coding state after flat-table response deletion', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getWorkspaceOverview: jest.Mock;
      invalidateCache: jest.Mock;
    };
    const testPersonCodingService = TestBed.inject(TestPersonCodingService) as unknown as {
      notifyTestResultsChanged: jest.Mock;
    };

    testResultService.getWorkspaceOverview.mockClear();
    component.onFlatTableResponseDeleted();

    expect(testResultService.invalidateCache).toHaveBeenCalledWith(1);
    expect(testResultService.getWorkspaceOverview).toHaveBeenCalledWith(1);
    expect(testPersonCodingService.notifyTestResultsChanged).toHaveBeenCalled();
  });

  it('should not refresh coding state after flat-table deletion when auto refresh is disabled', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getWorkspaceOverview: jest.Mock;
      invalidateCache: jest.Mock;
    };
    const codingStatisticsService = TestBed.inject(CodingStatisticsService) as unknown as {
      getCodingFreshness: jest.Mock;
    };
    const testPersonCodingService = TestBed.inject(TestPersonCodingService) as unknown as {
      getAppliedResultsOverview: jest.Mock;
      notifyTestResultsChanged: jest.Mock;
    };

    codingStatisticsService.getCodingFreshness.mockClear();
    testPersonCodingService.getAppliedResultsOverview.mockClear();
    (component as unknown as {
      setAutoRefreshCodingStatus: (enabled: boolean) => void;
    }).setAutoRefreshCodingStatus(false);

    component.onFlatTableResponseDeleted();

    expect(testResultService.invalidateCache).toHaveBeenCalledWith(1);
    expect(testResultService.getWorkspaceOverview).toHaveBeenCalledWith(1);
    expect(codingStatisticsService.getCodingFreshness).not.toHaveBeenCalled();
    expect(testPersonCodingService.getAppliedResultsOverview).not.toHaveBeenCalled();
    expect(testPersonCodingService.notifyTestResultsChanged).toHaveBeenCalled();
  });

  it('should ignore stale manual coding status responses after status was cleared', () => {
    const codingStatisticsService = TestBed.inject(CodingStatisticsService) as unknown as {
      getCodingFreshness: jest.Mock;
    };
    const testPersonCodingService = TestBed.inject(TestPersonCodingService) as unknown as {
      getAppliedResultsOverview: jest.Mock;
    };
    const codingFreshness$ = new Subject<unknown>();
    const appliedResults$ = new Subject<unknown>();

    codingStatisticsService.getCodingFreshness.mockReturnValue(
      codingFreshness$.asObservable()
    );
    testPersonCodingService.getAppliedResultsOverview.mockReturnValue(
      appliedResults$.asObservable()
    );
    (component as unknown as {
      setAutoRefreshCodingStatus: (enabled: boolean) => void;
    }).setAutoRefreshCodingStatus(false);

    (component as unknown as {
      loadCodingFreshnessStatus: (options?: { force?: boolean }) => void;
    }).loadCodingFreshnessStatus({ force: true });
    component.onFlatTableResponseDeleted();
    codingFreshness$.next({ items: [] });
    codingFreshness$.complete();
    appliedResults$.next({ appliedResponses: 5 });
    appliedResults$.complete();

    expect(component.codingFreshnessSummary()).toBeNull();
    expect(component.manualAppliedResultsOverview()).toBeNull();
    expect(component.isLoadingCodingFreshnessStatus()).toBe(false);
    expect(component.isLoadingManualAppliedResultsOverview()).toBe(false);
  });

  it('should keep the last workspace overview while a reload has no result yet', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getWorkspaceOverview: jest.Mock;
    };
    const previousOverview = {
      testPersons: 47,
      testGroups: 2,
      uniqueBooklets: 47,
      uniqueUnits: 320,
      uniqueResponses: 10249,
      responseStatusCounts: {},
      sessionBrowserCounts: {},
      sessionOsCounts: {},
      sessionScreenCounts: {}
    };

    statisticsFacade().acceptWorkspaceOverview(previousOverview);
    testResultService.getWorkspaceOverview.mockReturnValue(of(null));

    (component as unknown as { loadWorkspaceOverview: () => void })
      .loadWorkspaceOverview();

    expect(component.overview()).toBe(previousOverview);
    expect(component.isLoadingOverview()).toBe(false);
  });

  it('should expose log anomaly summary load failures', () => {
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getLogAnomalySummary: jest.Mock;
    };

    statisticsFacade().setShowTestResultsLogAnomalies(true);
    statisticsFacade().acceptLogAnomalySummary({
      totalBooklets: 10,
      affectedBooklets: 1,
      criticalBooklets: 1,
      warningBooklets: 0,
      infoBooklets: 0,
      totalAnomalyRules: 1,
      totalAnomalyEvents: 1,
      byCode: { controller_error: 1 }
    });
    testResultService.getLogAnomalySummary.mockReturnValue(
      throwError(() => new Error('summary failed'))
    );

    (component as unknown as { loadLogAnomalySummary: () => void })
      .loadLogAnomalySummary();

    expect(component.logAnomalySummary()).toBeNull();
    expect(component.logAnomalySummaryLoadFailed()).toBe(true);
    expect(component.isLoadingLogAnomalySummary()).toBe(false);
    expect(component.logAnomalySummaryRequested()).toBe(true);
  });

  it('shows technical context separately even without review items and opens the corresponding filter', () => {
    const stats = statisticsFacade();
    stats.setShowTestResultsLogAnomalies(true);
    stats.acceptLogAnomalySummary({
      totalBooklets: 2,
      affectedBooklets: 0,
      criticalBooklets: 0,
      warningBooklets: 0,
      infoBooklets: 1,
      totalAnomalyRules: 1,
      totalAnomalyEvents: 1,
      byCode: { session_span_long: 1 }
    });
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const context = root.querySelector<HTMLDetailsElement>('.log-context')!;
    expect(context.open).toBe(false);
    expect(root.querySelector('.log-quality-actions')).toBeNull();
    context.querySelector('summary')!.click();
    context.querySelector('button')!.click();
    expect(TestBed.inject(TestResultService).getLogAnomalyDetails).toHaveBeenCalledWith(
      1, expect.objectContaining({ filter: 'session_span_long' })
    );
  });

  it('requests the first review page with the configured thresholds', () => {
    const stats = statisticsFacade();
    stats.setShowTestResultsLogAnomalies(true);
    stats.acceptLogAnomalySummary({
      totalBooklets: 2,
      affectedBooklets: 1,
      criticalBooklets: 1,
      warningBooklets: 0,
      infoBooklets: 1,
      totalAnomalyRules: 2,
      totalAnomalyEvents: 2,
      reviewWithResponses: 0,
      byCode: { controller_error: 1, connection_lost: 1, booklet_logs_missing: 1 }
    });
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('1 von 2 Testheften mit Heftprotokoll');
    expect(root.querySelector<HTMLButtonElement>('.log-quality-actions button:last-child')!.disabled).toBe(true);
    expect(root.querySelectorAll('.log-quality-details .log-anomaly-chip')).toHaveLength(1);
    expect(root.querySelectorAll('.log-context .log-anomaly-chip')).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('.log-quality-actions button')!.click();
    expect(TestBed.inject(TestResultService).getLogAnomalyDetails).toHaveBeenCalledWith(
      1, expect.objectContaining({
        limit: '50', offset: '0', filter: 'review', sessionSpanThresholdMs: '86400000'
      })
    );
  });

  it('should force the log anomaly table column for the dashboard table action', () => {
    statisticsFacade().setShowTestResultsLogAnomalies(true);
    component.forceShowLogAnomalyTableColumn.set(false);

    component.showLogAnomaliesInTable();

    expect(component.quickSearchTableFilters()).toEqual({ logAnomalies: 'review' });
    expect(component.forceShowLogAnomalyTableColumn()).toBe(true);
    expect(component.isTableView()).toBe(true);
  });

  it('should not force the log anomaly table column when workspace setting is disabled', () => {
    statisticsFacade().setShowTestResultsLogAnomalies(false);
    component.forceShowLogAnomalyTableColumn.set(false);

    component.showLogAnomaliesInTable();

    expect(component.quickSearchTableFilters()).toEqual({ logAnomalies: 'review' });
    expect(component.forceShowLogAnomalyTableColumn()).toBe(false);
    expect(component.isTableView()).toBe(true);
  });

  it('should open booklet replay in booklet-view mode with a clean hash URL', () => {
    const windowOpenSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
    const bookletReplay = {
      id: 0,
      name: 'BOOKLET_Ä',
      currentUnitIndex: 0,
      skippedUnits: 0,
      totalBookletUnits: 1,
      units: [
        {
          id: 1,
          name: 'UNIT_1',
          alias: 'Unit 1',
          bookletId: 0
        }
      ]
    };

    unitsReplayService.getUnitsFromFileUpload.mockReturnValue(of(bookletReplay));
    appService.createOwnToken.mockReturnValue(of('token'));
    component.testPerson.set({
      login: 'login',
      code: 'code',
      group: 'group'
    } as never);

    component.replayBooklet({ name: 'BOOKLET_Ä' } as never);

    expect(unitsReplayService.getUnitsFromFileUpload).toHaveBeenCalledWith(
      1,
      'BOOKLET_Ä',
      'login@code@group@BOOKLET_Ä'
    );
    expect(windowOpenSpy).toHaveBeenCalledWith(expect.any(String), '_blank');
    const openedUrl = windowOpenSpy.mock.calls[0][0] as string;
    expect(openedUrl).toContain('/#/replay/');
    expect(openedUrl).toContain('mode=booklet-view');
    expect(openedUrl).toContain('unitsData=');
    expect(openedUrl).not.toContain('#//replay');

    windowOpenSpy.mockRestore();
  });

  it('should open booklet replay for test persons without a code', () => {
    const windowOpenSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
    const bookletReplay = {
      id: 0,
      name: 'BOOKLET_A',
      currentUnitIndex: 0,
      skippedUnits: 0,
      totalBookletUnits: 1,
      units: [
        {
          id: 1,
          name: 'UNIT_1',
          alias: 'Unit 1',
          bookletId: 0
        }
      ]
    };

    unitsReplayService.getUnitsFromFileUpload.mockReturnValue(of(bookletReplay));
    appService.createOwnToken.mockReturnValue(of('token'));
    component.testPerson.set({
      login: 'login',
      code: '',
      group: 'group'
    } as never);

    component.replayBooklet({ name: 'BOOKLET_A' } as never);

    expect(unitsReplayService.getUnitsFromFileUpload).toHaveBeenCalledWith(
      1,
      'BOOKLET_A',
      'login@@group@BOOKLET_A'
    );
    expect(windowOpenSpy).toHaveBeenCalledWith(expect.any(String), '_blank');

    windowOpenSpy.mockRestore();
  });

  it('should show Testcenter import results when overview loads with zero delta', async () => {
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    const testResultService = TestBed.inject(TestResultService) as unknown as {
      getWorkspaceOverview: jest.Mock;
      invalidateCache: jest.Mock;
    };
    const progressClose = jest.fn();
    const overview = {
      testPersons: 45,
      testGroups: 2,
      uniqueBooklets: 47,
      uniqueUnits: 320,
      uniqueResponses: 10219,
      responseStatusCounts: {
        DISPLAYED: 7414,
        NOT_REACHED: 289,
        VALUE_CHANGED: 2298,
        UNSET: 218
      },
      sessionBrowserCounts: {},
      sessionOsCounts: {},
      sessionScreenCounts: {}
    };

    testResultService.getWorkspaceOverview.mockReturnValue(of(overview));
    dialog.open.mockImplementation((componentType: unknown) => {
      if (componentType === TestCenterImportComponent) {
        return {
          afterClosed: () => of({
            didImport: true,
            resultType: 'responses',
            importedResponses: true,
            importedLogs: true,
            uploadResult: {
              success: true,
              bookletsWithLogs: 5,
              totalBooklets: 8,
              issues: [],
              codingFreshness: {
                workspaceId: 1,
                currentRevision: 0,
                items: []
              }
            }
          })
        };
      }

      if (componentType === TestResultsImportProgressDialogComponent) {
        return { close: progressClose };
      }

      return { close: jest.fn(), afterClosed: () => of(undefined) };
    });

    await component.testCenterImport();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const resultCall = dialog.open.mock.calls.find(
      ([componentType]) => componentType === TestResultsUploadResultDialogComponent
    );

    expect(progressClose).toHaveBeenCalled();
    expect(resultCall).toBeTruthy();
    expect(resultCall?.[1]).toEqual(expect.objectContaining({
      data: expect.objectContaining({
        logMetricsScope: 'workspace',
        result: expect.objectContaining({
          logMetrics: expect.objectContaining({ bookletsWithLogs: 5, totalBooklets: 8 }),
          overviewPending: false,
          delta: expect.objectContaining({
            testPersons: 0,
            testGroups: 0,
            uniqueBooklets: 0,
            uniqueUnits: 0,
            uniqueResponses: 0
          }),
          responseStatusCounts: overview.responseStatusCounts
        })
      })
    }));
  });

  it.each(['destroy', 'workspace'])('cancels the initial Testcenter overview and never opens a late dialog on %s', async reason => {
    const reply = new Subject<unknown>();
    const service = TestBed.inject(TestResultService) as unknown as { getWorkspaceOverview: jest.Mock };
    service.getWorkspaceOverview.mockReturnValueOnce(reply);
    const pending = component.testCenterImport();
    expect(reply.observed).toBe(true);
    if (reason === 'destroy') fixture.destroy();
    if (reason === 'workspace') {
      appService.selectedWorkspaceId = 2;
      appService.selectedWorkspaceId$.next(2);
      appService.selectedWorkspaceId = 1;
      appService.selectedWorkspaceId$.next(1);
    }
    expect(reply.observed).toBe(false);
    reply.next({ testPersons: 12 });
    await pending;
    expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
  });

  it('cancels the post-import overview and closes progress without opening late results', async () => {
    const service = TestBed.inject(TestResultService) as unknown as { getWorkspaceOverview: jest.Mock };
    const initial = {
      testPersons: 1,
      testGroups: 1,
      uniqueBooklets: 1,
      uniqueUnits: 1,
      uniqueResponses: 1,
      responseStatusCounts: {},
      sessionBrowserCounts: {},
      sessionOsCounts: {},
      sessionScreenCounts: {}
    };
    const reply = new Subject<unknown>();
    const closed = new Subject<unknown>();
    const progressClose = jest.fn();
    const importClose = jest.fn();
    service.getWorkspaceOverview.mockReturnValueOnce(of(initial)).mockReturnValue(reply);
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    dialog.open.mockImplementation((componentType: unknown) => {
      if (componentType === TestCenterImportComponent) return { close: importClose, afterClosed: () => closed };
      if (componentType === TestResultsImportProgressDialogComponent) return { close: progressClose };
      return { close: jest.fn() };
    });
    await component.testCenterImport();
    closed.next({ didImport: true, resultType: 'responses' });
    expect(reply.observed).toBe(true);
    fixture.destroy();
    expect(reply.observed).toBe(false);
    reply.next(initial);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(progressClose).toHaveBeenCalledTimes(1);
    expect(dialog.open.mock.calls.some(([type]) => type === TestResultsUploadResultDialogComponent)).toBe(false);
  });

  it('should ignore zero-count coding freshness rows in the overview banner', () => {
    statisticsFacade().acceptImportedFreshness({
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
    });

    expect(component.codingFreshnessWarnings()).toEqual([]);
    expect(component.hasCodingFreshnessWarning()).toBe(false);
    expect(component.codingFreshnessBannerTitle).toBe('Kodierstand aktuell');
  });

  it('shows an import result even when all post-import overview requests never respond', async () => {
    const dialog = TestBed.inject(MatDialog) as unknown as { open: jest.Mock };
    const service = TestBed.inject(TestResultService) as unknown as { getWorkspaceOverview: jest.Mock };
    const progressClose = jest.fn();
    service.getWorkspaceOverview.mockReturnValueOnce(of({})).mockReturnValue(NEVER);
    const statistics = TestBed.inject(CodingStatisticsService) as unknown as { getCodingFreshness: jest.Mock };
    const coding = TestBed.inject(TestPersonCodingService) as unknown as { getAppliedResultsOverview: jest.Mock };
    statistics.getCodingFreshness.mockReturnValue(NEVER);
    coding.getAppliedResultsOverview.mockReturnValue(NEVER);
    dialog.open.mockImplementation((type: unknown) => {
      if (type === TestCenterImportComponent) {
        return {
          afterClosed: () => of({
            didImport: true,
            resultType: 'responses',
            importedResponses: true,
            uploadResult: { success: true, issues: [] }
          })
        };
      }
      if (type === TestResultsImportProgressDialogComponent) return { close: progressClose };
      return { close: jest.fn(), afterClosed: () => of(undefined) };
    });
    jest.useFakeTimers();
    try {
      await component.testCenterImport();
      await jest.advanceTimersByTimeAsync(31000);
      expect(progressClose).toHaveBeenCalled();
      const resultCall = dialog.open.mock.calls.find(([type]) => type === TestResultsUploadResultDialogComponent);
      expect(resultCall?.[1].data.result).toMatchObject({ overviewPending: true });
      expect(resultCall?.[1].data.manualAppliedResultsOverviewLoadFailed).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should show second auto-coding as waiting while manual coding results are still open', () => {
    statisticsFacade().acceptImportedFreshness({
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
    statisticsFacade().acceptImportedManualOverview({
      overview: {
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
      },
      loadFailed: statisticsFacade().manualAppliedResultsOverviewLoadFailed()
    });

    expect(component.hasCodingFreshnessWarning()).toBe(true);
    expect(component.codingFreshnessWarnings()).toEqual([]);
    expect(component.codingFreshnessDisplayWarnings()).toHaveLength(1);
    expect(component.codingFreshnessBannerTitle).toBe('Manuelle Kodierung abschließen');
    expect(component.codingFreshnessSummaryText).toContain('Auto-Coding 2 ist der nächste Schritt');
    expect(component.codingFreshnessSummaryText).toContain('461 manuelle Kodierergebnisse offen');
    expect(component.getCodingFreshnessChipLabel(component.codingFreshnessDisplayWarnings()[0])).toBe(
      'Auto-Coding 2: 671 Aufgabenbearbeitungen wartet'
    );
    expect(component.codingFreshnessActionLabel()).toBe('Manuelle Kodierung öffnen');
  });

  it('should hide second auto-coding while the manual coding status is still loading', () => {
    statisticsFacade().acceptImportedFreshness({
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
    statisticsFacade().acceptImportedManualOverview({
      overview: {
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
      },
      loadFailed: statisticsFacade().manualAppliedResultsOverviewLoadFailed()
    });
    statisticsFacade().acceptImportedManualOverview({ overview: statisticsFacade().manualAppliedResultsOverview(), loadFailed: false });
    jest.spyOn(TestBed.inject(TestPersonCodingService), 'getAppliedResultsOverview').mockReturnValueOnce(new Subject<never>());
    statisticsFacade().loadCodingFreshnessStatus();

    expect(component.hasCodingFreshnessWarning()).toBe(false);
    expect(component.codingFreshnessWarnings()).toEqual([]);
    expect(component.codingFreshnessDisplayWarnings()).toEqual([]);
  });

  it('should show second auto-coding as actionable once manual coding is complete', () => {
    statisticsFacade().acceptImportedFreshness({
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
    statisticsFacade().acceptImportedManualOverview({
      overview: {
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
      },
      loadFailed: statisticsFacade().manualAppliedResultsOverviewLoadFailed()
    });

    expect(component.codingFreshnessWarnings()).toHaveLength(1);
    expect(component.codingFreshnessBannerTitle).toBe('Auto-Coding starten');
    expect(component.codingFreshnessSummaryText).toBe(
      '671 Aufgabenbearbeitungen benötigen Auto-Coding 2. ' +
      'Dabei werden 5098 Antwortwerte berücksichtigt.'
    );
    expect(component.codingFreshnessActionLabel()).toBe('Auto-Coding öffnen');
  });

  it('should keep earlier auto-coding warnings actionable while second auto-coding waits', () => {
    statisticsFacade().acceptImportedFreshness({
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
    statisticsFacade().acceptImportedManualOverview({
      overview: {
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
      },
      loadFailed: statisticsFacade().manualAppliedResultsOverviewLoadFailed()
    });

    expect(component.codingFreshnessWarnings()).toEqual([
      expect.objectContaining({ version: 'v1' })
    ]);
    expect(component.codingFreshnessBannerTitle).toBe('Auto-Coding starten');
    expect(component.codingFreshnessSummaryText).toBe(
      '10 Aufgabenbearbeitungen benötigen Auto-Coding 1. ' +
      'Dabei werden 50 Antwortwerte berücksichtigt.'
    );
    expect(component.codingFreshnessActionLabel()).toBe('Auto-Coding öffnen');
  });
  it.each(['booklet', 'unit'].flatMap(kind => ['destroy', 'workspace'].flatMap(end => ['success', 'error'].map(outcome => ({ kind, end, outcome })))))('ignores delayed $kind $outcome after $end', async ({ kind, end, outcome }) => {
    const response = new Subject<unknown>();
    const files = TestBed.inject(FileService) as unknown as { getBookletInfo: jest.Mock; getUnitInfo: jest.Mock };
    files.getBookletInfo.mockReturnValue(response);
    files.getUnitInfo.mockReturnValue(response);
    component.selectedUnit.set({ id: 10, name: 'UNIT' } as NonNullable<ReturnType<TestResultsComponent['selectedUnit']>>);
    const snack = TestBed.inject(MatSnackBar).open as jest.Mock;
    snack.mockClear();
    if (kind === 'booklet') component.openBookletInfo('BOOKLET');
    else component.openUnitInfoForSelectedUnit();
    const loading = snack.mock.results[0].value;
    if (end === 'destroy') fixture.destroy();
    else appService.selectedWorkspaceId = 2;
    if (outcome === 'error') response.error(new Error('Synthetic error'));
    else { response.next({}); response.complete(); }
    await fixture.whenStable();
    expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
    expect(snack).toHaveBeenCalledTimes(1);
    expect(loading.dismiss).toHaveBeenCalled();
  });
});
