import {
  Component, OnInit, OnDestroy, signal, ChangeDetectionStrategy, DestroyRef, inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MAT_DIALOG_DATA,
  MatDialogTitle,
  MatDialogRef,
  MatDialog
} from '@angular/material/dialog';
import { CommonModule } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { MatSortModule, Sort } from '@angular/material/sort';
import {
  MatPaginatorModule,
  MatPaginatorIntl,
  PageEvent
} from '@angular/material/paginator';
import { MatInputModule } from '@angular/material/input';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { FormsModule } from '@angular/forms';
import {
  of, Subject, Subscription, timer
} from 'rxjs';
import { debounce, distinctUntilChanged, finalize } from 'rxjs/operators';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService, TranslateModule } from '@ngx-translate/core';
import { ProgressComponent } from '../../../shared/components/progress/progress.component';
import { ActionGroupComponent } from '../../../shared/components/action-group/action-group.component';
import { TableRegionComponent } from '../../../shared/components/table-region/table-region.component';
import { LoadingStateComponent } from '../../../shared/components/loading-state/loading-state.component';
import { VariableAnalysisMode, VariableAnalysisCodingVersion } from '../../../../../../../api-dto/coding/variable-analysis-options';
import {
  hiddenValueCount, matchesVariableCombo, variableComboKey, variableCombosForRows
} from '../../../../../../../api-dto/coding/variable-analysis-rows';
import { compareVariableAnalysisRows, normalizeVariableAnalysisSort } from '../../../../../../../api-dto/coding/variable-analysis-sort';
import {
  formatMetric, formatOptionalNumber, formatOptionalPercentage,
  VariableFrequency, VariableStatusCount, VariableCombo, VariableComboSummary, variableStatusSummary,
  variableComboSummary, withVariableComboSummary, createVariableAnalysisRows, localVariableAnalysis
} from './variable-analysis-projection';
import {
  VariableAnalysisService,
  JobCancelResult,
  VariableAnalysisResultPageDto,
  VariableAnalysisSortBy,
  VariableAnalysisSortDirection,
  VariableAnalysisTableRowDto
} from '../../../shared/services/response/variable-analysis.service';
import { VariableAnalysisJobDto } from '../../../models/variable-analysis-job.dto';
import { GermanPaginatorIntl } from '../../../shared/services/german-paginator-intl.service';
import {
  ConfirmDialogComponent,
  ConfirmDialogData
} from '../../../shared/dialogs/confirm-dialog.component';
import { getResponseStatusLabel } from '../../../shared/utils/response-status-metadata.util';

import type { VariableAnalysisData } from './variable-analysis-dialog-data';

export type { VariableFrequency, VariableStatusCount, VariableCombo } from './variable-analysis-projection';

export type { VariableAnalysisData } from './variable-analysis-dialog-data';

type VariableAnalysisExportFormat = 'csv' | 'xlsx';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-variable-analysis-dialog',
  templateUrl: './variable-analysis-dialog.component.html',
  styleUrls: ['./variable-analysis-dialog.component.scss'],
  standalone: true,
  providers: [{ provide: MatPaginatorIntl, useClass: GermanPaginatorIntl }],
  imports: [
    MatDialogTitle,
    LoadingStateComponent,
    TableRegionComponent,
    ActionGroupComponent,
    CommonModule,
    FormsModule,
    MatButtonModule,
    MatIconModule,
    MatDividerModule,
    MatProgressSpinnerModule,
    ProgressComponent,
    MatTableModule,
    MatSortModule,
    MatPaginatorModule,
    MatInputModule,
    MatFormFieldModule,
    MatSelectModule,
    MatCheckboxModule,
    MatSlideToggleModule,
    MatTabsModule,
    MatTooltipModule,
    TranslateModule
  ]
})
export class VariableAnalysisDialogComponent implements OnInit, OnDestroy {
  protected readonly exportFormats = [
    { value: 'csv', label: 'variable-analysis.export-csv' },
    { value: 'xlsx', label: 'variable-analysis.export-xlsx' }
  ] as const;

