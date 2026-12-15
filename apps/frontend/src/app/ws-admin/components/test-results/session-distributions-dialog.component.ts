import { TranslateModule } from '@ngx-translate/core';
import { Component, ChangeDetectionStrategy, inject } from '@angular/core';

import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { MatTooltipModule } from '@angular/material/tooltip';

export type SessionDistributionsDialogData = {
  browserCounts: Record<string, number>;
  osCounts: Record<string, number>;
  screenCounts: Record<string, number>;
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-session-distributions-dialog',
  standalone: true,
  imports: [TranslateModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatDividerModule,
    MatTooltipModule
  ],
  template: `
    <h2 mat-dialog-title>{{ 'ui-text.session-distributions-dialog.title' | translate }}</h2>
    <mat-dialog-content>
      <div class="dist-grid">
        <div class="dist-card">
          <div class="dist-title">{{ 'ui-text.test-results-flat-table-settings-dialog.browser' | translate }}</div>
          @if (browserItems.length > 0) {
            @for (it of browserItems; track it) {
              <div
                class="dist-row"
                [matTooltip]="getTooltip(it.key, it.count, browserTotal)"
                >
                <div class="dist-label">{{ it.key }}</div>
                <div class="dist-bar">
                  <div
                    class="dist-bar-fill"
                    [style.width.%]="getPercent(it.count, browserTotal)"
                  ></div>
                </div>
                <div class="dist-value">
                  {{ it.count }}
                  <span class="dist-percent"
                    >({{ getPercent(it.count, browserTotal) }}%)</span
                    >
                  </div>
                </div>
              }
            } @else {
              <div class="dist-empty">{{ 'ui-text.session-distributions-dialog.no-data' | translate }}</div>
            }
          </div>

          <div class="dist-card">
            <div class="dist-title">{{ 'ui-text.test-results-flat-table-settings-dialog.operating-system' | translate }}</div>
            @if (osItems.length > 0) {
              @for (it of osItems; track it) {
                <div
                  class="dist-row"
                  [matTooltip]="getTooltip(it.key, it.count, osTotal)"
                  >
                  <div class="dist-label">{{ it.key }}</div>
                  <div class="dist-bar">
                    <div
                      class="dist-bar-fill"
                      [style.width.%]="getPercent(it.count, osTotal)"
                    ></div>
                  </div>
                  <div class="dist-value">
                    {{ it.count }}
                    <span class="dist-percent"
                      >({{ getPercent(it.count, osTotal) }}%)</span
                      >
                    </div>
                  </div>
                }
              } @else {
                <div class="dist-empty">{{ 'ui-text.session-distributions-dialog.no-data' | translate }}</div>
              }
            </div>

            <div class="dist-card">
              <div class="dist-title">{{ 'ui-text.test-results-flat-table-settings-dialog.screen' | translate }}</div>
              @if (screenItems.length > 0) {
                @for (it of screenItems; track it) {
                  <div
                    class="dist-row"
                    [matTooltip]="getTooltip(it.key, it.count, screenTotal)"
                    >
                    <div class="dist-label">{{ it.key }}</div>
                    <div class="dist-bar">
                      <div
                        class="dist-bar-fill"
                        [style.width.%]="getPercent(it.count, screenTotal)"
                      ></div>
                    </div>
                    <div class="dist-value">
                      {{ it.count }}
                      <span class="dist-percent"
                        >({{ getPercent(it.count, screenTotal) }}%)</span
                        >
                      </div>
                    </div>
                  }
                } @else {
                  <div class="dist-empty">{{ 'ui-text.session-distributions-dialog.no-data' | translate }}</div>
                }
              </div>
            </div>

          </mat-dialog-content>

          <mat-divider></mat-divider>

          <mat-dialog-actions align="end">
            <button mat-button type="button" mat-dialog-close>{{ 'deferred-view.close' | translate }}</button>
          </mat-dialog-actions>
    `,
  styles: [
    `
      .dist-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
        gap: var(--space-compact-plus);
      }

      .dist-card {
        background-color: var(--ui-canvas);
        border: 1px solid color-mix(in srgb, var(--ui-shadow) 6%, transparent);
        border-radius: var(--radius-card);
        padding: var(--space-compact) var(--space-compact-plus);
        overflow: hidden;
      }

      .dist-title {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        font-size: var(--type-small);
        font-weight: 700;
        color: var(--primary);
        margin-bottom: var(--space-sm-plus);
      }

      .dist-empty {
        font-size: var(--type-caption);
        color: var(--ui-muted);
        padding: var(--space-xs-plus) 0;
      }

      .dist-row {
        display: grid;
        grid-template-columns: minmax(90px, 1fr) 1.6fr auto;
        gap: var(--space-sm-plus);
        align-items: center;
        padding: var(--space-xs) 0;
      }

      .dist-label {
        font-size: var(--type-caption);
        font-weight: 600;
        color: var(--ui-ink);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .dist-bar {
        height: 8px;
        background-color: color-mix(in srgb, var(--ui-info-accent) 12%, transparent);
        border-radius: var(--radius-pill);
        overflow: hidden;
      }

      .dist-bar-fill {
        height: 100%;
        background-color: var(--ui-info-accent);
        border-radius: var(--radius-pill);
      }

      .dist-value {
        font-size: var(--type-caption);
        font-weight: 700;
        color: var(--primary);
        white-space: nowrap;
      }

      .dist-percent {
        font-weight: 600;
        color: var(--ui-subtle);
        margin-left: var(--space-xs);
      }
    `
  ]
})
export class SessionDistributionsDialogComponent {
  data = inject<SessionDistributionsDialogData>(MAT_DIALOG_DATA);

  protected readonly browserItems = this.toSortedCountList(this.data.browserCounts);
  protected readonly osItems = this.toSortedCountList(this.data.osCounts);
  protected readonly screenItems = this.toSortedCountList(this.data.screenCounts);

  protected readonly browserTotal = this.totalCount(this.browserItems);
  protected readonly osTotal = this.totalCount(this.osItems);
  protected readonly screenTotal = this.totalCount(this.screenItems);

  private toSortedCountList(
    map?: Record<string, number>
  ): Array<{ key: string; count: number }> {
    const m = (map || {}) as Record<string, number>;
    return Object.entries(m)
      .map(([key, count]) => ({ key, count: Number(count) }))
      .filter(e => e.count > 0)
      .sort((a, b) => b.count - a.count);
  }

  private totalCount(list: Array<{ count: number }>): number {
    return list.reduce((sum, x) => sum + (Number(x.count) || 0), 0);
  }

  protected getPercent(count: number, total: number): number {
    const t = Number(total) || 0;
    if (t <= 0) {
      return 0;
    }
    return Math.round((Number(count) / t) * 1000) / 10;
  }

  protected getTooltip(label: string, count: number, total: number): string {
    return `${label}: ${count} (${this.getPercent(count, total)}%)`;
  }
}
