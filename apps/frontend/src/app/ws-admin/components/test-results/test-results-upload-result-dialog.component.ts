import { CommonModule } from '@angular/common';
import {
  Component, viewChild, ChangeDetectionStrategy, DestroyRef, OnDestroy, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatTabsModule } from '@angular/material/tabs';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatOptionModule } from '@angular/material/core';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { finalize, type Observable } from 'rxjs';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { TestResultsUploadIssueDto, TestResultsUploadResultDto } from '../../../../../../../api-dto/files/test-results-upload-result.dto';
import { buildCsv, downloadCsvFile } from '../validation-dialog/shared/validation-export.util';
import {
  CodingFreshnessState,
  CodingFreshnessSummaryItemDto,
  CodingFreshnessVersion
} from '../../../../../../../api-dto/coding/coding-freshness.dto';
import {
  CODING_FRESHNESS_TASK_RESULT_HELP_KEY,
  getCodingFreshnessAffectedResponseCount,
  getCodingFreshnessAffectedTaskResultCount,
  getCodingFreshnessAttentionTitle,
  getCodingFreshnessChipLabel,
  getCodingFreshnessManualReviewGuidanceText,
  getCodingFreshnessStateLabel,
  getCodingFreshnessSummaryText,
  getCodingFreshnessVersionLabel,
  formatCodingFreshnessTaskResultCount,
  getSecondAutocodingFreshnessWarnings,
  isCodingFreshnessOpenWarning,
  isSecondAutocodingWaitingForManualCoding,
  ManualCodingCompletionOverview,
  SECOND_AUTOCODING_WAITING_TRANSLATION_KEYS
} from '../../../shared/utils/coding-freshness-text.util';
import type { UploadCodingContext } from '../../services/test-results-upload-coding-context';

export type TestResultsUploadResultDialogData = {
  resultType: 'logs' | 'responses';
  logMetricsScope: 'workspace' | 'files';
  result: TestResultsUploadResultDto;
  manualAppliedResultsOverview: ManualCodingCompletionOverview | null;
  manualAppliedResultsOverviewLoadFailed: boolean;
  reloadCodingContext?: () => Observable<UploadCodingContext>;
};

type LogBookletDetail = { name: string; hasLog: boolean };
type LogUnitDetail = { bookletName: string; unitKey: string; hasLog: boolean };
type ImportOutcomeMetric = { label: string; value: number };

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-results-upload-result-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatTabsModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatOptionModule,
    TranslateModule,
    ScrollingModule
  ],
  templateUrl: './test-results-upload-result-dialog.component.html',
  styleUrls: ['./test-results-upload-result-dialog.component.scss']
})
export class TestResultsUploadResultDialogComponent implements OnDestroy {
  private readonly uiTranslate = injectUiTranslator();

  private dialogRef = inject<MatDialogRef<TestResultsUploadResultDialogComponent>>(MatDialogRef);
  private translateService = inject(TranslateService);
  data = inject<TestResultsUploadResultDialogData>(MAT_DIALOG_DATA);

  private readonly destroyRef = inject(DestroyRef);
  private readonly reloadedCodingContext = signal<UploadCodingContext | null>(null);
  protected readonly isReloadingCodingContext = signal(false);

  protected hasMissingCodingFreshness(): boolean {
    return this.reloadedCodingContext()?.codingFreshnessLoadFailed ?? !!this.data.reloadCodingContext;
  }