  dialogRef = inject<MatDialogRef<VariableAnalysisDialogComponent>>(MatDialogRef);
  data = inject<VariableAnalysisData>(MAT_DIALOG_DATA);
  private variableAnalysisService = inject(VariableAnalysisService);
  private snackBar = inject(MatSnackBar);
  private translate = inject(TranslateService);
  private dialog = inject(MatDialog);

  private readonly destroyRef = inject(DestroyRef);

  readonly isLoading = signal(false);
  protected readonly announcesResultsLoadingInSnackBar = signal(false);
  readonly variableFrequencies = signal<{
    [key: string]: VariableFrequency[];
  }>({});

  readonly newAnalysisMode = signal<VariableAnalysisMode>('values');
  readonly newCodingVersion = signal<VariableAnalysisCodingVersion>('v1');
  readonly resultAnalysisMode = signal<VariableAnalysisMode>('values');
  readonly resultCodingVersion = signal<VariableAnalysisCodingVersion>('v1');

  protected get displayedColumns(): string[] {
    return this.baseDisplayedColumns.filter(column => column !== 'code' || this.resultAnalysisMode() === 'values');
  }

  private readonly baseDisplayedColumns: string[] = [
    'unitId',
    'unitName',
    'variableId',
    'totalCount',
    'validCount',
    'invalidCount',
    'emptyCount',
    'distinctValueCount',
    'hiddenValueCount',
    'value',
    'label',
    'code',
    'score',
    'count',
    'validOccurrenceCount',
    'percentageTotal',
    'percentageValid',
    'metric'
  ];

  readonly analysisRows = signal<VariableAnalysisTableRowDto[]>([]);

  private serverAnalysisRows: VariableAnalysisTableRowDto[] = [];

  readonly allVariableCombos = signal<VariableCombo[]>([]);

  readonly variableCombos = signal<VariableCombo[]>([]);

  protected readonly searchInput = signal('');
  readonly searchText = signal('');
  readonly onlyWithEmptyValues = signal(false);
  readonly includeSchemaCodes = signal(false);
  protected readonly isInfoVisible = signal(false);
  private readonly searchChanges = new Subject<{ value: string; immediate?: boolean }>();
  readonly currentPage = signal(0);
  protected readonly pageSize = signal(50);
  protected pageSizeOptions = [25, 50, 100, 200];
  readonly totalFilteredVariables = signal(0);
  readonly sortBy = signal<VariableAnalysisSortBy>('unitName');
  readonly sortDirection = signal<VariableAnalysisSortDirection>('asc');
  private currentAnalysisJobId: number | string | undefined;
  private isUsingServerSideResults = false;
  private resultsRequest?: Subscription;

  protected readonly MAX_VALUES_PER_VARIABLE = 20;

  protected readonly isJobsLoading = signal(false);
  readonly jobs = signal<VariableAnalysisJobDto[]>([]);
  protected jobsDisplayedColumns: string[] = [
    'id',
    'status',
    'analysisMode',
    'createdAt',
    'unitId',
    'variableId',
    'actions'
  ];

  readonly activeJob = signal<VariableAnalysisJobDto | undefined>(undefined);
  private refreshSubscription: Subscription | undefined;
  private hasLoadedJobsSuccessfully = false;
  private responseAnalysisGuardActive = false;
  private readonly POLLING_INTERVAL = 5000;
  private readonly ACTIVE_JOB_STATUSES = [
    'pending',
    'waiting',
    'processing'
  ] as const;

  readonly isStartingJob = signal(false);
  protected readonly isInitializing = signal(false);
  readonly isExporting = signal(false);

