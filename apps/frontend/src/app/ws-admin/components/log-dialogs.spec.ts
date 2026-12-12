import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { GermanTranslationsTestingModule } from '../../../testing/german-translations';
import type { Booklet } from './test-results/test-results.models';
import { LogDialogComponent } from './booklet-log-dialog/log-dialog.component';
import { UnitLogsDialogComponent } from './unit-logs-dialog/unit-logs-dialog.component';

describe('test result log dialogs', () => {
  function render(
    logs: { key: string; parameter: string; ts: string }[],
    unit = false,
    navigationStatus?: Booklet['navigationStatus']
  ): HTMLElement {
    TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, LogDialogComponent, UnitLogsDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { logs, navigationStatus, sessions: [{ ts: '0' }] } },
        { provide: MatDialogRef, useValue: {} }
      ]
    });
    const fixture = unit ? TestBed.createComponent(UnitLogsDialogComponent) : TestBed.createComponent(LogDialogComponent);
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it.each([
    ['complete', 'Navigationsmeldung für alle berücksichtigten Aufgaben'],
    ['incomplete', 'Navigationsmeldung fehlt'],
    ['no_logs', 'Keine Logdaten für diese Auswertung'],
    [null, 'Navigation nicht bestimmbar']
  ] as const)('shows the server navigation status %s without guessing from the loaded logs', (status, label) => {
    const view = render([], false, status);
    expect(view.querySelector('.unit-progress')?.textContent?.trim()).toBe(label);
  });

  it('explains a span ending before another dated start', () => {
    const view = render([
      { key: 'CONTROLLER', parameter: 'LOADING', ts: '70000' },
      { key: 'CONTROLLER', parameter: 'RUNNING', ts: '1000' },
      { key: 'CONTROLLER', parameter: 'TERMINATED_PAUSED', ts: '61000' }
    ]);
    expect(view.textContent).toContain('01:00');
    expect(view.textContent).toContain('vor einem weiteren Start');
  });

  it('keeps undated entries and sessions visible without assigning an epoch date', () => {
    const logs = [
      { key: 'CONNECTION', parameter: 'LOST', ts: '0' },
      { key: 'CONTROLLER', parameter: 'RUNNING', ts: '1797057669479' }
    ];
    const view = render(logs);
    const times = Array.from(view.querySelectorAll('.log-timestamp'), entry => entry.textContent?.trim());
    expect(times).toHaveLength(2);
    expect(times[0]).toContain('2026');
    expect(times[1]).toBe('Zeitpunkt unbekannt');
    expect(view.querySelector('.session-timestamp')?.textContent?.trim()).toBe('Zeitpunkt unbekannt');
    expect(view.textContent).toContain('LOST');
    expect(logs[0].ts).toBe('0');
  });

  it('shows the dated booklet span across pauses and runs regardless of input order', () => {
    const view = render([
      { key: 'CONTROLLER', parameter: 'TERMINATED', ts: '61000' },
      { key: 'CONTROLLER', parameter: 'RUNNING', ts: '201000' },
      { key: 'CONTROLLER', parameter: 'TERMINATED_PAUSED', ts: '202000' },
      { key: 'CONTROLLER', parameter: 'RUNNING', ts: '1000' },
      { key: 'CONTROLLER', parameter: 'PAUSED', ts: '201500' },
      { key: 'CONTROLLER', parameter: 'RUNNING', ts: '0' }
    ]);
    expect(view.querySelector('.duration-value')?.textContent?.trim()).toBe('03:21');
    expect(view.textContent).toContain('Zeitspanne im Heft');
    expect(view.textContent).toContain('Pausen und Unterbrechungen');
  });

  it.each(['0', '-1', '', 'invalid', '1000', '900'])('omits a span with an ambiguous or invalid end time %s', ts => {
    const view = render([
      { key: 'CONTROLLER', parameter: 'RUNNING', ts: '1000' },
      { key: 'CONTROLLER', parameter: 'TERMINATED', ts }
    ]);
    expect(view.querySelector('.processing-duration')).toBeNull();
  });

  it('also handles an undated start in the unit log', () => {
    const view = render([
      { key: 'STARTED', parameter: '', ts: '0' },
      { key: 'ENDED', parameter: '', ts: '1797057669479' }
    ], true);
    expect(view.textContent).toContain('Zeitpunkt unbekannt');
    expect(view.querySelector('.processing-duration')).toBeNull();
  });
});
