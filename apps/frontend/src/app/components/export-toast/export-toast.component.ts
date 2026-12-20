import {
  Component, DestroyRef, inject, input, linkedSignal,
  computed, ChangeDetectionStrategy
} from '@angular/core';

import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { take } from 'rxjs/operators';
import { ProgressComponent } from '../../shared/components/progress/progress.component';
import {
  ExportJob,
  ExportJobService
} from '../../shared/services/file/export-job.service';
import {
  ConfirmDialogComponent,
  ConfirmDialogData
} from '../../shared/dialogs/confirm-dialog.component';
import {
  ITEM_MATRIX_UNRESOLVED_CELLS_ERROR_CODE,
  ItemMatrixExportJobErrorDto
} from '../../../../../../api-dto/coding/export-request.dto';
import { ItemMatrixDiagnosticsDialogComponent } from './item-matrix-diagnostics-dialog.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-export-toast',
  standalone: true,
  imports: [
    MatButtonModule,
    MatIconModule,
    ProgressComponent,
    MatTooltipModule,
    MatDialogModule,
    MatSnackBarModule,
    TranslateModule
  ],
  templateUrl: './export-toast.component.html',
  styleUrls: ['./export-toast.component.scss']
})
export class ExportToastComponent {
  private exportJobService = inject(ExportJobService);
  private translateService = inject(TranslateService);
  private dialog = inject(MatDialog);
  private snackBar = inject(MatSnackBar);

  private readonly destroyRef = inject(DestroyRef);
  private readonly exportTypeLabelKeys: Record<string, string> = {
    aggregated: 'export-toast.types.aggregated',
    'by-coder': 'export-toast.types.by-coder',
    'by-variable': 'export-toast.types.by-variable',
    'by-variable-compact': 'export-toast.types.by-variable-compact',
    detailed: 'export-toast.types.detailed',
    'coding-times': 'export-toast.types.coding-times',
    'results-by-version': 'export-toast.types.results-by-version',
    'item-matrix': 'export-toast.types.item-matrix',
    psychometrics: 'export-toast.types.psychometrics'
  };

  readonly workspaceLayout = input(false);
  readonly jobs = toSignal(this.exportJobService.jobs$, { requireSync: true });
  readonly hasJobs = computed<boolean>(() => this.jobs().length > 0);

  readonly isCollapsed = linkedSignal({
    source: this.hasJobs,
    computation: () => true
  });

  readonly activeJobCount = computed<number>(() => this.jobs().filter(
    j => j.status === 'waiting' ||
        j.status === 'active' ||
        j.status === 'downloading'
  ).length);

  readonly completedJobCount = computed<number>(() => this.jobs().filter(j => j.status === 'completed').length);

  readonly failedJobCount = computed<number>(() => this.jobs().filter(j => j.status === 'failed').length);

  protected readonly statusCounts = computed(() => [
    { label: 'export-toast.running', icon: 'schedule', count: this.activeJobCount() },
    { label: 'export-toast.completed', icon: 'check_circle', count: this.completedJobCount() },
    { label: 'export-toast.failed', icon: 'error', count: this.failedJobCount() },
    { label: 'export-toast.cancelled', icon: 'cancel', count: this.jobs().filter(job => job.status === 'cancelled').length }
  ].filter(status => status.count > 0));

  toggleCollapse(): void {
    this.isCollapsed.set(!this.isCollapsed());
  }

  protected closeOutside(target: EventTarget | null, panel: HTMLElement): void {
    // Keep the job available when returning from its Material dialogs.
    if (target instanceof Element && !panel.contains(target) && !target.closest('.cdk-overlay-container')) {
      this.isCollapsed.set(true);
    }
  }

  getStatusIcon(status: ExportJob['status']): string {
    switch (status) {
      case 'waiting':
        return 'hourglass_empty';
      case 'active':
        return 'sync';
      case 'downloading':
        return 'file_download';
      case 'completed':
        return 'check_circle';
      case 'failed':
        return 'error';
      case 'cancelled':
        return 'cancel';
      default:
        return 'help';
    }
  }

  getStatusClass(status: ExportJob['status']): string {
    return `status-${status}`;
  }

