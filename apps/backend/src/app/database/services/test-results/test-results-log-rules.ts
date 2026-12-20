import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import type { UnitLog } from '../../entities/unitLog.entity';
import type { LogAnomalyCode, LogAnomalySummary } from './workspace-test-results.types';

import { controllerFindings } from './controller-log-context';
import {
  possibleLastValues, ProgressState, progressStatus, recordProgress
} from './last-log-values';

function timerValues(parameter: string): number[] {
  try {
    const timers: unknown = JSON.parse(parameter);
    if (!timers || typeof timers !== 'object' || Array.isArray(timers)) return [];
    return Object.values(timers).filter(value => typeof value === 'number');
  } catch {
    return [];
  }
}

function hasRemainingTime(parameter: string): boolean {
  return timerValues(parameter).some(value => value > 0);
}

function isServerEvent(log: BookletLog): boolean {
  return log.key === 'CONNECTION' && ['LOST', 'POLLING'].includes(log.parameter);
}

function isStart(value: string) {
  return value === 'LOADING' || value === 'RUNNING';
}

function isTermination(value?: string) {
  return value === 'TERMINATED' || value === 'TERMINATED_PAUSED';
}

function collectControllerState(logs: BookletLog[]) {
  let lastTermination = 0;
  let lastStart = 0;
  let undatedTermination = false;
  let started = false;
  const starts = new Set<number>();
  let duplicateStarts = 0;
  for (const log of logs) {
    if (log.key !== 'CONTROLLER') continue;
    const time = Number(log.ts);
    const start = isStart(log.parameter);
    const end = isTermination(log.parameter);
    if (start) started = true;
    if (!(time > 0)) {
      if (end) undatedTermination = true;
      continue;
    }
    if (log.parameter === 'LOADING') {
      if (starts.has(time)) duplicateStarts += 1;
      starts.add(time);
    }
    if (start) lastStart = Math.max(lastStart, time);
    if (end) lastTermination = Math.max(lastTermination, time);
  }
  return {
    lastTermination,
    undatedTermination,
    ended: lastTermination > lastStart,
    started,
    lastStart,
    loads: starts.size,
    duplicateStarts
  };
}

function collectBookletState(logs: BookletLog[], lastSession: number) {
  const timers: BookletLog[] = [];
  let lastVisit = 0;
  const lastAliases = new Set<string>();
  let lost = 0;
  let invalidTime = 0;
  let debug = 0;
  const visits = new Set<string>();
  for (const log of logs) {
    const value = log.parameter;
    const time = Number(log.ts || 0);
    // Testcenter writes server-side connection state changes with a synthetic zero.
    if (!(time > 0) && !isServerEvent(log)) invalidTime += 1;
    if (log.key === 'command executed' && value?.toLowerCase().includes('debug')) debug += 1;
    if (log.key === 'CONNECTION' && value === 'LOST') lost += 1;
    if (log.key === 'CURRENT_UNIT_ID' && value?.trim()) {
      visits.add(value.trim());
      if (time >= lastVisit) {
        if (time > lastVisit) lastAliases.clear();
        lastVisit = time;
        lastAliases.add(value.trim());
      }
    }
    if (log.key === 'TESTLETS_TIMELEFT') timers.push(log);
  }
  return {
    ...collectControllerState(logs),
    timers,
    lastVisit,
    lastAliases,
    lastSession,
    lost,
    invalidTime,
    debug,
    visits
  };
}

export interface UnitLogState {
  lastLoading?: number;
  loadingBalance: number;
  lastRunning?: number;
  undatedActivity?: boolean;
  shown?: ProgressState;
  answered?: ProgressState;
  invalidTime: number;
  firstStart: number;
  lastEnd: number;
  firstTime: number;
  lastTime: number;
}

