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

export function controllerEndStatusSql(bookletId: string): string {
  return `(SELECT CASE
    WHEN COUNT(*) FILTER (WHERE is_start) = 0 THEN NULL
    WHEN COUNT(*) FILTER (WHERE NOT is_start) = 0 THEN 'missing'
    WHEN BOOL_AND(COALESCE(ts, 0) > 0) FILTER (WHERE NOT is_start)
      AND MAX(ts) FILTER (WHERE is_start) > MAX(ts) FILTER (WHERE NOT is_start) THEN 'missing'
    WHEN BOOL_AND(COALESCE(ts, 0) > 0) FILTER (WHERE is_start)
      AND MAX(ts) FILTER (WHERE NOT is_start) > MAX(ts) FILTER (WHERE is_start) THEN NULL
    ELSE 'unordered' END
    FROM (SELECT ts, parameter IN ('LOADING', 'RUNNING') AS is_start FROM bookletlog
      WHERE bookletid = ${bookletId} AND key = 'CONTROLLER'
        AND parameter IN ('LOADING', 'RUNNING', 'TERMINATED', 'TERMINATED_PAUSED')) boundaries)`;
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
