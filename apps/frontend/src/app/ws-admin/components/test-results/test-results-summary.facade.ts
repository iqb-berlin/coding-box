import { computed, inject, Injectable } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { getResponseStatusTooltipKey } from '../../../shared/utils/response-status-metadata.util';
import { RESPONSE_STATUS_INFO } from './test-results-response-status';
import { TestResultsStatisticsFacade } from './test-results-statistics.facade';

/** Read-only, memoized summaries shared by the overview and its navigation actions. */
@Injectable()
export class TestResultsSummaryFacade {
  private readonly uiTranslate = injectUiTranslator();

  private readonly statistics = inject(TestResultsStatisticsFacade);
  private readonly translateService = inject(TranslateService);
  private readonly overview = this.statistics.overview;
  private readonly logAnomalySummary = this.statistics.logAnomalySummary;
  readonly hasLogAnomalySummary = computed<boolean>(() => !!this.logAnomalySummary());

  readonly logAnomalyAffectedPercent = computed<number>(() => {
    const total = Number(this.logAnomalySummary()?.totalBooklets || 0);
    if (total <= 0) {
      return 0;
    }
    return Math.round(
      (Number(this.logAnomalySummary()?.affectedBooklets || 0) / total) * 1000
    ) / 10;
  });

  readonly logAnomalyTopCodes = computed<Array<{ code: string; label: string; count: number }>>(() => {
    const byCode = this.logAnomalySummary()?.byCode || {};
    return Object.entries(byCode)
      .map(([code, count]) => ({
        code,
        label: this.getLogAnomalyCodeLabel(code),
        count: Number(count) || 0
      }))
      .filter(item => item.count > 0)
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 6);
  });

  getLogAnomalyCodeLabel(code: string): string {
    const labels: Record<string, string> = {
      controller_error: this.uiTranslate('ui-text.test-results-summary.controller-error'),
      missing_termination: this.uiTranslate('ui-text.test-results-summary.no-completion'),
      connection_lost: this.uiTranslate('ui-text.test-results-summary.connection-lost'),
      timestamp_zero: this.uiTranslate('ui-text.test-results-summary.zero-timestamp'),
      player_stuck_loading: this.uiTranslate('ui-text.test-results-summary.player-stuck'),
      repeated_start: this.uiTranslate('ui-text.test-results-summary.repeated-start'),
      long_loading: this.uiTranslate('test-results-table.long-loading'),
      timer_left_on_exit: this.uiTranslate('ui-text.test-results-summary.remaining-time'),
      timer_never_finished: this.uiTranslate('ui-text.test-results-summary.timer-not-ended'),
      focus_lost_long: this.uiTranslate('ui-text.test-results-summary.focus-loss'),
      unit_progress_incomplete: this.uiTranslate('ui-text.test-results-summary.missing-units'),
      progress_incomplete: this.uiTranslate('ui-text.test-results-summary.progress-incomplete'),
      debug_command: this.uiTranslate('ui-text.test-results-summary.debug-command'),
      session_span_long: this.uiTranslate('ui-text.test-results-summary.long-session'),
      orphan_logs: this.uiTranslate('ui-text.test-results-summary.logs-without-start')
    };
    return labels[code] || code;
  }

  readonly overviewResponseStatusTotal = computed<number>(() => Object.values(this.overview()?.responseStatusCounts || {})
    .reduce((sum, count) => sum + (Number(count) || 0), 0));

  readonly overviewStatusCounts = computed<Array<{ status: string; count: number; percent: number }>>(() => {
    const map = (this.overview()?.responseStatusCounts || {}) as Record<
      string,
      number
    >;
    const total = this.overviewResponseStatusTotal();
    return Object.entries(map)
      .map(([status, count]) => {
        const normalizedCount = Number(count) || 0;
        return {
          status,
          count: normalizedCount,
          percent: this.getPercent(normalizedCount, total)
        };
      })
      .sort((a, b) => b.count - a.count);
  });

  toSortedCountList(
    map?: Record<string, number>
  ): Array<{ key: string; count: number }> {
    const m = (map || {}) as Record<string, number>;
    return Object.entries(m)
      .map(([key, count]) => ({ key, count: Number(count) }))
      .filter(e => e.count > 0)
      .sort((a, b) => b.count - a.count);
  }

  totalCount(list: Array<{ count: number }>): number {
    return list.reduce((sum, x) => sum + (Number(x.count) || 0), 0);
  }

  readonly overviewBrowserCounts = computed<Array<{ key: string; count: number }>>(() => this.toSortedCountList(this.overview()?.sessionBrowserCounts));

  readonly overviewOsCounts = computed<Array<{ key: string; count: number }>>(() => this.toSortedCountList(this.overview()?.sessionOsCounts));

  readonly overviewScreenCounts = computed<Array<{ key: string; count: number }>>(() => this.toSortedCountList(this.overview()?.sessionScreenCounts));

  getBrowserTotal(): number {
    return this.totalCount(this.overviewBrowserCounts());
  }

  getOsTotal(): number {
    return this.totalCount(this.overviewOsCounts());
  }

  getScreenTotal(): number {
    return this.totalCount(this.overviewScreenCounts());
  }

  getPercent(count: number, total: number): number {
    const t = Number(total) || 0;
    if (t <= 0) {
      return 0;
    }
    return Math.round((Number(count) / t) * 1000) / 10;
  }

  getResponseStatusTooltip(status: string): string {
    const sharedTooltipKey = getResponseStatusTooltipKey(status);
    if (sharedTooltipKey) {
      return this.translateService.instant(sharedTooltipKey);
    }

    const info = RESPONSE_STATUS_INFO[status];
    if (!info) {
      return status;
    }

    const descriptionPart = info.descriptionKey ? `: ${this.translateService.instant(info.descriptionKey)}` : '';
    return `${status}${descriptionPart}`;
  }
}