  ngOnInit(): void {
    this.searchChanges.pipe(
      debounce(({ immediate }) => (immediate ? of(0) : timer(300))),
      distinctUntilChanged((previous, current) => previous.value === current.value),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(({ value }) => {
      this.searchText.set(value);
      this.currentPage.set(0);
      if (this.currentAnalysisJobId && this.isUsingServerSideResults) {
        this.loadAnalysisResultsPage(this.currentAnalysisJobId);
        return;
      }
      this.filterVariables();
    });

    this.analyzeVariables();

    if (this.data.jobs) {
      this.isInitializing.set(false);
      this.applyJobs(this.data.jobs);
    } else {
      this.initialize();
    }
  }

  private initialize(): void {
    this.isInitializing.set(true);
    this.isJobsLoading.set(true);

    this.variableAnalysisService.getAllJobs(this.data.workspaceId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (jobs: VariableAnalysisJobDto[]) => {
        this.isJobsLoading.set(false);
        this.isInitializing.set(false);
        this.applyJobs(jobs);
      },
      error: () => {
        this.isJobsLoading.set(false);
        this.isInitializing.set(false);
      }
    });
  }

  private startPolling(): void {
    if (this.refreshSubscription || (!this.activeJob() && !this.isStartingJob())) {
      return;
    }

    this.refreshSubscription = timer(
      this.POLLING_INTERVAL,
      this.POLLING_INTERVAL
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.refreshJobs(false));
  }

  private stopPolling(): void {
    this.refreshSubscription?.unsubscribe();
    this.refreshSubscription = undefined;
  }

  private updatePollingState(): void {
    this.setResponseAnalysisGuardActive(
      Boolean(this.activeJob() || this.isStartingJob())
    );
    if (this.activeJob() || this.isStartingJob()) {
      this.startPolling();
      return;
    }

    this.stopPolling();
  }

  private isActiveJob(job: VariableAnalysisJobDto): boolean {
    return this.ACTIVE_JOB_STATUSES.some(status => status === job.status);
  }

  private applyJobs(jobs: VariableAnalysisJobDto[]): void {
    this.hasLoadedJobsSuccessfully = true;
    const previousActiveJob = this.activeJob();
    this.jobs.set(jobs.filter(job => job.type === 'variable-analysis'));
    this.activeJob.set(this.jobs().find(job => this.isActiveJob(job)));

    if (previousActiveJob && !this.activeJob()) {
      const justCompletedJob = this.jobs().find(
        job => job.id === previousActiveJob.id && job.status === 'completed'
      );
      if (justCompletedJob) {
        this.viewJobResults(justCompletedJob.id);
      }
    } else if (this.shouldLoadAnalysisResult()) {
      const latestCompletedJob = this.jobs().find(
        job => job.status === 'completed'
      );
      if (latestCompletedJob) {
        this.viewJobResults(latestCompletedJob.id);
      }
    }

    this.updatePollingState();
  }

  private shouldLoadAnalysisResult(): boolean {
    return (
      !this.currentAnalysisJobId &&
      (!this.data.analysisResults ||
        this.data.analysisResults.variableCombos.length === 0)
    );
  }

  analyzeVariables(): void {
    this.isLoading.set(true);
    this.variableFrequencies.set({});
    this.serverAnalysisRows = [];

    if (this.data.analysisResults) {
      const resultOptions = this.data.analysisResults.variableCombos[0];
      const resultJob = this.jobs().find(job => job.id === this.currentAnalysisJobId);
      this.resultAnalysisMode.set(resultOptions?.analysisMode ?? resultJob?.analysisMode ?? 'values');
      this.resultCodingVersion.set(resultOptions?.codingVersion ?? resultJob?.codingVersion ?? 'v1');
      const frequencies: Record<string, VariableFrequency[]> = {};
      for (const rows of Object.values(this.data.analysisResults.frequencies)) {
        const first = rows[0];
        if (first) {
          const key = variableComboKey({ unitId: first.unitId ?? 0, variableId: first.variableId });
          frequencies[key] = rows;
        }
      }
      this.variableFrequencies.set(frequencies);
      this.allVariableCombos.set(this.data.analysisResults.variableCombos.map(combo => this.withDerivedSummary(combo)));
      this.serverAnalysisRows = this.data.analysisResults.rows ||
        this.createRowsFromCombos(this.allVariableCombos());
      this.totalFilteredVariables.set(this.isUsingServerSideResults ?
        this.data.analysisResults.pageableRowTotal ??
        this.data.analysisResults.rowTotal ??
        this.serverAnalysisRows.length :
        this.allVariableCombos().length);
    } else if (this.data.responses && this.data.responses.length > 0) {
      this.resultAnalysisMode.set('values');
      const { combos, frequencies } = localVariableAnalysis(this.data.responses, this.MAX_VALUES_PER_VARIABLE);
      this.variableFrequencies.set(frequencies);
      this.allVariableCombos.set(combos);
      this.totalFilteredVariables.set(this.allVariableCombos().length);
    } else {
      this.allVariableCombos.set([]);
      this.analysisRows.set([]);
      this.totalFilteredVariables.set(0);
    }
    this.allVariableCombos.update(value => {
      const next = [...value];
      next.sort((a, b) => {
        if (a.unitName !== b.unitName) {
          return a.unitName.localeCompare(b.unitName);
        }
        return a.variableId.localeCompare(b.variableId);
      });
      return next;
    });

    this.filterVariables();

    this.isLoading.set(false);
  }

