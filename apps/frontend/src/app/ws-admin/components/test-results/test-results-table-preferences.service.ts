import {
  Injectable, computed, inject, signal
} from '@angular/core';
import { Subject } from 'rxjs';
import type { TestResultsFlatTableSettingsDialogResult } from './test-results-flat-table-settings-dialog.component';

import {
  FlatTableSettings, normalizeLogThresholds, STORAGE_KEYS, TestResultPreferences
} from '../../../shared/services/test-result/test-result-preferences';

/** Shared by the summary, detail pages and table for the lifetime of the results page. */
@Injectable()
export class TestResultsTablePreferences {
  private readonly store = inject(TestResultPreferences);
  private readonly state = signal(this.store.settings);
  private readonly thresholdChanges = new Subject<void>();
  readonly thresholdsChanged$ = this.thresholdChanges.asObservable();
  readonly value = this.state.asReadonly();
  readonly logThresholds = computed(() => {
    const values = this.value();
    return {
      longLoadingThresholdMs: String(values.longLoadingThresholdMs),
      focusLostThresholdMs: String(values.focusLostThresholdMs),
      sessionSpanThresholdMs: String(values.sessionSpanThresholdMs),
      repeatedStartThreshold: String(values.repeatedStartThreshold)
    };
  });

  save(result: TestResultsFlatTableSettingsDialogResult): void {
    const settings: FlatTableSettings = {
      ...result,
      ...normalizeLogThresholds(result),
      sessionBrowsersAllowlist: (result.sessionBrowsersAllowlist || []).join(','),
      sessionOsAllowlist: (result.sessionOsAllowlist || []).join(','),
      sessionScreensAllowlist: (result.sessionScreensAllowlist || []).join(',')
    };
    const previous = this.state();
    this.store.settings = settings;
    this.state.set(settings);
    if (previous.longLoadingThresholdMs !== settings.longLoadingThresholdMs ||
      previous.focusLostThresholdMs !== settings.focusLostThresholdMs ||
      previous.sessionSpanThresholdMs !== settings.sessionSpanThresholdMs ||
      previous.repeatedStartThreshold !== settings.repeatedStartThreshold) {
      this.thresholdChanges.next();
    }
    (Object.keys(STORAGE_KEYS) as Array<keyof FlatTableSettings>).forEach(key => {
      try {
        localStorage.setItem(`coding-box-test-results-${STORAGE_KEYS[key]}`, String(settings[key]));
      } catch {
        // Applying settings remains possible without persistent browser storage.
      }
    });
  }
}
