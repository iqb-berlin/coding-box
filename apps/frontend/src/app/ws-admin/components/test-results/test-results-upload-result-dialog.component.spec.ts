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
    translateService.use('de');

    fixture = TestBed.createComponent(TestResultsUploadResultDialogComponent);
    component = fixture.componentInstance;
  });

  it('shows a retry when coding freshness is unavailable and displays the recovered warnings', () => {
    const reloadCodingContext = jest.fn(() => of({
      codingFreshness: { ...data.result.codingFreshness!, hasChangedCodedResults: true },
      codingFreshnessLoadFailed: false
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
    expect(component.importOutcomeTitle).toBe('Import verarbeitet, Hinweise prüfen');
    expect(component.importOutcomeText).toBe(
      'Im Tab Probleme 2 technische Hinweise prüfen, bevor mit den Daten weitergearbeitet wird.'
    );
    expect(component.importOutcomeMetrics).toEqual([
      { label: 'Testpersonen', value: 1 },
      { label: 'Testhefte', value: 1 },
      { label: 'Aufgaben-IDs', value: 1 },
      { label: 'Antwortwerte', value: 3 }
    ]);
    expect(component.responseRowsNeedExplanation).toBe(true);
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

  it('shows a successful first import even when the first coding run is pending', () => {
    component.data = { ...data, result: { ...data.result, issues: [] } };
    fixture.detectChanges();
    expect(component.importOutcomeTitle).toBe('Import erfolgreich verarbeitet');
    expect(fixture.nativeElement.textContent).toContain('Antwortdaten wurden verarbeitet.');
    expect(fixture.nativeElement.querySelector('.freshness-header')).toBeNull();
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

  it('shows the coding warning for changed coded results only on a response import', () => {
    const result = { ...data.result, codingFreshness: { ...data.result.codingFreshness!, hasChangedCodedResults: true } };
    component.data = { ...data, result };
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.freshness-header')?.textContent).toContain('Bereits kodierte Testergebnisse wurden geändert');
    component.data = { ...data, result, resultType: 'logs' };
    expect(component.hasCodingFreshnessWarning).toBe(false);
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
