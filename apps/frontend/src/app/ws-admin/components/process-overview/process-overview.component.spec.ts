import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MAT_DIALOG_DATA, MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  BehaviorSubject, map, of, Subject
} from 'rxjs';
import { WorkspaceProcessesService } from '../../services/workspace-processes.service';
import { ProcessOverviewComponent } from './process-overview.component';
import { ProcessDto } from '../../../../../../../api-dto/workspaces/process-dto';

describe('ProcessOverviewComponent', () => {
  let fixture: ComponentFixture<ProcessOverviewComponent>;
  let component: ProcessOverviewComponent;
  let processesService: {
    getProcesses: jest.Mock;
    getProcessPage: jest.Mock;
    getFileUpload: jest.Mock;
    deleteProcess: jest.Mock;
  };
  let dialog: {
    open: jest.Mock;
  };
  let snackBar: {
    open: jest.Mock;
  };

  beforeEach(async () => {
    processesService = {
      getProcessPage: jest.fn().mockImplementation(() => processesService.getProcesses().pipe(
        map((items: ProcessDto[]) => ({ items, total: items.length, types: items.map(item => item.queueName) }))
      )),
      getProcesses: jest.fn().mockReturnValue(of([])),
      getFileUpload: jest.fn().mockReturnValue(of(null)),
      deleteProcess: jest.fn().mockReturnValue(of(true))
    };
    dialog = {
      open: jest.fn().mockReturnValue({ afterClosed: () => of(true) })
    };
    snackBar = {
      open: jest.fn()
    };

    await TestBed.configureTestingModule({
      imports: [
        TranslateModule.forRoot(),
        ProcessOverviewComponent
      ],
      providers: [
        provideZonelessChangeDetection(),
        { provide: WorkspaceProcessesService, useValue: processesService },
        { provide: MatDialog, useValue: dialog },
        { provide: MatSnackBar, useValue: snackBar },
        { provide: MAT_DIALOG_DATA, useValue: { workspaceId: 7 } }
      ]
    }).overrideComponent(ProcessOverviewComponent, {
      add: {
        providers: [
          { provide: WorkspaceProcessesService, useValue: processesService },
          { provide: MatDialog, useValue: dialog },
          { provide: MatSnackBar, useValue: snackBar }
        ]
      }
    }).compileComponents();

    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('de', {
      close: 'Schließen',
      'process-overview': {
        title: 'Zentrale Prozess-Übersicht',
        refresh: 'Aktualisieren',
        'no-data': 'Keine Prozesse vorhanden.',
        'no-filter-data': 'Keine Prozesse für die aktuellen Filter.',
        'confirm-content': 'Möchten Sie den Prozess "{{queue}}" (ID: {{id}}) wirklich {{action}}?',
        filters: {
          status: 'Status',
          'all-status': 'Alle Status',
          type: 'Typ',
          'all-types': 'Alle Typen',
          search: 'Suchen',
          'search-placeholder': 'ID, Name oder Detail',
          clear: 'Filter leeren'
        },
        columns: {
          type: 'Typ',
          status: 'Status',
          progress: 'Fortschritt',
          time: 'Zeit',
          details: 'Details',
          actions: 'Aktionen'
        },
        status: {
          active: 'Läuft',
          waiting: 'Wartet',
          delayed: 'Geplant',
          completed: 'Abgeschlossen',
          failed: 'Fehlgeschlagen',
          paused: 'Pausiert',
          cancelled: 'Abgebrochen',
          unknown: 'Unbekannt'
        },
        'status-tooltips': {
          active: 'Der Prozess wird gerade bearbeitet.',
          waiting: 'Der Prozess wartet auf einen freien Worker oder auf vorgelagerte Arbeit.',
          delayed: 'Der Prozess ist für einen späteren Start eingeplant.',
          completed: 'Der Prozess wurde erfolgreich abgeschlossen.',
          failed: 'Der Prozess ist mit einem Fehler beendet worden.',
          paused: 'Der Prozess wurde angehalten.',
          cancelled: 'Der Prozess wurde abgebrochen.',
          unknown: 'Der aktuelle Prozessstatus ist nicht eindeutig bekannt.'
        },
        progress: {
          active: 'Läuft ohne Fortschrittsangabe',
          waiting: 'Wartet auf Start',
          delayed: 'Start geplant',
          completed: 'Abgeschlossen',
          failed: 'Keine Fortschrittsangabe',
          paused: 'Pausiert',
          cancelled: 'Abgebrochen',
          unknown: 'Keine Fortschrittsangabe'
        },
        time: {
          created: 'Erstellt',
          started: 'Gestartet',
          finished: 'Beendet',
          duration: 'Dauer'
        },
        'content-pool-operations': { 'import-acp': 'Testdateien aus dem Content Pool importieren', 'upload-files': 'Kodierschemata im Content Pool ersetzen' },
        queues: {
          'content-pool': { label: 'Content-Pool-Übertragung', description: 'Dateien übertragen' },
          'test-person-coding': {
            label: 'Auto-Kodierung',
            description: 'Automatisches Kodieren von Testpersonen-Antworten'
          },
          'coding-statistics': {
            label: 'Kodierstatistiken',
            description: 'Berechnung der Kodierstatistiken für den Arbeitsbereich'
          },
          'data-export': {
            label: 'Datenexport',
            description: 'Export von Kodier- oder Testergebnisdaten'
          },
          'variable-analysis': {
            label: 'Variablenanalyse',
            description: 'Analyse von Variablenwerten und Häufigkeiten'
          }
        },
        details: {
          none: 'Keine Details',
          operation: 'Vorgang',
          acpId: 'Paket-ID im Content Pool',
          fileCount: 'Ausgewählte Dateien',
          'unknown-key': '{{key}}',
          exportType: 'Exporttyp',
          fileName: 'Datei',
          isCancelled: 'Abgebrochen',
          personCount: 'Personen',
          unitId: 'Unit',
          variableId: 'Variable'
        },
        actions: {
          'not-safe': 'Für diesen Status oder Prozesstyp gibt es keine sichere Aktion.',
          cancel: {
            label: 'Abbrechen',
            tooltip: 'Laufenden Prozess abbrechen',
            'confirm-title': 'Prozess abbrechen',
            infinitive: 'abbrechen',
            success: 'Prozess wurde abgebrochen'
          },
          pause: {
            label: 'Anhalten',
            tooltip: 'Laufenden Prozess anhalten',
            'confirm-title': 'Prozess anhalten',
            infinitive: 'anhalten',
            success: 'Prozess wurde angehalten'
          },
          remove: {
            label: 'Entfernen',
            tooltip: 'Prozess aus der Warteschlange entfernen',
            'confirm-title': 'Prozess entfernen',
            infinitive: 'entfernen',
            success: 'Prozess wurde entfernt'
          }
        },
        messages: {
          'load-error': 'Fehler beim Laden der Prozesse',
          'action-failed': 'Prozess konnte nicht aktualisiert werden',
          'action-error': 'Fehler beim Aktualisieren des Prozesses'
        },
        values: {
          yes: 'Ja',
          no: 'Nein'
        }
      }
    });
    translateService.use('de');

    fixture = TestBed.createComponent(ProcessOverviewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('shows Content-Pool job type, percentage, operation and package details', () => {
    const process: ProcessDto = {
      id: 'cp-1',
      queueName: 'content-pool',
      status: 'active',
      progress: 45,
      timestamp: 1,
      data: { operation: 'upload-files', acpId: 'fixture-package', fileCount: 2 }
    };
    processesService.getProcesses.mockReturnValue(of([process]));
    component.ngOnInit();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Content-Pool-Übertragung');
    expect(text).toContain('45 %');
    expect(component.getProcessDetailItems(process)).toEqual(expect.arrayContaining([
      { label: 'Vorgang', value: 'Kodierschemata im Content Pool ersetzen' },
      { label: 'Paket-ID im Content Pool', value: 'fixture-package' },
      { label: 'Ausgewählte Dateien', value: '2' }
    ]));
  });

  it('confirms and deletes a removable process', () => {
    const process: ProcessDto = {
      id: 'job-1',
      queueName: 'data-export',
      status: 'waiting',
      progress: 0,
      timestamp: 100
    };

    component.deleteProcess(process);

    expect(dialog.open).toHaveBeenCalled();
    expect(processesService.deleteProcess).toHaveBeenCalledWith(7, 'data-export', 'job-1');
    expect(snackBar.open).toHaveBeenCalledWith(
      'Prozess wurde entfernt',
      'Schließen',
      { duration: 3000 }
    );
  });

  it('removes stale jobs after a page error and retries the requested page', () => {
    const firstPage: ProcessDto[] = Array.from({ length: 10 }, (_, index) => ({
      id: String(index + 1), timestamp: 100 - index, queueName: 'data-export', status: 'waiting', progress: 0
    }));
    const lastJob = { ...firstPage[0], id: '11' };
    const failedPage = new Subject<never>();
    processesService.getProcessPage
      .mockReturnValueOnce(of({ items: firstPage, total: 11, types: ['data-export'] }))
      .mockReturnValueOnce(failedPage)
      .mockReturnValueOnce(of({ items: [lastJob], total: 11, types: ['data-export'] }));
    component.loadProcesses();
    expect(component.processes.data).toEqual(firstPage);
    component.changePage({ pageIndex: 1, pageSize: 10, length: 11 });
    failedPage.error(new Error('Page unavailable'));
    fixture.detectChanges();
    expect(component.pageIndex()).toBe(1);
    expect(component.processes.data).toEqual([]);
    expect(fixture.nativeElement.querySelector('tr[mat-row]')).toBeNull();

    fixture.nativeElement.querySelector('[role="alert"] button').click();
    fixture.detectChanges();
    expect(processesService.getProcessPage).toHaveBeenLastCalledWith(7, 10, 10);
    expect(component.processes.data).toEqual([lastJob]);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  it('does not rebuild a failed first page from the previous page during upload polling', () => {
    const upload: ProcessDto = {
      id: 'upload', timestamp: 2, queueName: 'test-files-upload', status: 'active', progress: 10
    };
    const job = {
      ...upload, id: '11', queueName: 'data-export', timestamp: 1
    };
    const failedPage = new Subject<never>();
    processesService.getProcessPage
      .mockReturnValueOnce(of({ items: [job], total: 11, types: ['test-files-upload', 'data-export'] }))
      .mockReturnValueOnce(failedPage);
    processesService.getFileUpload.mockReturnValue(of(upload));
    component.changePage({ pageIndex: 1, pageSize: 10, length: 11 });
    component.changePage({ pageIndex: 0, pageSize: 10, length: 11 });
    failedPage.error(new Error('Page unavailable'));
    component.loadProcesses('upload');
    expect(processesService.getFileUpload).not.toHaveBeenCalled();
    expect(component.processes.data).toEqual([]);
  });

  it('loads individual pages, then matches translated details across the workspace', () => {
    const row: ProcessDto = {
      id: 'later', timestamp: 2, queueName: 'data-export', status: 'active', progress: 5
    };
    const other = { ...row, id: 'earlier', timestamp: 1 };
    processesService.getProcessPage.mockReturnValue(of({ total: 11, items: [other], types: ['data-export', 'validation-task'] }));
    component.changePage({ pageIndex: 1, pageSize: 10, length: 11 });
    expect(processesService.getProcessPage).toHaveBeenCalledWith(7, 10, 10);
    expect(component.processes.data).toEqual([other]);
    expect(component.availableTypes()).toContain('validation-task');
    processesService.getProcesses.mockClear().mockReturnValue(of([row, other]));
    component.searchFilter.set('lat');
    component.applyFilter();
    component.searchFilter.set('later');
    component.applyFilter();
    expect(processesService.getProcesses).toHaveBeenCalledTimes(1);
    expect(component.processes.data).toEqual([row]);
    component.clearFilters();
    expect(processesService.getProcessPage).toHaveBeenLastCalledWith(7, 0, 10);
  });

  it('keeps the selected page on Tab and searches on input without a keyup', async () => {
    const row: ProcessDto = {
      id: '11', queueName: 'data-export', status: 'completed', progress: 100, timestamp: 1
    };
    processesService.getProcessPage.mockReturnValue(of({ items: [row], total: 11, types: ['data-export'] }));
    component.changePage({ pageIndex: 1, pageSize: 10, length: 11 });
    await fixture.whenStable();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('.search-field input');
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab' }));
    expect(component.pageIndex()).toBe(1);
    expect(component.processes.data).toEqual([row]);

    processesService.getProcesses.mockReturnValue(of([row]));
    input.value = '11';
    input.dispatchEvent(new Event('input'));
    expect(component.pageIndex()).toBe(0);
    expect(component.processes.data).toEqual([row]);
  });

  it('uses the workspace total when the same upload is already on a later page', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({
      id: String(i), queueName: 'data-export', status: 'completed', progress: 100, timestamp: 100 - i
    }));
    const upload = {
      id: 'previous', queueName: 'test-files-upload', status: 'completed', progress: 100, timestamp: 1
    };
    processesService.getProcessPage.mockClear().mockReturnValue(of({
      items, total: 11, types: ['data-export', 'test-files-upload']
    }));
    processesService.getFileUpload.mockReturnValue(of(upload));
    component.loadProcesses();
    for (let i = 0; i < 3; i++) {
      component.loadProcesses('upload');
      expect(component.total()).toBe(11);
      expect(component.processes.data).toEqual(items);
    }
    expect(processesService.getProcessPage).toHaveBeenCalledTimes(1);

    const latest = {
      ...upload, id: 'latest', timestamp: 101, progress: 1, status: 'active'
    };
    processesService.getFileUpload.mockReturnValue(of(latest));
    component.loadProcesses('upload');
    expect(component.total()).toBe(11);
    expect(component.processes.data).toEqual([latest, ...items.slice(0, 9)]);
  });

  it('reloads the page when an upload appears or disappears, including the displaced row', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({
      id: String(i), queueName: 'data-export', status: 'completed', progress: 100, timestamp: 100 - i
    }));
    const upload = {
      id: 'new', queueName: 'test-files-upload', status: 'active', progress: 37, timestamp: 110
    };
    const page = { items, total: 10, types: ['data-export'] };
    processesService.getProcessPage.mockClear()
      .mockReturnValueOnce(of(page))
      .mockReturnValueOnce(of({ items: [upload, ...items.slice(0, 9)], total: 11, types: [...page.types, upload.queueName] }))
      .mockReturnValueOnce(of(page));
    processesService.getFileUpload.mockReturnValueOnce(of(upload)).mockReturnValueOnce(of(null));
    component.loadProcesses();
    component.loadProcesses('upload');
    expect(component.total()).toBe(11);
    expect(component.processes.data[0]).toEqual(upload);
    component.loadProcesses('upload');
    expect(component.total()).toBe(10);
    expect(component.processes.data).toEqual(items);
    expect(processesService.getProcessPage).toHaveBeenCalledTimes(3);
  });

  it('clears the loading overlay after a delayed background-process response', async () => {
    const response = new Subject<ProcessDto[]>();
    processesService.getProcesses.mockReturnValueOnce(response.asObservable());
    component.loadProcesses();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.loading-overlay')).not.toBeNull();

    response.next([]);
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.loading-overlay')).toBeNull();
  });

  it('polls only the upload, preserves other jobs and stops when the upload settles', () => {
    jest.useFakeTimers();
    try {
      const uploading = new BehaviorSubject(true);
      const pending = new Subject<ProcessDto | null>();
      const active: ProcessDto = {
        id: 'upload', queueName: 'test-files-upload', status: 'active', progress: 50, timestamp: 100
      };
      const previous = { ...active, id: 'previous', status: 'completed' as const };
      const job = {
        ...active, id: 'job', queueName: 'data-export', timestamp: 90
      };
      const completed: ProcessDto = { ...active, status: 'completed', progress: 100 };
      processesService.getProcesses.mockClear().mockReturnValueOnce(of([previous, job])).mockReturnValueOnce(of([completed, job]));
      processesService.getFileUpload.mockReturnValueOnce(pending);
      component.data.uploadPending$ = uploading;
      component.ngOnInit();

      jest.advanceTimersByTime(6000);
      expect(processesService.getProcesses).toHaveBeenCalledTimes(1);
      expect(processesService.getFileUpload).toHaveBeenCalledTimes(1);
      expect(processesService.getFileUpload).toHaveBeenCalledWith(7);
      pending.next(active);
      expect(component.processes.data).toEqual([active, job]);
      uploading.next(false);
      expect(pending.observed).toBe(false);
      expect(component.processes.data).toEqual([completed, job]);
      jest.advanceTimersByTime(6000);
      expect(processesService.getFileUpload).toHaveBeenCalledTimes(1);
      expect(processesService.getProcesses).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['completed', 'failed'] as const)('reads the delayed %s state and stops polling', status => {
    jest.useFakeTimers();
    try {
      const uploading = new BehaviorSubject(true);
      const active: ProcessDto = {
        id: 'upload', queueName: 'test-files-upload', status: 'active', progress: 99, timestamp: 1
      };
      const terminal = { ...active, status, progress: 100 };
      component.data.uploadPending$ = uploading;
      processesService.getProcesses.mockReturnValue(of([active]));
      processesService.getFileUpload.mockReturnValueOnce(of(active)).mockReturnValueOnce(of(terminal));
      component.ngOnInit();
      uploading.next(false);
      jest.advanceTimersByTime(20_000);
      expect(component.processes.data).toEqual([terminal]);
      expect(processesService.getFileUpload).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds the final reads when the upload remains active', () => {
    jest.useFakeTimers();
    try {
      const active: ProcessDto = {
        id: 'upload', queueName: 'test-files-upload', status: 'active', progress: 99, timestamp: 1
      };
      component.data.uploadPending$ = of(false);
      processesService.getProcesses.mockReturnValue(of([active]));
      processesService.getFileUpload.mockReturnValue(of(active));
      component.ngOnInit();
      jest.advanceTimersByTime(30_000);
      const calls = processesService.getFileUpload.mock.calls.length;
      expect(calls).toBeGreaterThan(0);
      jest.advanceTimersByTime(30_000);
      expect(processesService.getFileUpload).toHaveBeenCalledTimes(calls);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops polling when the dialog closes before the upload settles', () => {
    jest.useFakeTimers();
    try {
      const uploading = new BehaviorSubject(true);
      component.data.uploadPending$ = uploading;
      processesService.getProcesses.mockClear();
      component.ngOnInit();
      jest.advanceTimersByTime(2000);
      fixture.destroy();
      uploading.next(false);
      jest.advanceTimersByTime(6000);
      expect(processesService.getFileUpload).toHaveBeenCalledTimes(1);
      expect(processesService.getProcesses).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses precise action semantics for active and inactive jobs', () => {
    expect(component.canRemoveProcess({
      id: 'job-1',
      queueName: 'coding-statistics',
      status: 'paused',
      progress: 0,
      timestamp: 100
    })).toBe(true);

    expect(component.getProcessAction({
      id: 'job-2',
      queueName: 'test-person-coding',
      status: 'active',
      progress: 20,
      timestamp: 100
    })).toBe('pause');

    expect(component.canRemoveProcess({
      id: 'job-3',
      queueName: 'database-export',
      status: 'active',
      progress: 50,
      timestamp: 100
    })).toBe(true);

    expect(component.canRemoveProcess({
      id: 'job-4',
      queueName: 'coding-statistics',
      status: 'active',
      progress: 0,
      timestamp: 100
    })).toBe(false);

    expect(component.getProcessAction({
      id: 'job-5',
      queueName: 'validation-task',
      status: 'cancelled',
      progress: 30,
      timestamp: 100
    })).toBe('remove');
  });

  it('keeps the tooltip on a wrapper around disabled action buttons', () => {
    component.processes.data = [{
      id: 'job-2',
      queueName: 'coding-statistics',
      status: 'active',
      progress: 0,
      timestamp: 100
    }];
    fixture.detectChanges();

    const wrapper = fixture.debugElement.query(By.css('.action-tooltip-wrapper'));
    const button = wrapper.query(By.css('button'));

    expect(wrapper).toBeTruthy();
    expect(button.nativeElement.disabled).toBe(true);
  });

  it('maps queue names and statuses to user-facing labels', () => {
    expect(component.getQueueLabel('data-export')).toBe('Datenexport');
    expect(component.getQueueLabel('unknown-queue')).toBe('unknown-queue');
    expect(component.getStatusLabel('waiting')).toBe('Wartet');
    expect(component.getStatusLabel('cancelled')).toBe('Abgebrochen');
    expect(component.getStatusIcon('failed')).toBe('error');
  });

  it('formats progress, duration and details for real process rows', () => {
    const process: ProcessDto = {
      id: 'job-1',
      queueName: 'data-export',
      status: 'completed',
      progress: 99.7,
      timestamp: 1000,
      processedOn: 2000,
      finishedOn: 65000,
      data: {
        workspaceId: 7,
        exportType: 'test-results',
        isCancelled: false,
        personCount: 2
      }
    };

    expect(component.getProgressPercent(process)).toBe(100);
    expect(component.getProgressLabel(process)).toBe('100 %');
    expect(component.getDurationLabel(process)).toBe('1 min 3 s');
    expect(component.getProcessDetailItems(process)).toEqual([
      { label: 'Exporttyp', value: 'test-results' },
      { label: 'Personen', value: '2' },
      { label: 'Abgebrochen', value: 'Nein' }
    ]);
  });

  it('shows status chip, progress bar, time metadata and process details', () => {
    component.processes.data = [{
      id: 'job-5',
      queueName: 'data-export',
      status: 'failed',
      progress: { processed: 4 },
      failedReason: 'Export error',
      timestamp: 1000,
      processedOn: 2000,
      finishedOn: 5000,
      data: {
        exportType: 'test-results',
        fileName: 'export.csv'
      }
    }];
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('.status-chip')).nativeElement.textContent).toContain('Fehlgeschlagen');
    expect(fixture.debugElement.query(By.css('.muted-text')).nativeElement.textContent).toContain('Keine Fortschrittsangabe');
    expect(fixture.debugElement.query(By.css('.time-cell')).nativeElement.textContent).toContain('Gestartet');
    expect(fixture.debugElement.query(By.css('.failed-reason')).nativeElement.textContent).toContain('Export error');
    expect(fixture.debugElement.query(By.css('.detail-list')).nativeElement.textContent).toContain('export.csv');
  });
});
