import { TestBed } from '@angular/core/testing';
import { NEVER, of, throwError } from 'rxjs';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { AppService } from '../../../core/services/app.service';
import { TestResultService } from '../../../shared/services/test-result/test-result.service';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { TestResultsLogAnomalyDetailsDialogComponent } from './test-results-log-anomaly-details-dialog.component';

describe('TestResultsLogAnomalyDetailsDialogComponent', () => {
  const service = {
    getBookletLogs: jest.fn().mockReturnValue(of({ logs: [{}], sessions: [] })),
    requestUnitLogs: jest.fn().mockReturnValue(of([{}]))
  };
  const loadPage = jest.fn();
  const open = jest.fn();

  beforeEach(async () => {
    open.mockReset().mockReturnValue({ afterClosed: () => NEVER });
    service.getBookletLogs.mockReturnValue(of({ logs: [{}], sessions: [] }));
    service.requestUnitLogs.mockReturnValue(of([{}]));
    const rows = Array.from({ length: 1021 }, (_, index) => ({
      bookletId: index + 1,
      code: `Beispiel ${index + 1}`,
      maxSeverity: 'warning',
      hasResponses: false,
      anomalies: [{
        code: 'player_run_unclear',
        label: 'Zuordnung',
        severity: 'info',
        evidence: 'Durchlauf prüfen',
        count: 1,
        units: [{ id: 8, name: 'Beispielaufgabe' }]
      }]
    }));
    const page = (offset: number) => of({ data: rows.slice(offset, offset + 50), total: rows.length, withResponses: 900 });
    loadPage.mockReset().mockImplementation(page);
    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, TestResultsLogAnomalyDetailsDialogComponent],
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            workspaceId: 7, label: 'Auswahl', initialPage: { data: rows.slice(0, 50), total: rows.length, withResponses: 900 }, loadPage
          }
        },
        { provide: MatDialogRef, useValue: { close: jest.fn(), beforeClosed: () => NEVER } },
        { provide: AppService, useValue: { selectedWorkspaceId: 7, selectedWorkspaceId$: of(7) } },
        { provide: TestResultService, useValue: service }
      ]
    }).overrideProvider(MatDialog, { useValue: { open } }).compileComponents();
  });

  it('can reach the final booklet past the API limit using the German pagination controls', () => {
    const fixture = TestBed.createComponent(TestResultsLogAnomalyDetailsDialogComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('1 - 50 von 1021');
    expect(root.querySelectorAll('.anomaly-row')).toHaveLength(50);
    root.querySelector<HTMLButtonElement>('button[aria-label="Letzte Seite"]')!.click();
    fixture.detectChanges();
    expect(loadPage).toHaveBeenCalledWith(1000);
    expect(root.textContent).toContain('1001 - 1021 von 1021');
    expect(root.querySelectorAll('.anomaly-row')).toHaveLength(21);
    expect(root.textContent).toContain('Beispiel 1021');
  });

  it('keeps the previous page after a failure and retries the requested offset', () => {
    loadPage.mockReturnValueOnce(throwError(() => new Error('test')));
    const fixture = TestBed.createComponent(TestResultsLogAnomalyDetailsDialogComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLButtonElement>('button[aria-label="Letzte Seite"]')!.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('1 - 50 von 1021');
    root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Beispiel 1021');
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('opens the booklet and affected unit independently of responses', () => {
    const fixture = TestBed.createComponent(TestResultsLogAnomalyDetailsDialogComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('Keine sichtbaren Antworten');
    root.querySelector<HTMLButtonElement>('.log-links button')!.click();
    expect(service.getBookletLogs).toHaveBeenCalledWith(7, 1);
    root.querySelector<HTMLElement>('summary')!.click();
    expect(root.querySelector('details')?.open).toBe(true);
    root.querySelector<HTMLButtonElement>('details button')!.click();
    expect(service.requestUnitLogs).toHaveBeenCalledWith(7, 8);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
