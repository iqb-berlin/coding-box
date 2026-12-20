import { provideZonelessChangeDetection, SimpleChange } from '@angular/core';
import { delay } from 'rxjs/operators';
import {
  ComponentFixture, TestBed
} from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, of, throwError } from 'rxjs';
import de from '../../../../assets/i18n/de.json';
import { FileService } from '../../../shared/services/file/file.service';
import { UnitNoteService } from '../../../shared/services/unit/unit-note.service';
import { CodingStatisticsService } from '../../../coding/services/coding-statistics.service';
import { ResponseService } from '../../../shared/services/response/response.service';
import { AppService } from '../../../core/services/app.service';
import {
  FlatResponseFilterOptionsResponse,
  FlatResponseFrequenciesResponse,
  FlatTestResultResponsesResponse,
  TestResultService
} from '../../../shared/services/test-result/test-result.service';
import { TestResultsTablePreferences } from './test-results-table-preferences.service';
import { TestResultsFlatTableComponent } from './test-results-flat-table.component';
import { UnitNoteDto } from '../../../../../../../api-dto/unit-notes/unit-note.dto';

describe('TestResultsFlatTableComponent', () => {
  let fixture: ComponentFixture<TestResultsFlatTableComponent>;
  let component: TestResultsFlatTableComponent;
  let snackBar: { open: jest.Mock };
  let testResultService: {
    getFlatResponses: jest.Mock;
    getPersonTestResults: jest.Mock;
    getFlatResponseFilterOptions: jest.Mock;
    getFlatResponseFrequencies: jest.Mock;
    workspaceCacheInvalidated$: Subject<number>;
  };
  const emptyFilterOptions = {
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
  };

  beforeEach(async () => {
    snackBar = {
      open: jest.fn().mockReturnValue({ dismiss: jest.fn() })
    };
    testResultService = {
      getPersonTestResults: jest.fn().mockReturnValue(of([{ name: 'BOOKLET', units: [{ id: 10, name: 'UNIT' }] }])),
      getFlatResponses: jest.fn().mockReturnValue(of({
        data: [],
        total: 0,
        page: 1,
        limit: 100
      })),
      getFlatResponseFilterOptions: jest.fn().mockReturnValue(of(emptyFilterOptions)),
      getFlatResponseFrequencies: jest.fn().mockReturnValue(of({})),
      workspaceCacheInvalidated$: new Subject<number>()
    };

    await TestBed.configureTestingModule({
      imports: [
        TestResultsFlatTableComponent,
        TranslateModule.forRoot()
      ],
      providers: [
        TestResultsTablePreferences,
        provideZonelessChangeDetection(),
        { provide: FileService, useValue: { getBookletInfo: jest.fn().mockReturnValue(of({})), getUnitInfo: jest.fn().mockReturnValue(of({})) } },
        {
          provide: UnitNoteService,
          useValue: {
            getUnitNotes: jest.fn().mockReturnValue(of([])),
            getNotesForMultipleUnits: jest.fn().mockReturnValue(of({}))
          }
        },
        {
          provide: CodingStatisticsService,
          useValue: { getReplayUrl: jest.fn().mockReturnValue(of(null)) }
        },
        {
          provide: ResponseService,
          useValue: { deleteResponse: jest.fn().mockReturnValue(of({ success: true })) }
        },
        {
          provide: AppService,
          useValue: {
            selectedWorkspaceId: 1,
            selectedWorkspaceId$: new Subject<number>(),
            createOwnToken: jest.fn().mockReturnValue(of('token'))
          }
        },
        { provide: TestResultService, useValue: testResultService },
        {
          provide: MatSnackBar,
          useValue: snackBar
        },
        { provide: MatDialog, useValue: { open: jest.fn() } }
      ]
    }).compileComponents();

    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('de', de, true);
    translate.use('de');

    fixture = TestBed.createComponent(TestResultsFlatTableComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('explains missing answer rows only while the critical filter is active', async () => {
    await fixture.whenStable();
    component.mediaFilters.set(['logCritical']);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Kritische Testhefte ohne Antwortzeilen');
    component.mediaFilters.set(['logReloads']);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Kritische Testhefte ohne Antwortzeilen');
  });

  it('uses translated table labels, empty state and action descriptions', async () => {
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('probe', {
      'test-results-table': {
        title: 'Responses', empty: 'No matches', 'reset-filters': 'Reset filters'
      }
    });
    translate.use('probe');
    fixture.autoDetectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('h2').textContent).toBe('Responses');
    expect(fixture.nativeElement.textContent).toContain('No matches');
    expect(fixture.nativeElement.querySelector('button[aria-label="Reset filters"]')).not.toBeNull();
  });

  it.each(['success', 'error'])('keeps current-page note markers after a late previous-page %s', outcome => {
    const oldNotes = new Subject<Record<number, UnitNoteDto[]>>();
    const currentNotes = new Subject<Record<number, UnitNoteDto[]>>();
    const notesService = jest.spyOn(TestBed.inject(UnitNoteService), 'getNotesForMultipleUnits')
      .mockReturnValueOnce(oldNotes)
      .mockReturnValueOnce(currentNotes);
    const page = (unitId: number) => ({
      data: [{
        bookletId: unitId,
        responseId: unitId,
        unitId,
        personId: unitId,
        code: 'person',
        group: '',
        login: '',
        booklet: '',
        unit: '',
        response: '',
        responseStatus: '',
        responseValue: '',
        tags: [],
        logAnomalies: []
      }],
      total: 2,
      page: unitId,
      limit: 1
    });
    testResultService.getFlatResponses
      .mockReturnValueOnce(of(page(1)))
      .mockReturnValueOnce(of(page(2)));
    component.ngOnInit();
    component.onFlatPaginatorChange({
      length: 2, pageIndex: 1, pageSize: 1, previousPageIndex: 0
    });
    expect(notesService.mock.calls.map(call => call[1])).toEqual([[1], [2]]);

    currentNotes.next({
      2: [{
        id: 2, unitId: 2, note: 'Current page', createdAt: new Date(), updatedAt: new Date()
      }]
    });
    const view = component as unknown as { hasNotesForRow(row: { unitId: number }): boolean };
    expect(view.hasNotesForRow({ unitId: 2 })).toBe(true);

    if (outcome === 'success') oldNotes.next({});
    else oldNotes.error(new Error('Previous page failed'));

    expect(component.flatData()[0].unitId).toBe(2);
    expect(view.hasNotesForRow({ unitId: 2 })).toBe(true);
    expect(oldNotes.observed).toBe(false);
  });

  it.each(['filter', 'empty-page', 'workspace', 'destroy'])('cancels pending note markers on %s', change => {
    const notes = new Subject<Record<number, UnitNoteDto[]>>();
    jest.spyOn(TestBed.inject(UnitNoteService), 'getNotesForMultipleUnits').mockReturnValue(notes);
    testResultService.getFlatResponses.mockReturnValueOnce(of({
      data: [{ unitId: 1 }], total: 1, page: 1, limit: 100
    }));
    component.ngOnInit();
    expect(notes.observed).toBe(true);

    if (change === 'filter') component.onFlatFilterChanged();
    if (change === 'empty-page') {
      component.onFlatPaginatorChange({
        length: 1, pageIndex: 1, pageSize: 100, previousPageIndex: 0
      });
    }
    if (change === 'workspace') {
      const app = TestBed.inject(AppService);
      app.selectedWorkspaceId = 2;
      (app.selectedWorkspaceId$ as Subject<number>).next(2);
    }
    if (change === 'destroy') fixture.destroy();

    expect(notes.observed).toBe(false);
  });

  it.each(['notes', 'frequencies'])('renders delayed %s without another user action', async kind => {
    const notes = new Subject<Record<number, UnitNoteDto[]>>();
    const frequencies = new Subject<FlatResponseFrequenciesResponse>();
    jest.spyOn(TestBed.inject(UnitNoteService), 'getNotesForMultipleUnits').mockReturnValue(notes);
    testResultService.getFlatResponseFrequencies.mockReturnValue(frequencies);
    const response: FlatTestResultResponsesResponse = {
      data: [{
        responseId: 1,
        unitId: 1,
        personId: 1,
        code: 'person',
        group: 'g',
        login: 'login',
        booklet: 'BOOKLET',
        unit: 'UNIT',
        response: 'V1',
        responseStatus: 'VALUE_CHANGED',
        responseValue: 'answer',
        tags: [],
        logAnomalies: []
      }],
      total: 1,
      page: 1,
      limit: 100
    };
    testResultService.getFlatResponses.mockReturnValue(of(response));
    fixture.autoDetectChanges();
    await fixture.whenStable();
    // Settle initial ngModel notifications before delivering the independent requests.
    await new Promise<void>(resolve => { setTimeout(resolve, 80); });
    await fixture.whenStable();
    const frequencyCell = fixture.nativeElement.querySelector('td.mat-column-frequencies') as HTMLElement;
    const hasNoteIndicator = () => Array.from(
      fixture.nativeElement.querySelectorAll('td.mat-column-actions mat-icon') as NodeListOf<HTMLElement>
    ).some(icon => icon.textContent?.trim() === 'circle');
    expect(frequencyCell.textContent?.trim()).toBe('');
    expect(hasNoteIndicator()).toBe(false);

    if (kind === 'notes') {
      notes.next({
        1: [{
          id: 1, unitId: 1, note: 'note', createdAt: new Date(), updatedAt: new Date()
        }]
      });
    } else {
      frequencies.next({ 'UNIT:V1': { total: 10, values: [{ value: 'answer', count: 2, p: 0.2 }] } });
    }
    await fixture.whenStable();

    if (kind === 'notes') {
      expect(hasNoteIndicator()).toBe(true);
      notes.error(new Error('Request failed'));
      await fixture.whenStable();
      expect(hasNoteIndicator()).toBe(false);
    } else {
      expect(frequencyCell.textContent?.trim()).toBe('p=.200 (n=2)');
    }
    notes.complete();
    frequencies.complete();
  });

  it('should display response-value frequencies as proportions', () => {
    testResultService.getFlatResponseFrequencies.mockReturnValue(of({
      'Unit%20A:variable-1': {
        total: 10,
        values: [{
          value: 'answer-a',
          count: 2,
          p: 0.2
        }]
      }
    }));
    testResultService.getFlatResponses.mockReturnValue(of({
      data: [{ unit: 'Unit A', response: 'variable-1', responseValue: 'answer-a' }],
      total: 1
    }));
    component.ngOnInit();

    const summary = component.getFrequencySummary({
      unit: 'Unit A',
      response: 'variable-1',
      responseValue: 'answer-a'
    } as Parameters<TestResultsFlatTableComponent['getFrequencySummary']>[0]);

    expect(summary).toBe('p=.200 (n=2)');
  });

  it('should not include row log anomalies when the dashboard force is disabled by workspace setting', () => {
    fixture.componentRef.setInput('forceShowLogAnomalies', true);
    component.ngOnChanges({
      forceShowLogAnomalies: new SimpleChange(false, true, true)
    });

    component.ngOnInit();

    expect(component.flatDisplayedColumns()).not.toContain('logStatus');
    expect(testResultService.getFlatResponses).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ includeLogAnomalies: '' }),
      expect.objectContaining({ suppressGlobalHttpError: true })
    );
  });

  it('should include row log anomalies when the workspace setting enables the column', () => {
    fixture.componentRef.setInput('showWorkspaceLogAnomalies', true);

    component.ngOnInit();

    expect(component.flatDisplayedColumns()).toContain('logStatus');
    expect(testResultService.getFlatResponses).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ includeLogAnomalies: 'true' }),
      expect.objectContaining({ suppressGlobalHttpError: true })
    );
  });

  it.each([
    ['unit_duration_long', 'logLongUnit'], ['unit_duration_very_long', 'logVeryLongUnit'],
    ['controller_error_unclear', 'logUnclearError'], ['termination_order_unknown', 'logEndOrder'],
    ['player_loading_exceeds_running', 'logLoadingBalance'], ['focus_interval_open', 'logUnclearFocus'],
    ['navigation_not_recorded', 'logNavigation'], ['timer_zero_not_recorded', 'logTimerZero'],
    ['booklet_logs_missing', 'logMissingBooklet'], ['player_run_unclear', 'logUnclear'],
    ['duplicate_start', 'logDuplicate'], ['unit_time_span', 'logUnitSpan'],
    ['review', 'logReview'], ['focus_lost_long', 'logFocus'], ['session_span_long', 'logSpan'],
    ['player_stuck_loading', 'logPlayer'], ['response_incomplete', 'logResponse'],
    ['critical', 'logCritical'], ['technical', 'logTechnical'],
    ['incomplete', 'logIncomplete'], ['connection_lost', 'logConnectionLost'],
    ['debug_command', 'logDebug'], ['repeated_start', 'logReloads'],
    ['controller_error', 'logError'], ['controller_error_earlier', 'logEarlier'],
    ['missing_termination', 'logOpen'], ['timestamp_zero', 'logMissingTime'],
    ['long_loading', 'logLongLoad'], ['very_long_loading', 'logVeryLongLoad'],
    ['end_not_recorded', 'logEndContext'], ['presentation_incomplete', 'logPresentation'],
    ['progress_missing', 'logProgressMissing'], ['progress_unclear', 'logProgressUnclear'],
    ['orphan_logs', 'logNoStart'], ['timer_left_on_exit', 'logTimer']
  ])('round-trips the dashboard filter %s', (code, option) => {
    fixture.componentRef.setInput('initialFilters', { logAnomalies: code });
    fixture.detectChanges();
    expect(component.mediaFilters()).toContain(option);
    component.onMediaFiltersChanged();
    expect(component.flatFilters().logAnomalies).toBe(code);
  });

  it('should expose the dashboard all-anomalies filter in the media filter UI', () => {
    fixture.componentRef.setInput('initialFilters', { logAnomalies: 'any' });

    component.ngOnChanges({
      initialFilters: new SimpleChange(null, component.initialFilters(), true)
    });

    expect(component.flatFilters().logAnomalies).toBe('any');
    expect(component.mediaFilters()).toContain('logAny');
  });

  it('should keep the all-anomalies media filter exclusive', () => {
    component.mediaFilters.set([
      'geogebra',
      'logAny',
      'logCritical',
      'logTimer'
    ]);

    component.onMediaFiltersChanged();

    expect(component.mediaFilters()).toEqual(['geogebra', 'logAny']);
    expect(component.flatFilters().geogebra).toBe(true);
    expect(component.flatFilters().logAnomalies).toBe('any');
  });

  it('should replace external table filters instead of keeping stale log filters', () => {
    fixture.componentRef.setInput('initialFilters', { logAnomalies: 'any' });
    component.ngOnChanges({
      initialFilters: new SimpleChange(null, component.initialFilters(), true)
    });

    fixture.componentRef.setInput('initialFilters', { code: 'person-a' });
    component.ngOnChanges({
      initialFilters: new SimpleChange({ logAnomalies: 'any' }, component.initialFilters(), false)
    });

    expect(component.flatFilters().code).toBe('person-a');
    expect(component.flatFilters().logAnomalies).toBe('');
    expect(component.mediaFilters()).not.toContain('logAny');
  });

  it('should send the regex flag when the workspace setting is enabled', () => {
    fixture.componentRef.setInput('enableRegexSearch', true);

    component.ngOnInit();

    expect(testResultService.getFlatResponses).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ regexSearch: true }),
      expect.objectContaining({ suppressGlobalHttpError: true })
    );
  });

  it('should pass quoted exact filters unchanged in normal mode', () => {
    component.flatFilters.update(value => ({ ...value, response: '"01"' }));

    component.ngOnInit();

    expect(testResultService.getFlatResponses).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        response: '"01"',
        regexSearch: false
      }),
      expect.objectContaining({ suppressGlobalHttpError: true })
    );
  });

  it('loads a selection once and still debounces the first edit in another filter', () => {
    fixture.detectChanges();
    const [code, group] = fixture.debugElement.queryAll(By.css('coding-box-autocomplete-filter'));
    testResultService.getFlatResponses.mockClear();
    jest.useFakeTimers();
    try {
      code.triggerEventHandler('valueChange', 'P001');
      code.triggerEventHandler('selected');
      expect(testResultService.getFlatResponses).toHaveBeenCalledTimes(1);
      expect(testResultService.getFlatResponses.mock.calls[0][1].code).toBe('P001');
      jest.advanceTimersByTime(400);
      expect(testResultService.getFlatResponses).toHaveBeenCalledTimes(1);

      group.triggerEventHandler('valueChange', 'G');
      jest.advanceTimersByTime(399);
      expect(testResultService.getFlatResponses).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(testResultService.getFlatResponses).toHaveBeenCalledTimes(2);
      expect(testResultService.getFlatResponses.mock.calls[1][1]).toMatchObject({ code: 'P001', group: 'G' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not request data while a regex filter exceeds the limit', async () => {
    fixture.componentRef.setInput('enableRegexSearch', true);
    component.ngOnInit();
    testResultService.getFlatResponses.mockClear();
    component.flatFilters.update(value => ({ ...value, response: 'a'.repeat(257) }));

    component.onFlatFilterChanged();
    await new Promise<void>(resolve => { setTimeout(resolve, 401); });

    expect(component.isRegexFilterInvalid('response')).toBe(true);
    expect(testResultService.getFlatResponses).not.toHaveBeenCalled();
  });

  it('should send PostgreSQL ARE syntax unsupported by JavaScript', async () => {
    fixture.componentRef.setInput('enableRegexSearch', true);
    component.ngOnInit();
    testResultService.getFlatResponses.mockClear();
    component.flatFilters.update(value => ({ ...value, response: '(?i)^var$' }));

    component.onFlatFilterChanged();
    await new Promise<void>(resolve => { setTimeout(resolve, 401); });

    expect(component.isRegexFilterInvalid('response')).toBe(false);
    expect(testResultService.getFlatResponses).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ response: '(?i)^var$' }),
      expect.objectContaining({ suppressGlobalHttpError: true })
    );
  });

  it('should disable autocomplete suggestions in regex mode', () => {
    fixture.componentRef.setInput('enableRegexSearch', true);
    testResultService.getFlatResponseFilterOptions.mockReturnValue(of({ ...emptyFilterOptions, codes: ['P-01'] }));
    component.ngOnInit();
    component.flatFilters.update(value => ({ ...value, code: '^P-' }));

    expect(component.filteredCodes()).toEqual([]);
  });

  it('should show a specific message when a regex query times out', () => {
    fixture.componentRef.setInput('enableRegexSearch', true);
    testResultService.getFlatResponses.mockReturnValue(throwError(() => (
      new HttpErrorResponse({
        status: 400,
        error: {
          code: 'REGEX_TIMEOUT',
          message: 'Regular expression search timed out after 3000 ms.'
        }
      })
    )));

    component.ngOnInit();

    expect(snackBar.open).toHaveBeenCalledWith(
      de['search-filter']['regex-timeout'],
      de.close,
      expect.objectContaining({ duration: 5000 })
    );
  });

  it('should show a specific message when a response value search times out', () => {
    component.flatFilters.update(value => ({ ...value, responseValue: 'needle' }));
    testResultService.getFlatResponses.mockReturnValue(throwError(() => (
      new HttpErrorResponse({
        status: 400,
        error: {
          code: 'SEARCH_TIMEOUT',
          field: 'responseValue',
          message: 'Response value search timed out after 15000 ms.'
        }
      })
    )));

    component.ngOnInit();

    expect(snackBar.open).toHaveBeenCalledWith(
      de['search-filter']['response-value-timeout'],
      de.close,
      expect.objectContaining({ duration: 5000 })
    );
  });

  it('should use the structured invalid regex error code', () => {
    fixture.componentRef.setInput('enableRegexSearch', true);
    component.flatFilters.update(value => ({ ...value, response: '[' }));
    testResultService.getFlatResponses.mockReturnValue(throwError(() => (
      new HttpErrorResponse({
        status: 400,
        error: {
          code: 'INVALID_REGEX',
          field: 'response',
          message: 'Invalid regular expression for response'
        }
      })
    )));

    component.ngOnInit();

    expect(snackBar.open).toHaveBeenCalledWith(
      de['search-filter']['invalid-postgres-regex'],
      de.close,
      expect.objectContaining({ duration: 5000 })
    );
    expect(component.isRegexFilterInvalid('response')).toBe(true);
  });

  it('should ignore an invalid-regex error for an edited filter', async () => {
    const staleResponse = new Subject<FlatTestResultResponsesResponse>();
    let resolveReload: () => void;
    const reloadStarted = new Promise<void>(resolve => { resolveReload = resolve; });
    fixture.componentRef.setInput('enableRegexSearch', true);
    component.flatFilters.update(value => ({ ...value, response: '[' }));
    testResultService.getFlatResponses
      .mockReturnValueOnce(staleResponse.asObservable())
      .mockImplementationOnce(() => {
        resolveReload();
        return of({
          data: [], total: 0, page: 1, limit: 100
        });
      });
    fixture.detectChanges();

    component.flatFilters.update(value => ({ ...value, response: '[a]' }));
    component.onFlatFilterChanged();
    staleResponse.error(new HttpErrorResponse({
      status: 400,
      error: {
        code: 'INVALID_REGEX',
        field: 'response',
        message: 'Invalid regular expression for response'
      }
    }));
    await reloadStarted;
    await fixture.whenStable();

    expect(component.isRegexFilterInvalid('response')).toBe(false);
    expect(testResultService.getFlatResponses).toHaveBeenCalledTimes(2);
    expect(testResultService.getFlatResponses).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ response: '[a]' }),
      expect.objectContaining({ suppressGlobalHttpError: true })
    );
  });

  it('should ignore stale flat-response requests', () => {
    const firstResponse = new Subject<FlatTestResultResponsesResponse>();
    const secondResponse = new Subject<FlatTestResultResponsesResponse>();
    fixture.componentRef.setInput('showWorkspaceLogAnomalies', true);
    testResultService.getFlatResponses
      .mockReturnValueOnce(firstResponse.asObservable())
      .mockReturnValueOnce(secondResponse.asObservable());

    component.ngOnInit();
    component.onFlatPaginatorChange({
      length: 2,
      pageIndex: 1,
      pageSize: 100,
      previousPageIndex: 0
    });

    secondResponse.next({
      data: [{
        bookletId: 2,
        responseId: 2,
        unitId: 2,
        personId: 2,
        code: 'new',
        group: '',
        login: '',
        booklet: '',
        unit: '',
        response: '',
        responseStatus: '',
        responseValue: '',
        tags: [],
        logAnomalies: [{
          code: 'controller_error',
          severity: 'critical',
          label: 'Controller-Fehler',
          evidence: 'Fehler',
          count: 1
        }]
      }],
      total: 1,
      page: 2,
      limit: 100
    });
    firstResponse.next({
      data: [{
        bookletId: 1,
        responseId: 1,
        unitId: 1,
        personId: 1,
        code: 'stale',
        group: '',
        login: '',
        booklet: '',
        unit: '',
        response: '',
        responseStatus: '',
        responseValue: '',
        tags: [],
        logAnomalies: []
      }],
      total: 1,
      page: 1,
      limit: 100
    });

    expect(component.flatData()[0].code).toBe('new');
    expect(component.flatData()[0].logAnomalies).toHaveLength(1);
  });
  it('renders a delayed server response without another user action', async () => {
    const backend = TestBed.inject(TestResultService);
    const response = backend.getFlatResponses(1, {}).pipe(delay(30));
    jest.spyOn(backend, 'getFlatResponses').mockReturnValue(response);
    fixture.destroy();
    fixture = TestBed.createComponent(TestResultsFlatTableComponent);
    component = fixture.componentInstance;
    fixture.autoDetectChanges();
    await new Promise<void>(resolve => { setTimeout(resolve, 80); });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('mat-spinner')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Keine Ergebnisse gefunden');
  });
  it.each(['booklet', 'unit-person', 'unit-info'].flatMap(stage => ['destroy', 'workspace'].flatMap(end => ['success', 'error'].map(outcome => ({ stage, end, outcome })))))('ignores delayed $stage $outcome after $end', async ({ stage, end, outcome }) => {
    const response = new Subject<unknown>();
    const files = TestBed.inject(FileService) as unknown as { getBookletInfo: jest.Mock; getUnitInfo: jest.Mock };
    if (stage === 'booklet') files.getBookletInfo.mockReturnValue(response);
    else if (stage === 'unit-person') testResultService.getPersonTestResults.mockReturnValue(response);
    else files.getUnitInfo.mockReturnValue(response);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const row = {
      bookletId: 1,
      responseId: 1,
      unitId: 10,
      personId: 20,
      code: '',
      group: '',
      login: '',
      booklet: 'BOOKLET',
      unit: 'UNIT',
      response: 'v',
      responseStatus: '',
      responseValue: '',
      tags: []
    };
    if (stage === 'booklet') component.openBookletInfoFromFlatRow(row);
    else component.openUnitInfoFromFlatRow(row);
    const loading = snackBar.open.mock.results.at(-1)?.value;
    if (end === 'destroy') fixture.destroy();
    else TestBed.inject(AppService).selectedWorkspaceId = 2;
    if (outcome === 'error') response.error(new Error('Synthetic error'));
    else {
      response.next(stage === 'unit-person' ? [{ name: 'BOOKLET', units: [{ id: 10, name: 'UNIT' }] }] : {});
      response.complete();
    }
    expect(snackBar.open).toHaveBeenCalledTimes(stage === 'unit-person' ? 0 : 1);
    if (stage !== 'unit-person') expect(loading.dismiss).toHaveBeenCalled();
    expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
    if (stage === 'unit-person') expect(files.getUnitInfo).not.toHaveBeenCalled();
  });
  it('keeps the most recent filter options when an older refresh arrives late', () => {
    const oldOptions = new Subject<FlatResponseFilterOptionsResponse>();
    const newOptions = new Subject<FlatResponseFilterOptionsResponse>();
    testResultService.getFlatResponseFilterOptions
      .mockReturnValueOnce(oldOptions)
      .mockReturnValueOnce(newOptions);
    component.ngOnInit();
    (component as unknown as { fetchFlatResponseFilterOptions(): void }).fetchFlatResponseFilterOptions();
    expect(oldOptions.observed).toBe(false);
    newOptions.next({ ...emptyFilterOptions, codes: ['NEW'] });
    expect(component.flatFilterOptions().codes).toEqual(['NEW']);
    oldOptions.next({ ...emptyFilterOptions, codes: ['OLD'] });
    expect(component.flatFilterOptions().codes).toEqual(['NEW']);
  });

  it.each(['workspace', 'return-to-workspace', 'destroy'])('discards settings options after %s', end => {
    const options = new Subject<FlatResponseFilterOptionsResponse>();
    testResultService.getFlatResponseFilterOptions.mockReturnValueOnce(options);
    const dialog = TestBed.inject(MatDialog);
    jest.mocked(dialog.open).mockReturnValue({ afterClosed: () => of(undefined), close: jest.fn() } as never);
    (component as unknown as { openFlatSettings(): void }).openFlatSettings();
    const app = TestBed.inject(AppService);
    if (end === 'destroy') fixture.destroy();
    else {
      app.selectedWorkspaceId = 2;
      (app.selectedWorkspaceId$ as Subject<number>).next(2);
      if (end === 'return-to-workspace') {
        app.selectedWorkspaceId = 1;
        (app.selectedWorkspaceId$ as Subject<number>).next(1);
      }
    }
    expect(options.observed).toBe(false);
    options.next({ ...emptyFilterOptions, sessionBrowsers: ['WORKSPACE-1'] });
    expect(dialog.open).not.toHaveBeenCalled();
  });

  it.each(['workspace', 'destroy'])('closes its settings dialog and ignores its result after %s', end => {
    const closed = new Subject<{ audioLowThreshold: number }>();
    const close = jest.fn();
    jest.mocked(TestBed.inject(MatDialog).open).mockReturnValue({ afterClosed: () => closed, close } as never);
    (component as unknown as { openFlatSettings(): void }).openFlatSettings();
    if (end === 'destroy') fixture.destroy();
    else {
      const app = TestBed.inject(AppService);
      app.selectedWorkspaceId = 2;
      (app.selectedWorkspaceId$ as Subject<number>).next(2);
    }
    expect(close).toHaveBeenCalledTimes(1);
    expect(closed.observed).toBe(false);
    closed.next({ audioLowThreshold: 0.1 });
    expect(component.audioLowThreshold()).toBe(0.9);
  });
});
