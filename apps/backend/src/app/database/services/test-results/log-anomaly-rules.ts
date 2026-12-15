import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import type { UnitLog } from '../../entities/unitLog.entity';
import type {
  LogAnomalySessionRow, LogAnomalySeverity, LogAnomalySummary, LogAnomalyThresholds
} from './workspace-test-results.types';

interface BookletEvents {
  logs: BookletLog[];
  bookletSessions: LogAnomalySessionRow[];
  bookletUnits: Unit[];
  unitLogsByUnit: Map<number, UnitLog[]>;
  thresholds: LogAnomalyThresholds;
}

export const severityOrder: Record<LogAnomalySeverity, number> = { critical: 0, warning: 1, info: 2 };

function formatDurationForEvidence(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.round(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')} min`;
}

function bookletFindings({
  logs, bookletUnits, unitLogsByUnit, thresholds
}: BookletEvents): LogAnomalySummary[] {
  const findings: LogAnomalySummary[] = [];
  const controllerLogs = logs.filter(log => log.key === 'CONTROLLER');
  const startedLogs = controllerLogs.filter(log => ['LOADING', 'RUNNING'].includes(String(log.parameter || '')));
  const terminatedLogs = controllerLogs.filter(log => log.parameter === 'TERMINATED');
  const controllerError = controllerLogs.find(log => log.parameter === 'ERROR');
  if (controllerError) {
    findings.push({
      code: 'controller_error',
      severity: 'critical',
      label: 'Controller-Fehler',
      evidence: `CONTROLLER : ERROR bei ${controllerError.ts || 'unbekannter Zeit'}`,
      count: 1
    });
  }

  if (startedLogs.length > 0 && terminatedLogs.length === 0) {
    findings.push({
      code: 'missing_termination',
      severity: 'critical',
      label: 'Kein Abschluss',
      evidence: 'CONTROLLER wurde gestartet, aber TERMINATED fehlt.',
      count: 1
    });
  }

  const connectionLostCount = logs.filter(
    log => log.key === 'CONNECTION' && log.parameter === 'LOST'
  ).length;
  if (connectionLostCount > 0) {
    findings.push({
      code: 'connection_lost',
      severity: 'critical',
      label: 'Verbindung verloren',
      evidence: `${connectionLostCount} CONNECTION : LOST Eintrag/Einträge`,
      count: connectionLostCount
    });
  }

  const unitLogZeroCount = bookletUnits
    .flatMap(unit => unitLogsByUnit.get(unit.id) || [])
    .filter(log => Number(log.ts || 0) === 0).length;
  const timestampZeroCount =
    logs.filter(log => Number(log.ts || 0) === 0).length + unitLogZeroCount;
  if (timestampZeroCount > 0) {
    findings.push({
      code: 'timestamp_zero',
      severity: 'info',
      label: 'Timestamp 0',
      evidence: `${timestampZeroCount} Logeintrag/Logeinträge ohne echte Clientzeit`,
      count: timestampZeroCount
    });
  }

  const loadingCount = controllerLogs.filter(log => log.parameter === 'LOADING').length;
  if (loadingCount >= thresholds.repeatedStartThreshold) {
    findings.push({
      code: 'repeated_start',
      severity: 'warning',
      label: 'Mehrfach gestartet',
      evidence: `${loadingCount} CONTROLLER : LOADING Einträge`,
      count: loadingCount
    });
  }
  const debugCommands = logs.filter(
    log => log.key === 'command executed' &&
      String(log.parameter || '').toLowerCase().includes('debug')
  );
  if (debugCommands.length > 0) {
    findings.push({
      code: 'debug_command',
      severity: 'info',
      label: 'Debug-Befehl',
      evidence: `${debugCommands.length} command executed : debug Eintrag/Einträge`,
      count: debugCommands.length
    });
  }
  if (logs.length > 0 && startedLogs.length === 0) {
    findings.push({
      code: 'orphan_logs',
      severity: 'info',
      label: 'Logs ohne Start',
      evidence: 'Booklet-Logs vorhanden, aber kein CONTROLLER-Start gefunden.',
      count: 1
    });
  }
  return findings;
}

// SQL uses MAX(ENDED) - MIN(STARTED). One pass avoids building all start/end pairs.
function unitLoadingTime(logs: UnitLog[]): number {
  let start = Infinity;
  let end = -Infinity;
  for (const log of logs) {
    if (log.ts == null || String(log.ts).trim() === '') continue;
    const timestamp = Number(log.ts);
    if (!Number.isFinite(timestamp)) continue;
    if (log.key === 'STARTED') start = Math.min(start, timestamp);
    if (log.key === 'ENDED') end = Math.max(end, timestamp);
  }
  return Math.max(0, end - start);
}

function loadingFindings({
  bookletSessions, bookletUnits, unitLogsByUnit, thresholds
}: BookletEvents): LogAnomalySummary[] {
  const findings: LogAnomalySummary[] = [];
  let maxSessionLoadTime = 0;
  let maxUnitLoadTime = 0;
  let count = 0;
  for (const session of bookletSessions) {
    const duration = Number(session.loadcompletems || 0);
    if (duration >= thresholds.longLoadingThresholdMs) {
      count += 1;
      maxSessionLoadTime = Math.max(maxSessionLoadTime, duration);
    }
  }
  for (const unit of bookletUnits) {
    const duration = unitLoadingTime(unitLogsByUnit.get(unit.id) || []);
    if (duration >= thresholds.longLoadingThresholdMs) {
      count += 1;
      maxUnitLoadTime = Math.max(maxUnitLoadTime, duration);
    }
  }
  const maxLoadTime = Math.max(maxSessionLoadTime, maxUnitLoadTime);
  if (maxLoadTime >= thresholds.longLoadingThresholdMs) {
    const evidence = maxUnitLoadTime > maxSessionLoadTime ?
      `Maximale Unit-Ladezeit ${Math.round(maxUnitLoadTime)} ms` :
      `Maximale LOADCOMPLETE-Ladezeit ${Math.round(maxSessionLoadTime)} ms`;
    findings.push({
      code: 'long_loading',
      severity: 'warning',
      label: 'Lange Ladezeit',
      evidence,
      count
    });
  }
  return findings;
}

// Match ORDER BY ts DESC NULLS LAST, id DESC, including a real timestamp of zero.
function latestLog<T extends { ts: number | string | null; id: number }>(logs: T[]): T | undefined {
  let latest: T | undefined;
  for (const log of logs) {
    const ts = Number(log.ts ?? -Infinity);
    const previousTs = Number(latest?.ts ?? -Infinity);
    if (!latest || ts > previousTs || (ts === previousTs && log.id > latest.id)) latest = log;
  }
  return latest;
}

function timerFindings({ logs }: BookletEvents): LogAnomalySummary[] {
  const findings: LogAnomalySummary[] = [];
  const nonZeroTimerPattern =
    /:\s*(?:0\.[0-9]*[1-9]|[1-9][0-9]*(?:\.[0-9]+)?)/;
  const zeroTimerPattern = /:\s*0(?:\.0+)?(?=[,}])/;
  const timerLogs = logs.filter(log => log.key === 'TESTLETS_TIMELEFT');
  const lastTimer = latestLog(timerLogs);
  if (
    lastTimer &&
    nonZeroTimerPattern.test(String(lastTimer.parameter || ''))
  ) {
    findings.push({
      code: 'timer_left_on_exit',
      severity: 'warning',
      label: 'Restzeit am Ende',
      evidence: `Letzter Timerstatus: ${lastTimer.parameter}`,
      count: 1
    });
  }
  if (
    timerLogs.length > 0 &&
    timerLogs.some(log => nonZeroTimerPattern.test(String(log.parameter || ''))) &&
    !timerLogs.some(log => zeroTimerPattern.test(String(log.parameter || '')))
  ) {
    findings.push({
      code: 'timer_never_finished',
      severity: 'warning',
      label: 'Timer nicht beendet',
      evidence: 'Timer wurde gesetzt, aber kein 0-Status gefunden.',
      count: 1
    });
  }
  return findings;
}

