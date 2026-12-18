import { DatePipe } from '@angular/common';
import { TranslateModule } from '@ngx-translate/core';
import {
  Component, ChangeDetectionStrategy, computed, inject, Signal
} from '@angular/core';

import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { MatListModule } from '@angular/material/list';
import { ProgressComponent } from '../../../shared/components/progress/progress.component';
import type { TestResultExportJob } from '../../../shared/services/test-result/test-result-backend.service';

export type TestResultsExportDialogResult =
  | { type: 'results' }
  | { type: 'logs' }
  | { type: 'download'; jobId?: string | null }
  | { type: 'cancel'; jobId?: string | null };

type TestResultsExportDialogState = {
  isExporting?: boolean;
  exportTypeInProgress?: 'test-results' | 'test-logs' | null;
  exportJobStatus?: string | null;
  exportJobProgress?: number;
  exportJobId?: string | null;
  completedJobs?: TestResultExportJob[];
};

export type TestResultsExportDialogData = TestResultsExportDialogState & {
  state?: Signal<TestResultsExportDialogState>;
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-results-export-dialog',
  standalone: true,
  imports: [TranslateModule, DatePipe,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatDividerModule,
    MatListModule,
    ProgressComponent
  ],
  template: `
    @let exportState = state();
    <h2 mat-dialog-title>{{ 'ui-text.test-results-export-dialog.title' | translate }}</h2>
    <mat-dialog-content>
      @if (!exportState.isExporting) {
        <mat-action-list>
          <button type="button" mat-list-item (click)="selectExportType('results')">
            <mat-icon matListItemIcon>download</mat-icon>
            <span matListItemTitle>{{ 'ui-text.test-results-export-dialog.uncoded-results' | translate }}</span>
            <span matListItemLine>{{ 'ui-text.test-results-export-dialog.uncoded-results-hint' | translate }}</span>
          </button>
          <mat-divider></mat-divider>
          <button type="button" mat-list-item (click)="selectExportType('logs')">
            <mat-icon matListItemIcon>download</mat-icon>
            <span matListItemTitle>{{ 'ui-text.test-results-export-dialog.export-logs' | translate }}</span>
            <span matListItemLine>{{ 'ui-text.test-results-export-dialog.logs-hint' | translate }}</span>
          </button>
        </mat-action-list>
      }

      <mat-divider class="export-divider"></mat-divider>

      <!-- Export Progress Section -->
      @if (exportState.isExporting) {
        <div class="export-progress-section">
          <div class="export-progress-header">
            <span class="export-status">
              {{
              exportState.exportTypeInProgress === 'test-logs' ? ('ui-text.test-center-options-step.logs' | translate) : ('ui-text.apply-coding-results-dialog.results' | translate)
              }}:
              {{ (exportState.exportJobStatus === 'active' ? 'process-overview.status.active' : 'process-overview.status.waiting') | translate }}
            </span>
            <span class="export-percentage">{{ exportState.exportJobProgress }}%</span>
          </div>
          <coding-box-progress
            [label]="'ui-text.test-results-export-dialog.title' | translate"
            [percent]="exportState.exportJobStatus === 'active' ? exportState.exportJobProgress : null" />
        </div>
      }

      @for (job of exportState.completedJobs ?? []; track job.jobId) {
        <button mat-button type="button" (click)="downloadExport(job.jobId)">
          <mat-icon>file_download</mat-icon>
          {{ (job.exportType === 'test-logs' ? 'ui-text.test-center-options-step.logs' : 'ui-text.apply-coding-results-dialog.results') | translate }}
          {{ job.createdAt | date:'short' }}
        </button>
      }
      @if (
        exportState.completedJobs === undefined &&
        exportState.exportJobStatus === 'completed' &&
        !exportState.isExporting &&
        exportState.exportJobId
        ) {
        <div
          class="download-ready-section"
          >
          <mat-divider></mat-divider>
          <button type="button" mat-list-item (click)="downloadExport()">
            <mat-icon matListItemIcon>file_download</mat-icon>
            <span matListItemTitle>{{ 'ui-text.test-results-export-dialog.download-ready' | translate }}</span>
            <span matListItemLine>{{ 'ui-text.test-results-export-dialog.download-file' | translate }}</span>
          </button>
        </div>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="cancel()">
        {{
        exportState.isExporting && exportState.exportJobId ?
        'Export abbrechen' :
        ('cancel' | translate)
        }}
      </button>
    </mat-dialog-actions>
    `,
  styleUrls: ['./test-results-transfer-options.scss', './test-results-export-dialog.component.scss']
})
export class TestResultsExportDialogComponent {
  private dialogRef = inject<MatDialogRef<TestResultsExportDialogComponent>>(MatDialogRef);
  private readonly data = inject<TestResultsExportDialogData>(MAT_DIALOG_DATA);
  protected readonly state = computed(() => this.data.state?.() ?? this.data);

  protected selectExportType(type: 'results' | 'logs'): void {
    this.dialogRef.close({ type });
  }

  protected downloadExport(jobId = this.state().exportJobId): void {
    this.dialogRef.close({ type: 'download', jobId });
  }

  protected cancel(): void {
    const { isExporting, exportJobId } = this.state();
    if (isExporting && exportJobId) {
      this.dialogRef.close({ type: 'cancel', jobId: exportJobId });
      return;
    }

    this.dialogRef.close(undefined);
  }
}