function recordUnitEvent(state: UnitLogState, log: UnitLog, time: number) {
  if (log.key === 'PRESENTATION_PROGRESS') state.shown = recordProgress(state.shown, time, log.parameter);
  if (log.key === 'RESPONSE_PROGRESS') state.answered = recordProgress(state.answered, time, log.parameter);
  if (log.key === 'PLAYER' && log.parameter === 'LOADING') state.loadingBalance += 1;
  if (log.key === 'PLAYER' && log.parameter === 'RUNNING') state.loadingBalance -= 1;
  if (time > 0) {
    state.firstTime = Math.min(state.firstTime, time);
    state.lastTime = Math.max(state.lastTime, time);
    if (log.key === 'STARTED') state.firstStart = Math.min(state.firstStart, time);
    if (log.key === 'ENDED') state.lastEnd = Math.max(state.lastEnd, time);
  } else {
    state.invalidTime += 1;
    if ((log.key === 'PLAYER' && log.parameter === 'RUNNING') ||
      log.key === 'PRESENTATION_PROGRESS' || log.key === 'RESPONSE_PROGRESS') {
      state.undatedActivity = true;
    }
    return;
  }
  if (log.key === 'PLAYER') {
    if (log.parameter === 'LOADING') state.lastLoading = Math.max(state.lastLoading || 0, time);
    if (log.parameter === 'RUNNING') state.lastRunning = Math.max(state.lastRunning || 0, time);
  }
}

// Reduce each page immediately. Only the last states and time bounds are needed per unit.
export function collectUnitStates(logs: UnitLog[], states = new Map<number, UnitLogState>()) {
  for (const log of logs) {
    let state = states.get(log.unitid);
    if (!state) {
      state = {
        loadingBalance: 0, invalidTime: 0, firstStart: Infinity, lastEnd: -Infinity, firstTime: Infinity, lastTime: -Infinity
      };
      states.set(log.unitid, state);
    }
    const time = Number(log.ts);
    recordUnitEvent(state, log, time);
  }
  return states;
}

type BookletState = ReturnType<typeof collectBookletState>;
type UnitRef = NonNullable<LogAnomalySummary['units']>[number];

function progressTime(state?: UnitLogState) {
  return Math.max(Number(state?.shown?.ts || 0), Number(state?.answered?.ts || 0));
}

function loadConflict(alias: string | undefined, state: BookletState, time: number, lastProgress: number) {
  if (state.lastStart === state.lastTermination && state.lastStart) return 'Start und Abschluss sind zeitgleich.';
  if (!state.lastStart) return 'Ein zeitlich zuordenbarer Start des Hefts fehlt.';
  if (state.lastTermination === time || lastProgress === time) return 'Zeitgleich wurde ein Abschluss oder Fortschritt gemeldet.';
  if (state.undatedTermination) return 'Ein Abschluss ohne gültige Zeit lässt sich dem Durchlauf nicht sicher zuordnen.';
  if (state.ended) return 'Das Heft war bereits beendet. Danach ist kein neuer Start belegt.';
  if (state.lastStart > time) return 'Nach der Lademeldung wurde das Heft erneut gestartet.';
  if (lastProgress > time) return 'Eine andere Aufgabe meldet danach noch Fortschritt.';
  if (state.lastSession > Math.max(state.lastStart, state.lastVisit)) return 'Die letzte Sitzung beginnt nach dem letzten Start und Aufgabenaufruf.';
  if (state.lastVisit >= state.lastStart && state.lastAliases.size > 1) return 'Zeitgleiche Aufrufe verschiedener Aufgaben.';
  if (alias && state.lastVisit >= state.lastStart && !state.lastAliases.has(alias)) {
    return 'Der letzte Aufgabenaufruf gehört zu einer anderen Aufgabe.';
  }
  return undefined;
}

function classifyLoad(ref: UnitRef, alias: string | undefined, current: UnitLogState | undefined, state: BookletState, lastProgress: number) {
  const time = current?.lastLoading;
  if (!time || (current.lastRunning || 0) > time) return undefined;
  if (Math.max(state.lastTermination, state.lastVisit, progressTime(current)) > time) return undefined;
  if (current.undatedActivity) return { ...ref, reason: 'Eine Lauf- oder Fortschrittsmeldung hat keine gültige Zeit.' };
  // A visit and its own player start commonly share a timestamp. Cross-source
  // events at that instant cannot be ordered reliably.
  const reason = current.lastRunning === time ? 'Der Player meldet zeitgleich einen laufenden Zustand.' :
    loadConflict(alias, state, time, lastProgress);
  return reason ? { ...ref, reason } : ref;
}