  getComboKey(combo: { unitId: number; variableId: string }): string { return variableComboKey(combo); }

  private withDerivedSummary(combo: VariableCombo): VariableCombo { return withVariableComboSummary(combo, this.variableFrequencies()); }

  getComboSummary(combo: VariableCombo): VariableComboSummary { return variableComboSummary(combo, this.variableFrequencies(), this.translate.instant.bind(this.translate)); }

  formatPercentage(value: number): string {
    return `${value.toFixed(1)}%`;
  }

  protected getStatusSummary(statusCounts: VariableStatusCount[]): string { return variableStatusSummary(statusCounts, this.translate.instant.bind(this.translate)); }

  getStatusLabel(status: number | string): string {
    return getResponseStatusLabel(status);
  }

  getVisibleStatusCounts(combo: VariableCombo): VariableStatusCount[] {
    return (combo.statusCounts || []).slice(0, 3);
  }

  getHiddenValueCount(combo: VariableCombo): number {
    const frequencies = this.variableFrequencies()[this.getComboKey(combo)] || [];
    return hiddenValueCount(combo, frequencies);
  }

  private getFilteredCombos(): VariableCombo[] {
    const filter = { search: this.searchText().trim().toLowerCase(), onlyEmpty: this.onlyWithEmptyValues() };
    return this.allVariableCombos().filter(combo => matchesVariableCombo(combo, filter));
  }

  filterVariables(): void {
    if (this.isUsingServerSideResults) {
      this.variableCombos.set(this.allVariableCombos());
      this.analysisRows.set(this.serverAnalysisRows);
      return;
    }

    const filteredRows = this.getFilteredRows();
    const startIndex = this.currentPage() * this.pageSize();
    const endIndex = startIndex + this.pageSize();
    this.analysisRows.set(filteredRows.slice(startIndex, endIndex));
    this.variableCombos.set(variableCombosForRows(this.allVariableCombos(), this.analysisRows()));
  }

  protected onSearchChange(value: string): void {
    this.searchInput.set(value);
    this.searchChanges.next({ value });
  }

  protected clearSearch(input: HTMLInputElement): void {
    this.searchInput.set('');
    this.searchChanges.next({ value: '', immediate: true });
    input.focus();
  }

  protected onEmptyValuesFilterChange(): void {
    this.currentPage.set(0);
    if (this.currentAnalysisJobId && this.isUsingServerSideResults) {
      this.loadAnalysisResultsPage(this.currentAnalysisJobId);
      return;
    }
    this.filterVariables();
  }

  onSchemaCodesToggleChange(): void {
    this.currentPage.set(0);
    if (this.currentAnalysisJobId && this.isUsingServerSideResults) {
      this.loadAnalysisResultsPage(this.currentAnalysisJobId);
      return;
    }
    this.filterVariables();
  }

