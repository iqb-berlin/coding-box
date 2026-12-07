import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import {
  BehaviorSubject, of, Subject, throwError
} from 'rxjs';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { ItemMatrixDiagnosticsHistoryComponent } from './item-matrix-diagnostics-history.component';
import { AppService } from '../../../core/services/app.service';
import { ExportJobService } from '../../../shared/services/file/export-job.service';

describe('saved item matrix diagnoses', () => {
  const entry = {
    archiveId: 'saved-id',
    jobId: 'deleted-job',
    createdAt: 1000,
    total: 5480,
    version: 'v2' as const,
    matrixValue: 'score' as const,
    missingsProfileId: 4
  };
  const workspace$ = new BehaviorSubject(5);
  const app = { selectedWorkspaceId: 5, selectedWorkspaceId$: workspace$ };
  const backend = {
    listArchivedItemMatrixDiagnostics: jest.fn(),
    getArchivedItemMatrixDiagnostics: jest.fn(),
    downloadArchivedItemMatrixDiagnostics: jest.fn()
  };
  const dialog = { open: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    app.selectedWorkspaceId = 5;
    workspace$.next(5);
    backend.listArchivedItemMatrixDiagnostics.mockReturnValue(of([entry]));
    backend.getArchivedItemMatrixDiagnostics.mockReturnValue(of({ total: 5480, sampleLimit: 20, groups: [] }));
    await TestBed.configureTestingModule({
      imports: [ItemMatrixDiagnosticsHistoryComponent, GermanTranslationsTestingModule],
      providers: [provideZonelessChangeDetection(), { provide: AppService, useValue: app },
        { provide: ExportJobService, useValue: backend }, { provide: MatDialog, useValue: dialog }]
    }).compileComponents();
  });

  it('loads and opens persisted diagnoses without a job or status request', () => {
    const fixture = TestBed.createComponent(ItemMatrixDiagnosticsHistoryComponent);
    fixture.detectChanges();
    expect(backend.listArchivedItemMatrixDiagnostics).not.toHaveBeenCalled();
    fixture.nativeElement.querySelector('[data-cy="toggle-saved-diagnostics"]').click();
    fixture.detectChanges();
    expect(backend.listArchivedItemMatrixDiagnostics).toHaveBeenCalledWith(5);
    expect(fixture.nativeElement.querySelector('tbody').textContent).toContain('Score');
    fixture.nativeElement.querySelector('[data-cy="open-saved-diagnostics"]').click();
    expect(backend.getArchivedItemMatrixDiagnostics).toHaveBeenCalledWith(5, 'saved-id');
    expect(dialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      data: expect.objectContaining({ total: 5480, downloadFullCsv: expect.any(Function) })
    }));
  });

  it('offers the complete CSV download and reports failures', () => {
    const fixture = TestBed.createComponent(ItemMatrixDiagnosticsHistoryComponent);
    backend.downloadArchivedItemMatrixDiagnostics.mockReturnValue(throwError(() => new Error('offline')));
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[data-cy="toggle-saved-diagnostics"]').click();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[data-cy="download-saved-diagnostics"]').click();
    fixture.detectChanges();
    expect(backend.downloadArchivedItemMatrixDiagnostics).toHaveBeenCalledWith(5, 'saved-id');
    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('keeps the selected page on reopening and clamps it when a shorter list is requested', () => {
    const entries = Array.from({ length: 12 }, (_, index) => ({
      ...entry, archiveId: String(index), total: index + 1
    }));
    backend.listArchivedItemMatrixDiagnostics.mockReturnValueOnce(of(entries));
    const fixture = TestBed.createComponent(ItemMatrixDiagnosticsHistoryComponent);
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('[data-cy="toggle-saved-diagnostics"]');
    toggle.click();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.mat-mdc-paginator-navigation-next').click();
    fixture.detectChanges();
    toggle.click();
    fixture.detectChanges();
    toggle.click();
    fixture.detectChanges();
    expect(backend.listArchivedItemMatrixDiagnostics).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelectorAll('tbody tr')).toHaveLength(2);
    fixture.nativeElement.querySelector('[data-cy="load-saved-diagnostics"]').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('tbody').textContent).toContain('5480');
  });

  it('shares a pending list request across toggles and caches an empty archive', () => {
    const pending = new Subject<typeof entry[]>();
    backend.listArchivedItemMatrixDiagnostics.mockReturnValueOnce(pending);
    const fixture = TestBed.createComponent(ItemMatrixDiagnosticsHistoryComponent);
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('[data-cy="toggle-saved-diagnostics"]');
    toggle.click();
    toggle.click();
    toggle.click();
    pending.next([]);
    fixture.detectChanges();
    toggle.click();
    toggle.click();
    fixture.detectChanges();
    expect(backend.listArchivedItemMatrixDiagnostics).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Keine gespeicherten');
  });

  it('ignores a late download error even after switching back to the original workspace', () => {
    const pending = new Subject<Blob>();
    backend.downloadArchivedItemMatrixDiagnostics.mockReturnValueOnce(pending);
    const fixture = TestBed.createComponent(ItemMatrixDiagnosticsHistoryComponent);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[data-cy="toggle-saved-diagnostics"]').click();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[data-cy="download-saved-diagnostics"]').click();
    app.selectedWorkspaceId = 6;
    workspace$.next(6);
    app.selectedWorkspaceId = 5;
    workspace$.next(5);
    pending.error(new Error('previous workspace session'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  it('closes on workspace change, ignores stale rows and retries failed loads on reopening', () => {
    const pending = new Subject<typeof entry[]>();
    backend.listArchivedItemMatrixDiagnostics.mockReturnValueOnce(pending);
    const fixture = TestBed.createComponent(ItemMatrixDiagnosticsHistoryComponent);
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector('[data-cy="toggle-saved-diagnostics"]');
    toggle.click();
    fixture.detectChanges();
    app.selectedWorkspaceId = 6;
    workspace$.next(6);
    pending.next([entry]);
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(fixture.nativeElement.querySelector('[data-cy="download-saved-diagnostics"]')).toBeNull();
    backend.listArchivedItemMatrixDiagnostics.mockReturnValueOnce(throwError(() => new Error('offline')));
    toggle.click();
    fixture.detectChanges();
    expect(backend.listArchivedItemMatrixDiagnostics).toHaveBeenLastCalledWith(6);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-cy="load-saved-diagnostics"]').disabled).toBe(false);
    toggle.click();
    toggle.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('tbody tr')).toHaveLength(1);
  });
});
