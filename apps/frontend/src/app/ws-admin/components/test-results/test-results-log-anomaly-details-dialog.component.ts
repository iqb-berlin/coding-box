import { TranslateModule } from '@ngx-translate/core';
import { Component, ChangeDetectionStrategy, inject } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import {
  LogAnomalyDetailRow,
  LogAnomalySummary
} from '../../../shared/services/test-result/test-result.service';

export interface TestResultsLogAnomalyDetailsDialogData {
  affectedBooklets: number;
  rows: LogAnomalyDetailRow[];
  truncated: boolean;
}

export interface TestResultsLogAnomalyDetailsDialogResult {
  showTable?: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-results-log-anomaly-details-dialog',
  standalone: true,
  imports: [TranslateModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule
  ],
  template: `
    <h2 mat-dialog-title>
      <mat-icon>troubleshoot</mat-icon>
      {{ 'ui-text.test-results-log-anomaly-details-dialog.title' | translate }}
    </h2>

    <div mat-dialog-content class="anomaly-dialog-content">
      <p class="summary">
        {{ 'ui-text.test-results-log-anomaly-details-dialog.affected-booklets' | translate: { affectedBooklets: (data.affectedBooklets) } }}
        @if (data.truncated) {
          <span>{{ 'ui-text.test-results-log-anomaly-details-dialog.visible-limit' | translate: { length: (data.rows.length) } }}</span>
        }
      </p>

      @if (data.rows.length === 0) {
        <div class="empty-state">
          <mat-icon>check_circle</mat-icon>
          <span>{{ 'ui-text.test-results-log-anomaly-details-dialog.empty' | translate }}</span>
        </div>
      }

      <div class="anomaly-list">
        @for (row of data.rows; track row.bookletId) {
          <section class="anomaly-row">
            <div class="row-header">
              <div class="identity">
                <strong>{{ row.code || 'Ohne Code' }}</strong>
                <span>{{ row.login || 'Ohne Login' }}</span>
                <span>{{ row.group || 'Ohne Gruppe' }}</span>
              </div>
              <span
                class="severity"
                [class.critical]="row.maxSeverity === 'critical'"
                [class.warning]="row.maxSeverity === 'warning'"
                [class.info]="row.maxSeverity === 'info'"
              >
                {{ getSeverityLabel(row.maxSeverity) }}
              </span>
            </div>

            <div class="booklet">{{ row.booklet || ('ui-text.test-results-log-anomaly-details-dialog.unknown-booklet' | translate) }}</div>

            <div class="anomaly-chips">
              @for (anomaly of row.anomalies; track anomaly.code) {
                <span
                  class="anomaly-chip"
                  [class.critical]="anomaly.severity === 'critical'"
                  [class.warning]="anomaly.severity === 'warning'"
                  [class.info]="anomaly.severity === 'info'"
                  [matTooltip]="getAnomalyTooltip(anomaly)"
                >
                  {{ anomaly.label }}
                  @if (anomaly.count > 1) {
                    <span>({{ anomaly.count }}x)</span>
                  }
                </span>
              }
            </div>
          </section>
        }
      </div>
    </div>

    <div mat-dialog-actions align="end">
      <button mat-button type="button" (click)="close()">{{ 'deferred-view.close' | translate }}</button>
      <button
        mat-raised-button
        color="primary"
        type="button"
        [mat-dialog-close]="{ showTable: true }"
      >
        {{ 'ui-text.test-results.show-in-table' | translate }}
      </button>
    </div>
  `,
  styles: [`
    h2 {
      display: flex;
      align-items: center;
      gap: var(--space-sm);
    }

    .anomaly-dialog-content {
      max-height: min(70vh, 720px);
      overflow: auto;
    }

    .summary {
      margin: 0 0 var(--space-compact);
      color: var(--ui-muted);
    }

    .empty-state {
      display: flex;
      gap: var(--space-sm);
      align-items: center;
      padding: var(--space-md) 0;
      color: var(--ui-muted);
    }

    .anomaly-list {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm-plus);
    }

    .anomaly-row {
      padding: var(--space-sm-plus) var(--space-compact);
      border: 1px solid color-mix(in srgb, var(--ui-shadow) 12%, transparent);
      border-radius: var(--radius-md);
      background: var(--ui-surface);
    }

    .row-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-compact);
      margin-bottom: var(--space-xs);
    }

    .identity {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-sm);
      align-items: center;
      min-width: 0;
    }

    .identity span,
    .booklet {
      color: var(--ui-muted);
    }

    .booklet {
      margin-bottom: var(--space-sm);
      font-size: var(--type-small);
    }

    .severity,
    .anomaly-chip {
      display: inline-flex;
      align-items: center;
      min-height: 22px;
      padding: var(--space-2xs) var(--space-xs-plus);
      border-radius: var(--radius-compact);
      font-size: var(--type-caption);
      line-height: 16px;
      white-space: nowrap;
      border: 1px solid color-mix(in srgb, var(--ui-info-accent) 24%, transparent);
      background: color-mix(in srgb, var(--ui-info-accent) 8%, transparent);
    }

    .severity.critical,
    .anomaly-chip.critical {
      border-color: color-mix(in srgb, var(--ui-error-accent) 32%, transparent);
      background: color-mix(in srgb, var(--ui-error-accent) 10%, transparent);
      color: var(--ui-error-line);
    }

    .severity.warning,
    .anomaly-chip.warning {
      border-color: color-mix(in srgb, var(--ui-warning) 36%, transparent);
      background: color-mix(in srgb, var(--ui-warning) 10%, transparent);
      color: var(--ui-warning);
    }

    .severity.info,
    .anomaly-chip.info {
      border-color: color-mix(in srgb, var(--ui-info-accent) 30%, transparent);
      background: color-mix(in srgb, var(--ui-info-accent) 8%, transparent);
      color: var(--ui-info-strong);
    }

    .anomaly-chips {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-xs-plus);
    }
  `]
})
export class TestResultsLogAnomalyDetailsDialogComponent {
  private readonly uiTranslate = injectUiTranslator();

  private dialogRef = inject<MatDialogRef<TestResultsLogAnomalyDetailsDialogComponent, TestResultsLogAnomalyDetailsDialogResult | undefined>>(MatDialogRef);
  protected data = inject<TestResultsLogAnomalyDetailsDialogData>(MAT_DIALOG_DATA);

  protected close(): void {
    this.dialogRef.close(undefined);
  }

  protected getSeverityLabel(severity: LogAnomalySummary['severity']): string {
    switch (severity) {
      case 'critical':
        return 'kritisch';
      case 'warning':
        return this.uiTranslate('warning');
      case 'info':
        return 'Info';
      default:
        return severity;
    }
  }

  protected getAnomalyTooltip(anomaly: LogAnomalySummary): string {
    const count = anomaly.count > 1 ? ` (${anomaly.count}x)` : '';
    return `${anomaly.label}${count}: ${anomaly.evidence}`;
  }
}