  protected onPageChange(event: PageEvent): void {
    this.currentPage.set(event.pageIndex);
    this.pageSize.set(event.pageSize);
    if (this.currentAnalysisJobId && this.isUsingServerSideResults) {
      this.loadAnalysisResultsPage(this.currentAnalysisJobId);
      return;
    }
    this.filterVariables();
  }

  onSortChange(sort: Sort): void {
    const { sortBy, sortDirection } = normalizeVariableAnalysisSort(sort.active, sort.direction);
    this.sortBy.set(sortBy);
    this.sortDirection.set(sortDirection);
    this.currentPage.set(0);

    if (this.currentAnalysisJobId && this.isUsingServerSideResults) {
      this.loadAnalysisResultsPage(this.currentAnalysisJobId);
      return;
    }

    this.filterVariables();
  }

  getTotalFilteredVariables(): number {
    if (this.isUsingServerSideResults) {
      return this.totalFilteredVariables();
    }
    return this.getFilteredRows().length;
  }

  hasLimitedPageableRows(): boolean {
    const { rowTotal, pageableRowTotal } = this.data.analysisResults ?? {};
    return this.isUsingServerSideResults && rowTotal !== undefined &&
      pageableRowTotal !== undefined && rowTotal > pageableRowTotal;
  }

  getPageableRowLimitInfoParams(): { pageable: number; total: number; maxPage: number } {
    const data = this.data.analysisResults;
    return { pageable: data?.pageableRowTotal ?? 0, total: data?.rowTotal ?? 0, maxPage: data?.maxPage ?? 0 };
  }

  protected readonly formatMetric = formatMetric;
  protected readonly formatOptionalNumber = formatOptionalNumber;
  protected readonly formatOptionalPercentage = formatOptionalPercentage;

  getEmptyStateMessageKey(): string {
    return this.hasLoadedAnalysisContext() ?
      'variable-analysis.no-variables-found' :
      'variable-analysis.no-results-yet';
  }

  shouldShowStartAnalysisButton(): boolean {
    return (
      !this.hasLoadedAnalysisContext() &&
      !this.activeJob() &&
      !this.isStartingJob()
    );
  }

  private hasLoadedAnalysisContext(): boolean {
    return Boolean(
      this.currentAnalysisJobId ||
        this.data.analysisResults ||
        this.allVariableCombos().length > 0
    );
  }

  protected onClose(): void {
    this.dialogRef.close();
  }

