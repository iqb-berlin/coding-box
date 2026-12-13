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
import type { Booklet } from '../test-results/test-results.models';
import {
  filterAndSortLogs, formatLogSpan, formatLogTimestamp, logTime
} from '../../utils/log-display';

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
          <span class="duration-label">{{ 'ui-text.log-dialog.booklet-span' | translate }}</span>
          <span class="duration-value">{{ processingDuration }}</span>
        </span>
        }
      </div>
    </div>

    <div mat-dialog-content>
      <p class="unit-progress">
        @switch (data.navigationStatus) {
          @case ('complete') { {{ 'test-results-table.completed' | translate }} }
          @case ('incomplete') { {{ 'ui-text.test-results-summary.missing-units' | translate }} }
          @case ('no_logs') { {{ 'test-results-table.no-logs' | translate }} }
          @default { {{ 'ui-text.log-dialog.navigation-unknown' | translate }} }
        }
      </p>
      @if (processingDuration) {
        <p>{{ 'ui-text.log-dialog.booklet-span-hint' | translate }}</p>
      }
      @if (startAfterEnd) {
        <p>{{ 'ui-text.log-dialog.earlier-end' | translate }}</p>
      }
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
                {{ formatTimestamp(session.ts) ?? ('ui-text.log-dialog.unknown-time' | translate) }}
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
                <span class="log-timestamp">{{ formatTimestamp(log.ts) ?? ('ui-text.log-dialog.unknown-time' | translate) }}</span>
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
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 0 16px;
        margin-bottom: 8px;
      }

      h1 {
        margin: 0;
        font-size: 24px;
        color: #1976d2;
      }

      .header-info {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
      }

      .log-count {
        background-color: #e3f2fd;
        color: #1976d2;
        padding: 4px 8px;
        border-radius: 16px;
        font-size: 14px;
        font-weight: 500;
      }

      .processing-duration {
        background-color: #e8f5e9;
        color: #2e7d32;
        padding: 4px 8px;
        border-radius: 16px;
        font-size: 14px;
        display: flex;
        align-items: center;
        gap: 6px;
      }

      .duration-label {
        font-weight: 500;
      }

      .duration-value {
        font-weight: 600;
      }

      .unit-progress {
        font-weight: 500;
      }

      /* Section Headers */
      .section-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 16px;
        border-bottom: 1px solid #e0e0e0;
        padding-bottom: 8px;
      }

      h2 {
        margin: 0;
        font-size: 18px;
        color: #333;
        font-weight: 500;
      }

      .session-count {
        background-color: #e8f5e9;
        color: #2e7d32;
        padding: 4px 8px;
        border-radius: 16px;
        font-size: 12px;
        font-weight: 500;
      }

      /* Session Section */
      .session-section {
        margin-bottom: 24px;
        background-color: #f9f9f9;
        border-radius: 8px;
        padding: 16px;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      }

      .session-list {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .session-item {
        background-color: white;
        border-radius: 8px;
        padding: 12px;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
        transition: box-shadow 0.2s ease;
      }

      .session-item:hover {
        box-shadow: 0 2px 5px rgba(0, 0, 0, 0.15);
      }

      .session-header {
        margin-bottom: 8px;
        padding-bottom: 8px;
        border-bottom: 1px dashed #e0e0e0;
      }

      .session-timestamp {
        font-size: 12px;
        color: #757575;
        font-style: italic;
      }

      .session-details {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .detail-item {
        display: flex;
        align-items: center;
      }

      .detail-label {
        font-weight: 500;
        color: #555;
        width: 80px;
        flex-shrink: 0;
      }

      .detail-value {
        color: #333;
      }

      /* Logs Section */
      .logs-section {
        background-color: #f9f9f9;
        border-radius: 8px;
        padding: 16px;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      }

      .search-box {
        position: relative;
        width: 200px;
      }

      .search-box input {
        width: 100%;
        padding: 8px 12px;
        border: 1px solid #ddd;
        border-radius: 20px;
        font-size: 14px;
        outline: none;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
      }

      .search-box input:focus {
        border-color: #1976d2;
        box-shadow: 0 0 0 2px rgba(25, 118, 210, 0.2);
      }

      .logs-list {
        max-height: 300px;
        overflow-y: auto;
        padding: 0;
      }

      .log-item {
        border-bottom: 1px solid #eee;
        transition: background-color 0.2s ease;
      }

      .log-item:hover {
        background-color: #f5f5f5;
      }

      .log-content {
        padding: 12px 0;
        width: 100%;
      }

      .log-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 4px;
      }

      .log-key {
        font-weight: 600;
        color: #1976d2;
        font-size: 14px;
      }

      .log-timestamp {
        font-size: 12px;
        color: #757575;
      }

      .log-parameter {
        font-size: 14px;
        color: #555;
        word-break: break-word;
      }

      /* Dialog Content and Actions */
      mat-dialog-content {
        max-height: 600px;
        overflow-y: auto;
        padding: 0 16px;
      }

      mat-dialog-actions {
        margin-top: 16px;
        padding: 8px 16px;
        border-top: 1px solid #eee;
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
  protected readonly data = inject<Pick<Booklet, 'logs' | 'sessions' | 'navigationStatus'>>(MAT_DIALOG_DATA);

  protected filteredLogs: Booklet['logs'] = [];

  protected processingDuration: string | null = null;

  protected startAfterEnd = false;

  ngOnInit(): void {
    this.filteredLogs = filterAndSortLogs(this.data.logs);
    this.calculateProcessingDuration();
  }

  private calculateProcessingDuration(): void {
    let firstStart: number | null = null;
    let lastEnd: number | null = null;
    let lastStart = 0;
    let undatedEnd = false;
    for (const log of this.data.logs) {
      if (log.key !== 'CONTROLLER') continue;
      const time = logTime(log.ts);
      const isEnd = log.parameter === 'TERMINATED' || log.parameter === 'TERMINATED_PAUSED';
      if (time === null) {
        if (isEnd) undatedEnd = true;
        continue;
      }
      if (log.parameter === 'LOADING' || log.parameter === 'RUNNING') lastStart = Math.max(lastStart, time);
      if (log.parameter === 'RUNNING') {
        firstStart = Math.min(firstStart ?? time, time);
      } else if (isEnd) {
        lastEnd = Math.max(lastEnd ?? time, time);
      }
    }
    this.startAfterEnd = !undatedEnd && lastEnd !== null && lastStart > lastEnd;
    this.processingDuration = formatLogSpan(firstStart, lastEnd);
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
