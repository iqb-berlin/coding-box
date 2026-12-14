import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import type { UnitLog } from '../../entities/unitLog.entity';
import type { LogAnomalyCode, LogAnomalySummary } from './workspace-test-results.types';

type Event = Pick<BookletLog, 'id' | 'ts' | 'key' | 'parameter'>;

function latest<T extends Event>(current: T | undefined, entry: T): T {
  if (!current) return entry;
  const delta = Number(entry.ts || 0) - Number(current.ts || 0);
  return delta > 0 || (delta === 0 && Number(entry.id) > Number(current.id)) ? entry : current;
}

function hasRemainingTime(parameter: string): boolean {
  try {
    const timers: unknown = JSON.parse(parameter);
    return !!timers && typeof timers === 'object' && !Array.isArray(timers) &&
      Object.values(timers).some(value => typeof value === 'number' && value > 0);
  } catch {
    return false;
  }
}

function isServerEvent(log: BookletLog): boolean {
  return log.key === 'CONNECTION' && ['LOST', 'POLLING'].includes(log.parameter);
}

function collectBookletState(logs: BookletLog[]) {
  let controller: BookletLog | undefined;
  let timer: BookletLog | undefined;
  let lastVisit = 0;
  let lastTermination = 0;
  let started = false;
  let loads = 0;
  let errors = 0;
  let lost = 0;
  let invalidTime = 0;
  const debug = logs.filter(log => log.key === 'command executed' && log.parameter?.toLowerCase().includes('debug')).length;
  const visits = new Set<string>();
  for (const log of logs) {
    const value = log.parameter;
    const time = Number(log.ts || 0);
    // Testcenter writes server-side connection state changes with a synthetic zero.
    if (!time && !isServerEvent(log)) invalidTime += 1;
    if (log.key === 'CONTROLLER') {
      controller = latest(controller, log);
      if (value === 'ERROR') errors += 1;
      if (value === 'LOADING') loads += 1;
      if (['LOADING', 'RUNNING'].includes(value)) started = true;
      if (['TERMINATED', 'TERMINATED_PAUSED'].includes(value)) {
        lastTermination = Math.max(lastTermination, time);
      }
    }
    if (log.key === 'CONNECTION' && value === 'LOST') lost += 1;
    if (log.key === 'CURRENT_UNIT_ID' && value?.trim()) {
      visits.add(value.trim());
      lastVisit = Math.max(lastVisit, time);
    }
    if (log.key === 'TESTLETS_TIMELEFT') timer = latest(timer, log);
  }

  return {
    controller, timer, lastVisit, lastTermination, started, loads, errors, lost, invalidTime, debug, visits
  };
}

function collectUnitState(logs: UnitLog[]) {
  let invalidTime = 0;
  let player: UnitLog | undefined;
  let shown: UnitLog | undefined;
  let answered: UnitLog | undefined;
  for (const log of logs) {
    if (!Number(log.ts)) invalidTime += 1;
    if (log.key === 'PLAYER' && (log.parameter === 'LOADING' || log.parameter === 'RUNNING')) {
      player = latest(player, log);
    }
    if (log.key === 'PRESENTATION_PROGRESS') shown = latest(shown, log);
    if (log.key === 'RESPONSE_PROGRESS') answered = latest(answered, log);
  }
  return {
    player, shown, answered, invalidTime
  };
}

function collectUnitCounts(units: Unit[], unitLogs: Map<number, UnitLog[]>, state: ReturnType<typeof collectBookletState>) {
  let invalidTime = state.invalidTime;
  let missingAlias = 0;
  let missingProgress = 0;
  let presentation = 0;
  let response = 0;
  let pending = 0;
  for (const unit of units) {
    const alias = unit.alias?.trim();
    if (alias && !state.visits.has(alias)) missingAlias += 1;
    const {
      player, shown, answered, invalidTime: missingTime
    } = collectUnitState(unitLogs.get(unit.id) || []);
    invalidTime += missingTime;
    if (shown && shown.parameter !== 'complete') presentation += 1;
    if (answered && answered.parameter !== 'complete') response += 1;
    if (!shown || !answered) missingProgress += 1;
    const lastActivity = Math.max(state.lastVisit, state.lastTermination, Number(shown?.ts || 0), Number(answered?.ts || 0));
    if (player?.parameter === 'LOADING' && Number(player.ts) > 0 && lastActivity <= Number(player.ts)) pending += 1;
  }
  return {
    pending, invalidTime, missingAlias, presentation, response, missingProgress
  };
}

