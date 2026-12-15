import { Component, ChangeDetectionStrategy, inject } from '@angular/core';

import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { FormsModule } from '@angular/forms';
import { TranslateModule } from '@ngx-translate/core';

export interface ApplyDuplicateAggregationDialogData {
  duplicateGroups: number;
  totalResponses: number;
  threshold: number;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-apply-duplicate-aggregation-dialog',
  standalone: true,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    FormsModule,
    TranslateModule
  ],
  template: `
    <h2 mat-dialog-title>
      <mat-icon>content_copy</mat-icon>
      {{ 'coding-management-manual.duplicate-aggregation.dialog.title' | translate }}
    </h2>
    <mat-dialog-content>
      <div class="dialog-content">
        <p class="info-text">
          {{ 'coding-management-manual.duplicate-aggregation.dialog.info' | translate }}
        </p>

        <div class="stats-container">
          <div class="stat-item">
            <span class="stat-label">{{ 'coding-management-manual.duplicate-aggregation.dialog.groups' | translate }}:</span>
            <span class="stat-value">{{ data.duplicateGroups }}</span>
          </div>
          <div class="stat-item">
            <span class="stat-label">{{ 'coding-management-manual.duplicate-aggregation.dialog.total-responses' | translate }}:</span>
            <span class="stat-value">{{ data.totalResponses }}</span>
          </div>
          <div class="stat-item">
            <span class="stat-label">{{ 'coding-management-manual.duplicate-aggregation.dialog.threshold' | translate }}:</span>
            <span class="stat-value">{{ data.threshold }}</span>
          </div>
        </div>

        <div class="warning-box">
          <mat-icon>warning</mat-icon>
          <div>
            <p class="warning-title">{{ 'coding-management-manual.duplicate-aggregation.dialog.warning-title' | translate }}</p>
            <p class="warning-text">{{ 'coding-management-manual.duplicate-aggregation.dialog.warning-text' | translate }}</p>
          </div>
        </div>

        <p class="explanation-text">
          {{ 'coding-management-manual.duplicate-aggregation.dialog.explanation' | translate }}
        </p>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button (click)="onCancel()">
        {{ 'coding-management-manual.duplicate-aggregation.dialog.cancel' | translate }}
      </button>
      <button mat-raised-button color="primary" (click)="onConfirm()">
        <mat-icon>check</mat-icon>
        {{ 'coding-management-manual.duplicate-aggregation.dialog.confirm' | translate }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    .dialog-content {
      min-width: 400px;
      padding: var(--space-md) 0;
    }

    .info-text {
      margin-bottom: var(--space-roomy);
      color: var(--ui-muted);
      line-height: 1.5;
    }

    .stats-container {
      background: var(--ui-canvas);
      border-radius: var(--radius-md);
      padding: var(--space-md);
      margin-bottom: var(--space-roomy);
    }

    .stat-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: var(--space-sm) 0;
      border-bottom: 1px solid var(--ui-line);
    }

    .stat-item:last-child {
      border-bottom: none;
    }

    .stat-label {
      font-weight: 500;
      color: var(--ui-muted);
    }

    .stat-value {
      font-weight: 600;
      color: var(--ui-info);
      font-size: var(--type-title);
    }

    .warning-box {
      display: flex;
      gap: var(--space-compact);
      background: var(--ui-warning-tint);
      border-left: 4px solid var(--ui-warning-accent);
      padding: var(--space-md);
      margin-bottom: var(--space-roomy);
      border-radius: var(--radius-sm);
    }

    .warning-box mat-icon {
      color: var(--ui-warning);
      flex-shrink: 0;
    }

    .warning-title {
      font-weight: 600;
      margin: 0 0 var(--space-sm) 0;
      color: var(--ui-muted);
    }

    .warning-text {
      margin: 0;
      color: var(--ui-muted);
      font-size: var(--type-label);
      line-height: 1.4;
    }

    .explanation-text {
      color: var(--ui-muted);
      font-size: var(--type-label);
      line-height: 1.5;
      margin: 0;
    }

    h2 {
      display: flex;
      align-items: center;
      gap: var(--space-sm);
    }

    mat-dialog-actions button {
      margin-left: var(--space-sm);
    }
  `]
})
export class ApplyDuplicateAggregationDialogComponent {
  dialogRef = inject<MatDialogRef<ApplyDuplicateAggregationDialogComponent>>(MatDialogRef);
  protected data = inject<ApplyDuplicateAggregationDialogData>(MAT_DIALOG_DATA);

  protected onCancel(): void {
    this.dialogRef.close(false);
  }

  protected onConfirm(): void {
    this.dialogRef.close(true);
  }
}