function unitReference(unit: Unit) {
  const alias = (unit.name ?? unit.alias)?.trim();
  return { alias, ref: { id: unit.id, name: alias || String(unit.id) } };
}

function collectUnitCounts(units: Unit[], states: Map<number, UnitLogState>, state: BookletState) {
  let invalidTime = state.invalidTime;
  const missingAlias: UnitRef[] = [];
  const missingProgress: UnitRef[] = [];
  const unclearProgress: UnitRef[] = [];
  const presentation: UnitRef[] = [];
  const response: UnitRef[] = [];
  const excess: UnitRef[] = [];
  const pending: UnitRef[] = [];
  const unclear: UnitRef[] = [];
  const lastProgress = units.reduce((max, unit) => Math.max(max, progressTime(states.get(unit.id))), 0);
  for (const unit of units) {
    const { alias, ref } = unitReference(unit);
    if (alias && !state.visits.has(alias)) missingAlias.push(ref);
    const current = states.get(unit.id);
    const shown = progressStatus(current?.shown);
    const answered = progressStatus(current?.answered);
    invalidTime += current?.invalidTime || 0;
    if (shown === 'partial') presentation.push(ref);
    if (answered === 'partial') response.push(ref);
    if (current && current.loadingBalance > 0) excess.push(ref);
    if (shown === 'unclear' || answered === 'unclear') unclearProgress.push(ref);
    if (!shown || !answered) missingProgress.push(ref);
    const load = classifyLoad(ref, alias, current, state, lastProgress);
    if (load?.reason) unclear.push(load);
    else if (load) pending.push(load);
  }
  return {
    pending, unclear, excess, invalidTime, missingAlias, presentation, response, missingProgress, unclearProgress
  };
}

