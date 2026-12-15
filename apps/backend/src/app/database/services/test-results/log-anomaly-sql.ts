import type { ResolvedWorkspaceExclusions } from '../workspace/workspace-exclusion-query.util';
import { LogAnomalyCode, LogAnomalySqlFragment, LogAnomalyThresholds } from './workspace-test-results.types';
import { missingUnitVisitsSql, unitVisibilitySql } from './unit-progress-sql';

interface FilterContext {
  thresholds: LogAnomalyThresholds;
  exclusions?: ResolvedWorkspaceExclusions;
  parameterPrefix: string;
}

type Predicate = (context: FilterContext) => LogAnomalySqlFragment | string;

// Imported booklet timestamps describe insertion, not time spent in the test.
// Only positive log and session timestamps contribute to time-based findings.
const eventTimes = `
  SELECT ts FROM bookletlog WHERE bookletid = "bookletEntity"."id" AND ts > 0
  UNION ALL
  SELECT ts FROM session WHERE bookletid = "bookletEntity"."id" AND ts > 0
`;

const predicates: Record<LogAnomalyCode, Predicate> = {
  controller_error: () => `EXISTS (
      SELECT 1 FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
        AND bl.key = 'CONTROLLER'
        AND bl.parameter = 'ERROR'
    )`,
  missing_termination: () => `EXISTS (
      SELECT 1 FROM bookletlog bl_started
      WHERE bl_started.bookletid = "bookletEntity"."id"
        AND bl_started.key = 'CONTROLLER'
        AND bl_started.parameter IN ('LOADING', 'RUNNING')
    )
    AND NOT EXISTS (
      SELECT 1 FROM bookletlog bl_terminated
      WHERE bl_terminated.bookletid = "bookletEntity"."id"
        AND bl_terminated.key = 'CONTROLLER'
        AND bl_terminated.parameter = 'TERMINATED'
    )`,
  connection_lost: () => `EXISTS (
      SELECT 1 FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
        AND bl.key = 'CONNECTION'
        AND bl.parameter = 'LOST'
    )`,
  timestamp_zero: ({ exclusions, parameterPrefix }) => {
    const unitVisibility = unitVisibilitySql(
      'u.name',
      exclusions,
      `${parameterPrefix}TimestampZero`
    );
    return {
      sql: `EXISTS (
      SELECT 1 FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
        AND COALESCE(bl.ts, 0) = 0
    )
    OR EXISTS (
      SELECT 1 FROM unit u
      JOIN unitlog ul ON ul.unitid = u.id
      WHERE u.bookletid = "bookletEntity"."id"
        AND ${unitVisibility.sql}
        AND COALESCE(ul.ts, 0) = 0
    )`,
      params: unitVisibility.params
    };
  },
  player_stuck_loading: ({ exclusions, parameterPrefix }) => {
    const unitVisibility = unitVisibilitySql(
      'u.name',
      exclusions,
      `${parameterPrefix}PlayerLoading`
    );
    return {
      sql: `EXISTS (
      SELECT 1 FROM unit u
      JOIN unitlog ul ON ul.unitid = u.id
      WHERE u.bookletid = "bookletEntity"."id"
        AND ${unitVisibility.sql}
        AND ul.key = 'PLAYER' AND ul.parameter IN ('LOADING', 'RUNNING')
      GROUP BY u.id
      HAVING COUNT(*) FILTER (WHERE ul.parameter = 'LOADING')
           > COUNT(*) FILTER (WHERE ul.parameter = 'RUNNING')
    )`,
      params: unitVisibility.params
    };
  },
  repeated_start: ({ thresholds }) => `(SELECT COUNT(*)
      FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
        AND bl.key = 'CONTROLLER'
        AND bl.parameter = 'LOADING'
    ) >= ${Math.ceil(thresholds.repeatedStartThreshold)}`,
  long_loading: ({ thresholds, exclusions, parameterPrefix }) => {
    const unitVisibility = unitVisibilitySql(
      'u.name',
      exclusions,
      `${parameterPrefix}LongLoading`
    );
    return {
      sql: `EXISTS (
      SELECT 1 FROM session s
      WHERE s.bookletid = "bookletEntity"."id"
        AND COALESCE(s.loadcompletems, 0) >= ${Math.ceil(thresholds.longLoadingThresholdMs)}
    )
    OR EXISTS (
      SELECT 1
      FROM unit u
      JOIN unitlog ul ON ul.unitid = u.id
      WHERE u.bookletid = "bookletEntity"."id"
        AND ${unitVisibility.sql} AND ul.key IN ('STARTED', 'ENDED')
      GROUP BY u.id
      HAVING MAX(ul.ts) FILTER (WHERE ul.key = 'ENDED')
           - MIN(ul.ts) FILTER (WHERE ul.key = 'STARTED') >= ${Math.ceil(thresholds.longLoadingThresholdMs)}
    )`,
      params: unitVisibility.params
    };
  },
  timer_left_on_exit: () => `EXISTS (
      SELECT 1 FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
        AND bl.key = 'TESTLETS_TIMELEFT'
        AND bl.id = (
          SELECT bl_last.id
          FROM bookletlog bl_last
          WHERE bl_last.bookletid = "bookletEntity"."id"
            AND bl_last.key = 'TESTLETS_TIMELEFT'
          ORDER BY bl_last.ts DESC NULLS LAST, bl_last.id DESC
          LIMIT 1
        )
        AND COALESCE(bl.parameter, '') ~ ':[[:space:]]*(0\\.[0-9]*[1-9]|[1-9][0-9]*(\\.[0-9]+)?)'
    )`,
  timer_never_finished: () => `EXISTS (
      SELECT 1 FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
        AND bl.key = 'TESTLETS_TIMELEFT'
        AND COALESCE(bl.parameter, '') ~ ':[[:space:]]*(0\\.[0-9]*[1-9]|[1-9][0-9]*(\\.[0-9]+)?)'
    )
    AND NOT EXISTS (
      SELECT 1 FROM bookletlog bl_zero
      WHERE bl_zero.bookletid = "bookletEntity"."id"
        AND bl_zero.key = 'TESTLETS_TIMELEFT'
        AND COALESCE(bl_zero.parameter, '') ~ ':[[:space:]]*0(\\.0+)?([,}])'
    )`,
  focus_lost_long: ({ thresholds }) => `EXISTS (
      SELECT 1 FROM bookletlog bl_lost
      WHERE bl_lost.bookletid = "bookletEntity"."id"
        AND bl_lost.key = 'FOCUS'
        AND bl_lost.parameter = 'HAS_NOT' AND bl_lost.ts > 0
        AND (
          COALESCE(
            (
              SELECT bl_has.ts
              FROM bookletlog bl_has
              WHERE bl_has.bookletid = bl_lost.bookletid
                AND bl_has.key = 'FOCUS'
                AND bl_has.parameter = 'HAS'
                AND (
                  bl_has.ts > bl_lost.ts
                  OR (bl_has.ts = bl_lost.ts AND bl_has.id > bl_lost.id)
                )
              ORDER BY bl_has.ts ASC NULLS LAST, bl_has.id ASC
              LIMIT 1
            ),
            (
              SELECT MAX(times.ts) FROM (${eventTimes}) times
            ),
            bl_lost.ts
          ) - bl_lost.ts
        ) >= ${Math.ceil(thresholds.focusLostThresholdMs)}
    )`,
  unit_progress_incomplete: ({ exclusions, parameterPrefix }) => (
    missingUnitVisitsSql(exclusions, `${parameterPrefix}UnitProgressMissing`)
  ),
  progress_incomplete: ({ exclusions, parameterPrefix }) => {
    const unitVisibility = unitVisibilitySql(
      'u.name',
      exclusions,
      `${parameterPrefix}ProgressIncomplete`
    );
    return {
      sql: `EXISTS (
      SELECT 1 FROM unit u
      JOIN unitlog ul ON ul.unitid = u.id
      WHERE u.bookletid = "bookletEntity"."id"
        AND ${unitVisibility.sql}
        AND ul.key IN ('PRESENTATION_PROGRESS', 'RESPONSE_PROGRESS')
        AND ul.id = (
          SELECT ul_last.id
          FROM unitlog ul_last
          WHERE ul_last.unitid = ul.unitid
            AND ul_last.key = ul.key
          ORDER BY ul_last.ts DESC NULLS LAST, ul_last.id DESC
          LIMIT 1
        )
        AND COALESCE(ul.parameter, '') <> 'complete'
    )`,
      params: unitVisibility.params
    };
  },
  debug_command: () => `EXISTS (
      SELECT 1 FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
        AND bl.key = 'command executed'
        AND COALESCE(bl.parameter, '') ILIKE '%debug%'
    )`,
  session_span_long: ({ thresholds }) => `EXISTS (
      SELECT 1 FROM (${eventTimes}) times
      HAVING MAX(times.ts) - MIN(times.ts) >= ${Math.ceil(thresholds.sessionSpanThresholdMs)}
    )`,
  orphan_logs: () => `EXISTS (
      SELECT 1 FROM bookletlog bl
      WHERE bl.bookletid = "bookletEntity"."id"
    )
    AND NOT EXISTS (
      SELECT 1 FROM bookletlog bl_started
      WHERE bl_started.bookletid = "bookletEntity"."id"
        AND bl_started.key = 'CONTROLLER'
        AND bl_started.parameter IN ('LOADING', 'RUNNING')
    )`
};

export const logAnomalyCodes = Object.keys(predicates) as LogAnomalyCode[];

export function logAnomalyFilter(code: LogAnomalyCode, context: FilterContext): LogAnomalySqlFragment {
  const predicate = predicates[code](context);
  return typeof predicate === 'string' ? { sql: predicate, params: {} } : predicate;
}
