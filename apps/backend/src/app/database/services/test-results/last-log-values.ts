// An undated entry and all entries at the latest timestamp can each be last.
export function possibleLastValues(events: { ts: number; parameter: string }[]): string[] {
  const latest = events.reduce((max, event) => Math.max(max, Number(event.ts) || 0), 0);
  return events.filter(event => !(Number(event.ts) > 0) || Number(event.ts) === latest)
    .map(event => String(event.parameter ?? ''));
}

export function allLastValuesMatchSql(source: string, predicate: string): string {
  return `(SELECT BOOL_AND(${predicate}) FROM (
    SELECT parameter, ts, MAX(ts) OVER () AS latest FROM ${source}
  ) candidates WHERE COALESCE(ts, 0) <= 0 OR ts = latest)`;
}

export function lastIncompleteProgressSql(bookletId: string, visibleUnit: string): string {
  return `EXISTS (
    SELECT 1 FROM (
      SELECT ul.unitid, ul.key, ul.ts, ul.parameter,
        MAX(ul.ts) OVER (PARTITION BY ul.unitid, ul.key) AS latest
      FROM unit u JOIN unitlog ul ON ul.unitid = u.id
      WHERE u.bookletid = ${bookletId} AND ${visibleUnit}
        AND ul.key IN ('PRESENTATION_PROGRESS', 'RESPONSE_PROGRESS')
    ) progress
    WHERE COALESCE(ts, 0) <= 0 OR ts = latest
    GROUP BY unitid, key
    HAVING BOOL_AND(COALESCE(parameter, '') IN ('none', 'some'))
  )`;
}
