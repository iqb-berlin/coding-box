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
import { hasCompleteUnitProgress } from '../test-results/booklet-result-status';
import { filterAndSortLogs, formatDuration, formatLogTimestamp } from '../../utils/log-display';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-log-dialog',
  template: `
    <div class="dialog-header">
      <h1 mat-dialog-title>{{ 'ui-text.log-dialog.title' | translate }}</h1>
      <div class="header-info">
        <span class="log-count">{{ 'ui-text.log-dialog.entry-count' | translate: { length: (data.logs.length) } }}</span>
        @if (processingDuration) {
        <span class="processing-duration">
          <span class="duration-label">{{ 'ui-text.log-dialog.processing-duration' | translate }}</span>
          <span class="duration-value">{{ processingDuration }}</span>
        </span>
        } @if (data.units && data.units.length > 0) {
        <span class="unit-progress">
          <span class="progress-label">{{ 'ui-text.log-dialog.unit-progress' | translate }}</span>
          <span
            class="progress-value"
            [class]="{
              complete: unitProgressComplete,
              incomplete: !unitProgressComplete
            }"
          >
            {{ unitProgressComplete ? ('ui-text.files-validation.complete' | translate) : ('double-coded-review.decision.status-incomplete' | translate) }}
          </span>
        </span>
        }
      </div>
    </div>

    <div mat-dialog-content>
      <!-- Session Information Section -->
      @if (data.sessions && data.sessions.length > 0) {
      <div class="session-section">
        <div class="section-header">
          <h2>{{ 'ui-text.log-dialog.session-info' | translate }}</h2>
          <span class="session-count">{{ 'ui-text.log-dialog.sessions' | translate: { length: (data.sessions.length) } }}</span>
        </div>
        <div class="session-list">
          @for (session of data.sessions; track session) {
          <div class="session-item">
            <div class="session-header">
              <span class="session-timestamp">
                {{ formatTimestamp(session.ts) }}
              </span>
            </div>
            <div class="session-details">
              <div class="detail-item">
                <span class="detail-label">{{ 'ui-text.log-dialog.browser' | translate }}</span>
                <span class="detail-value">{{
                  session.browser || 'Unknown'
                }}</span>
              </div>
              <div class="detail-item">
                <span class="detail-label">{{ 'ui-text.log-dialog.operating-system' | translate }}</span>
                <span class="detail-value">{{ session.os || 'Unknown' }}</span>
              </div>
              <div class="detail-item">
                <span class="detail-label">{{ 'ui-text.log-dialog.screen' | translate }}</span>
                <span class="detail-value">{{
                  session.screen || 'Unknown'
                }}</span>
              </div>
            </div>
          </div>
          }
        </div>
      </div>
      }

      <!-- Logs Section -->
      <div class="logs-section">
        <div class="section-header">
          <h2>{{ 'ui-text.log-dialog.title' | translate }}</h2>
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

      .unit-progress {
        background-color: var(--ui-canvas);
        color: var(--ui-ink);
        padding: var(--space-xs) var(--space-sm);
        border-radius: var(--radius-xl);
        font-size: var(--type-label);
        display: flex;
        align-items: center;
        gap: var(--space-xs-plus);
      }

      .progress-label {
        font-weight: 500;
      }

      .progress-value {
        font-weight: 600;
      }

      .progress-value.complete {
        color: var(--ui-success); /* Green color for complete */
      }

      .progress-value.incomplete {
        color: var(--ui-error); /* Red color for incomplete */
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

      .session-count {
        background-color: var(--ui-success-bg);
        color: var(--ui-success);
        padding: var(--space-xs) var(--space-sm);
        border-radius: var(--radius-xl);
        font-size: var(--type-caption);
        font-weight: 500;
      }

      /* Session Section */
      .session-section {
        margin-bottom: var(--space-lg);
        background-color: var(--ui-canvas);
        border-radius: var(--radius-md);
        padding: var(--space-md);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--ui-shadow) 8%, transparent);
      }

      .session-list {
        display: flex;
        flex-direction: column;
        gap: var(--space-compact);
      }

      .session-item {
        background-color: var(--ui-surface);
        border-radius: var(--radius-md);
        padding: var(--space-compact);
        box-shadow: 0 1px 2px color-mix(in srgb, var(--ui-shadow) 10%, transparent);
        transition: box-shadow 0.2s ease;
      }

      .session-item:hover {
        box-shadow: 0 2px 5px color-mix(in srgb, var(--ui-shadow) 15%, transparent);
      }

      .session-header {
        margin-bottom: var(--space-sm);
        padding-bottom: var(--space-sm);
        border-bottom: 1px dashed var(--ui-line);
      }

      .session-timestamp {
        font-size: var(--type-caption);
        color: var(--ui-subtle);
        font-style: italic;
      }

      .session-details {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
      }

      .detail-item {
        display: flex;
        align-items: center;
      }

      .detail-label {
        font-weight: 500;
        color: var(--ui-muted);
        width: 80px;
        flex-shrink: 0;
      }

      .detail-value {
        color: var(--ui-ink);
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
export class LogDialogComponent implements OnInit {
  dialogRef = inject<MatDialogRef<LogDialogComponent>>(MatDialogRef);
  protected data = inject<{
    logs: {
      id: number;
      bookletid: number;
      ts: string;
      key: string;
      parameter: string;
    }[];
    sessions?: {
      id: number;
      browser: string;
      os: string;
      screen: string;
      ts: string;
    }[];
    units?: {
      id: number;
      bookletid: number;
      name: string;
      alias: string | null;
      results: {
        id: number;
        unitid: number;
      }[];
      logs: {
        id: number;
        unitid: number;
        ts: string;
        key: string;
        parameter: string;
      }[];
    }[];
  }>(MAT_DIALOG_DATA);

  protected filteredLogs: {
    id: number;
    bookletid: number;
    ts: string;
    key: string;
    parameter: string;
  }[] = [];

  protected processingDuration: string | null = null;

  protected unitProgressComplete: boolean = false;

  ngOnInit(): void {
    this.filteredLogs = filterAndSortLogs(this.data.logs);
    this.calculateProcessingDuration();
    this.unitProgressComplete = hasCompleteUnitProgress(this.data.units, this.data.logs);
  }

  /**
   * Calculates the time difference between CONTROLLER/POLLING and CONTROLLER/TERMINATED events
   */
  private calculateProcessingDuration(): void {
    const pollingLog = this.data.logs.find(
      log => log.key === 'CONTROLLER' && log.parameter === 'RUNNING'
    );
    const terminatedLog = this.data.logs.find(
      log => log.key === 'CONTROLLER' && log.parameter === 'TERMINATED'
    );
    if (pollingLog && terminatedLog) {
      const pollingTime = Number(pollingLog.ts);
      const terminatedTime = Number(terminatedLog.ts);

      if (!Number.isNaN(pollingTime) && !Number.isNaN(terminatedTime)) {
        // Calculate the difference in milliseconds
        const durationMs = terminatedTime - pollingTime;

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
