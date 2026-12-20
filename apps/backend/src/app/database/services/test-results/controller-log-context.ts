import type { BookletLog } from '../../entities/bookletLog.entity';
import type { LogAnomalySummary } from './workspace-test-results.types';

const starts = ['LOADING', 'RUNNING'];
const ends = ['TERMINATED', 'TERMINATED_PAUSED'];
type Event = Pick<BookletLog, 'key' | 'parameter' | 'ts'>;

function controllerEndStatus(events: Event[]): 'missing' | 'earlier' | 'unordered' | undefined {
  const start = events.filter(event => starts.includes(String(event.parameter)));
  if (!start.length) return undefined;
  const end = events.filter(event => ends.includes(String(event.parameter)));
  if (!end.length) return 'missing';
  const latest = (list: Event[]) => list.reduce((max, event) => Math.max(max, Number(event.ts) || 0), 0);
  const dated = (event: Event) => Number(event.ts) > 0;
  if (end.every(dated) && latest(start) > latest(end)) return 'earlier';
  if (start.every(dated) && latest(end) > latest(start)) return undefined;
  return 'unordered';
}

export function controllerEndAnomaly(events: Event[]): LogAnomalySummary | undefined {
  const end = controllerEndStatus(events);
  if (!end) return undefined;
  if (end === 'unordered') {
    return {
      code: 'termination_order_unknown',
      label: 'Endereignis zeitlich nicht zuordenbar',
      evidence: 'Start und Endereignis vorhanden. Ihre zeitliche Reihenfolge ist offen.',
      severity: 'info',
      count: 1
    };
  }
  return {
    code: 'missing_termination',
    label: end === 'missing' ? 'Kein Endereignis protokolliert' :
      'Nach dem letzten Start laut Clientzeit ist kein Ende belegt',
    evidence: end === 'missing' ? 'Im Heftlog steht weder TERMINATED noch TERMINATED_PAUSED.' :
      'Das letzte protokollierte Ende liegt laut Gerätezeit vor dem letzten Start. Die Uhren verschiedener Geräte können voneinander abweichen.',
    severity: 'info',
    count: 1
  };
}

// The export supplies a client timestamp, but no sequence number for ties.
export function controllerErrorEvidence(logs: Event[], errors: Event[]): string {
  const events = logs.filter(event => event.key === 'CURRENT_UNIT_ID' || event.key === 'CONTROLLER');
  if (events.some(event => !(Number(event.ts) > 0))) {
    const datedError = errors.find(error => Number(error.ts) > 0);
    const errorText = datedError ? `CONTROLLER : ERROR bei ${datedError.ts}` : 'CONTROLLER = ERROR gemeldet';
    return `${errorText} · Zeitliche Zuordnung von Fehler, Aufgabe und Folgemeldung offen`;
  }
  // The repository returns events sorted by timestamp.
  const time = Number(errors[errors.length - 1].ts);
  const before = events.filter(event => Number(event.ts) < time && (event.key === 'CURRENT_UNIT_ID' ||
    ['LOADING', 'ERROR', ...ends].includes(String(event.parameter))));
  const after = events.filter(event => Number(event.ts) > time);
  const sameTime = events.filter(event => Number(event.ts) === time);
  const tied = sameTime.some(event => event.key !== 'CONTROLLER' || event.parameter !== 'ERROR');
  const previous = before[before.length - 1];
  const next = after[0];
  const unit = previous?.key === 'CURRENT_UNIT_ID' ? previous.parameter : undefined;
  let previousText = unit ? `Letzte protokollierte Aufgabe: ${unit}` : 'Keine vorherige Aufgabenzuordnung im Lauf';
  if (tied || (previous && before.filter(event => Number(event.ts) === Number(previous.ts)).length > 1)) {
    previousText = 'Aufgabe zum Fehlerzeitpunkt zeitlich nicht zuordenbar';
  }
  let nextText = next ? `Danach: ${next.key} = ${next.parameter}` : 'Keine weitere Controller- oder Navigationsmeldung';
  if (tied || (next && after.filter(event => Number(event.ts) === Number(next.ts)).length > 1)) {
    nextText = 'Reihenfolge der Folgemeldungen offen';
  }
  return [`CONTROLLER : ERROR bei ${time}`, previousText, nextText].join(' · ');
}

export function controllerFindings(logs: BookletLog[]): LogAnomalySummary[] {
  const events = logs.filter(log => log.key === 'CONTROLLER');
  const errors = events.filter(log => log.parameter === 'ERROR');
  const latest = events.reduce((max, event) => Math.max(max, Number(event.ts) || 0), 0);
  const last = new Set(events.filter(event => Number(event.ts) === latest).map(event => event.parameter));
  const unknown = events.some(event => !(Number(event.ts) > 0));
  const findings: LogAnomalySummary[] = [];
  if (errors.length) {
    const unclear = unknown || (last.has('ERROR') && last.size > 1);
    const open = !unclear && last.has('ERROR');
    const historyCode = unclear ? 'controller_error_unclear' : 'controller_error_earlier';
    const historyLabel = unclear ? 'Controller-Fehler zeitlich unklar' : 'Früherer Controller-Fehler';
    findings.push({
      code: open ? 'controller_error' : historyCode,
      severity: open ? 'critical' : 'info',
      label: open ? 'Offener Controller-Fehler' : historyLabel,
      evidence: controllerErrorEvidence(logs, errors),
      count: errors.length
    });
  }
  const end = controllerEndAnomaly(events);
  if (end?.code === 'termination_order_unknown') findings.push(end);
  if (end?.code === 'missing_termination') {
    // Preserve the absence of an end in the history even when an error or
    // pause supersedes the last start. Only a final dated start needs review.
    const needsReview = !unknown && latest > 0 && [...last].every(value => starts.includes(value));
    findings.push(needsReview ? { ...end, label: 'Abschluss offen', severity: 'warning' } :
      { ...end, code: 'end_not_recorded' });
  }
  return findings;
}