function timeFindings({ logs, bookletSessions, thresholds }: BookletEvents): LogAnomalySummary[] {
  const findings: LogAnomalySummary[] = [];
  let start = Infinity;
  let end = -Infinity;
  let lostSince: number | undefined;
  let maxFocusLostMs = 0;

  // Booklet events arrive ordered by timestamp and id. Session timestamps
  // also contribute to the span and to the end of an open focus interval.
  for (const event of [logs, bookletSessions]) {
    for (const row of event) {
      const ts = Number(row.ts);
      if (!Number.isFinite(ts) || ts <= 0) continue;
      start = Math.min(start, ts);
      end = Math.max(end, ts);
    }
  }
  for (const log of logs) {
    const ts = Number(log.ts);
    if (log.key !== 'FOCUS' || !Number.isFinite(ts) || ts <= 0) continue;
    if (log.parameter === 'HAS_NOT') lostSince ??= ts;
    if (log.parameter === 'HAS' && lostSince !== undefined) {
      maxFocusLostMs = Math.max(maxFocusLostMs, ts - lostSince);
      lostSince = undefined;
    }
  }
  if (lostSince !== undefined) maxFocusLostMs = Math.max(maxFocusLostMs, end - lostSince);
  if (maxFocusLostMs >= thresholds.focusLostThresholdMs) {
    findings.push({
      code: 'focus_lost_long',
      severity: 'warning',
      label: 'Langer Fokusverlust',
      evidence: `Längste Fokus-Abwesenheit ${formatDurationForEvidence(maxFocusLostMs)}`,
      count: 1
    });
  }
  const span = end - start;
  if (span >= thresholds.sessionSpanThresholdMs) {
    findings.push({
      code: 'session_span_long',
      severity: 'info',
      label: 'Lange Zeitspanne',
      evidence: `Logs verteilen sich über ${formatDurationForEvidence(span)}`,
      count: 1
    });
  }
  return findings;
}

