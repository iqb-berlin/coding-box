import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import type { UnitLogState } from './test-results-log-rules';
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

export function findLoadingAnomalies(
  bookletSessions: LogAnomalySessionRow[],
  bookletUnits: Unit[],
  unitLogsByUnit: Map<number, UnitLogState>,
  thresholds: LogAnomalyThresholds
): LogAnomalySummary[] {
  const buckets = new Map<LogAnomalySummary['code'], { max: number; finding: LogAnomalySummary }>();
  const record = (ms: number, unit?: Unit) => {
    if (!Number.isFinite(ms) || ms < thresholds.longLoadingThresholdMs) return;
    const veryLong = ms >= 60000;
    const code = veryLong ? 'very_long_loading' : 'long_loading';
    let bucket = buckets.get(code);
    if (!bucket) {
      bucket = {
        max: 0,
        finding: {
          code,
          severity: 'info',
          label: veryLong ? 'Ladezeit ab 60 s' : 'Lange Ladezeit unter 60 s',
          evidence: '',
          count: 0
        }
      };
      buckets.set(code, bucket);
    }
    const { finding } = bucket;
    finding.count += 1;
    if (unit) {
      finding.units ??= [];
      finding.units.push({ id: unit.id, name: unit.alias || unit.name });
    }
    if (ms > bucket.max) {
      bucket.max = ms;
      finding.evidence = unit ?
        `Maximale Unit-Ladezeit ${Math.round(ms)} ms` :
        `Maximale LOADCOMPLETE-Ladezeit ${Math.round(ms)} ms`;
    }
  };
  bookletSessions.forEach(session => record(Number(session.loadcompletems)));
  for (const unit of bookletUnits) {
    const state = unitLogsByUnit.get(unit.id);
    if (state) record(state.lastEnd - state.firstStart, unit);
  }
  return Array.from(buckets.values(), bucket => bucket.finding);
}

function findFocusAnomaly(
  logs: BookletLog[],
  bookletSessions: LogAnomalySessionRow[],
  lastTimestamp: number,
  threshold: number
): LogAnomalySummary | undefined {
  const focusLogs = logs.filter(log => log.key === 'FOCUS');
  let currentFocusLost: BookletLog | null = null;
  let maxFocusLostMs = 0;
  let focusStart = 0;
  let focusEnd = 0;
  let open = false;
  const recordFocus = (start: number, end: number, estimated: boolean) => {
    if (end - start <= maxFocusLostMs) return;
    focusStart = start;
    focusEnd = end;
    open = estimated;
    maxFocusLostMs = end - start;
  };
  for (const log of focusLogs) {
    if (toLogTimestamp(log.ts) === null) continue;
    if (log.parameter === 'HAS_NOT' && currentFocusLost === null) {
      currentFocusLost = log;
      continue;
    }
    if (log.parameter === 'HAS' && currentFocusLost !== null) {
      const startTs = toLogTimestamp(currentFocusLost.ts);
      const endTs = toLogTimestamp(log.ts);
      if (startTs !== null && endTs !== null && endTs >= startTs) {
        recordFocus(startTs, endTs, false);
      }
      currentFocusLost = null;
    }
  }
  if (currentFocusLost !== null && Number.isFinite(lastTimestamp)) {
    const startTs = toLogTimestamp(currentFocusLost.ts);
    const endTs = lastTimestamp;
    if (startTs !== null && endTs >= startTs) {
      recordFocus(startTs, endTs, true);
    }
  }
  if (maxFocusLostMs >= threshold) {
    const crossesRun = logs.some(log => log.key === 'CONTROLLER' &&
      ['LOADING', 'TERMINATED', 'TERMINATED_PAUSED'].includes(log.parameter) &&
      Number(log.ts) > focusStart && Number(log.ts) < focusEnd) ||
      bookletSessions.some(session => Number(session.ts) > focusStart && Number(session.ts) <= focusEnd);
    const interval = open ? 'Offenes Intervall bis zum letzten bekannten Zeitpunkt' : 'Längste Fokus-Abwesenheit';
    const note = crossesRun ? ' Enthält eine Sitzungsgrenze. Dauer mit Vorsicht interpretieren.' : '';
    return {
      code: 'focus_lost_long',
      severity: 'info',
      label: 'Langer Fokusverlust',
      evidence: `${interval} ${formatDurationForEvidence(maxFocusLostMs)}.${note}`,
      count: 1
    };
  }
  return undefined;
}

export function findSessionTimingAnomalies(
  logs: BookletLog[],
  bookletSessions: LogAnomalySessionRow[],
  thresholds: LogAnomalyThresholds,
  units: Unit[] = [],
  states?: Map<number, UnitLogState>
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

  const focus = findFocusAnomaly(logs, bookletSessions, lastTimestamp, thresholds.focusLostThresholdMs);
  if (focus) anomalies.push(focus);

  if (lastTimestamp > firstTimestamp) {
    const span = lastTimestamp - firstTimestamp;
    if (span >= thresholds.sessionSpanThresholdMs) {
      anomalies.push({
        code: 'session_span_long',
        severity: 'info',
        label: 'Lange Zeitspanne',
        evidence: `Heftprotokoll und Sitzungen umfassen ${formatDurationForEvidence(span)}`,
        count: 1
      });
    }
  }
  // Keep the historical span filter independent of units and its fast query path.
  if (states && lastTimestamp - firstTimestamp < thresholds.sessionSpanThresholdMs) {
    for (const unit of units) {
      const state = states.get(unit.id);
      if (!state) continue;
      firstTimestamp = Math.min(firstTimestamp, state.firstTime);
      lastTimestamp = Math.max(lastTimestamp, state.lastTime);
    }
    const span = lastTimestamp - firstTimestamp;
    if (span >= thresholds.sessionSpanThresholdMs) {
      anomalies.push({
        code: 'unit_time_span',
        units: units.filter(unit => {
          const state = states.get(unit.id);
          return state && (state.firstTime === firstTimestamp || state.lastTime === lastTimestamp);
        }).map(unit => ({ id: unit.id, name: unit.alias || unit.name })),
        severity: 'info',
        label: 'Abweichende Zeitspanne der Aufgaben',
        evidence: 'Erst mit den Aufgabenprotokollen wird die Zeitgrenze erreicht. ' +
          `Gesamtspanne ${formatDurationForEvidence(span)}. Zuordnung zum Durchlauf prüfen.`,
        count: 1
      });
    }
  }
  return anomalies;
}
