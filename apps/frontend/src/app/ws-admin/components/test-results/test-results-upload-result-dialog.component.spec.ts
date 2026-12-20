import { of } from 'rxjs';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import {
  TestResultsUploadResultDialogComponent,
  TestResultsUploadResultDialogData
} from './test-results-upload-result-dialog.component';

describe('TestResultsUploadResultDialogComponent', () => {
  let fixture: ComponentFixture<TestResultsUploadResultDialogComponent>;
  let component: TestResultsUploadResultDialogComponent;
  let dialogRef: { close: jest.Mock };

  const data: TestResultsUploadResultDialogData = {
    resultType: 'responses',
    logMetricsScope: 'files',
    manualAppliedResultsOverview: {
      totalIncompleteResponses: 10,
      appliedResponses: 7,
      remainingResponses: 3,
      completionPercentage: 70
    },
    manualAppliedResultsOverviewLoadFailed: false,
    result: {
      expected: {
        testPersons: 1,
        testGroups: 1,
        uniqueBooklets: 1,
        uniqueUnits: 1,
        uniqueResponses: 3
      },
      before: {
        testPersons: 1,
        testGroups: 1,
        uniqueBooklets: 1,
        uniqueUnits: 1,
        uniqueResponses: 1
      },
      after: {
        testPersons: 2,
        testGroups: 1,
        uniqueBooklets: 2,
        uniqueUnits: 2,
        uniqueResponses: 4
      },
      delta: {
        testPersons: 1,
        testGroups: 0,
        uniqueBooklets: 1,
        uniqueUnits: 1,
        uniqueResponses: 3
      },
      responseStatusCounts: { COMPLETE: 2, OPEN: 1 },
      issues: [
        {
          level: 'warning', category: 'unit_not_found', message: 'Unit missing', fileName: 'a.csv', rowIndex: 2
        },
        {
          level: 'error', category: 'other', message: 'Other problem', fileName: 'b.csv'
        }
      ],
      importSummary: {
        totalRows: 4,
        responseRows: 4,
        issueCounts: {
          unit_not_found: 1,
          other: 1
        }
      },
      importedResponses: true,
      codingFreshness: {
        workspaceId: 1,
        currentRevision: 2,
        items: [
          {
            version: 'v1',
            state: 'PENDING',
            unitCount: 1,
            affectedResponseCount: 3
          },
          {
            version: 'v3',
            state: 'PENDING',
            unitCount: 1,
            affectedResponseCount: 3
          }
        ]
      },
      logMetrics: {
        bookletsWithLogs: 1,
        totalBooklets: 2,
        unitsWithLogs: 1,
        totalUnits: 2,
        bookletDetails: [{ name: 'B2', hasLog: false }, { name: 'B1', hasLog: true }],
        unitDetails: [
          { bookletName: 'B1', unitKey: 'U2', hasLog: false },
          { bookletName: 'B1', unitKey: 'U1', hasLog: true }
        ]
      }
    } as never
  };

  beforeEach(async () => {
    dialogRef = { close: jest.fn() };

    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule,
        TestResultsUploadResultDialogComponent,
        TranslateModule.forRoot()
      ],
      providers: [
        { provide: MatDialogRef, useValue: dialogRef },
        { provide: MAT_DIALOG_DATA, useValue: data }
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
      }
    }, true);
    translateService.use('de');

    fixture = TestBed.createComponent(TestResultsUploadResultDialogComponent);
    component = fixture.componentInstance;
  });

  it.each([
    ['files', 'Logdaten in den importierten Dateien', 'Bei mehreren Importaufträgen'],
    ['workspace', 'Logdaten im Arbeitsbereich nach dem Import', 'Jeder berücksichtigte Heftname zählt einmal']
  ] as const)('shows the source of %s log metrics', (scope, title, hint) => {
    component.data = { ...data, logMetricsScope: scope, result: { ...data.result, importedLogs: true } };
    fixture.detectChanges();
    const section: HTMLElement = fixture.nativeElement.querySelector('.log-coverage-section');
    expect(section.querySelector('.section-title')?.textContent).toBe(title);
    expect(section.textContent).toContain(hint);
    const counts = section.querySelectorAll('.v');
    expect(counts[1].textContent?.replace(/\s/g, '')).toBe(scope === 'workspace' ? '1/2' : '1');
  });

  it('shows a retry when coding freshness is unavailable and displays the recovered warnings', () => {
    const reloadCodingContext = jest.fn(() => of({
      codingFreshness: data.result.codingFreshness,
      codingFreshnessLoadFailed: false,
      manualOverview: { overview: data.manualAppliedResultsOverview, loadFailed: false }
    }));
    component.data = {
      ...data,
      result: { ...data.result, codingFreshness: undefined },
      reloadCodingContext
    };

    fixture.detectChanges();
    const view: HTMLElement = fixture.nativeElement;
    expect(view.textContent).toContain('Der Kodierstand konnte noch nicht geladen werden.');
    const retryButton = Array.from(view.querySelectorAll('button')).find(button => button.textContent?.includes('Kodierstand erneut laden'));
    retryButton?.click();
    fixture.detectChanges();

    expect(reloadCodingContext).toHaveBeenCalledTimes(1);
    expect(view.textContent).not.toContain('Der Kodierstand konnte noch nicht geladen werden.');
    expect(component.hasCodingFreshnessWarning).toBe(true);
  });

  it('filters and formats upload result details', () => {
    expect(component.result).toBe(data.result);
    expect(component.issues).toHaveLength(2);
    expect(component.statusCounts).toEqual([
      { status: 'COMPLETE', count: 2 },
      { status: 'OPEN', count: 1 }
    ]);
    expect(component.getCategoryLabel('unit_not_found')).toBe('Unit nicht gefunden');
    expect(component.getCategoryLabel('csv_columns')).toBe('CSV-Spalten fehlen');
    expect(component.getCategoryLabel('no_logs_saved')).toBe('Keine Logs gespeichert');
    expect(component.getCategoryLabel('custom')).toBe('custom');
    expect(component.emptyIssuesMessage).toBe('Keine technischen Importprobleme gefunden.');
    expect(component.issueSummaryEntries).toEqual([
      { category: 'other', label: 'Sonstiges', count: 1 },
      { category: 'unit_not_found', label: 'Unit nicht gefunden', count: 1 }
    ]);
    expect(component.dialogTitle).toBe('Upload-Ergebnis (Antworten)');
    expect(component.dialogIcon).toBe('upload_file');
    expect(component.importOutcomeTitle).toBe('Import verarbeitet, Hinweise und Auto-Coding prüfen');
    expect(component.importOutcomeText).toBe(
      'Im Tab Probleme 2 technische Hinweise prüfen, bevor mit den Daten weitergearbeitet wird. ' +
      'Die Kodier- und Auswertungsansicht ist erst vollständig, nachdem die offenen Auto-Coding-Schritte ' +
      'abgeschlossen wurden.'
    );
    expect(component.importOutcomeMetrics).toEqual([
      { label: 'Testpersonen', value: 1 },
      { label: 'Testhefte', value: 1 },
      { label: 'Aufgaben-IDs', value: 1 },
      { label: 'Antwortwerte', value: 3 }
    ]);
    expect(component.responseRowsNeedExplanation).toBe(true);
    expect(component.codingFreshnessDialogTitle).toBe('Auto-Coding starten');
    expect(component.codingFreshnessSummaryText).toBe(
      '1 Aufgabenbearbeitung benötigt Auto-Coding 1. ' +
      'Dabei werden 3 Antwortwerte berücksichtigt.'
    );
    expect(component.codingFreshnessWarnings).toEqual([
      expect.objectContaining({ version: 'v1' })
    ]);
    expect(component.codingFreshnessDisplayWarnings).toEqual(component.codingFreshnessWarnings);
    expect(component.getCodingFreshnessChipLabel(data.result.codingFreshness!.items[0])).toBe(
      'Auto-Coding 1: 1 Aufgabenbearbeitung starten'
    );
    expect(component.filteredIssues).toBe(component.filteredIssues);
    expect(component.issueExportButtonLabel).toBe('Probleme exportieren (2)');
    expect(component.buildIssueExportCsv()).toContain(
      '"Nr.";"Importart";"Typ";"Kategorie";"Kategorie (Text)";"Meldung";"Datei";"Zeile"\n' +
      '"1";"Antworten";"warning";"unit_not_found";"Unit nicht gefunden";"Unit missing";"a.csv";"2"'
    );

    component.selectedCategory = 'unit_not_found';
    expect(component.filteredIssues).toHaveLength(1);
    expect(component.issueExportButtonLabel).toBe('Gefilterte exportieren (1)');
    expect(component.emptyIssuesMessage).toBe('Keine passenden technischen Importprobleme gefunden.');
    expect(component.buildIssueExportCsv()).not.toContain('"Other problem"');
    component.filterText = 'missing';
    expect(component.filteredIssues).toHaveLength(1);
    component.filterText = 'nomatch';
    expect(component.filteredIssues).toHaveLength(0);

    expect(component.hasAnyLogDetails).toBe(true);
    expect(component.detailTabLabel).toBe('Details (2)');
    expect(component.emptyDetailMessage).toBe('Keine Booklets gefunden.');
    component.detailStatusFilter = 'withLogs';
    expect(component.filteredBookletDetails).toEqual([{ name: 'B1', hasLog: true }]);
    component.detailStatusFilter = 'withoutLogs';
    expect(component.filteredBookletDetails).toEqual([{ name: 'B2', hasLog: false }]);
    component.detailStatusFilter = 'all';

    component.detailFilterText = 'b1';
    expect(component.filteredBookletDetails).toEqual([{ name: 'B1', hasLog: true }]);
    expect(component.filteredUnitDetails.map(u => u.unitKey)).toEqual(['U1', 'U2']);
    expect(component.trackByIssue(0, data.result.issues![0])).toContain('Unit missing');
    expect(component.trackByBookletDetail(0, component.bookletDetails[0])).toBe('B2-false');
    expect(component.trackByUnitDetail(0, component.unitDetails[0])).toBe('B1-U2-false');
    component.onCategoryChange();
    component.close();
    expect(dialogRef.close).toHaveBeenCalled();
  });

  it('keeps the import status explicit when auto-coding is still open', () => {
    component.data = {
      ...data,
      result: {
        ...data.result,
        issues: undefined,
        importSummary: {
          ...data.result.importSummary,
          issueCounts: undefined
        }
      } as never
    };

    expect(component.importOutcomeTitle).toBe('Import verarbeitet, Auto-Coding ausstehend');
    expect(component.importOutcomeText).toBe(
      'Antwortdaten wurden verarbeitet. Keine technischen Importprobleme gefunden. ' +
      'Die Kodier- und Auswertungsansicht ist erst vollständig, nachdem die offenen Auto-Coding-Schritte ' +
      'abgeschlossen wurden.'
    );
  });

  it('explains response skip mode and exposes skipped unit counts', () => {
    component.data = {
      ...data,
      result: {
        ...data.result,
        issues: undefined,
        codingFreshness: undefined,
        importSummary: {
          totalRows: 1,
          responseRows: 1,
          overwriteMode: 'skip',
          scope: 'person',
          savedResponses: 0,
          skippedExistingUnits: 1,
          skippedExistingResponses: 2
        }
      } as never
    };

    expect(component.importOutcomeMetrics).toEqual([
      { label: 'Testpersonen', value: 1 },
      { label: 'Testhefte', value: 1 },
      { label: 'Aufgaben-IDs', value: 1 },
      { label: 'Antwortwerte', value: 3 },
      { label: 'gespeicherte Antwortwerte', value: 0 },
      { label: 'übersprungene vorhandene Units', value: 1 },
      { label: 'nicht gemergte Antwortwerte', value: 2 }
    ]);
    expect(component.responseImportModeSummary).toBe(
      'Skip-Modus: 1 vorhandene Unit wurde vollständig übersprungen. ' +
      '2 Antwortwerte daraus wurden nicht in diese Unit gemerged. ' +
      '0 neue Antwortwerte wurden gespeichert.'
    );
  });

  it('ignores zero-count coding freshness rows', () => {
    component.data = {
      resultType: 'responses',
      manualAppliedResultsOverview: data.manualAppliedResultsOverview,
      manualAppliedResultsOverviewLoadFailed: data.manualAppliedResultsOverviewLoadFailed,
      result: {
        ...data.result,
        codingFreshness: {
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
      } as never
    };

    expect(component.codingFreshnessWarnings).toEqual([]);
    expect(component.hasCodingFreshnessWarning).toBe(false);
    expect(component.codingFreshnessDialogTitle).toBe('Kodierstand aktuell');
  });

  it('shows second auto-coding as waiting when manual coding is still open', () => {
    component.data = {
      resultType: 'responses',
      manualAppliedResultsOverview: {
        totalIncompleteResponses: 671,
        appliedResponses: 210,
        remainingResponses: 461,
        completionPercentage: 31
      },
      manualAppliedResultsOverviewLoadFailed: false,
      result: {
        ...data.result,
        codingFreshness: {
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
      } as never
    };

    expect(component.hasCodingFreshnessWarning).toBe(true);
    expect(component.codingFreshnessWarnings).toEqual([]);
    expect(component.codingFreshnessDisplayWarnings).toHaveLength(1);
    expect(component.codingFreshnessDialogTitle).toBe('Manuelle Kodierung abschließen');
    expect(component.codingFreshnessSummaryText).toContain('Auto-Coding 2 ist der nächste Schritt');
    expect(component.codingFreshnessSummaryText).toContain('461 manuelle Kodierergebnisse offen');
    expect(component.getCodingFreshnessChipLabel(component.codingFreshnessDisplayWarnings[0])).toBe(
      'Auto-Coding 2: 671 Aufgabenbearbeitungen wartet'
    );
  });

  it('shows second auto-coding as actionable once manual coding is complete', () => {
    component.data = {
      resultType: 'responses',
      manualAppliedResultsOverview: {
        totalIncompleteResponses: 671,
        appliedResponses: 671,
        remainingResponses: 0,
        completionPercentage: 100
      },
      manualAppliedResultsOverviewLoadFailed: false,
      result: {
        ...data.result,
        codingFreshness: {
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
      } as never
    };

    expect(component.codingFreshnessWarnings).toHaveLength(1);
    expect(component.codingFreshnessDialogTitle).toBe('Auto-Coding starten');
    expect(component.codingFreshnessSummaryText).toBe(
      '671 Aufgabenbearbeitungen benötigen Auto-Coding 2. ' +
      'Dabei werden 5098 Antwortwerte berücksichtigt.'
    );
  });
  it('cancels queued viewport refreshes when its dialog is destroyed', () => {
    jest.useFakeTimers();
    const viewport = { scrollToIndex: jest.fn(), checkViewportSize: jest.fn() };
    const query = jest.spyOn(component, 'issuesViewport').mockReturnValue(viewport as never);
    try {
      component.filterText = 'missing';
      component.selectedCategory = 'unit_not_found';
      fixture.destroy();
      jest.runOnlyPendingTimers();
      expect(viewport.scrollToIndex).not.toHaveBeenCalled();
      expect(viewport.checkViewportSize).not.toHaveBeenCalled();
    } finally { query.mockRestore(); jest.useRealTimers(); }
  });
});