  getExportTypeLabel(jobOrExportType: ExportJob | string): string {
    const exportType =
      typeof jobOrExportType === 'string' ?
        jobOrExportType :
        jobOrExportType.exportType;
    const displayLabelKey =
      typeof jobOrExportType === 'string' ?
        undefined :
        jobOrExportType.displayLabelKey;
    const translationKey =
      displayLabelKey || this.exportTypeLabelKeys[exportType];
    return translationKey ?
      this.translateService.instant(translationKey) :
      exportType;
  }

  getProgressMode(job: ExportJob): 'determinate' | 'indeterminate' {
    if (job.status === 'downloading' || job.progressPhase === 'counting') {
      return 'indeterminate';
    }

    if (job.progressPhase === 'writing' && !job.totalRows) {
      return 'indeterminate';
    }

    return 'determinate';
  }

  getProgressDescription(job: ExportJob): string {
    if (job.progressMessage) {
      return job.progressMessage;
    }

    if (job.status === 'waiting') {
      return this.translateService.instant('export-toast.progress.waiting');
    }

    if (job.status === 'downloading') {
      return this.translateService.instant('export-toast.progress.downloading');
    }

    if (
      job.progressPhase === 'writing' &&
      typeof job.processedRows === 'number' &&
      typeof job.totalRows === 'number' &&
      job.totalRows > 0
    ) {
      return this.translateService.instant(
        'export-toast.progress.writing-rows',
        {
          processed: this.formatNumber(job.processedRows),
          total: this.formatNumber(job.totalRows)
        }
      );
    }

    const phaseKey = job.progressPhase || 'active';
    return this.translateService.instant(`export-toast.progress.${phaseKey}`);
  }

  private formatNumber(value: number): string {
    return value.toLocaleString(this.translateService.currentLang || undefined);
  }

  getErrorTitle(job: ExportJob): string {
    if (this.isItemMatrixResolutionError(job)) {
      return this.translateService.instant(
        'export-toast.errors.item-matrix-incomplete-title'
      );
    }
    if (this.getWorksheetLimitError(job)) {
      return this.translateService.instant(
        'export-toast.errors.too-many-worksheets-title'
      );
    }
    return this.translateService.instant('export-toast.errors.generic-title');
  }

  getErrorMessage(job: ExportJob): string {
    if (this.isItemMatrixResolutionError(job)) {
      const key = this.hasItemMatrixArtifacts(job) ?
        'export-toast.errors.item-matrix-incomplete-message' :
        'export-toast.errors.item-matrix-incomplete-expired';
      return this.translateService.instant(key, {
        total: this.getNumberDetail(job, 'total')
      });
    }
    const worksheetLimitError = this.getWorksheetLimitError(job);
    if (worksheetLimitError) {
      return this.translateService.instant(
        'export-toast.errors.too-many-worksheets-message',
        worksheetLimitError
      );
    }
    return job.error || '';
  }

  hasTechnicalDetails(job: ExportJob): boolean {
    if (this.isItemMatrixResolutionError(job)) {
      return false;
    }
    return !!job.error && this.getErrorMessage(job) !== job.error;
  }

  downloadFile(job: ExportJob): void {
    this.exportJobService.downloadFile(
      job.workspaceId,
      job.jobId,
      job.exportType,
      job.result?.fileName,
      job.downloadFilePrefix
    );
  }

  removeJob(job: ExportJob): void {
    this.exportJobService
      .removeJob(job.jobId)
      .pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe(removed => {
        if (!removed) {
          this.snackBar.open(
            this.translateService.instant('export-toast.errors.remove-failed'),
            this.translateService.instant('close'),
            { duration: 5000 }
          );
        }
      });
  }

  cancelJob(job: ExportJob): void {
    this.exportJobService.cancelJob(job);
  }

  protected isItemMatrixResolutionError(
    job: ExportJob
  ): job is ExportJob & ItemMatrixExportJobErrorDto {
    return job.errorCode === ITEM_MATRIX_UNRESOLVED_CELLS_ERROR_CODE;
  }

  canShowItemMatrixDiagnostics(job: ExportJob): boolean {
    return (
      this.isItemMatrixResolutionError(job) &&
      this.getBooleanDetail(job, 'diagnosticsAvailable')
    );
  }

  canDownloadIncompleteItemMatrix(job: ExportJob): boolean {
    return (
      this.isItemMatrixResolutionError(job) &&
      this.getBooleanDetail(job, 'incompleteDownloadAvailable')
    );
  }

