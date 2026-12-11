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
