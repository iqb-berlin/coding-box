import { TranslateModule } from '@ngx-translate/core';
import {
  Component, OnInit, inject, ChangeDetectionStrategy
} from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle
} from '@angular/material/dialog';
import { MatList, MatListItem } from '@angular/material/list';
import { MatButton } from '@angular/material/button';
import { filterAndSortLogs, formatDuration, formatLogTimestamp } from '../../utils/log-display';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-unit-logs-dialog',
  template: `
    <div class="dialog-header">
      <h1 mat-dialog-title>{{ 'ui-text.unit-logs-dialog.title' | translate }}</h1>
      <div class="header-info">
        <span class="log-count">{{ 'ui-text.log-dialog.entry-count' | translate: { length: (data.logs.length) } }}</span>
        @if (processingDuration) {
        <span class="processing-duration">
          <span class="duration-label">{{ 'ui-text.log-dialog.processing-duration' | translate }}</span>
          <span class="duration-value">{{ processingDuration }}</span>
        </span>
        }
      </div>
    </div>

    <div mat-dialog-content>
      <!-- Logs Section -->
      <div class="logs-section">
        <div class="section-header">
          <h2>{{ data.title || 'Unit Logs' }}</h2>
          <div class="search-box">
            <input
              type="text"
              [placeholder]="'ui-text.training-sample-editor.search' | translate"
              (input)="filterLogs($event)"
            />
          </div>
        </div>

        <mat-list class="logs-list">
          @for (log of filteredLogs; track log) {
          <mat-list-item class="log-item">
            <div class="log-content">
              <div class="log-header">
                <span class="log-key">{{ log.key }}</span>
                <span class="log-timestamp">{{ formatTimestamp(log.ts) }}</span>
              </div>
              <div class="log-parameter">{{ log.parameter }}</div>
            </div>
          </mat-list-item>
          }
        </mat-list>
      </div>
    </div>

    <div mat-dialog-actions align="end">
      <button mat-stroked-button (click)="closeDialog()">{{ 'deferred-view.close' | translate }}</button>
    </div>
  `,
  styles: [
    `
      /* Dialog Header */
      .dialog-header {
        flex-wrap: wrap;
        gap: var(--space-sm);
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 0 var(--space-md);
        margin-bottom: var(--space-sm);
      }

      h1 {
        margin: 0;
        font-size: var(--type-display);
        color: var(--primary);
      }

      .header-info {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: var(--space-sm);
      }

      .log-count {
        background-color: var(--ws-canvas);
        color: var(--primary);
        padding: var(--space-xs) var(--space-sm);
        border-radius: var(--radius-xl);
        font-size: var(--type-label);
        font-weight: 500;
      }

      .processing-duration {
        background-color: var(--ui-success-bg);
        color: var(--ui-success);
        padding: var(--space-xs) var(--space-sm);
        border-radius: var(--radius-xl);
        font-size: var(--type-label);
        display: flex;
        align-items: center;
        gap: var(--space-xs-plus);
      }

      .duration-label {
        font-weight: 500;
      }

      .duration-value {
        font-weight: 600;
      }

      /* Section Headers */
      .section-header {
        flex-wrap: wrap;
        gap: var(--space-sm);
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: var(--space-md);
        border-bottom: 1px solid var(--ui-line);
        padding-bottom: var(--space-sm);
      }

      h2 {
        margin: 0;
        font-size: var(--type-title);
        color: var(--ui-ink);
        font-weight: 500;
      }

      /* Logs Section */
      .logs-section {
        background-color: var(--ui-canvas);
        border-radius: var(--radius-md);
        padding: var(--space-md);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--ui-shadow) 8%, transparent);
      }

      .search-box {
        max-width: 100%;
        position: relative;
        width: 200px;
      }

      .search-box input {
        box-sizing: border-box;
        width: 100%;
        padding: var(--space-sm) var(--space-compact);
        border: 1px solid var(--ui-line);
        border-radius: var(--radius-2xl);
        font-size: var(--type-label);
        outline: none;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
      }

      .search-box input:focus {
        border-color: var(--ui-info-accent);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--ui-info-accent) 20%, transparent);
      }

      .logs-list {
        max-height: 300px;
        overflow-y: auto;
        padding: 0;
      }

      .logs-list > mat-list-item.log-item {
        height: auto;
        white-space: normal;
        border-bottom: 1px solid var(--ui-surface-muted);
        transition: background-color 0.2s ease;
      }

      .log-item:hover {
        background-color: var(--ui-canvas);
      }

      .log-content {
        white-space: normal;
        overflow-wrap: anywhere;
        padding: var(--space-sm) 0;
        width: 100%;
      }

      .log-header {
        flex-wrap: wrap;
        gap: var(--space-xs);
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: var(--space-xs);
      }

      .log-key {
        font-weight: 600;
        color: var(--primary);
        font-size: var(--type-label);
      }

      .log-timestamp {
        font-size: var(--type-caption);
        color: var(--ui-subtle);
      }

      .log-parameter {
        font-size: var(--type-label);
        color: var(--ui-muted);
        word-break: break-word;
      }

      /* Dialog Content and Actions */
      mat-dialog-content {
        max-height: 600px;
        overflow-y: auto;
        padding: 0 var(--space-md);
      }

      mat-dialog-actions {
        margin-top: var(--space-md);
        padding: var(--space-sm) var(--space-md);
        border-top: 1px solid var(--ui-surface-muted);
      }

      button[mat-stroked-button] {
        min-width: 100px;
      }
    `
  ],

  imports: [TranslateModule,
    MatListItem,
    MatList,
    MatDialogContent,
    MatDialogTitle,
    MatDialogActions,
    MatButton
  ],
  standalone: true
})
export class UnitLogsDialogComponent implements OnInit {
  dialogRef = inject<MatDialogRef<UnitLogsDialogComponent>>(MatDialogRef);
  protected data = inject<{
    logs: {
      id: number;
      unitid: number;
      ts: string;
      key: string;
      parameter: string;
    }[];
    title?: string;
  }>(MAT_DIALOG_DATA);

  protected filteredLogs: {
    id: number;
    unitid: number;
    ts: string;
    key: string;
    parameter: string;
  }[] = [];

  protected processingDuration: string | null = null;

  ngOnInit(): void {
    this.filteredLogs = filterAndSortLogs(this.data.logs);
    this.calculateProcessingDuration();
  }

  /**
   * Calculates the time difference between CONTROLLER/POLLING and CONTROLLER/TERMINATED events
   */
  private calculateProcessingDuration(): void {
    const startLog = this.data.logs.find(log => log.key === 'STARTED');
    const endLog = this.data.logs.find(log => log.key === 'ENDED');
    if (startLog && endLog) {
      const startTime = Number(startLog.ts);
      const endTime = Number(endLog.ts);

      if (!Number.isNaN(startTime) && !Number.isNaN(endTime)) {
        // Calculate the difference in milliseconds
        const durationMs = endTime - startTime;

        // Store the duration for display
        this.processingDuration = formatDuration(durationMs);
      }
    }
  }

  protected readonly formatTimestamp = formatLogTimestamp;

  protected filterLogs(event: Event): void {
    this.filteredLogs = filterAndSortLogs(this.data.logs, (event.target as HTMLInputElement).value);
  }

  /**
   * Closes the dialog
   */
  protected closeDialog(): void {
    this.dialogRef.close();
  }
}
