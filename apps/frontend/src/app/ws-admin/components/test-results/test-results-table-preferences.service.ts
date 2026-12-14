import { Injectable, computed, signal } from '@angular/core';
import { Subject } from 'rxjs';
import type { TestResultsFlatTableSettingsDialogResult } from './test-results-flat-table-settings-dialog.component';

type ListSetting = 'sessionBrowsersAllowlist' | 'sessionOsAllowlist' | 'sessionScreensAllowlist';
export type FlatTableSettings = Omit<TestResultsFlatTableSettingsDialogResult, ListSetting> & Record<ListSetting, string>;

const DEFAULT_SETTINGS: FlatTableSettings = {
  audioLowThreshold: 0.9,
  shortProcessingThresholdMs: 60000,
  longLoadingThresholdMs: 30000,
  focusLostThresholdMs: 300000,
  sessionSpanThresholdMs: 86400000,
  repeatedStartThreshold: 3,
  processingDurationMin: '00:00',
  processingDurationMax: '99:59',
  sessionBrowsersAllowlist: '',
  sessionOsAllowlist: '',
  sessionScreensAllowlist: ''
};

const STORAGE_KEYS: Record<keyof FlatTableSettings, string> = {
  audioLowThreshold: 'audio-low-threshold',
  shortProcessingThresholdMs: 'short-processing-threshold-ms',
  longLoadingThresholdMs: 'long-loading-threshold-ms',
  focusLostThresholdMs: 'focus-lost-threshold-ms',
  sessionSpanThresholdMs: 'session-span-threshold-ms',
  repeatedStartThreshold: 'repeated-start-threshold',
  processingDurationMin: 'processing-duration-min',
  processingDurationMax: 'processing-duration-max',
  sessionBrowsersAllowlist: 'session-browsers-allowlist',
  sessionOsAllowlist: 'session-os-allowlist',
  sessionScreensAllowlist: 'session-screens-allowlist'
};

function loadSettings(): FlatTableSettings {
  const settings = { ...DEFAULT_SETTINGS };
  (Object.keys(STORAGE_KEYS) as Array<keyof FlatTableSettings>).forEach(key => {
    try {
      const raw = localStorage.getItem(`coding-box-test-results-${STORAGE_KEYS[key]}`);
      if (raw === null) return;
      const fallback = DEFAULT_SETTINGS[key];
      if (typeof fallback === 'number') {
        const number = Number(raw);
        if (Number.isFinite(number)) Object.assign(settings, { [key]: key === 'repeatedStartThreshold' ? Math.max(2, Math.round(number)) : number });
      } else if (raw.trim() || fallback === '') Object.assign(settings, { [key]: raw });
    } catch {
      // Browser privacy settings can make local storage unavailable.
    }
  });
  return settings;
}

/** Shared by the summary, detail pages and table for the lifetime of the results page. */
@Injectable()
export class TestResultsTablePreferences {
  private readonly state = signal(loadSettings());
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
      sessionBrowsersAllowlist: (result.sessionBrowsersAllowlist || []).join(','),
      sessionOsAllowlist: (result.sessionOsAllowlist || []).join(','),
      sessionScreensAllowlist: (result.sessionScreensAllowlist || []).join(',')
    };
    const previous = this.state();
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