function progressFindings({ logs, bookletUnits, unitLogsByUnit }: BookletEvents): LogAnomalySummary[] {
  const findings: LogAnomalySummary[] = [];
  const visitedUnitAliases = new Set(
    logs
      .filter(log => log.key === 'CURRENT_UNIT_ID')
      .map(log => String(log.parameter || '').trim())
      .filter(Boolean)
  );
  const unitAliases = bookletUnits
    .map(unit => String(unit.alias || '').trim())
    .filter(Boolean);
  const missingUnitAliases = unitAliases.filter(alias => !visitedUnitAliases.has(alias));
  if (unitAliases.length > 0 && missingUnitAliases.length > 0) {
    findings.push({
      code: 'unit_progress_incomplete',
      severity: 'warning',
      label: 'Units fehlen',
      evidence: `${missingUnitAliases.length} von ${unitAliases.length} Unit-Aliasen ohne CURRENT_UNIT_ID`,
      count: missingUnitAliases.length
    });
  }

  let incompleteUnitProgressCount = 0;
  let playerStuckCount = 0;
  bookletUnits.forEach(unit => {
    const logsForUnit = unitLogsByUnit.get(unit.id) || [];
    ['PRESENTATION_PROGRESS', 'RESPONSE_PROGRESS'].forEach(key => {
      const lastProgress = latestLog(logsForUnit.filter(log => log.key === key));
      if (lastProgress && lastProgress.parameter !== 'complete') {
        incompleteUnitProgressCount += 1;
      }
    });

    const playerLoading = logsForUnit.filter(
      log => log.key === 'PLAYER' && log.parameter === 'LOADING'
    ).length;
    const playerRunning = logsForUnit.filter(
      log => log.key === 'PLAYER' && log.parameter === 'RUNNING'
    ).length;
    if (playerLoading > playerRunning) {
      playerStuckCount += 1;
    }
  });
  if (incompleteUnitProgressCount > 0) {
    findings.push({
      code: 'progress_incomplete',
      severity: 'warning',
      label: 'Progress unvollständig',
      evidence: `${incompleteUnitProgressCount} finale Unit-Progress-Werte nicht complete`,
      count: incompleteUnitProgressCount
    });
  }
  if (playerStuckCount > 0) {
    findings.push({
      code: 'player_stuck_loading',
      severity: 'critical',
      label: 'Player hängt',
      evidence: `${playerStuckCount} Unit(s) mit mehr PLAYER=LOADING als PLAYER=RUNNING`,
      count: playerStuckCount
    });
  }
  return findings;
}

export function analyzeBookletEvents(events: BookletEvents): LogAnomalySummary[] {
  return [
    ...bookletFindings(events),
    ...loadingFindings(events),
    ...timeFindings(events),
    ...timerFindings(events),
    ...progressFindings(events)
  ].sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || a.label.localeCompare(b.label));
}
