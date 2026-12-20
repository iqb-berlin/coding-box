import { Injectable } from '@angular/core';

const DEFAULT_SETTINGS = {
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

export type FlatTableSettings = typeof DEFAULT_SETTINGS;

export const STORAGE_KEYS: Record<keyof FlatTableSettings, string> = {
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

type LogThresholdSettings = Pick<FlatTableSettings,
  'longLoadingThresholdMs' | 'focusLostThresholdMs' | 'sessionSpanThresholdMs' | 'repeatedStartThreshold'>;

export function normalizeLogThresholds(settings: LogThresholdSettings): LogThresholdSettings {
  const integer = (key: keyof LogThresholdSettings, minimum = 1): number => {
    const value = Math.round(settings[key]);
    return Number.isSafeInteger(value) && settings[key] > 0 ? Math.max(minimum, value) : DEFAULT_SETTINGS[key];
  };
  return {
    longLoadingThresholdMs: integer('longLoadingThresholdMs'),
    focusLostThresholdMs: integer('focusLostThresholdMs'),
    sessionSpanThresholdMs: integer('sessionSpanThresholdMs'),
    repeatedStartThreshold: integer('repeatedStartThreshold', 2)
  };
}

function loadSettings(): FlatTableSettings {
  const settings = { ...DEFAULT_SETTINGS };
  (Object.keys(STORAGE_KEYS) as Array<keyof FlatTableSettings>).forEach(key => {
    try {
      const raw = localStorage.getItem(`coding-box-test-results-${STORAGE_KEYS[key]}`);
      if (raw === null) return;
      const fallback = DEFAULT_SETTINGS[key];
      if (typeof fallback === 'number') {
        const number = Number(raw);
        if (Number.isFinite(number)) Object.assign(settings, { [key]: number });
      } else if (raw.trim() || fallback === '') Object.assign(settings, { [key]: raw });
    } catch {
      // Browser privacy settings can make local storage unavailable.
    }
  });
  return { ...settings, ...normalizeLogThresholds(settings) };
}

@Injectable({ providedIn: 'root' })
export class TestResultPreferences {
  settings = loadSettings();

  get logThresholds() {
    return normalizeLogThresholds(this.settings);
  }
}
