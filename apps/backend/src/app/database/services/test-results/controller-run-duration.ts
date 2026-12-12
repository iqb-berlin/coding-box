// A controller can resume from PAUSED several times in one run. A new load or
// a terminal event separates runs even when the browser reuses the same booklet.
// Distinct states at one timestamp form an unknown moment. If all are boundaries,
// a subsequent RUNNING starts a measurable interval in either ordering.
export function controllerRunDurations(bookletId: string): string {
  return `WITH distinct_events AS (
    SELECT DISTINCT ts, parameter FROM bookletlog
    WHERE bookletid = ${bookletId} AND key = 'CONTROLLER'
      -- Elapsed time includes pauses. Only dated pauses can identify a resume.
      AND (ts > 0 OR parameter IS DISTINCT FROM 'PAUSED')
  ), simultaneous AS (
    SELECT *, COUNT(*) OVER (PARTITION BY ts) AS moment_size FROM distinct_events
  ), moments AS (
    SELECT ts, CASE WHEN COUNT(*) = 1 THEN MIN(parameter) END AS parameter,
      BOOL_AND(COALESCE(parameter IN ('LOADING', 'TERMINATED', 'TERMINATED_PAUSED', 'ERROR'), FALSE)) AS boundaries_only,
      COUNT(*) > 1 AS tied
    -- A pause at the same instant as another state adds no elapsed time.
    FROM simultaneous WHERE moment_size = 1 OR parameter IS DISTINCT FROM 'PAUSED'
    GROUP BY ts
  ), events AS (
    SELECT *, LAG(parameter) OVER (ORDER BY ts) AS previous,
      LAG(boundaries_only AND tied) OVER (ORDER BY ts) AS follows_tied_boundaries,
      BOOL_OR(ts IS NULL OR ts <= 0) OVER () AS unknown_order
    FROM moments
  ), grouped AS (
    SELECT *, SUM(CASE WHEN parameter = 'LOADING'
      OR previous IN ('TERMINATED', 'TERMINATED_PAUSED', 'ERROR')
      OR follows_tied_boundaries THEN 1 ELSE 0 END)
      OVER (ORDER BY ts) AS run
    FROM events
  )
  SELECT CASE WHEN NOT BOOL_OR(unknown_order OR tied)
    AND NOT BOOL_OR(parameter IS NULL OR parameter NOT IN ('LOADING', 'RUNNING', 'PAUSED', 'TERMINATED', 'TERMINATED_PAUSED')
      OR (parameter = 'PAUSED' AND COALESCE(previous, '') NOT IN ('LOADING', 'RUNNING')))
    AND COUNT(*) FILTER (WHERE parameter = 'RUNNING' AND previous = 'RUNNING') = 0
    AND COUNT(*) FILTER (WHERE parameter = 'RUNNING') > 0
    AND COUNT(*) FILTER (WHERE parameter = 'RUNNING'
      AND (previous IS NULL OR previous <> 'PAUSED')) <= 1
    AND COUNT(*) FILTER (WHERE parameter IN ('TERMINATED', 'TERMINATED_PAUSED')) = 1
    AND (ARRAY_AGG(parameter ORDER BY ts))[1] IN ('LOADING', 'RUNNING')
    THEN MAX(ts) - MIN(ts) FILTER (WHERE parameter = 'RUNNING')
    END AS duration_ms
  FROM grouped GROUP BY run`;
}

export function durationCategory(threshold: string): string {
  return `CASE WHEN duration_ms IS NULL THEN 'Unbekannt'
    WHEN duration_ms < ${threshold} THEN 'Kurz' ELSE 'Lang' END`;
}