// Only unresolved states drive the review list. Other findings explain the history.
export function evaluateLogStates(
  logs: BookletLog[],
  units: Unit[],
  unitLogs: Map<number, UnitLog[]>,
  startThreshold: number
): LogAnomalySummary[] {
  const findings: LogAnomalySummary[] = [];
  const info = (code: LogAnomalyCode, label: string, evidence: string, count = 1) => {
    if (count > 0) {
      findings.push({
        code, severity: 'info', label, evidence, count
      });
    }
  };
  const state = collectBookletState(logs);
  const {
    controller, timer, started, loads, errors, lost, debug
  } = state;
  if (controller?.parameter === 'ERROR') {
    findings.push({
      code: 'controller_error',
      severity: 'critical',
      label: 'Offener Controller-Fehler',
      evidence: 'Letzter Controller-Status ist ERROR.',
      count: 1
    });
  } else {
    info('controller_error_earlier', 'Früherer Controller-Fehler', 'Nach ERROR wurde ein weiterer Controller-Status protokolliert.', errors);
    if (controller?.parameter === 'RUNNING' || controller?.parameter === 'LOADING') {
      findings.push({
        code: 'missing_termination',
        severity: 'warning',
        label: 'Abschluss offen',
        evidence: `Letzter Controller-Status ist ${controller.parameter}. Ein späterer Abschluss fehlt.`,
        count: 1
      });
    }
  }
  if (logs.length && !started) info('orphan_logs', 'Protokoll ohne Start', 'Kein Controller-Start im Testheftprotokoll.');
  if (loads >= startThreshold) info('repeated_start', 'Mehrfach gestartet', `${loads} Startmeldungen des Controllers.`, loads);
  if (timer && hasRemainingTime(timer.parameter)) {
    info('timer_left_on_exit', 'Restzeit beim letzten Stand', 'Mindestens ein Timer hat zuletzt noch Restzeit.');
  }
  info('connection_lost', 'Verbindungsunterbrechung', 'Die Verbindung wurde als unterbrochen gemeldet.', lost);
  info('debug_command', 'Debug-Befehl', 'Debug-Befehl ausgeführt.', debug);

  const {
    pending, invalidTime, missingAlias, presentation, response, missingProgress
  } =
    collectUnitCounts(units, unitLogs, state);
  if (pending) {
    findings.push({
      code: 'player_stuck_loading',
      severity: 'critical',
      label: 'Player-Start offen',
      evidence: 'Zuletzt LOADING ohne späteren Fortschritt, weiteren Aufgabenaufruf oder Abschluss.',
      count: pending
    });
  }
  info('timestamp_zero', 'Zeitstempel fehlt', 'Einträge ohne verwertbare Clientzeit.', invalidTime);
  info('unit_progress_incomplete', 'Aufgabenaufruf fehlt', 'Kein passender Eintrag CURRENT_UNIT_ID.', missingAlias);
  info('presentation_incomplete', 'Darstellung unvollständig', 'Letzter Darstellungsfortschritt ist nicht vollständig.', presentation);
  info('response_incomplete', 'Antwortfortschritt unvollständig', 'Letzter Antwortfortschritt ist nicht vollständig.', response);
  info('progress_missing', 'Fortschrittsangabe fehlt', 'Darstellungs- oder Antwortfortschritt fehlt im Protokoll.', missingProgress);
  return findings;
}

const groups: Record<string, string[]> = {
  all: ['any'],
  connection: ['connection_lost'],
  timer: ['timer_left_on_exit'],
  timer_never_finished: ['timer_left_on_exit'],
  focus: ['focus_lost_long'],
  debug: ['debug_command'],
  reloads: ['repeated_start'],
  span: ['session_span_long'],
  progress_incomplete: ['presentation_incomplete', 'response_incomplete'],
  incomplete: ['warning'],
  technical: ['context']
};

export function expandLogFilters(filters: string[]): Set<string> {
  return new Set(filters.flatMap(filter => {
    const key = filter.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(groups, key) ? groups[key] : [key];
  }));
}

// The highest priority wins once per booklet. Individual codes may overlap.
export function matchesLogFilters(findings: LogAnomalySummary[], filters: Set<string>): boolean {
  const highest = findings[0]?.severity;
  if (!highest) return false;
  return filters.has('any') || filters.has(highest) ||
    (filters.has('review') && highest !== 'info') ||
    findings.some(item => filters.has(item.code) || (filters.has('context') && item.severity === 'info'));
}