  protected retryCodingContext(): void {
    if (!this.data.reloadCodingContext || this.isReloadingCodingContext()) return;
    this.isReloadingCodingContext.set(true);
    this.data.reloadCodingContext().pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.isReloadingCodingContext.set(false))
    ).subscribe(context => this.reloadedCodingContext.set(context));
  }

  private get manualOverview() {
    return this.reloadedCodingContext()?.manualOverview ?? {
      overview: this.data.manualAppliedResultsOverview,
      loadFailed: this.data.manualAppliedResultsOverviewLoadFailed
    };
  }

  private readonly viewportRefreshTimers = new Set<number>();

  ngOnDestroy(): void {
    this.viewportRefreshTimers.forEach(timeout => window.clearTimeout(timeout));
    this.viewportRefreshTimers.clear();
  }

  readonly issuesViewport = viewChild<CdkVirtualScrollViewport>('issuesViewport');

  private issueFilterText = '';
  private issueCategory: string | null = null;
  private readonly emptyIssues: TestResultsUploadIssueDto[] = [];
  private filteredIssuesCache: {
    source: TestResultsUploadIssueDto[];
    category: string | null;
    query: string;
    result: TestResultsUploadIssueDto[];
  } | null = null;

  get result(): TestResultsUploadResultDto {
    return this.data.result;
  }

  get dialogTitle(): string {
    if (this.result.importedResponses && this.result.importedLogs) {
      return this.uiTranslate('ui-text.test-results-upload-result-dialog.responses-and-logs-title');
    }

    return this.uiTranslate('ui-text.test-results-upload-result-dialog.title', { resultTypeLabel: this.resultTypeLabel });
  }

  get dialogIcon(): string {
    if (this.result.importedResponses && this.result.importedLogs) {
      return 'sync_alt';
    }

    return this.data.resultType === 'logs' ? 'article' : 'upload_file';
  }

  get filterText(): string {
    return this.issueFilterText;
  }

  set filterText(value: string) {
    const nextValue = value || '';
    if (nextValue === this.issueFilterText) {
      return;
    }
    this.issueFilterText = nextValue;
    this.invalidateIssueFilter();
    this.scheduleIssueViewportRefresh(true);
  }

  get selectedCategory(): string | null {
    return this.issueCategory;
  }

  set selectedCategory(value: string | null) {
    if (value === this.issueCategory) {
      return;
    }
    this.issueCategory = value;
    this.invalidateIssueFilter();
    this.scheduleIssueViewportRefresh(true);
  }

  get issues(): TestResultsUploadIssueDto[] {
    return this.result.issues || this.emptyIssues;
  }

  get filteredIssues(): TestResultsUploadIssueDto[] {
    const source = this.issues;
    const category = this.selectedCategory;
    const query = (this.filterText || '').trim().toUpperCase();

    if (
      this.filteredIssuesCache &&
      this.filteredIssuesCache.source === source &&
      this.filteredIssuesCache.category === category &&
      this.filteredIssuesCache.query === query
    ) {
      return this.filteredIssuesCache.result;
    }

    let filtered = source;

    // Filter by category
    if (category) {
      filtered = filtered.filter(i => i.category === category);
    }

    // Filter by search text
    if (query) {
      filtered = filtered.filter(i => {
        const parts = [i.level, i.message, i.fileName, i.category, String(i.rowIndex ?? '')]
          .filter(Boolean)
          .map(s => String(s).toUpperCase());
        return parts.some(p => p.includes(query));
      });
    }

    this.filteredIssuesCache = {
      source,
      category,
      query,
      result: filtered
    };

    return filtered;
  }

  get hasActiveIssueFilter(): boolean {
    return !!this.selectedCategory ||
      (this.filterText || '').trim().length > 0;
  }

  get issueExportButtonLabel(): string {
    const count = this.filteredIssues.length;
    return this.hasActiveIssueFilter ?
      `Gefilterte exportieren (${count})` :
      `Probleme exportieren (${count})`;
  }

  get resultTypeLabel(): string {
    return this.data.resultType === 'logs' ? 'Logs' : this.uiTranslate('variable-analysis.total-cases');
  }

  get importOutcomeTitle(): string {
    if (this.result.overviewPending) {
      return this.uiTranslate('ui-text.test-results-upload-result-dialog.processed-refreshing');
    }

    if (this.issues.length > 0 && this.hasCodingFreshnessWarning) {
      return this.uiTranslate('ui-text.test-results-upload-result-dialog.processed-issues-and-coding');
    }

    if (this.issues.length > 0) {
      return this.uiTranslate('ui-text.test-results-upload-result-dialog.processed-issues');
    }

    return this.hasCodingFreshnessWarning ?
      this.uiTranslate('ui-text.test-results-upload-result-dialog.processed-coding-pending') :
      this.uiTranslate('ui-text.test-results-upload-result-dialog.processed-success');
  }

  get importOutcomeText(): string {
    if (this.result.overviewPending) {
      return this.appendCodingCompletenessNote(
        this.result.overviewMessage ||
        this.uiTranslate('ui-text.test-results-upload-result-dialog.processed-overview-pending')
      );
    }

    if (this.issues.length > 0) {
      const issueCount = this.formatCount(
        this.issues.length,
        this.uiTranslate('ui-text.test-results-upload-result-dialog.issue-singular'),
        this.uiTranslate('ui-text.test-results-upload-result-dialog.issue-plural')
      );
      return this.appendCodingCompletenessNote(
        this.uiTranslate('ui-text.test-results-upload-result-dialog.check-issues-hint', { issueCount: issueCount })
      );
    }

    if (this.result.importedResponses && this.result.importedLogs) {
      return this.appendCodingCompletenessNote(
        this.uiTranslate('ui-text.test-results-upload-result-dialog.responses-and-logs-success')
      );
    }

    if (this.result.importedLogs) {
      return this.appendCodingCompletenessNote(
        this.uiTranslate('ui-text.test-results-upload-result-dialog.logs-success')
      );
    }

    return this.appendCodingCompletenessNote(
      this.uiTranslate('ui-text.test-results-upload-result-dialog.responses-success')
    );
  }

  get importOutcomeMetrics(): ImportOutcomeMetric[] {
    const metrics: ImportOutcomeMetric[] = [];

    if (this.result.importedResponses) {
      metrics.push(
        { label: this.uiTranslate('ws-admin.test-persons'), value: this.result.expected.testPersons },
        { label: this.uiTranslate('ui-text.files-validation.booklets'), value: this.result.expected.uniqueBooklets },
        { label: this.uiTranslate('ui-text.test-results-upload-result-dialog.unit-ids'), value: this.result.expected.uniqueUnits },
        { label: this.uiTranslate('variable-analysis.analysis-results'), value: this.result.expected.uniqueResponses }
      );
    }

    if (this.result.importedResponses && this.result.importSummary) {
      if (this.result.importSummary.savedResponses !== undefined) {
        metrics.push({
          label: this.uiTranslate('ui-text.test-results-upload-result-dialog.saved-responses'),
          value: this.result.importSummary.savedResponses
        });
      }
      if (this.result.importSummary.skippedExistingUnits !== undefined) {
        metrics.push({
          label: this.uiTranslate('ui-text.test-results-upload-result-dialog.skipped-units'),
          value: this.result.importSummary.skippedExistingUnits
        });
      }
      if (this.result.importSummary.skippedExistingResponses !== undefined) {
        metrics.push({
          label: this.uiTranslate('ui-text.test-results-upload-result-dialog.unmerged-responses'),
          value: this.result.importSummary.skippedExistingResponses
        });
      }
    }

    if (this.result.importedLogs && this.result.importSummary) {
      metrics.push(
        { label: 'Log-Zeilen', value: this.result.importSummary.logRows ?? 0 },
        { label: this.uiTranslate('ui-text.test-results-upload-result-dialog.saved-logs'), value: this.result.importSummary.savedLogs ?? 0 },
        { label: this.uiTranslate('ui-text.test-results-upload-result-dialog.skipped-logs'), value: this.result.importSummary.skippedLogs ?? 0 }
      );
    }

    return metrics;
  }

  get responseRowsNeedExplanation(): boolean {
    const responseRows = this.result.importSummary?.responseRows;
    return !!this.result.importedResponses &&
      responseRows !== undefined &&
      responseRows !== this.result.expected.uniqueResponses;
  }

  get responseImportModeSummary(): string | null {
    const summary = this.result.importSummary;
    if (!this.result.importedResponses || !summary?.overwriteMode) {
      return null;
    }

    if (summary.overwriteMode === 'skip') {
      const skippedUnits = summary.skippedExistingUnits ?? 0;
      const skippedResponses = summary.skippedExistingResponses ?? 0;
      const savedResponses = summary.savedResponses ?? 0;

      if (skippedUnits > 0 || skippedResponses > 0) {
        return this.uiTranslate('ui-text.test-results-upload-result-dialog.skipped-unit-outcome', { value1: this.formatCount(skippedUnits, this.uiTranslate('ui-text.test-results-upload-result-dialog.existing-unit-singular'), this.uiTranslate('ui-text.test-results-upload-result-dialog.existing-unit-plural')) }) +
          this.uiTranslate('ui-text.test-results-upload-result-dialog.not-merged-outcome', { value1: this.formatCount(skippedResponses, this.uiTranslate('ui-text.test-results-upload-result-dialog.existing-response-singular'), this.uiTranslate('ui-text.test-results-upload-result-dialog.existing-response-plural')) }) +
          this.uiTranslate('ui-text.test-results-upload-result-dialog.saved-outcome', { value1: this.formatCount(savedResponses, this.uiTranslate('ui-text.test-results-upload-result-dialog.new-response-singular'), this.uiTranslate('ui-text.test-results-upload-result-dialog.new-response-plural')) });
      }

      return this.uiTranslate('ui-text.test-results-upload-result-dialog.skip-mode-hint');
    }

    if (summary.overwriteMode === 'merge') {
      return this.uiTranslate('ui-text.test-results-upload-result-dialog.merge-mode-hint');
    }

    return this.uiTranslate('ui-text.test-results-upload-result-dialog.replace-mode-hint');
  }

  get statusCounts(): Array<{ status: string; count: number }> {
    const map = (this.result.responseStatusCounts || {}) as Record<string, number>;
    return Object.entries(map)
      .map(([status, count]) => ({ status, count: Number(count) }))
      .sort((a, b) => a.status.localeCompare(b.status));
  }

  protected get hasZeroDelta(): boolean {
    const delta = this.result.delta;
    return (delta.testPersons || 0) === 0 &&
      (delta.testGroups || 0) === 0 &&
      (delta.uniqueBooklets || 0) === 0 &&
      (delta.uniqueUnits || 0) === 0 &&
      (delta.uniqueResponses || 0) === 0;
  }

  private get allCodingFreshnessWarnings(): CodingFreshnessSummaryItemDto[] {
    const freshness = this.reloadedCodingContext()?.codingFreshness ?? this.result.codingFreshness;
    return (freshness?.items || [])
      .filter(isCodingFreshnessOpenWarning)
      .sort((a, b) => a.version.localeCompare(b.version) || a.state.localeCompare(b.state));
  }

  get codingFreshnessWarnings(): CodingFreshnessSummaryItemDto[] {
    return this.allCodingFreshnessWarnings
      .filter(item => !(item.version === 'v3' && this.isSecondAutocodingWaitingForManualCoding));
  }

  get hasCodingFreshnessWarning(): boolean {
    return this.codingFreshnessWarnings.length > 0 ||
      this.shouldShowSecondAutocodingWaitingState;
  }

  get codingFreshnessDisplayWarnings(): CodingFreshnessSummaryItemDto[] {
    if (this.codingFreshnessWarnings.length > 0) {
      return this.codingFreshnessWarnings;
    }

    if (this.shouldShowSecondAutocodingWaitingState) {
      return this.secondAutocodingFreshnessWarnings;
    }

    return [];
  }

  get codingFreshnessAffectedUnitVersions(): number {
    return getCodingFreshnessAffectedTaskResultCount(this.codingFreshnessWarnings);
  }

  get codingFreshnessAffectedResponses(): number {
    return getCodingFreshnessAffectedResponseCount(this.codingFreshnessWarnings);
  }

  get codingFreshnessSummaryText(): string {
    if (this.shouldShowSecondAutocodingWaitingState) {
      return this.getSecondAutocodingWaitingSummaryText();
    }

    return getCodingFreshnessSummaryText(this.uiTranslate, this.codingFreshnessWarnings);
  }

  get codingFreshnessDialogTitle(): string {
    if (this.shouldShowSecondAutocodingWaitingState) {
      return this.translateService.instant(SECOND_AUTOCODING_WAITING_TRANSLATION_KEYS.title);
    }

    return getCodingFreshnessAttentionTitle(this.uiTranslate, this.codingFreshnessWarnings);
  }

  protected get codingFreshnessExplanationText(): string {
    if (this.shouldShowSecondAutocodingWaitingState) {
      return this.translateService.instant(
        SECOND_AUTOCODING_WAITING_TRANSLATION_KEYS.help,
        { taskResultHelp: this.uiTranslate(CODING_FRESHNESS_TASK_RESULT_HELP_KEY) }
      );
    }

    const guidanceText = getCodingFreshnessManualReviewGuidanceText(this.uiTranslate,
      this.codingFreshnessWarnings
    );
    if (guidanceText) {
      return `${guidanceText} ${this.uiTranslate(CODING_FRESHNESS_TASK_RESULT_HELP_KEY)}`;
    }

    return this.uiTranslate(CODING_FRESHNESS_TASK_RESULT_HELP_KEY);
  }

  getVersionLabel(version: CodingFreshnessVersion): string {
    return getCodingFreshnessVersionLabel(this.uiTranslate, version);
  }

  getFreshnessStateLabel(state: CodingFreshnessState): string {
    return getCodingFreshnessStateLabel(this.uiTranslate, state);
  }

  getCodingFreshnessChipLabel(item: CodingFreshnessSummaryItemDto): string {
    if (item.version === 'v3' && this.isSecondAutocodingWaitingForManualCoding) {
      return this.translateService.instant(
        SECOND_AUTOCODING_WAITING_TRANSLATION_KEYS.chip,
        {
          version: getCodingFreshnessVersionLabel(this.uiTranslate, item.version),
          count: formatCodingFreshnessTaskResultCount(this.uiTranslate, item.unitCount)
        }
      );
    }

    return getCodingFreshnessChipLabel(this.uiTranslate, item);
  }

  private get secondAutocodingFreshnessWarnings(): CodingFreshnessSummaryItemDto[] {
    return getSecondAutocodingFreshnessWarnings(this.allCodingFreshnessWarnings);
  }

  private get isSecondAutocodingWaitingForManualCoding(): boolean {
    return isSecondAutocodingWaitingForManualCoding(
      this.allCodingFreshnessWarnings,
      this.manualOverview.overview,
      this.manualOverview.loadFailed
    );
  }

  private get shouldShowSecondAutocodingWaitingState(): boolean {
    return this.isSecondAutocodingWaitingForManualCoding &&
      this.codingFreshnessWarnings.length === 0;
  }

  private getSecondAutocodingWaitingSummaryText(): string {
    if (this.manualOverview.loadFailed) {
      return this.translateService.instant(SECOND_AUTOCODING_WAITING_TRANSLATION_KEYS.loadFailed);
    }

    const remaining = this.manualOverview.overview?.remainingResponses || 0;
    const remainingText = remaining > 0 ?
      this.translateService.instant(
        SECOND_AUTOCODING_WAITING_TRANSLATION_KEYS.remaining,
        { count: remaining }
      ) :
      '';

    return this.translateService.instant(
      SECOND_AUTOCODING_WAITING_TRANSLATION_KEYS.summary,
      { remaining: remainingText }
    );
  }

  getCategoryLabel(category: string): string {
    const labels: Record<string, string> = {
      log_format: this.uiTranslate('ui-text.test-results-upload-result-dialog.invalid-log-format'),
      unit_not_found: this.uiTranslate('ui-text.test-results-upload-result-dialog.unit-not-found'),
      invalid_unit: this.uiTranslate('ui-text.test-results-upload-result-dialog.invalid-unit-label'),
      laststate: this.uiTranslate('ui-text.test-results-upload-result-dialog.last-status-error'),
      missing_booklet: this.uiTranslate('ui-text.test-results-upload-result-dialog.missing-booklet-label'),
      missing_status: this.uiTranslate('ui-text.test-results-upload-result-dialog.missing-status'),
      invalid_status: this.uiTranslate('ui-text.test-results-upload-result-dialog.invalid-status'),
      csv_columns: this.uiTranslate('ui-text.test-results-upload-result-dialog.missing-csv-columns'),
      missing_identity: this.uiTranslate('ui-text.test-results-upload-result-dialog.incomplete-mapping'),
      timestamp: this.uiTranslate('ui-text.test-results-upload-result-dialog.suspicious-timestamp'),
      missing_booklet_log: this.uiTranslate('ui-text.test-results-upload-result-dialog.missing-booklet-log'),
      no_logs_saved: this.uiTranslate('ui-text.test-results-upload-result-dialog.no-saved-logs'),
      other: 'Sonstiges'
    };
    return labels[category] || category;
  }

  get issueSummaryEntries(): Array<{ category: string; label: string; count: number }> {
    const issueCounts = this.result.importSummary?.issueCounts || {};
    return Object.entries(issueCounts)
      .map(([category, count]) => ({
        category,
        label: category === 'uncategorized' ? this.uiTranslate('ui-text.test-results-upload-result-dialog.no-category') : this.getCategoryLabel(category),
        count: Number(count || 0)
      }))
      .filter(entry => entry.count > 0)
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  trackByIssue(index: number, item: TestResultsUploadIssueDto): string {
    return `${item.level}@@${item.fileName || ''}@@${item.rowIndex || ''}@@${item.message}@@${index}`;
  }

  protected exportIssues(): void {
    const issuesToExport = this.filteredIssues;
    if (issuesToExport.length === 0) {
      return;
    }

    downloadCsvFile(
      this.getIssueExportFileName(),
      this.buildIssueExportCsv(issuesToExport)
    );
  }

  buildIssueExportCsv(issues: TestResultsUploadIssueDto[] = this.filteredIssues): string {
    return buildCsv(
      issues.map((issue, index) => ({
        index: index + 1,
        resultType: this.resultTypeLabel,
        level: issue.level,
        category: issue.category || '',
        categoryLabel: issue.category ?
          this.getCategoryLabel(issue.category) :
          '',
        message: issue.message,
        fileName: issue.fileName || '',
        rowIndex: issue.rowIndex ?? ''
      })),
      [
        { header: 'Nr.', value: row => row.index },
        { header: 'Importart', value: row => row.resultType },
        { header: 'Typ', value: row => row.level },
        { header: 'Kategorie', value: row => row.category },
        { header: 'Kategorie (Text)', value: row => row.categoryLabel },
        { header: 'Meldung', value: row => row.message },
        { header: this.uiTranslate('process-overview.details.fileName'), value: row => row.fileName },
        { header: 'Zeile', value: row => row.rowIndex }
      ]
    );
  }

  protected detailView: 'booklets' | 'units' = 'booklets';
  detailStatusFilter: 'all' | 'withLogs' | 'withoutLogs' = 'all';
  detailFilterText = '';

  get bookletDetails(): LogBookletDetail[] {
    return this.result.logMetrics?.bookletDetails || [];
  }

  get unitDetails(): LogUnitDetail[] {
    return this.result.logMetrics?.unitDetails || [];
  }

  get hasAnyLogDetails(): boolean {
    return this.bookletDetails.length > 0 || this.unitDetails.length > 0;
  }

  get detailTabLabel(): string {
    if (!this.hasAnyLogDetails) {
      return 'Details';
    }

    const count = this.detailView === 'booklets' ?
      this.filteredBookletDetails.length :
      this.filteredUnitDetails.length;

    return `Details (${count})`;
  }

  get emptyDetailMessage(): string {
    if (!this.hasAnyLogDetails) {
      return this.uiTranslate('ui-text.test-results-upload-result-dialog.details-load-failed');
    }

    const hasFilter = (this.detailFilterText || '').trim().length > 0 ||
      this.detailStatusFilter !== 'all';

    if (hasFilter) {
      return this.detailView === 'booklets' ?
        this.uiTranslate('ui-text.test-results-upload-result-dialog.no-matching-booklets') :
        this.uiTranslate('ui-text.test-results-upload-result-dialog.no-matching-units');
    }

    return this.detailView === 'booklets' ?
      this.uiTranslate('ui-text.booklet-search-dialog.empty') :
      this.uiTranslate('ui-text.test-results-upload-result-dialog.no-units');
  }

  get emptyIssuesMessage(): string {
    return this.hasActiveIssueFilter ?
      this.uiTranslate('ui-text.test-results-upload-result-dialog.no-matching-issues') :
      this.uiTranslate('ui-text.test-results-upload-result-dialog.no-issues');
  }

  get filteredBookletDetails(): LogBookletDetail[] {
    const q = (this.detailFilterText || '').trim().toUpperCase();
    let list = this.applyLogDetailStatusFilter([...this.bookletDetails]);
    if (q) {
      list = list.filter(b => b.name.toUpperCase().includes(q));
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  get filteredUnitDetails(): LogUnitDetail[] {
    const q = (this.detailFilterText || '').trim().toUpperCase();
    let list = this.applyLogDetailStatusFilter([...this.unitDetails]);
    if (q) {
      list = list.filter(u => u.bookletName.toUpperCase().includes(q) ||
        u.unitKey.toUpperCase().includes(q)
      );
    }
    return list.sort((a, b) => {
      const cmpBooklet = a.bookletName.localeCompare(b.bookletName);
      if (cmpBooklet !== 0) return cmpBooklet;
      return a.unitKey.localeCompare(b.unitKey);
    });
  }

  trackByBookletDetail(index: number, item: LogBookletDetail): string {
    return `${item.name}-${item.hasLog}`;
  }

  trackByUnitDetail(index: number, item: LogUnitDetail): string {
    return `${item.bookletName}-${item.unitKey}-${item.hasLog}`;
  }

  private applyLogDetailStatusFilter<T extends { hasLog: boolean }>(items: T[]): T[] {
    if (this.detailStatusFilter === 'withLogs') {
      return items.filter(item => item.hasLog);
    }

    if (this.detailStatusFilter === 'withoutLogs') {
      return items.filter(item => !item.hasLog);
    }

    return items;
  }

  onCategoryChange(): void {
    this.invalidateIssueFilter();
    this.scheduleIssueViewportRefresh(true);
  }

  protected onTabChange(): void {
    this.scheduleIssueViewportRefresh();
  }

  close(): void {
    this.dialogRef.close();
  }

  private invalidateIssueFilter(): void {
    this.filteredIssuesCache = null;
  }

  private scheduleIssueViewportRefresh(resetScroll = false): void {
    const timeout = window.setTimeout(() => {
      this.viewportRefreshTimers.delete(timeout);
      if (resetScroll) {
        this.issuesViewport()?.scrollToIndex(0);
      }
      this.issuesViewport()?.checkViewportSize();
    });
    this.viewportRefreshTimers.add(timeout);
  }

  private getIssueExportFileName(): string {
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, 19);
    const scope = this.hasActiveIssueFilter ? 'gefiltert' : 'alle';
    return `upload-probleme-${this.data.resultType}-${scope}-${timestamp}.csv`;
  }

  private formatCount(count: number, singular: string, plural: string): string {
    const safeCount = Number.isFinite(Number(count)) ? Number(count) : 0;
    return `${safeCount} ${safeCount === 1 ? singular : plural}`;
  }

  private appendCodingCompletenessNote(text: string): string {
    if (!this.hasCodingFreshnessWarning) {
      return text;
    }

    return this.uiTranslate('ui-text.test-results-upload-result-dialog.coding-incomplete-prefix', { text: text }) +
      this.uiTranslate('ui-text.test-results-upload-result-dialog.coding-incomplete-suffix');
  }
}
