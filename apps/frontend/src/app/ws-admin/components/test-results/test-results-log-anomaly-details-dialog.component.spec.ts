import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { TestResultsLogAnomalyDetailsDialogComponent } from './test-results-log-anomaly-details-dialog.component';

describe('TestResultsLogAnomalyDetailsDialogComponent', () => {
  it('can reach the final booklet using the German pagination controls', async () => {
    const rows = Array.from({ length: 721 }, (_, index) => ({
      bookletId: index + 1,
      code: `Beispiel ${index + 1}`,
      maxSeverity: 'warning',
      anomalies: []
    }));
    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, TestResultsLogAnomalyDetailsDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { rows, affectedBooklets: rows.length, truncated: false } },
        { provide: MatDialogRef, useValue: { close: jest.fn() } }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(TestResultsLogAnomalyDetailsDialogComponent);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain('1 - 50 von 721');
    expect(root.querySelectorAll('.anomaly-row')).toHaveLength(50);
    root.querySelector<HTMLButtonElement>('button[aria-label="Letzte Seite"]')!.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('701 - 721 von 721');
    expect(root.querySelectorAll('.anomaly-row')).toHaveLength(21);
    expect(root.textContent).toContain('Beispiel 721');
  });
});