// Only unresolved states drive the review list. Other findings explain the history.
export function evaluateLogStates(
  logs: BookletLog[],
  units: Unit[],
  unitLogs: Map<number, UnitLogState>,
  startThreshold: number,
  sessions: { ts: number | null }[] = []
): LogAnomalySummary[] {
  const findings: LogAnomalySummary[] = [];
  const info = (code: LogAnomalyCode, label: string, evidence: string, occurrences: number | UnitRef[] = 1) => {
    const count = Array.isArray(occurrences) ? occurrences.length : occurrences;
    if (count > 0) {
      findings.push({
        code,
        severity: 'info',
        label,
        evidence,
        count,
        units: Array.isArray(occurrences) ? occurrences : undefined
      });
    }
  };
  const lastSession = sessions.reduce((last, item) => Math.max(last, Number(item.ts || 0)), 0);
  const state = collectBookletState(logs, lastSession);
  const {
    timers, started, loads, lost, debug
  } = state;
  findings.push(...controllerFindings(logs));
  if (!logs.length) {
    const noLogs = !sessions.length && !units.some(unit => unitLogs.has(unit.id));
    findings.push({
      code: 'booklet_logs_missing',
      severity: 'info',
      label: 'Heftprotokoll fehlt',
      evidence: 'Kein Heftprotokoll vorhanden. Import und Zuordnung prüfen. Der Abschluss ist nicht beurteilbar.',
      count: 1,
      noLogs
    });
    if (noLogs) return findings;
  }
  if (logs.length && !started) info('orphan_logs', 'Protokoll ohne Start', 'Kein Controller-Start im Testheftprotokoll.');
  info('duplicate_start', 'Zeitgleiche Startmeldungen', 'Weitere Startmeldungen zum selben Zeitpunkt zählen nicht als eigener Start.', state.duplicateStarts);
  if (loads >= startThreshold) info('repeated_start', 'Mehrere Startmeldungen', `${loads} Startmeldungen zu unterschiedlichen Zeitpunkten.`, loads);
  if (timers.length && possibleLastValues(timers).every(hasRemainingTime)) {
    info('timer_left_on_exit', 'Restzeit beim letzten Stand', 'Mindestens ein Timer hat zuletzt noch Restzeit.');
  }
  if (timers.some(log => hasRemainingTime(log.parameter)) && !timers.some(log => timerValues(log.parameter).includes(0))) {
    info('timer_zero_not_recorded', 'Kein Timerstand null protokolliert', 'Ein positiver Wert und kein Nullwert sind protokolliert.');
  }
  info('connection_lost', 'LOST gemeldet', 'Ein LOST allein belegt keinen Netzausfall.', lost);
  info('debug_command', 'Debug-Befehl', 'Debug-Befehl ausgeführt.', debug);

  const {
    pending, unclear, excess, invalidTime, missingAlias, presentation, response, missingProgress, unclearProgress
  } =
    collectUnitCounts(units, unitLogs, state);
  if (pending.length) {
    findings.push({
      code: 'player_stuck_loading',
      severity: 'critical',
      label: 'Player-Start offen',
      evidence: 'Die Aufgabe meldet Laden. Fortschritt, ein weiterer Aufgabenaufruf oder ein Abschluss danach fehlen. Aufgabenprotokoll prüfen.',
      count: pending.length,
      units: pending
    });
  }
  if (unclear.length) {
    findings.push({
      code: 'player_run_unclear',
      severity: 'info',
      label: 'Zuordnung zum Durchlauf prüfen',
      evidence: 'Lademeldung ohne eindeutigen Durchlauf. Sitzung, Aufgabenaufruf, Fortschritt und Abschluss zeitlich vergleichen.',
      count: unclear.length,
      units: unclear
    });
  }
  info('timestamp_zero', 'Zeitstempel fehlt', state.undatedTermination ?
    'Ein Abschluss hat keine gültige Zeit. Die Reihenfolge von Start und Abschluss ist unklar.' :
    'Einträge ohne verwertbare Clientzeit.', invalidTime);
  info('player_loading_exceeds_running', 'Mehr Lade- als Bereitschaftsmeldungen', 'Mehr PLAYER=LOADING als PLAYER=RUNNING.', excess);
  info('navigation_not_recorded', 'Navigationsmeldung fehlt', 'Kein passender Eintrag CURRENT_UNIT_ID.', missingAlias);
  info('presentation_incomplete', 'Darstellung unvollständig', 'Letzter Darstellungsfortschritt ist nicht vollständig.', presentation);
  info('response_incomplete', 'Antwortfortschritt unvollständig', 'Letzter Antwortfortschritt ist nicht vollständig.', response);
  info('progress_unclear', 'Fortschrittsangabe unklar', 'Letzte Fortschrittsmeldungen sind widersprüchlich oder unbekannt.', unclearProgress);
  info('progress_missing', 'Fortschrittsangabe fehlt', 'Darstellungs- oder Antwortfortschritt fehlt im Protokoll.', missingProgress);
  return findings;
}

const groups: Record<string, string[]> = {
  all: ['any'],
  connection: ['connection_lost'],
  timer: ['timer_left_on_exit', 'timer_zero_not_recorded'],
  last_timer_value_positive: ['timer_left_on_exit'],
  timer_never_finished: ['timer_zero_not_recorded'],
  unit_progress_incomplete: ['navigation_not_recorded'],
  last_progress_some_or_none: ['presentation_incomplete', 'response_incomplete'],
  controller_errors: ['controller_error', 'controller_error_earlier', 'controller_error_unclear'],
  focus: ['focus_lost_long', 'focus_interval_open'],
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
  if (findings[0].noLogs) return filters.has('booklet_logs_missing');
  return filters.has('any') || filters.has(highest) ||
    (filters.has('review') && highest !== 'info') ||
    findings.some(item => filters.has(item.code) || (filters.has('context') && item.severity === 'info'));
}
