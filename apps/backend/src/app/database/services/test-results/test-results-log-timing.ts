import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import type { UnitLog } from '../../entities/unitLog.entity';
import type { LogAnomalySessionRow, LogAnomalySummary, LogAnomalyThresholds } from './workspace-test-results.types';

function toLogTimestamp(value: number | string | null | undefined): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function formatDurationForEvidence(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.round(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')} min`;
}

export function findLoadingAnomaly(
  bookletSessions: LogAnomalySessionRow[],
  bookletUnits: Unit[],
  unitLogsByUnit: Map<number, UnitLog[]>,
  thresholds: LogAnomalyThresholds
): LogAnomalySummary | undefined {
  const longLoadingSessions = bookletSessions
    .map(session => Number(session.loadcompletems || 0))
    .filter(loadCompleteMs => loadCompleteMs >= thresholds.longLoadingThresholdMs);
  const longLoadingUnits: Array<{ unit: Unit; durationMs: number }> = [];
  const toUnitLoadingTimestamp = (
    value: number | string | null | undefined
  ): number | null => {
    if (value === null || value === undefined) {
      return null;
    }
    if (typeof value === 'string' && value.trim() === '') {
      return null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  bookletUnits.forEach(unit => {
    const logsForUnit = unitLogsByUnit.get(unit.id) || [];
    // The longest valid pair uses the earliest start and the latest end.
    let firstStart = Infinity;
    let lastEnd = -Infinity;
    for (const log of logsForUnit) {
      const ts = toUnitLoadingTimestamp(log.ts);
      if (ts === null) continue;
      if (log.key === 'STARTED') firstStart = Math.min(firstStart, ts);
      if (log.key === 'ENDED') lastEnd = Math.max(lastEnd, ts);
    }
    const maxUnitDuration = Math.max(0, lastEnd - firstStart);
    if (maxUnitDuration >= thresholds.longLoadingThresholdMs) {
      longLoadingUnits.push({ unit, durationMs: maxUnitDuration });
    }
  });
  const maxSessionLoadTime = longLoadingSessions.reduce((max, ms) => Math.max(max, ms), 0);
  const maxUnitLoadTime = longLoadingUnits.reduce((max, item) => Math.max(max, item.durationMs), 0);
  const maxLoadTime = Math.max(maxSessionLoadTime, maxUnitLoadTime);
  if (maxLoadTime >= thresholds.longLoadingThresholdMs) {
    const evidence = maxUnitLoadTime > maxSessionLoadTime ?
      `Maximale Unit-Ladezeit ${Math.round(maxUnitLoadTime)} ms` :
      `Maximale LOADCOMPLETE-Ladezeit ${Math.round(maxSessionLoadTime)} ms`;
    return {
      code: maxLoadTime >= 60000 ? 'very_long_loading' : 'long_loading',
      severity: 'info',
      label: maxLoadTime >= 60000 ? 'Ladezeit ab 60 s' : 'Lange Ladezeit',
      evidence,
      count: longLoadingSessions.length + longLoadingUnits.length
    };
  }
  return undefined;
}

export function findSessionTimingAnomalies(
  logs: BookletLog[],
  bookletSessions: LogAnomalySessionRow[],
  thresholds: LogAnomalyThresholds
): LogAnomalySummary[] {
  const anomalies: LogAnomalySummary[] = [];
  let firstTimestamp = Infinity;
  let lastTimestamp = -Infinity;
  const includeTimestamp = (entry: BookletLog | LogAnomalySessionRow) => {
    const ts = toLogTimestamp(entry.ts);
    if (ts !== null) {
      firstTimestamp = Math.min(firstTimestamp, ts);
      lastTimestamp = Math.max(lastTimestamp, ts);
    }
  };
  logs.forEach(includeTimestamp);
  bookletSessions.forEach(includeTimestamp);

  const focusLogs = logs.filter(log => log.key === 'FOCUS');
  let currentFocusLost: BookletLog | null = null;
  let maxFocusLostMs = 0;
  for (const log of focusLogs) {
    if (log.parameter === 'HAS_NOT' && currentFocusLost === null) {
      currentFocusLost = log;
      continue;
    }
    if (log.parameter === 'HAS' && currentFocusLost !== null) {
      const startTs = toLogTimestamp(currentFocusLost.ts);
      const endTs = toLogTimestamp(log.ts);
      if (startTs !== null && endTs !== null && endTs >= startTs) {
        maxFocusLostMs = Math.max(maxFocusLostMs, endTs - startTs);
      }
      currentFocusLost = null;
    }
  }
  if (currentFocusLost !== null && Number.isFinite(lastTimestamp)) {
    const startTs = toLogTimestamp(currentFocusLost.ts);
    const endTs = lastTimestamp;
    if (startTs !== null && endTs >= startTs) {
      maxFocusLostMs = Math.max(maxFocusLostMs, endTs - startTs);
    }
  }
  if (maxFocusLostMs >= thresholds.focusLostThresholdMs) {
    anomalies.push({
      code: 'focus_lost_long',
      severity: 'info',
      label: 'Langer Fokusverlust',
      evidence: `Längste Fokus-Abwesenheit ${formatDurationForEvidence(maxFocusLostMs)}`,
      count: 1
    });
  }

  if (lastTimestamp > firstTimestamp) {
    const span = lastTimestamp - firstTimestamp;
    if (span >= thresholds.sessionSpanThresholdMs) {
      anomalies.push({
        code: 'session_span_long',
        severity: 'info',
        label: 'Lange Zeitspanne',
        evidence: `Logs verteilen sich über ${formatDurationForEvidence(span)}`,
        count: 1
      });
    }
  }
  return anomalies;
}
