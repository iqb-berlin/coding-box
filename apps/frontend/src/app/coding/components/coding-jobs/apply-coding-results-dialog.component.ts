import { TranslateModule } from '@ngx-translate/core';
import { Component, ChangeDetectionStrategy, inject } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatIconModule } from '@angular/material/icon';

export interface ApplyCodingResultsDialogData {
  jobName: string;
  totalResults?: number;
  codedResults?: number;
  reviewIssues?: number;
  hasReviewIssues?: boolean;
}

export interface ApplyCodingResultsDialogResult {
  overwriteExisting: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-apply-coding-results-dialog',
  standalone: true,
  imports: [TranslateModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatCheckboxModule,
    MatIconModule
  ],
  template: `
    <h2 mat-dialog-title>
      <mat-icon>fact_check</mat-icon>
      {{ 'ui-text.apply-coding-results-dialog.title' | translate }}
    </h2>

    <mat-dialog-content>
      <p>
        {{ 'ui-text.apply-coding-results-dialog.description' | translate: { jobName: (data.jobName) } }}
      </p>

      <div class="info-box">
        <mat-icon>info</mat-icon>
        <span>
          {{ 'ui-text.apply-coding-results-dialog.preserve-existing-hint' | translate }}
        </span>
      </div>

      @if (hasSummary()) {
        <div class="summary-grid">
          <div>
            <strong>{{ data.totalResults ?? '-' }}</strong>
            <span>{{ 'ui-text.apply-coding-results-dialog.results' | translate }}</span>
          </div>
          <div>
            <strong>{{ data.codedResults ?? '-' }}</strong>
            <span>{{ 'ui-text.apply-coding-results-dialog.coded' | translate }}</span>
          </div>
          <div>
            <strong>{{ data.reviewIssues ?? (data.hasReviewIssues ? 'vorhanden' : 0) }}</strong>
            <span>{{ 'ui-text.apply-coding-results-dialog.with-review' | translate }}</span>
          </div>
        </div>
      }

      @if (hasReviewIssues()) {
        <div class="warning-box">
          <mat-icon>rule</mat-icon>
          <span>
            {{ 'ui-text.apply-coding-results-dialog.review-skipped-hint' | translate }}
          </span>
        </div>
      }

      <mat-checkbox [(ngModel)]="overwriteExisting" color="warn">
        {{ 'ui-text.apply-coding-results-dialog.overwrite-existing' | translate }}
      </mat-checkbox>

      @if (overwriteExisting) {
        <div class="warning-box">
          <mat-icon>warning</mat-icon>
          <span>
            {{ 'ui-text.apply-coding-results-dialog.overwrite-warning' | translate }}
          </span>
        </div>
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button mat-button (click)="onCancel()">{{ 'cancel' | translate }}</button>
      <button mat-raised-button color="primary" (click)="onConfirm()">
        {{ 'coding.trainings.compare.apply-dialog.apply' | translate }}
      </button>
    </mat-dialog-actions>
    `,
  styles: [`
    h2 {
      display: flex;
      align-items: center;
      gap: var(--space-sm);
    }

    mat-dialog-content {
      max-width: 560px;
    }

    .info-box,
    .warning-box {
      display: flex;
      gap: var(--space-compact);
      padding: var(--space-compact);
      margin: var(--space-md) 0;
      border-radius: var(--radius-sm);
      line-height: 1.4;
    }

    .info-box {
      background: var(--ui-info-tint);
      color: var(--ui-info-strong);
    }

    .warning-box {
      background: var(--ui-warning-tint);
      color: var(--ui-warning);
    }

    .info-box mat-icon,
    .warning-box mat-icon {
      flex-shrink: 0;
    }

    .summary-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: var(--space-sm);
      margin: var(--space-md) 0;
    }

    .summary-grid div {
      display: flex;
      flex-direction: column;
      gap: var(--space-2xs);
      padding: var(--space-sm-plus);
      border: 1px solid var(--ui-line);
      border-radius: var(--radius-sm);
      background: var(--ui-surface-raised);
    }

    .summary-grid strong {
      font-size: var(--type-title);
      font-weight: 600;
    }

    .summary-grid span {
      color: var(--ui-muted);
      font-size: var(--type-caption);
    }
  `]
})
export class ApplyCodingResultsDialogComponent {
  dialogRef = inject<MatDialogRef<ApplyCodingResultsDialogComponent>>(MatDialogRef);
  protected data = inject<ApplyCodingResultsDialogData>(MAT_DIALOG_DATA);

  protected overwriteExisting = false;

  protected onCancel(): void {
    this.dialogRef.close(false);
  }

  protected onConfirm(): void {
    this.dialogRef.close({ overwriteExisting: this.overwriteExisting });
  }

  protected hasSummary(): boolean {
    return this.data.totalResults !== undefined ||
      this.data.codedResults !== undefined ||
      this.data.reviewIssues !== undefined ||
      this.data.hasReviewIssues !== undefined;
  }

  protected hasReviewIssues(): boolean {
    if (this.data.reviewIssues !== undefined) {
      return this.data.reviewIssues > 0;
    }
    return !!this.data.hasReviewIssues;
  }
}
