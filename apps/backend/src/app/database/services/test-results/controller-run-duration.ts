// A controller can resume from PAUSED several times in one run. A new load or
// a terminal event separates runs even when the browser reuses the same booklet.
export function controllerRunDurations(bookletId: string): string {
  return `WITH events AS (
    SELECT parameter, ts, id,
      LAG(parameter) OVER (ORDER BY ts, id) AS previous,
      COUNT(*) OVER (PARTITION BY ts) AS at_timestamp,
      BOOL_OR(ts IS NULL OR ts <= 0) OVER () AS unknown_order
    FROM bookletlog
    WHERE bookletid = ${bookletId} AND key = 'CONTROLLER'
  ), grouped AS (
    SELECT *, SUM(CASE WHEN parameter = 'LOADING'
      OR previous IN ('TERMINATED', 'TERMINATED_PAUSED', 'ERROR') THEN 1 ELSE 0 END)
      OVER (ORDER BY ts, id) AS run
    FROM events
  )
  SELECT CASE WHEN NOT BOOL_OR(unknown_order OR at_timestamp > 1)
    AND NOT BOOL_OR(parameter IS NULL OR parameter NOT IN ('LOADING', 'RUNNING', 'PAUSED', 'TERMINATED', 'TERMINATED_PAUSED')
      OR (parameter = 'PAUSED' AND COALESCE(previous, '') NOT IN ('LOADING', 'RUNNING')))
    AND COUNT(*) FILTER (WHERE parameter = 'RUNNING' AND previous = 'RUNNING') = 0
    AND COUNT(*) FILTER (WHERE parameter = 'RUNNING') > 0
    AND COUNT(*) FILTER (WHERE parameter = 'RUNNING'
      AND (previous IS NULL OR previous <> 'PAUSED')) <= 1
    AND COUNT(*) FILTER (WHERE parameter IN ('TERMINATED', 'TERMINATED_PAUSED')) = 1
    AND (ARRAY_AGG(parameter ORDER BY ts, id))[1] IN ('LOADING', 'RUNNING')
    THEN MAX(ts) - MIN(ts) FILTER (WHERE parameter = 'RUNNING')
    END AS duration_ms
  FROM grouped GROUP BY run`;
}

export function durationCategory(threshold: string): string {
  return `CASE WHEN duration_ms IS NULL THEN 'Unbekannt'
    WHEN duration_ms < ${threshold} THEN 'Kurz' ELSE 'Lang' END`;
}
