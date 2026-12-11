import type { BookletLog } from '../../entities/bookletLog.entity';

const boundaries = ['LOADING', 'ERROR', 'TERMINATED', 'TERMINATED_PAUSED'];

// Opposing signals at the same timestamp cannot establish which state followed.
export function longestFocusInterval(logs: BookletLog[]): number {
  const events = new Map<number, Set<string>>();
  for (const log of logs) {
    const boundary = log.key === 'CONTROLLER' && boundaries.includes(log.parameter);
    if (!boundary && !(log.key === 'FOCUS' && ['HAS', 'HAS_NOT'].includes(log.parameter))) continue;
    const time = Number(log.ts);
    if (!(time > 0)) {
      // A repeated loss cannot shorten a dated interval or start a measurable one.
      if (!boundary && log.parameter === 'HAS_NOT') continue;
      return 0;
    }
    const signals = events.get(time) || new Set<string>();
    signals.add(boundary ? 'boundary' : log.parameter);
    events.set(time, signals);
  }
  let lostAt = 0;
  let longest = 0;
  for (const [time, signals] of events) { // repository order is ascending client time
    if (signals.size > 1 || signals.has('boundary')) lostAt = 0;
    else if (signals.has('HAS_NOT')) lostAt ||= time;
    else {
      if (lostAt) longest = Math.max(longest, time - lostAt);
      lostAt = 0;
    }
  }
  return longest;
}

export function focusIntervalSql(bookletId: string, threshold: number): string {
  return `EXISTS (WITH signals AS (
    SELECT ts, CASE WHEN key = 'CONTROLLER' THEN 'boundary' ELSE parameter END AS signal
    FROM bookletlog WHERE bookletid = ${bookletId} AND ((key = 'FOCUS' AND parameter IN ('HAS', 'HAS_NOT'))
      OR (key = 'CONTROLLER' AND parameter IN ('LOADING', 'ERROR', 'TERMINATED', 'TERMINATED_PAUSED')))
  ), moments AS (
    SELECT ts, CASE WHEN COUNT(DISTINCT signal) = 1 THEN MIN(signal) ELSE 'boundary' END AS signal
    FROM signals WHERE ts > 0 OR signal <> 'HAS_NOT' GROUP BY ts
  ), intervals AS (
    SELECT *, COUNT(*) FILTER (WHERE signal <> 'HAS_NOT') OVER (
      ORDER BY ts ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS interval_id FROM moments
  )
  SELECT 1 FROM intervals WHERE NOT EXISTS (SELECT 1 FROM moments WHERE COALESCE(ts, 0) <= 0)
    GROUP BY interval_id HAVING MAX(ts) FILTER (WHERE signal = 'HAS')
      - MIN(ts) FILTER (WHERE signal = 'HAS_NOT') >= ${threshold})`;
}
