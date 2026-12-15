import {
  catchError, concat, distinctUntilChanged, EMPTY, exhaustMap, map, Observable, of,
  startWith, Subscription, switchMap, takeUntil, takeWhile, timer
} from 'rxjs';
import {
  Component, OnInit, inject, signal, ChangeDetectionStrategy, DestroyRef
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog, MatDialogModule, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { WorkspaceProcessesService } from '../../services/workspace-processes.service';
import { ProcessDto } from '../../../../../../../api-dto/workspaces/process-dto';
import { ConfirmDialogComponent, ConfirmDialogData } from '../../../shared/dialogs/confirm-dialog.component';

type ProcessStatus = ProcessDto['status'];
type ProcessActionKind = 'cancel' | 'pause' | 'remove';
type ProcessOverviewData = { workspaceId: number; uploadPending$?: Observable<boolean> };

type RefreshScope = 'all' | 'upload' | 'settled';
const PROCESS_REFRESH_INTERVAL_MS = 2000;
const TERMINAL_REFRESH_WINDOW_MS = 12_000;

function withLatestUpload(jobs: ProcessDto[], upload: ProcessDto | null): ProcessDto[] {
  const otherJobs = jobs.filter(process => process.queueName !== 'test-files-upload');
  return upload ? [...otherJobs, upload].sort((a, b) => b.timestamp - a.timestamp) : otherJobs;
}

interface ProcessStatusPresentation {
  labelKey: string;
  tooltipKey: string;
  icon: string;
  cssClass: string;
}

interface QueuePresentation {
  labelKey: string;
  descriptionKey: string;
}

interface ProcessDetailItem {
  label: string;
  value: string;
}

const STATUS_PRESENTATIONS: Record<ProcessStatus, ProcessStatusPresentation> = {
  active: {
    labelKey: 'process-overview.status.active',
    tooltipKey: 'process-overview.status-tooltips.active',
    icon: 'play_circle',
    cssClass: 'active'
  },
  waiting: {
    labelKey: 'process-overview.status.waiting',
    tooltipKey: 'process-overview.status-tooltips.waiting',
    icon: 'hourglass_empty',
    cssClass: 'waiting'
  },
  delayed: {
    labelKey: 'process-overview.status.delayed',
    tooltipKey: 'process-overview.status-tooltips.delayed',
    icon: 'schedule',
    cssClass: 'delayed'
  },
  completed: {
    labelKey: 'process-overview.status.completed',
    tooltipKey: 'process-overview.status-tooltips.completed',
    icon: 'check_circle',
    cssClass: 'completed'
  },
  failed: {
    labelKey: 'process-overview.status.failed',
    tooltipKey: 'process-overview.status-tooltips.failed',
    icon: 'error',
    cssClass: 'failed'
  },
  paused: {
    labelKey: 'process-overview.status.paused',
    tooltipKey: 'process-overview.status-tooltips.paused',
    icon: 'pause_circle',
    cssClass: 'paused'
  },
  cancelled: {
    labelKey: 'process-overview.status.cancelled',
    tooltipKey: 'process-overview.status-tooltips.cancelled',
    icon: 'cancel',
    cssClass: 'cancelled'
  },
  unknown: {
    labelKey: 'process-overview.status.unknown',
    tooltipKey: 'process-overview.status-tooltips.unknown',
    icon: 'help',
    cssClass: 'unknown'
  }
};

const QUEUE_PRESENTATIONS: Record<string, QueuePresentation> = {
  'content-pool': {
    labelKey: 'process-overview.queues.content-pool.label',
    descriptionKey: 'process-overview.queues.content-pool.description'
  },
  'test-person-coding': {
    labelKey: 'process-overview.queues.test-person-coding.label',
    descriptionKey: 'process-overview.queues.test-person-coding.description'
  },
  'coding-statistics': {
    labelKey: 'process-overview.queues.coding-statistics.label',
    descriptionKey: 'process-overview.queues.coding-statistics.description'
  },
  'data-export': {
    labelKey: 'process-overview.queues.data-export.label',
    descriptionKey: 'process-overview.queues.data-export.description'
  },
  'flat-response-filter-options': {
    labelKey: 'process-overview.queues.flat-response-filter-options.label',
    descriptionKey: 'process-overview.queues.flat-response-filter-options.description'
  },
  'test-results-upload': {
    labelKey: 'process-overview.queues.test-results-upload.label',
    descriptionKey: 'process-overview.queues.test-results-upload.description'
  },
  'test-files-upload': {
    labelKey: 'ui-text.process-overview.test-files-upload',
    descriptionKey: 'ui-text.process-overview.test-files-upload-description'
  },
  'codebook-generation': {
    labelKey: 'process-overview.queues.codebook-generation.label',
    descriptionKey: 'process-overview.queues.codebook-generation.description'
  },
  'reset-coding-version': {
    labelKey: 'process-overview.queues.reset-coding-version.label',
    descriptionKey: 'process-overview.queues.reset-coding-version.description'
  },
  'coding-reset-preview': {
    labelKey: 'ui-text.reset-version-dialog.process-label',
    descriptionKey: 'ui-text.reset-version-dialog.process-description'
  },
  'validation-task': {
    labelKey: 'process-overview.queues.validation-task.label',
    descriptionKey: 'process-overview.queues.validation-task.description'
  },
  'response-analysis': {
    labelKey: 'process-overview.queues.response-analysis.label',
    descriptionKey: 'process-overview.queues.response-analysis.description'
  },
  'variable-analysis': {
    labelKey: 'process-overview.queues.variable-analysis.label',
    descriptionKey: 'process-overview.queues.variable-analysis.description'
  },
  'external-coding-import': {
    labelKey: 'process-overview.queues.external-coding-import.label',
    descriptionKey: 'process-overview.queues.external-coding-import.description'
  },
  'database-export': {
    labelKey: 'process-overview.queues.database-export.label',
    descriptionKey: 'process-overview.queues.database-export.description'
  }
};

const DETAIL_LABEL_KEYS: Record<string, string> = {
  operation: 'process-overview.details.operation',
  acpId: 'process-overview.details.acpId',
  fileCount: 'process-overview.details.fileCount',
  uploadedFileCount: 'ui-text.process-overview.uploaded-file-count',
  failedFileCount: 'ui-text.process-overview.failed-file-count',
  conflictCount: 'ui-text.process-overview.conflict-count',
  taskId: 'process-overview.details.taskId',
  resultType: 'process-overview.details.resultType',
  overwriteExisting: 'process-overview.details.overwriteExisting',
  personMatchMode: 'process-overview.details.personMatchMode',
  overwriteMode: 'process-overview.details.overwriteMode',
  scope: 'process-overview.details.scope',
  exportType: 'process-overview.details.exportType',
  version: 'process-overview.details.version',
  format: 'process-overview.details.format',
  source: 'process-overview.details.source',
  autoCoderRun: 'process-overview.details.autoCoderRun',
  freshnessVersion: 'process-overview.details.freshnessVersion',
  processingDurationThresholdMs: 'process-overview.details.processingDurationThresholdMs',
  missingsProfile: 'process-overview.details.missingsProfile',
  unitId: 'process-overview.details.unitId',
  variableId: 'process-overview.details.variableId',
  fileName: 'process-overview.details.fileName',
  sourceFormat: 'process-overview.details.sourceFormat',
  sourceVersion: 'process-overview.details.sourceVersion',
  scoreMode: 'process-overview.details.scoreMode',
  existingCodingMode: 'process-overview.details.existingCodingMode',
  validationType: 'process-overview.details.validationType',
  progressMessage: 'process-overview.details.progressMessage',
  isPaused: 'process-overview.details.isPaused',
  isCancelled: 'process-overview.details.isCancelled',
  personCount: 'process-overview.details.personCount',
  unitCount: 'process-overview.details.unitCount',
  groupCount: 'process-overview.details.groupCount',
  jobDefinitionCount: 'process-overview.details.jobDefinitionCount',
  coderTrainingCount: 'process-overview.details.coderTrainingCount',
  coderCount: 'process-overview.details.coderCount',
  matchingFlagCount: 'process-overview.details.matchingFlagCount'
};

const DETAIL_ORDER = [
  'fileName',
  'taskId',
  'resultType',
  'exportType',
  'version',
  'format',
  'source',
  'sourceFormat',
  'sourceVersion',
  'scoreMode',
  'existingCodingMode',
  'validationType',
  'progressMessage',
  'scope',
  'personCount',
  'unitCount',
  'groupCount',
  'jobDefinitionCount',
  'coderTrainingCount',
  'coderCount',
  'matchingFlagCount',
  'unitId',
  'variableId',
  'autoCoderRun',
  'freshnessVersion',
  'missingsProfile',
  'processingDurationThresholdMs',
  'overwriteExisting',
  'personMatchMode',
  'overwriteMode',
  'isPaused',
  'isCancelled'
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-process-overview-dialog',
  imports: [
    CommonModule,
    TranslateModule,
    MatTableModule,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    MatProgressBarModule,
    MatDialogModule,
    MatPaginatorModule,
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    FormsModule
  ],
  templateUrl: './process-overview.component.html',
  styleUrls: ['./process-overview.component.scss']
})
export class ProcessOverviewComponent implements OnInit {
  private loadRequest?: Subscription;

