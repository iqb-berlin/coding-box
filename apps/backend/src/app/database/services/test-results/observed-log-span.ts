type DatedLog = { ts: number | string | null };

export function observedLogSpan(groups: DatedLog[][]): number {
  let first = Infinity;
  let last = 0;
  for (const events of groups) {
    for (const { ts } of events) {
      const time = Number(ts);
      if (!Number.isFinite(time) || time <= 0) continue;
      first = Math.min(first, time);
      last = Math.max(last, time);
    }
  }
  return last > first ? last - first : 0;
}

export function observedLogSpanSql(bookletId: string, visibleUnit: string): string {
  return `(SELECT MAX(ts) - MIN(ts) FROM (
    SELECT ts FROM bookletlog WHERE bookletid = ${bookletId} AND ts > 0
    UNION ALL SELECT ts FROM session WHERE bookletid = ${bookletId} AND ts > 0
    UNION ALL SELECT ul.ts FROM unit u JOIN unitlog ul ON ul.unitid = u.id
      WHERE u.bookletid = ${bookletId} AND ${visibleUnit} AND ul.ts > 0
  ) observed)`;
}