  openItemMatrixDiagnostics(job: ExportJob): void {
    this.exportJobService
      .getItemMatrixDiagnostics(job)
      .pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: diagnostics => this.dialog.open(ItemMatrixDiagnosticsDialogComponent, {
          data: diagnostics.archiveId ? {
            ...diagnostics,
            downloadFullCsv: () => this.downloadFullItemMatrixDiagnostics(job, diagnostics.archiveId!)
          } : diagnostics,
          maxWidth: '95vw',
          maxHeight: '85vh',
          width: '1000px'
        }),
        error: () => this.snackBar.open(
          this.translateService.instant(
            'export-toast.errors.item-matrix-diagnostics-load-failed'
          ),
          this.translateService.instant('close'),
          { duration: 5000 }
        )
      });
  }

  private downloadFullItemMatrixDiagnostics(job: ExportJob, archiveId: string): void {
    this.exportJobService.downloadArchivedItemMatrixDiagnostics(job.workspaceId, archiveId)
      .pipe(take(1), takeUntilDestroyed(this.destroyRef)).subscribe({
        next: blob => {
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `Itemdatensatz-Diagnose-${archiveId}.csv`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          URL.revokeObjectURL(url);
        },
        error: () => this.snackBar.open(
          this.translateService.instant('ws-admin.diagnostics-history.failed'),
          this.translateService.instant('close'),
          { duration: 5000 }
        )
      });
  }

  confirmIncompleteItemMatrixDownload(job: ExportJob): void {
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      data: <ConfirmDialogData>{
        title: this.translateService.instant(
          'export-toast.incomplete-confirm.title'
        ),
        content: this.translateService.instant(
          'export-toast.incomplete-confirm.content',
          { total: this.getNumberDetail(job, 'total') }
        ),
        confirmButtonLabel: this.translateService.instant(
          'export-toast.incomplete-confirm.confirm'
        ),
        cancelButtonLabel: this.translateService.instant(
          'export-toast.incomplete-confirm.cancel'
        ),
        showCancel: true
      }
    });
    dialogRef
      .afterClosed()
      .pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe(confirmed => {
        if (confirmed === true) {
          this.exportJobService
            .downloadIncompleteItemMatrix(job)
            .pipe(take(1), takeUntilDestroyed(this.destroyRef))
            .subscribe({
              error: () => this.snackBar.open(
                this.translateService.instant(
                  'export-toast.errors.item-matrix-incomplete-download-failed'
                ),
                this.translateService.instant('close'),
                { duration: 5000 }
              )
            });
        }
      });
  }

  clearCompleted(): void {
    const completedJobs = this.jobs().filter(
      j => j.status === 'completed' ||
        j.status === 'failed' ||
        j.status === 'cancelled'
    );
    completedJobs.forEach(job => this.removeJob(job));
  }

  private getWorksheetLimitError(
    job: ExportJob
  ): { actual: number; max: number } | null {
    if (
      job.errorCode === 'EXPORT_TOO_MANY_WORKSHEETS'
    ) {
      const actual = Number(job.errorDetails.actual);
      const max = Number(job.errorDetails.max);
      if (Number.isFinite(actual) && Number.isFinite(max)) {
        return { actual, max };
      }
    }

    const match = job.error?.match(
      /enthaelt\s+(\d+)\s+Unit-Variable-Kombinationen[\s\S]*Limit von\s+(\d+)\s+Tabellenblaettern/i
    );
    if (!match) return null;
    return {
      actual: Number(match[1]),
      max: Number(match[2])
    };
  }

  private hasItemMatrixArtifacts(job: ExportJob): boolean {
    return (
      this.canShowItemMatrixDiagnostics(job) ||
      this.canDownloadIncompleteItemMatrix(job)
    );
  }

  private getNumberDetail(job: ExportJob, key: 'total'): number {
    const value = Number(
      this.isItemMatrixResolutionError(job) ?
        job.errorDetails[key] :
        undefined
    );
    return Number.isFinite(value) ? value : 0;
  }

  private getBooleanDetail(
    job: ExportJob,
    key: 'diagnosticsAvailable' | 'incompleteDownloadAvailable'
  ): boolean {
    return this.isItemMatrixResolutionError(job) && job.errorDetails[key];
  }
}