  private readonly destroyRef = inject(DestroyRef);

  private processesService = inject(WorkspaceProcessesService);
  private dialog = inject(MatDialog);
  private snackBar = inject(MatSnackBar);
  private translateService = inject(TranslateService);

  data: ProcessOverviewData = inject(MAT_DIALOG_DATA);

  workspaceId: number = this.data.workspaceId;
  processes = new MatTableDataSource<ProcessDto>([]);
  protected displayedColumns: string[] = ['queueName', 'status', 'progress', 'time', 'details', 'actions'];
  protected readonly isLoading = signal(false);
  protected readonly loadFailed = signal(false);
  readonly lastLoadedAt = signal(Date.now());

  // Filter properties
  protected readonly statusFilter = signal('');
  protected readonly typeFilter = signal('');
  protected readonly searchFilter = signal('');
  protected readonly availableTypes = signal<string[]>([]);
  protected statusOptions: ProcessStatus[] = ['active', 'waiting', 'delayed', 'completed', 'failed', 'paused', 'cancelled', 'unknown'];

  protected readonly pageIndex = signal(0);
  protected readonly pageSize = signal(10);
  protected readonly total = signal(0);
  private filtering = false;
  private rows: ProcessDto[] = [];

  ngOnInit(): void {
    this.setupFilterPredicate();
    if (!this.workspaceId) return;
    const pending = this.data.uploadPending$;
    if (!pending) {
      this.loadProcesses();
      return;
    }
    pending.pipe(
      distinctUntilChanged(),
      switchMap(isPending => (isPending ?
        timer(PROCESS_REFRESH_INTERVAL_MS, PROCESS_REFRESH_INTERVAL_MS).pipe(map(() => 'upload' as const), startWith('all' as const)) :
        of('settled' as const))),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(scope => this.loadProcesses(scope));
  }

  protected changePage(event: PageEvent): void {
    this.pageIndex.set(event.pageIndex);
    this.pageSize.set(event.pageSize);
    if (this.filtering) this.showFilteredRows();
    else this.loadProcesses();
  }

  setupFilterPredicate(): void {
    this.processes.filterPredicate = (data: ProcessDto, filter: string) => {
      const searchTerms = JSON.parse(filter) as { status?: ProcessStatus; type?: string; search?: string };

      const statusMatch = !searchTerms.status || data.status === searchTerms.status;
      const typeMatch = !searchTerms.type || data.queueName === searchTerms.type;
      const searchableDetails = this.getProcessDetailItems(data)
        .map(item => `${item.label} ${item.value}`)
        .join(' ');

      const searchStr = [
        data.queueName,
        this.getQueueLabel(data.queueName),
        data.id,
        data.status,
        this.getStatusLabel(data.status),
        data.failedReason || '',
        searchableDetails
      ].join(' ').toLowerCase();
      const searchMatch = !searchTerms.search || searchStr.includes(searchTerms.search.toLowerCase());

      return statusMatch && typeMatch && searchMatch;
    };
  }

  protected updateSearch(value: string): void {
    if (value === this.searchFilter()) return;
    this.searchFilter.set(value);
    this.applyFilter();
  }

  protected applyFilter(): void {
    this.pageIndex.set(0);
    const filtering = !!(this.typeFilter() || this.statusFilter() || this.searchFilter());
    if (filtering !== this.filtering) {
      this.filtering = filtering;
      this.loadProcesses();
    } else if (filtering) {
      this.showFilteredRows();
    }
  }

  private showFilteredRows(): void {
    const filter = JSON.stringify({
      status: this.statusFilter(),
      type: this.typeFilter(),
      search: this.searchFilter()
    });
    const matches = this.rows.filter(row => this.processes.filterPredicate(row, filter));
    this.total.set(matches.length);
    this.pageIndex.set(Math.min(this.pageIndex(), Math.max(0, Math.ceil(matches.length / this.pageSize()) - 1)));
    const start = this.pageIndex() * this.pageSize();
    this.processes.data = matches.slice(start, start + this.pageSize());
  }

  protected clearFilters(): void {
    this.statusFilter.set('');
    this.typeFilter.set('');
    this.searchFilter.set('');
    this.applyFilter();
  }

  private mergeUpload(jobs: ProcessDto[], upload: ProcessDto | null): Observable<ProcessDto[]> {
    // The server counts the latest upload even when it is on another page.
    // If it appeared or disappeared, reload the page to fill any gap and get the new total.
    if (!this.filtering && this.availableTypes().includes('test-files-upload') !== !!upload) {
      return this.loadRows();
    }
    return of(withLatestUpload(jobs, upload));
  }

  private followSettledUpload(jobs: ProcessDto[]): Observable<ProcessDto[]> {
    const active = jobs.find(job => job.queueName === 'test-files-upload' && job.status === 'active');
    if (!active) return of(jobs);

    // The upload response can arrive before Redis publishes the terminal state.
    const updates = timer(PROCESS_REFRESH_INTERVAL_MS, PROCESS_REFRESH_INTERVAL_MS).pipe(
      exhaustMap(() => this.processesService.getFileUpload(this.workspaceId).pipe(catchError(() => EMPTY))),
      takeWhile(upload => upload?.id === active.id && upload.status === 'active', true),
      switchMap(upload => this.mergeUpload(jobs, upload)),
      takeUntil(timer(TERMINAL_REFRESH_WINDOW_MS))
    );
    return concat(of(jobs), updates);
  }

  private loadRows(): Observable<ProcessDto[]> {
    // Search includes translated labels and details. Fetch the complete workspace
    // once on entering filter mode, then filter subsequent keystrokes locally.
    if (this.filtering) return this.processesService.getProcesses(this.workspaceId);
    return this.processesService.getProcessPage(this.workspaceId, this.pageIndex() * this.pageSize(), this.pageSize()).pipe(
      switchMap(page => {
        this.total.set(page.total);
        this.setAvailableTypes(page.types);
        const lastPage = Math.max(0, Math.ceil(page.total / this.pageSize()) - 1);
        if (this.pageIndex() <= lastPage) return of(page.items);
        this.pageIndex.set(lastPage);
        return this.loadRows();
      })
    );
  }

  private setAvailableTypes(types: string[]): void {
    this.availableTypes.set([...new Set(types)].sort((a, b) => this.getQueueLabel(a).localeCompare(this.getQueueLabel(b), 'de')));
  }

  loadProcesses(scope: RefreshScope = 'all'): void {
    if (!this.workspaceId || (scope === 'upload' && this.loadRequest && !this.loadRequest.closed)) return;
    if (scope === 'upload' && (this.loadFailed() || (!this.filtering && this.pageIndex() > 0))) return;
    this.loadRequest?.unsubscribe();
    if (scope !== 'upload') {
      this.isLoading.set(true);
      this.loadFailed.set(false);
    }
    const request = scope === 'upload' ?
      this.processesService.getFileUpload(this.workspaceId).pipe(switchMap(upload => this.mergeUpload(this.rows, upload))) :
      this.loadRows().pipe(
        switchMap(jobs => (scope === 'settled' ? this.followSettledUpload(jobs) : of(jobs)))
      );
    this.loadRequest = request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: data => {
        if (this.filtering) {
          this.rows = data;
          this.setAvailableTypes(data.map(row => row.queueName));
          this.showFilteredRows();
        } else {
          this.rows = data.slice(0, this.pageSize());
          this.processes.data = this.rows;
        }
        this.lastLoadedAt.set(Date.now());
        this.isLoading.set(false);
      },
      error: () => {
        if (scope !== 'upload') {
          // Keep the requested page for retry without offering actions on the previous page.
          this.rows = [];
          this.processes.data = this.rows;
          this.loadFailed.set(true);
        }
        this.isLoading.set(false);
      }
    });
  }

  deleteProcess(process: ProcessDto): void {
    const action = this.getProcessAction(process);
    if (!action) return;

    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '440px',
      data: <ConfirmDialogData>{
        title: this.getConfirmTitle(action),
        content: this.translateService.instant('process-overview.confirm-content', {
          queue: this.getQueueLabel(process.queueName),
          id: process.id,
          action: this.getActionInfinitive(action)
        }),
        confirmButtonLabel: this.getActionLabel(action),
        showCancel: true
      }
    });

    dialogRef.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe((confirmed: boolean) => {
      if (confirmed) {
        this.confirmDeleteProcess(process, action);
      }
    });
  }

  confirmDeleteProcess(process: ProcessDto, action: ProcessActionKind = this.getProcessAction(process) as ProcessActionKind): void {
    if (!action) return;

    this.isLoading.set(true);

    this.processesService.deleteProcess(this.workspaceId, process.queueName, process.id.toString()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: success => {
        if (success) {
          this.snackBar.open(this.getActionSuccessMessage(action), this.translateService.instant('close'), { duration: 3000 });
          this.loadProcesses();
        } else {
          this.snackBar.open(
            this.translateService.instant('process-overview.messages.action-failed'),
            this.translateService.instant('close'),
            { duration: 4000 }
          );
          this.isLoading.set(false);
        }
      },
      error: () => {
        this.snackBar.open(
          this.translateService.instant('process-overview.messages.action-error'),
          this.translateService.instant('close'),
          { duration: 4000 }
        );
        this.isLoading.set(false);
      }
    });
  }

  canRemoveProcess(process: ProcessDto): boolean {
    return this.getProcessAction(process) !== null;
  }

  protected getActionTooltip(process: ProcessDto): string {
    const action = this.getProcessAction(process);
    if (!action) {
      return this.translateService.instant('process-overview.actions.not-safe');
    }
    return this.translateService.instant(`process-overview.actions.${action}.tooltip`);
  }

  isNumber(val: unknown): boolean {
    return typeof val === 'number';
  }

  getQueueLabel(queueName: string): string {
    const presentation = QUEUE_PRESENTATIONS[queueName];
    return presentation ? this.translateService.instant(presentation.labelKey) : queueName;
  }

  protected getQueueDescription(queueName: string): string {
    const presentation = QUEUE_PRESENTATIONS[queueName];
    return presentation ? this.translateService.instant(presentation.descriptionKey) : queueName;
  }

  getStatusLabel(status: ProcessStatus): string {
    return this.translateService.instant(STATUS_PRESENTATIONS[status].labelKey);
  }

  getStatusIcon(status: ProcessStatus): string {
    return STATUS_PRESENTATIONS[status].icon;
  }

  protected getStatusClass(status: ProcessStatus): string {
    return `status-${STATUS_PRESENTATIONS[status].cssClass}`;
  }

  protected getStatusTooltip(status: ProcessStatus): string {
    return this.translateService.instant(STATUS_PRESENTATIONS[status].tooltipKey);
  }

  protected hasProgressPercent(process: ProcessDto): boolean {
    return this.getProgressPercent(process) !== null;
  }

  getProgressPercent(process: ProcessDto): number | null {
    if (typeof process.progress !== 'number' || !Number.isFinite(process.progress)) {
      return null;
    }

    return Math.max(0, Math.min(100, Math.round(process.progress)));
  }

  getProgressLabel(process: ProcessDto): string {
    const progress = this.getProgressPercent(process);
    if (progress !== null) {
      return `${progress} %`;
    }

    return this.translateService.instant(`process-overview.progress.${process.status}`);
  }

  getDurationLabel(process: ProcessDto): string | null {
    const duration = this.getDurationMs(process);
    if (duration === null) return null;

    return this.formatDuration(duration);
  }

  getProcessDetailItems(process: ProcessDto): ProcessDetailItem[] {
    if (!process.data || typeof process.data !== 'object') return [];

    return Object.entries(process.data)
      .filter(([key, value]) => key !== 'workspaceId' && this.isDisplayableDetailValue(value))
      .sort(([a], [b]) => this.getDetailOrder(a) - this.getDetailOrder(b))
      .map(([key, value]) => ({
        label: this.translateService.instant(
          DETAIL_LABEL_KEYS[key] || 'process-overview.details.unknown-key',
          { key }
        ),
        value: key === 'operation' && ['import-acp', 'upload-files'].includes(String(value)) ?
          this.translateService.instant(`process-overview.content-pool-operations.${value}`) : this.formatDetailValue(value)
      }));
  }

  getProcessAction(process: ProcessDto): ProcessActionKind | null {
    if (process.status === 'active') {
      if (process.queueName === 'test-person-coding') return 'pause';
      if (['data-export', 'database-export'].includes(process.queueName)) return 'cancel';
      return null;
    }

    if (['waiting', 'delayed', 'paused', 'completed', 'failed', 'cancelled'].includes(process.status)) {
      return 'remove';
    }

    return null;
  }

  protected getActionIcon(process: ProcessDto): string {
    const action = this.getProcessAction(process);
    if (action === 'cancel') return 'cancel';
    if (action === 'pause') return 'pause_circle';
    if (action === 'remove') return 'delete';
    return 'block';
  }

  getActionLabel(action: ProcessActionKind): string {
    return this.translateService.instant(`process-overview.actions.${action}.label`);
  }

  private getConfirmTitle(action: ProcessActionKind): string {
    return this.translateService.instant(`process-overview.actions.${action}.confirm-title`);
  }

  private getActionInfinitive(action: ProcessActionKind): string {
    return this.translateService.instant(`process-overview.actions.${action}.infinitive`);
  }

  private getActionSuccessMessage(action: ProcessActionKind): string {
    return this.translateService.instant(`process-overview.actions.${action}.success`);
  }

  private getDurationMs(process: ProcessDto): number | null {
    if (!process.processedOn) return null;

    if (process.finishedOn) {
      return Math.max(0, process.finishedOn - process.processedOn);
    }

    if (process.status === 'active') {
      return Math.max(0, this.lastLoadedAt() - process.processedOn);
    }

    return null;
  }

  private formatDuration(milliseconds: number): string {
    const totalSeconds = Math.max(1, Math.round(milliseconds / 1000));
    if (totalSeconds < 60) {
      return `${totalSeconds} s`;
    }

    const totalMinutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (totalMinutes < 60) {
      return seconds > 0 ? `${totalMinutes} min ${seconds} s` : `${totalMinutes} min`;
    }

    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  }

  private isDisplayableDetailValue(value: unknown): boolean {
    return typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean';
  }

  private formatDetailValue(value: unknown): string {
    if (typeof value === 'boolean') {
      return this.translateService.instant(value ? 'process-overview.values.yes' : 'process-overview.values.no');
    }

    return String(value);
  }

  private getDetailOrder(key: string): number {
    const index = DETAIL_ORDER.indexOf(key);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  }
}

export function openWorkspaceProcessOverview(dialog: MatDialog, data: ProcessOverviewData): void {
  if (data.workspaceId) {
    dialog.open(ProcessOverviewComponent, {
      width: '1200px',
      maxWidth: '95vw',
      maxHeight: '90vh',
      data
    });
  }
}
