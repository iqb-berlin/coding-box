import { Observable, finalize, takeUntil } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslateModule } from '@ngx-translate/core';
import { MatPaginator, MatPaginatorIntl, MatPaginatorModule } from '@angular/material/paginator';
import {
  Component, ChangeDetectionStrategy, DestroyRef, ElementRef, inject, signal, viewChild
} from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { AppService } from '../../../core/services/app.service';
import { takeUntilWorkspaceChanged } from '../../../shared/utils/workspace-request.operator';
import { LogDialogComponent } from '../booklet-log-dialog/log-dialog.component';
import { UnitLogsDialogComponent } from '../unit-logs-dialog/unit-logs-dialog.component';
import { GermanPaginatorIntl } from '../../../shared/services/german-paginator-intl.service';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import {
  LogAnomalyDetailsResponse,
  LogAnomalySummary,
  TestResultService
} from '../../../shared/services/test-result/test-result.service';

export const LOG_DETAILS_PAGE_SIZE = 50;

export interface TestResultsLogAnomalyDetailsDialogData {
  workspaceId: number;
  initialPage: LogAnomalyDetailsResponse;
  label: string;
  loadPage: (offset: number) => Observable<LogAnomalyDetailsResponse>;
}

export interface TestResultsLogAnomalyDetailsDialogResult {
  showTable?: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-test-results-log-anomaly-details-dialog',
  standalone: true,
  providers: [{ provide: MatPaginatorIntl, useClass: GermanPaginatorIntl }],
  imports: [TranslateModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatPaginatorModule
  ],
  template: `
    <h2 mat-dialog-title>
      <mat-icon>troubleshoot</mat-icon>
      {{ 'ui-text.test-results-log-anomaly-details-dialog.title' | translate }}
    </h2>

    @if (page().total > pageSize) {
      <mat-paginator [length]="page().total" [pageSize]="pageSize" [pageIndex]="pageIndex()"
        [disabled]="loading()" [hidePageSize]="true" [showFirstLastButtons]="true"
        (page)="changePage($event.pageIndex)"
        [attr.aria-label]="'ui-text.test-results-log-anomaly-details-dialog.title' | translate">
      </mat-paginator>
    }
    @if (loading()) {
      <div role="status">{{ 'ui-text.test-results-log-anomaly-details-dialog.loading' | translate }}</div>
    }
    @if (failedPage() !== null) {
      <div role="alert">
        {{ 'ui-text.test-results-log-anomaly-details-dialog.load-failed' | translate }}
        <button mat-button type="button" (click)="changePage(failedPage()!)">{{ 'home.retry-auth-data' | translate }}</button>
      </div>
    }
    <div mat-dialog-content #content class="anomaly-dialog-content" [attr.aria-busy]="loading()">
      <p class="summary" aria-live="polite">
        <strong>{{ data.label }}</strong> ·
        {{ 'ui-text.test-results-log-anomaly-details-dialog.affected-booklets' | translate: { affectedBooklets: page().total } }}
        <br>
        {{ 'ui-text.test-results.visible-booklets' | translate: { visible: page().withResponses, missing: page().total - page().withResponses } }}
      </p>
      @if (!page().data.length) {
        <div class="empty-state">{{ 'ui-text.test-results-log-anomaly-details-dialog.empty' | translate }}</div>
      }
      <div class="anomaly-list">
        @for (row of page().data; track row.bookletId) {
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

            <div class="log-links">
              <button mat-button type="button" (click)="openBooklet(row.bookletId)">
                {{ 'ui-text.test-results-log-anomaly-details-dialog.booklet-log' | translate }}
              </button>
              @if (!row.hasResponses) {
                <span>{{ 'ui-text.test-results-log-anomaly-details-dialog.no-answers' | translate }}</span>
              }
            </div>
            @if (notice()?.bookletId === row.bookletId) {
              <p class="log-notice" role="status">{{ notice()?.text }}</p>
            }
            <div class="anomaly-chips">
              @for (anomaly of row.anomalies; track anomaly.code) {
                <details>
                  <summary class="anomaly-chip"
                    [class.critical]="anomaly.severity === 'critical'"
                    [class.warning]="anomaly.severity === 'warning'"
                    [class.info]="anomaly.severity === 'info'">
                    {{ anomaly.label }}
                    @if (anomaly.count > 1) { ({{ anomaly.count }}×) }
                  </summary>
                  <p>{{ anomaly.evidence }}</p>
                  @for (unit of anomaly.units; track unit.id) {
                    @if (unit.reason) { <p>{{ unit.reason }}</p> }
                    <button mat-stroked-button type="button" (click)="openUnit(row.bookletId, unit.id, unit.name)">
                      {{ 'ui-text.test-results-log-anomaly-details-dialog.unit-log' | translate: { name: unit.name } }}
                    </button>
                  }
                </details>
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
        [disabled]="loading() || !page().withResponses"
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

    .log-links {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: var(--space-xs-plus);
      font-size: var(--type-small);
      margin-bottom: var(--space-xs-plus);
    }

    [role="alert"], [role="status"] {
      padding: var(--space-xs) var(--space-md);
    }

    .anomaly-row, .anomaly-chips details {
      min-width: 0;
      overflow-wrap: anywhere;
      max-width: 100%;
    }

    .anomaly-chips details[open] {
      flex-basis: 100%;
    }

    .anomaly-chips summary {
      display: list-item;
      list-style-position: inside;
      cursor: pointer;
      padding: var(--space-xs-plus) var(--space-sm);
    }

    .anomaly-chips button {
      max-width: 100%;
      height: auto;
      min-height: 36px;
      white-space: normal;
    }

    @media (max-width: 480px) {
      .row-header {
        flex-wrap: wrap;
      }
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
      white-space: normal;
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

  private readonly paginator = viewChild(MatPaginator);
  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialog = inject(MatDialog);
  private readonly appService = inject(AppService);
  private readonly service = inject(TestResultService);
  protected readonly notice = signal<{ bookletId: number; text: string } | null>(null);
  protected readonly pageSize = LOG_DETAILS_PAGE_SIZE;
  protected readonly pageIndex = signal(0);
  protected readonly page = signal(this.data.initialPage);
  protected readonly failedPage = signal<number | null>(null);
  protected readonly loading = signal(false);

  constructor() {
    this.appService.selectedWorkspaceId$.pipe(takeUntilDestroyed()).subscribe(id => {
      if (id !== this.data.workspaceId) this.close();
    });
  }

  protected changePage(index: number): void {
    if (this.loading()) return;
    this.notice.set(null);
    this.loading.set(true);
    this.failedPage.set(null);
    this.data.loadPage(index * this.pageSize).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.loading.set(false))
    ).subscribe({
      next: result => {
        this.pageIndex.set(index);
        this.page.set(result);
        this.content().nativeElement.scrollTop = 0;
      },
      error: () => {
        const paginator = this.paginator();
        if (paginator) paginator.pageIndex = this.pageIndex();
        this.failedPage.set(index);
      }
    });
  }

  protected openBooklet(id: number): void {
    this.notice.set(null);
    this.service.getBookletLogs(this.data.workspaceId, id).pipe(
      takeUntil(this.dialogRef.beforeClosed()),
      takeUntilWorkspaceChanged(this.appService, this.data.workspaceId),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: result => {
        if (!result.logs.length && !result.sessions.length) {
          this.notify(id, 'test-results-table.no-booklet-logs');
          return;
        }
        const ref = this.dialog.open(LogDialogComponent, { width: '700px', data: result });
        this.dialogRef.beforeClosed().pipe(takeUntil(ref.afterClosed()), takeUntilDestroyed(this.destroyRef)).subscribe(() => ref.close());
      },
      error: () => this.notify(id, 'ui-text.test-results.log-anomalies-load-failed')
    });
  }

  protected openUnit(bookletId: number, id: number, name: string): void {
    this.notice.set(null);
    this.service.requestUnitLogs(this.data.workspaceId, id).pipe(
      takeUntil(this.dialogRef.beforeClosed()),
      takeUntilWorkspaceChanged(this.appService, this.data.workspaceId),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: logs => {
        if (!logs.length) {
          this.notify(bookletId, 'test-results-table.no-unit-logs');
          return;
        }
        const ref = this.dialog.open(UnitLogsDialogComponent, {
          width: '700px',
          data: { logs, title: this.uiTranslate('test-results-table.logs-title', { unit: name }) }
        });
        this.dialogRef.beforeClosed().pipe(takeUntil(ref.afterClosed()), takeUntilDestroyed(this.destroyRef)).subscribe(() => ref.close());
      },
      error: () => this.notify(bookletId, 'ui-text.test-results.log-anomalies-load-failed')
    });
  }

  private notify(bookletId: number, key: string) {
    this.notice.set({ bookletId, text: this.uiTranslate(key) });
  }

  protected close(): void {
    this.dialogRef.close(undefined);
  }

  protected getSeverityLabel(severity: LogAnomalySummary['severity']): string {
    switch (severity) {
      case 'critical':
        return this.uiTranslate('test-results-table.severity-critical');
      case 'warning':
        return this.uiTranslate('test-results-table.severity-warning');
      case 'info':
        return 'Info';
      default:
        return severity;
    }
  }
}