  refreshJobs(showError = true): void {
    if (this.isStartingJob() || this.isInitializing()) return;
    this.isJobsLoading.set(showError);

    this.variableAnalysisService.getAllJobs(this.data.workspaceId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (jobs: VariableAnalysisJobDto[]) => {
        this.isJobsLoading.set(false);
        this.applyJobs(jobs);
      },
      error: () => {
        if (showError) {
          this.snackBar.open(
            this.translate.instant('variable-analysis.error-loading-jobs'),
            this.translate.instant('error.error_title'),
            { duration: 3000 }
          );
        }
        this.isJobsLoading.set(false);
      }
    });
  }

  startNewAnalysis(previous?: VariableAnalysisJobDto): void {
    if (this.isStartingJob() || this.activeJob()) return;
    const mode = previous ? previous.analysisMode ?? 'values' : this.newAnalysisMode();
    const codingVersion = previous ? previous.codingVersion ?? 'v1' : this.newCodingVersion();
    this.expiredJob.set(null);
    this.isStartingJob.set(true);
    this.setResponseAnalysisGuardActive(true);
    this.isJobsLoading.set(true);
    const loadingSnackBar = this.snackBar.open(
      this.translate.instant('variable-analysis.starting-analysis'),
      '',
      { duration: 3000 }
    );

    this.variableAnalysisService
      .createAnalysisJob(
        this.data.workspaceId,
        previous ? previous.unit_id : this.data.unitId,
        previous?.variable_id,
        {
          analysisMode: mode,
          codingVersion: mode === 'codes' ? codingVersion : undefined
        }
      ).pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (job: VariableAnalysisJobDto) => {
          this.isStartingJob.set(false);
          this.applyStartedJob(job);
          this.isJobsLoading.set(false); // Reset loading flag here too
          loadingSnackBar.dismiss();
          this.snackBar.open(
            this.translate.instant('variable-analysis.analysis-started', {
              jobId: job.id
            }),
            'OK',
            { duration: 5000 }
          );
          this.refreshJobs();
        },
        error: error => {
          this.isStartingJob.set(false);
          this.setResponseAnalysisGuardActive(Boolean(this.activeJob()));
          loadingSnackBar.dismiss();
          const errorMessage = error?.error?.message || error?.message || '';
          this.snackBar.open(
            `${this.translate.instant('variable-analysis.error-starting-analysis')}${errorMessage ? `: ${errorMessage}` : ''}`,
            this.translate.instant('error.error_title'),
            { duration: 5000 }
          );
          this.isJobsLoading.set(false);
          this.updatePollingState();
        }
      });
  }

  private applyStartedJob(job: VariableAnalysisJobDto): void {
    if (job.type === 'variable-analysis') {
      this.jobs.set([
        job,
        ...this.jobs().filter(existingJob => existingJob.id !== job.id)
      ]);
    }
    this.activeJob.set(this.isActiveJob(job) ? job : undefined);
    this.updatePollingState();
  }

  cancelJob(jobId: number | string): void {
    this.isJobsLoading.set(true);
    this.variableAnalysisService
      .cancelJob(this.data.workspaceId, jobId).pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result: JobCancelResult) => {
          if (result.success) {
            if (jobId === this.currentAnalysisJobId) {
              this.clearCurrentAnalysisResults();
            }
            this.snackBar.open(
              result.message ||
                this.translate.instant('variable-analysis.job-cancelled'),
              'OK',
              { duration: 3000 }
            );
            this.refreshJobs();
          } else {
            this.snackBar.open(
              result.message ||
                this.translate.instant(
                  'variable-analysis.error-cancelling-job'
                ),
              this.translate.instant('error.error_title'),
              { duration: 3000 }
            );
            this.isJobsLoading.set(false);
          }
        },
        error: error => {
          const errorMessage = error?.error?.message || error?.message || '';
          this.snackBar.open(
            `${this.translate.instant('variable-analysis.error-cancelling-job')}${errorMessage ? `: ${errorMessage}` : ''}`,
            this.translate.instant('error.error_title'),
            { duration: 5000 }
          );
          this.isJobsLoading.set(false);
        }
      });
  }

  deleteJob(jobId: number | string): void {
    const dialogData: ConfirmDialogData = {
      title: this.translate.instant('workspace.please-confirm'),
      content: this.translate.instant('variable-analysis.confirm-delete-job'),
      confirmButtonLabel: this.translate.instant(
        'variable-analysis.delete-job'
      ),
      showCancel: true
    };

    const confirmRef = this.dialog.open(ConfirmDialogComponent, {
      width: '400px',
      data: dialogData
    });

    confirmRef.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe((confirmed: boolean) => {
      if (!confirmed) {
        return;
      }

      this.isJobsLoading.set(true);
      this.variableAnalysisService
        .deleteJob(this.data.workspaceId, jobId).pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (result: JobCancelResult) => {
            if (result.success) {
              if (jobId === this.currentAnalysisJobId) {
                this.clearCurrentAnalysisResults();
              }
              this.snackBar.open(
                result.message ||
                  this.translate.instant('variable-analysis.job-deleted'),
                'OK',
                { duration: 3000 }
              );
              this.refreshJobs();
            } else {
              this.snackBar.open(
                result.message ||
                  this.translate.instant(
                    'variable-analysis.error-deleting-job'
                  ),
                this.translate.instant('error.error_title'),
                { duration: 3000 }
              );
              this.isJobsLoading.set(false);
            }
          },
          error: error => {
            const errorMessage = error?.error?.message || error?.message || '';
            this.snackBar.open(
              `${this.translate.instant('variable-analysis.error-deleting-job')}${errorMessage ? `: ${errorMessage}` : ''}`,
              this.translate.instant('error.error_title'),
              { duration: 5000 }
            );
            this.isJobsLoading.set(false);
          }
        });
    });
  }

  protected deleteAllJobs(): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      data: {
        title: this.translate.instant('variable-analysis.delete-all-jobs'),
        content: this.translate.instant(
          'variable-analysis.confirm-delete-all-jobs'
        ),
        confirmButtonLabel: this.translate.instant(
          'variable-analysis.delete-all-jobs'
        ),
        showCancel: true
      } as ConfirmDialogData
    });

    dialogRef.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(result => {
      if (result) {
        this.isJobsLoading.set(true);
        this.variableAnalysisService
          .deleteAllJobs(this.data.workspaceId).pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: () => {
              this.snackBar.open(
                this.translate.instant('variable-analysis.all-jobs-deleted'),
                'OK',
                { duration: 3000 }
              );
              this.jobs.set([]);
              this.activeJob.set(undefined);
              this.clearCurrentAnalysisResults();
              this.isJobsLoading.set(false);
              this.updatePollingState();
              this.refreshJobs();
            },
            error: error => {
              this.isJobsLoading.set(false);
              const errorMessage =
                error?.error?.message || error?.message || '';
              this.snackBar.open(
                `${this.translate.instant('variable-analysis.error-deleting-all-jobs')}${errorMessage ? `: ${errorMessage}` : ''}`,
                this.translate.instant('error.error_title'),
                { duration: 5000 }
              );
            }
          });
      }
    });
  }

  protected readonly selectedTab = signal(0);
  protected readonly expiredJob = signal<VariableAnalysisJobDto | null>(null);

  viewJobResults(jobId: number | string): void {
    this.selectedTab.set(0);
    this.expiredJob.set(null);
    this.currentAnalysisJobId = jobId;
    this.currentPage.set(0);
    this.isUsingServerSideResults = true;
    this.loadAnalysisResultsPage(jobId, true);
  }

  canExportAnalysisResults(): boolean {
    return Boolean(
      this.currentAnalysisJobId &&
        this.isUsingServerSideResults &&
        !this.isLoading() &&
        !this.isExporting()
    );
  }

  downloadAnalysisResults(format: VariableAnalysisExportFormat): void {
    const jobId = this.currentAnalysisJobId;
    if (!jobId || this.isExporting()) {
      return;
    }

    const fileName = this.createExportFileName(format);
    this.isExporting.set(true);
    const options = {
      search: this.searchText().trim() || undefined,
      onlyEmpty: this.onlyWithEmptyValues(),
      includeSchemaCodes: this.includeSchemaCodes()
    };
    const request = format === 'csv' ?
      this.variableAnalysisService.exportAnalysisResultsAsCsv(
        this.data.workspaceId,
        jobId,
        options
      ) :
      this.variableAnalysisService.exportAnalysisResultsAsXlsx(
        this.data.workspaceId,
        jobId,
        options
      );

    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: blob => {
        this.saveBlob(blob, fileName);
        this.isExporting.set(false);
        this.snackBar.open(
          this.translate.instant('variable-analysis.export-success'),
          'OK',
          { duration: 3000 }
        );
      },
      error: error => {
        this.isExporting.set(false);
        const errorMessage = error?.error?.message || error?.message || '';
        this.snackBar.open(
          `${this.translate.instant('variable-analysis.export-error')}${errorMessage ? `: ${errorMessage}` : ''}`,
          this.translate.instant('error.error_title'),
          { duration: 5000 }
        );
      }
    });
  }

  private createExportFileName(format: VariableAnalysisExportFormat): string {
    const date = new Date().toISOString().slice(0, 10);
    const mode = this.resultAnalysisMode() === 'codes' ? `codes-${this.resultCodingVersion()}` : 'values';
    return `variable-analysis-${this.data.workspaceId}-${mode}-${date}.${format}`;
  }

  private saveBlob(blob: Blob, fileName: string): void {
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.URL.revokeObjectURL(url);
  }

  private loadAnalysisResultsPage(
    jobId: number | string,
    showLoadingMessage = false
  ): void {
    this.resultsRequest?.unsubscribe();
    this.isLoading.set(true);
    this.announcesResultsLoadingInSnackBar.set(showLoadingMessage);
    const loadingSnackBar = showLoadingMessage ?
      this.snackBar.open(
        this.translate.instant('variable-analysis.loading-results'),
        '',
        { duration: undefined }
      ) :
      undefined;

    this.resultsRequest = this.variableAnalysisService
      .getAnalysisResultsPage(this.data.workspaceId, jobId, {
        page: this.currentPage() + 1,
        pageSize: this.pageSize(),
        search: this.searchText(),
        onlyEmpty: this.onlyWithEmptyValues(),
        includeSchemaCodes: this.includeSchemaCodes(),
        sortBy: this.sortBy(),
        sortDirection: this.sortDirection()
      }).pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          loadingSnackBar?.dismiss();
          if (!this.destroyRef.destroyed) this.isLoading.set(false);
        })
      )
      .subscribe({
        next: (results: VariableAnalysisResultPageDto) => {
          this.data.analysisResults = results;
          this.totalFilteredVariables.set(results.total);
          this.pageSize.set(results.pageSize);
          this.currentPage.set(Math.max(0, results.page - 1));
          this.analyzeVariables();
        },
        error: (error: { error?: { code?: string } }) => {
          if (error?.error?.code === 'VARIABLE_ANALYSIS_EXPIRED') {
            const job = this.jobs().find(candidate => candidate.id === jobId);
            this.clearCurrentAnalysisResults();
            if (job) {
              this.expiredJob.set(job);
              return;
            }
          }
          const isOutdated = error?.error?.code === 'VARIABLE_ANALYSIS_OUTDATED';
          if (isOutdated) {
            this.clearCurrentAnalysisResults();
          }
          this.snackBar.open(
            this.translate.instant(isOutdated ?
              'variable-analysis.results-outdated' :
              'variable-analysis.error-loading-results'),
            this.translate.instant('error.error_title'),
            { duration: 3000 }
          );
        }
      });
  }

  private clearCurrentAnalysisResults(): void {
    this.resultsRequest?.unsubscribe();
    this.isLoading.set(false);
    this.currentAnalysisJobId = undefined;
    this.isUsingServerSideResults = false;
    this.data.analysisResults = undefined;
    this.variableFrequencies.set({});
    this.allVariableCombos.set([]);
    this.variableCombos.set([]);
    this.analysisRows.set([]);
    this.serverAnalysisRows = [];
    this.totalFilteredVariables.set(0);
    this.currentPage.set(0);
  }

  private setResponseAnalysisGuardActive(isActive: boolean): void {
    this.responseAnalysisGuardActive = isActive;
    this.variableAnalysisService.setVariableAnalysisGuardRunning(
      this.data.workspaceId,
      isActive
    );
  }

  protected formatDate(date: Date): string {
    if (!date) return '';
    return new Date(date).toLocaleString();
  }

  ngOnDestroy(): void {
    this.stopPolling();
    if (this.activeJob() || this.isStartingJob()) {
      this.variableAnalysisService.trackVariableAnalysisGuardUntilComplete(
        this.data.workspaceId
      );
    } else if (
      this.hasLoadedJobsSuccessfully ||
      this.responseAnalysisGuardActive
    ) {
      this.setResponseAnalysisGuardActive(false);
    }
  }

  protected getTranslatedStatus(status: string): string {
    const translationKey = `variable-analysis.status-${status}`;
    return this.translate.instant(translationKey);
  }

  private getFilteredRows(): VariableAnalysisTableRowDto[] {
    const sort = { sortBy: this.sortBy(), sortDirection: this.sortDirection() };
    return this.createRowsFromCombos(this.getFilteredCombos()).sort((a, b) => compareVariableAnalysisRows(a, b, sort));
  }

  private createRowsFromCombos(
    combos: VariableCombo[]
  ): VariableAnalysisTableRowDto[] { return createVariableAnalysisRows(combos, this.variableFrequencies(), this.translate.instant.bind(this.translate)); }
}
