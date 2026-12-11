import {
  Inject,
  Injectable, Logger
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  ObjectLiteral,
  Repository,
  SelectQueryBuilder
} from 'typeorm';
import { controllerEndAnomaly, controllerEndStatusSql, controllerErrorEvidence } from './controller-log-context';
import { longestFocusInterval, focusIntervalSql } from './focus-log-interval';
import { allLastValuesMatchSql, possibleLastValues } from './last-log-values';
import { hasBookletLogsSql } from './booklet-visit-status';
import { Booklet } from '../../entities/booklet.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import {
  ResolvedWorkspaceExclusions,
  WorkspaceExclusionService,
  isExcludedByResolvedExclusions,
  normalizeExclusionBookletId,
  normalizeExclusionUnitId
} from '../workspace/workspace-exclusion.service';
import { applyIgnoredBookletsToQuery } from './test-results.util';
import {
  LogAnomalyCode, LogAnomalyDashboardSummary, LogAnomalyDetailRow, LogAnomalyDetailsResponse, LogAnomalySessionRow, LogAnomalySeverity, LogAnomalySqlFragment, LogAnomalySummary, LogAnomalyThresholds
} from './workspace-test-results.types';

@Injectable()
export class TestResultsAnomaliesService {
  private readonly logger = new Logger('WorkspaceTestResultsService');
  private static readonly logAnomalyQueryBatchSize = 1000;

  constructor(
    @InjectRepository(Unit)
    private unitRepository: Repository<Unit>,
    @InjectRepository(Booklet)
    private bookletRepository: Repository<Booklet>,
    @InjectRepository(BookletLog)
    private bookletLogRepository: Repository<BookletLog>,
    @InjectRepository(Session)
    private sessionRepository: Repository<Session>,
    @InjectRepository(UnitLog)
    private unitLogRepository: Repository<UnitLog>,
    @Inject(WorkspaceExclusionService)
    private readonly workspaceExclusionService: WorkspaceExclusionService
  ) {}

  buildLogAnomalyThresholds(options: {
    longLoadingThresholdMs?: number | string;
    focusLostThresholdMs?: number | string;
    sessionSpanThresholdMs?: number | string;
    repeatedStartThreshold?: number | string;
  }): LogAnomalyThresholds {
    const parseNumber = (
      raw: number | string | undefined,
      fallback: number
    ): number => {
      const parsed = Number(String(raw ?? '').trim() || fallback);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    };

    return {
      longLoadingThresholdMs: parseNumber(
        options.longLoadingThresholdMs,
        5000
      ),
      focusLostThresholdMs: parseNumber(options.focusLostThresholdMs, 300000),
      sessionSpanThresholdMs: parseNumber(
        options.sessionSpanThresholdMs,
        24 * 60 * 60 * 1000
      ),
      repeatedStartThreshold: Math.max(
        2,
        Math.round(parseNumber(options.repeatedStartThreshold, 2))
      )
    };
  }

  expandLogAnomalyCodes(rawCodes: string[]): LogAnomalyCode[] {
    const allCodes: LogAnomalyCode[] = [
      'controller_error',
      'missing_termination',
      'termination_order_unknown',
      'connection_lost',
      'timestamp_zero',
      'player_loading_exceeds_running',
      'repeated_start',
      'long_loading',
      'last_timer_value_positive',
      'timer_zero_not_recorded',
      'focus_lost_long',
      'navigation_not_recorded',
      'last_progress_some_or_none',
      'debug_command',
      'session_span_long',
      'orphan_logs'
    ];
    const groups: Record<string, LogAnomalyCode[]> = {
      timer_left_on_exit: ['last_timer_value_positive'],
      timer_never_finished: ['timer_zero_not_recorded'],
      progress_incomplete: ['last_progress_some_or_none'],
      player_stuck_loading: ['player_loading_exceeds_running'],
      unit_progress_incomplete: ['navigation_not_recorded'],
      any: allCodes,
      all: allCodes,
      critical: ['controller_error'],
      warning: ['long_loading'],
      info: [
        'missing_termination', 'termination_order_unknown', 'connection_lost', 'player_loading_exceeds_running', 'repeated_start',
        'last_timer_value_positive', 'timer_zero_not_recorded', 'focus_lost_long',
        'last_progress_some_or_none', 'navigation_not_recorded', 'timestamp_zero', 'debug_command', 'session_span_long', 'orphan_logs'
      ],
      technical: [
        'controller_error',
        'connection_lost',
        'timestamp_zero',
        'player_loading_exceeds_running',
        'long_loading'
      ],
      incomplete: [
        'missing_termination',
        'termination_order_unknown',
        'navigation_not_recorded',
        'last_progress_some_or_none',
        'last_timer_value_positive',
        'timer_zero_not_recorded',
        'orphan_logs'
      ],
      connection: ['connection_lost'],
      connection_lost: ['connection_lost'],
      timer: ['last_timer_value_positive', 'timer_zero_not_recorded'],
      focus: ['focus_lost_long'],
      debug: ['debug_command'],
      reloads: ['repeated_start'],
      span: ['session_span_long']
    };
    const expanded = rawCodes.flatMap(raw => {
      const key = raw.trim().toLowerCase();
      if (groups[key]) {
        return groups[key];
      }
      return allCodes.includes(key as LogAnomalyCode) ?
        [key as LogAnomalyCode] :
        [];
    });

    return Array.from(new Set(expanded));
  }

  private getNormalizedLogAnomalyUnitSql(expression: string): string {
    return `REGEXP_REPLACE(UPPER(${expression}), '\\.XML$', '', 'i')`;
  }

  private buildLogAnomalyUnitVisibilitySql(
    unitNameExpression: string,
    exclusions: ResolvedWorkspaceExclusions | undefined,
    parameterPrefix: string,
    bookletNameExpression = 'bookletinfo.name'
  ): LogAnomalySqlFragment {
    const conditions: string[] = [];
    const params: Record<string, string | string[]> = {};
    const normalizedUnitExpression =
      this.getNormalizedLogAnomalyUnitSql(unitNameExpression);

    if (exclusions?.globalIgnoredUnits.length) {
      conditions.push(
        `${normalizedUnitExpression} NOT IN (:...${parameterPrefix}IgnoredUnits)`
      );
      params[`${parameterPrefix}IgnoredUnits`] =
        exclusions.globalIgnoredUnits.map(normalizeExclusionUnitId);
    }

    if (exclusions?.testletIgnoredUnits.length) {
      const testletCondition = exclusions.testletIgnoredUnits
        .map((_, index) => (
          `(UPPER(${bookletNameExpression}) = :${parameterPrefix}Booklet${index} ` +
          `AND ${normalizedUnitExpression} = :${parameterPrefix}Unit${index})`
        ))
        .join(' OR ');
      conditions.push(`NOT (${testletCondition})`);
      exclusions.testletIgnoredUnits.forEach((ignoredUnit, index) => {
        params[`${parameterPrefix}Booklet${index}`] =
          normalizeExclusionBookletId(ignoredUnit.bookletId);
        params[`${parameterPrefix}Unit${index}`] =
          normalizeExclusionUnitId(ignoredUnit.unitId);
      });
    }

    return {
      sql: conditions.length > 0 ? conditions.join(' AND ') : 'TRUE',
      params
    };
  }

  private getLogAnomalySql(
    code: LogAnomalyCode,
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions,
    parameterPrefix = 'logAnomaly'
  ): LogAnomalySqlFragment | string {
    const longLoadingThreshold = Math.ceil(thresholds.longLoadingThresholdMs);
    const focusLostThreshold = Math.ceil(thresholds.focusLostThresholdMs);
    const sessionSpanThreshold = Math.ceil(thresholds.sessionSpanThresholdMs);
    const repeatedStartThreshold = Math.round(
      thresholds.repeatedStartThreshold
    );

    switch (code) {
      case 'controller_error':
        return `EXISTS (
          SELECT 1 FROM bookletlog bl
          WHERE bl.bookletid = "bookletEntity"."id"
            AND bl.key = 'CONTROLLER'
            AND bl.parameter = 'ERROR'
        )`;
      case 'missing_termination':
        return `${controllerEndStatusSql('"bookletEntity"."id"')} = 'missing'`;
      case 'termination_order_unknown':
        return `${controllerEndStatusSql('"bookletEntity"."id"')} = 'unordered'`;
      case 'connection_lost':
        return `EXISTS (
          SELECT 1 FROM bookletlog bl
          WHERE bl.bookletid = "bookletEntity"."id"
            AND bl.key = 'CONNECTION'
            AND bl.parameter = 'LOST'
        )`;
      case 'timestamp_zero': {
        const unitVisibility = this.buildLogAnomalyUnitVisibilitySql(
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
      }
      case 'player_loading_exceeds_running': {
        const unitVisibility = this.buildLogAnomalyUnitVisibilitySql(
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
          GROUP BY u.id
          HAVING COUNT(*) FILTER (
            WHERE ul.key = 'PLAYER' AND ul.parameter = 'LOADING'
          ) > COUNT(*) FILTER (
            WHERE ul.key = 'PLAYER' AND ul.parameter = 'RUNNING'
          )
        )`,
          params: unitVisibility.params
        };
      }
      case 'repeated_start':
        return `(SELECT COUNT(*)
          FROM bookletlog bl
          WHERE bl.bookletid = "bookletEntity"."id"
            AND bl.key = 'CONTROLLER'
            AND bl.parameter = 'LOADING'
        ) >= ${repeatedStartThreshold}`;
      case 'long_loading':
        return `EXISTS (SELECT 1 FROM session s WHERE s.bookletid = "bookletEntity"."id"
          AND s.loadcompletems >= ${longLoadingThreshold})`;
      case 'last_timer_value_positive':
        return allLastValuesMatchSql(
          'bookletlog WHERE bookletid = "bookletEntity"."id" AND key = \'TESTLETS_TIMELEFT\'',
          'COALESCE(parameter, \'\') ~ \':[[:space:]]*(0\\.[0-9]*[1-9]|[1-9][0-9]*(\\.[0-9]+)?)\''
        );
      case 'timer_zero_not_recorded':
        return `EXISTS (
          SELECT 1 FROM bookletlog bl
          WHERE bl.bookletid = "bookletEntity"."id"
            AND bl.key = 'TESTLETS_TIMELEFT'
            AND COALESCE(bl.parameter, '') ~ ':[[:space:]]*(0\\.[0-9]*[1-9]|[1-9][0-9]*(\\.[0-9]+)?)'
        )
        AND NOT EXISTS (
          SELECT 1 FROM bookletlog bl_zero
          WHERE bl_zero.bookletid = "bookletEntity"."id"
            AND bl_zero.key = 'TESTLETS_TIMELEFT'
            AND COALESCE(bl_zero.parameter, '') ~ ':[[:space:]]*0(\\.0+)?[[:space:]]*([,}])'
        )`;
      case 'focus_lost_long':
        return focusIntervalSql('"bookletEntity"."id"', focusLostThreshold);
      case 'navigation_not_recorded': {
        const coveredUnits = this.buildLogAnomalyUnitVisibilitySql('u.name', exclusions, `${parameterPrefix}Coverage`);
        const missingUnitVisibility =
          this.buildLogAnomalyUnitVisibilitySql(
            'u3.name',
            exclusions,
            `${parameterPrefix}UnitProgressMissing`
          );
        return {
          sql: `${hasBookletLogsSql('"bookletEntity"."id"', coveredUnits.sql)}
        AND EXISTS (
          SELECT 1 FROM unit u3
          WHERE u3.bookletid = "bookletEntity"."id"
            AND NULLIF(u3.name, '') IS NOT NULL
            AND ${missingUnitVisibility.sql}
            AND NOT EXISTS (
              SELECT 1 FROM bookletlog bl
              WHERE bl.bookletid = "bookletEntity"."id"
                AND bl.key = 'CURRENT_UNIT_ID'
                AND bl.parameter = u3.name
            )
        )`,
          params: {
            ...coveredUnits.params,
            ...missingUnitVisibility.params
          }
        };
      }
      case 'last_progress_some_or_none': {
        const unitVisibility = this.buildLogAnomalyUnitVisibilitySql(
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
            AND ${allLastValuesMatchSql('unitlog WHERE unitid = ul.unitid AND key = ul.key', "COALESCE(parameter, '') IN ('none', 'some')")}
        )`,
          params: unitVisibility.params
        };
      }
      case 'debug_command':
        return `EXISTS (
          SELECT 1 FROM bookletlog bl
          WHERE bl.bookletid = "bookletEntity"."id"
            AND bl.key = 'command executed'
            AND COALESCE(bl.parameter, '') ILIKE '%debug%'
        )`;
      case 'session_span_long':
        return `(SELECT MAX(ts) - MIN(ts) FROM (
          SELECT ts FROM bookletlog WHERE bookletid = "bookletEntity"."id" AND ts > 0
          UNION ALL SELECT ts FROM session WHERE bookletid = "bookletEntity"."id" AND ts > 0
        ) observed) >= ${sessionSpanThreshold}`;
      case 'orphan_logs':
        return `EXISTS (
          SELECT 1 FROM bookletlog bl
          WHERE bl.bookletid = "bookletEntity"."id"
        )
        AND NOT EXISTS (
          SELECT 1 FROM bookletlog bl_started
          WHERE bl_started.bookletid = "bookletEntity"."id"
            AND bl_started.key = 'CONTROLLER'
            AND bl_started.parameter IN ('LOADING', 'RUNNING')
        )`;
      default:
        return 'FALSE';
    }
  }

  applyLogAnomalyFilters(
    qb: SelectQueryBuilder<ObjectLiteral>,
    codes: LogAnomalyCode[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions
  ): void {
    if (codes.length === 0) {
      return;
    }
    const fragments = codes.map((code, index) => {
      const fragment = this.getLogAnomalySql(
        code,
        thresholds,
        exclusions,
        `logAnomaly${index}`
      );
      return typeof fragment === 'string' ?
        { sql: fragment, params: {} } :
        fragment;
    });
    const params = fragments.reduce<Record<string, string | string[]>>(
      (acc, fragment) => ({ ...acc, ...fragment.params }),
      {}
    );
    const anomalySql = fragments.map(fragment => `(${fragment.sql})`);
    qb.andWhere(`(${anomalySql.join(' OR ')})`, params);
  }

  private ensureLogAnomalyList(
    map: Map<number, LogAnomalySummary[]>,
    bookletId: number
  ): LogAnomalySummary[] {
    const existing = map.get(bookletId);
    if (existing) {
      return existing;
    }
    const created: LogAnomalySummary[] = [];
    map.set(bookletId, created);
    return created;
  }

  private addLogAnomaly(
    map: Map<number, LogAnomalySummary[]>,
    bookletId: number,
    anomaly: LogAnomalySummary
  ): void {
    const list = this.ensureLogAnomalyList(map, bookletId);
    const existing = list.find(a => a.code === anomaly.code);
    if (existing) {
      existing.count += anomaly.count;
      return;
    }
    list.push(anomaly);
  }

  private getLogAnomalySortValue(severity: LogAnomalySeverity): number {
    switch (severity) {
      case 'critical':
        return 0;
      case 'warning':
        return 1;
      case 'info':
        return 2;
      default:
        return 3;
    }
  }

  private hasResolvedExclusions(
    exclusions?: ResolvedWorkspaceExclusions
  ): exclusions is ResolvedWorkspaceExclusions {
    return !!exclusions && (
      exclusions.globalIgnoredUnits.length > 0 ||
      exclusions.ignoredBooklets.length > 0 ||
      exclusions.testletIgnoredUnits.length > 0
    );
  }

  private getLogAnomalyIdBatches(ids: number[]): number[][] {
    const batches: number[][] = [];
    for (
      let index = 0;
      index < ids.length;
      index += TestResultsAnomaliesService.logAnomalyQueryBatchSize
    ) {
      batches.push(
        ids.slice(
          index,
          index + TestResultsAnomaliesService.logAnomalyQueryBatchSize
        )
      );
    }
    return batches;
  }

  private async loadLogAnomalyRowsInBatches<T>(
    ids: number[],
    loadBatch: (batchIds: number[]) => Promise<T[]>
  ): Promise<T[]> {
    const rows: T[] = [];
    for (const batchIds of this.getLogAnomalyIdBatches(ids)) {
      rows.push(...await loadBatch(batchIds));
    }
    return rows;
  }

  private async getBookletNamesById(
    bookletIds: number[]
  ): Promise<Map<number, string>> {
    if (bookletIds.length === 0) {
      return new Map();
    }

    const rows = await this.loadLogAnomalyRowsInBatches(
      bookletIds,
      batchIds => this.bookletRepository
        .createQueryBuilder('bookletEntity')
        .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
        .select('bookletEntity.id', 'id')
        .addSelect('bookletinfo.name', 'name')
        .where('bookletEntity.id IN (:...bookletIds)', {
          bookletIds: batchIds
        })
        .getRawMany<{ id: number | string; name: string | null }>()
    );

    return new Map(
      rows.map(row => [Number(row.id), String(row.name || '')])
    );
  }

  private toLogTimestamp(value: number | string | null | undefined): number | null {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  private formatDurationForEvidence(ms: number): string {
    const safeMs = Math.max(0, Math.round(ms));
    const totalSeconds = Math.round(safeMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')} min`;
  }

  private addControllerError(
    result: Map<number, LogAnomalySummary[]>, bookletId: number,
    logs: BookletLog[], controllerLogs: BookletLog[]
  ): void {
    const errors = controllerLogs.filter(log => log.parameter === 'ERROR');
    if (errors.length) {
      this.addLogAnomaly(result, bookletId, {
        code: 'controller_error',
        severity: 'critical',
        label: 'Controller-Fehler',
        evidence: controllerErrorEvidence(logs, errors),
        count: errors.length
      });
    }
  }

  private addTimerAnomalies(
    result: Map<number, LogAnomalySummary[]>, bookletId: number,
    logs: BookletLog[]
  ): void {
    const nonZeroTimerPattern =
      /:\s*(?:0\.[0-9]*[1-9]|[1-9][0-9]*(?:\.[0-9]+)?)/;
    const zeroTimerPattern = /:\s*0(?:\.0+)?(?=\s*[,}])/;

    const timerLogs = logs.filter(log => log.key === 'TESTLETS_TIMELEFT');
    const lastValues = possibleLastValues(timerLogs);
    if (lastValues.length && lastValues.every(value => nonZeroTimerPattern.test(value))) {
      this.addLogAnomaly(result, bookletId, {
        code: 'last_timer_value_positive',
        severity: 'info',
        label: 'Letzter Timerstand positiv',
        evidence: 'Jeder zeitlich als letzter infrage kommende Timerstand enthält einen positiven Wert.',
        count: 1
      });
    }
    if (
      timerLogs.length > 0 &&
      timerLogs.some(log => nonZeroTimerPattern.test(String(log.parameter || ''))) &&
      !timerLogs.some(log => zeroTimerPattern.test(String(log.parameter || '')))
    ) {
      this.addLogAnomaly(result, bookletId, {
        code: 'timer_zero_not_recorded',
        severity: 'info',
        label: 'Kein Timerstand null protokolliert',
        evidence: 'Timer wurde gesetzt, aber kein 0-Status gefunden.',
        count: 1
      });
    }
  }

  private addFocusAnomaly(
    result: Map<number, LogAnomalySummary[]>, bookletId: number,
    logs: BookletLog[], thresholds: LogAnomalyThresholds
  ): void {
    const maxFocusLostMs = longestFocusInterval(logs);
    if (maxFocusLostMs >= thresholds.focusLostThresholdMs) {
      this.addLogAnomaly(result, bookletId, {
        code: 'focus_lost_long',
        severity: 'info',
        label: 'Langes Intervall zwischen Fokusmeldungen',
        evidence: `Längstes protokolliertes Intervall von HAS_NOT bis HAS: ${this.formatDurationForEvidence(maxFocusLostMs)}`,
        count: 1
      });
    }
  }

  private addUnitAnomalies(
    result: Map<number, LogAnomalySummary[]>, bookletId: number,
    logs: BookletLog[], bookletUnits: Unit[], unitLogsByUnit: Map<number, UnitLog[]>
  ): void {
    const visitedUnitAliases = new Set(
      logs
        .filter(log => log.key === 'CURRENT_UNIT_ID')
        .map(log => String(log.parameter || ''))
        .filter(Boolean)
    );
    const unitAliases = bookletUnits
      .map(unit => String(unit.name || ''))
      .filter(Boolean);
    const missingUnitAliases = unitAliases.filter(alias => !visitedUnitAliases.has(alias));
    if (unitAliases.length > 0 && missingUnitAliases.length > 0) {
      this.addLogAnomaly(result, bookletId, {
        code: 'navigation_not_recorded',
        severity: 'info',
        label: 'Navigationsmeldung fehlt',
        evidence: `${missingUnitAliases.length} von ${unitAliases.length} Unit-Aliasen ohne CURRENT_UNIT_ID`,
        count: missingUnitAliases.length
      });
    }

    let incompleteUnitProgressCount = 0;
    const playerLoadingUnits: string[] = [];
    bookletUnits.forEach(unit => {
      const logsForUnit = unitLogsByUnit.get(unit.id) || [];
      ['PRESENTATION_PROGRESS', 'RESPONSE_PROGRESS'].forEach(key => {
        const lastValues = possibleLastValues(logsForUnit.filter(log => log.key === key));
        if (lastValues.length && lastValues.every(value => ['none', 'some'].includes(value))) {
          incompleteUnitProgressCount += 1;
        }
      });

      const playerLoading = logsForUnit.filter(
        log => log.key === 'PLAYER' && log.parameter === 'LOADING'
      ).length;
      const playerRunning = logsForUnit.filter(
        log => log.key === 'PLAYER' && log.parameter === 'RUNNING'
      ).length;
      if (playerLoading > playerRunning) {
        playerLoadingUnits.push(unit.name);
      }
    });
    if (incompleteUnitProgressCount > 0) {
      this.addLogAnomaly(result, bookletId, {
        code: 'last_progress_some_or_none',
        severity: 'info',
        label: 'Fortschritt als some oder none gemeldet',
        evidence: `${incompleteUnitProgressCount} Fortschrittsmeldungen je Aufgabe und Fortschrittsart zuletzt mit some oder none`,
        count: incompleteUnitProgressCount
      });
    }
    if (playerLoadingUnits.length) {
      this.addLogAnomaly(result, bookletId, {
        code: 'player_loading_exceeds_running',
        severity: 'info',
        label: 'Mehr Lade- als Bereitschaftsmeldungen',
        evidence: `Mehr PLAYER=LOADING als PLAYER=RUNNING: ${playerLoadingUnits.join(', ')}`,
        count: playerLoadingUnits.length
      });
    }
  }

  private addSessionAnomalies(
    result: Map<number, LogAnomalySummary[]>, bookletId: number,
    bookletSessions: LogAnomalySessionRow[], thresholds: LogAnomalyThresholds
  ): void {
    const longLoadingSessions = bookletSessions
      .map(session => Number(session.loadcompletems || 0))
      .filter(loadCompleteMs => loadCompleteMs >= thresholds.longLoadingThresholdMs);
    if (longLoadingSessions.length) {
      this.addLogAnomaly(result, bookletId, {
        code: 'long_loading',
        severity: 'warning',
        label: 'Lange Ressourcenladezeit',
        evidence: `Maximale LOADCOMPLETE-Ladezeit ${Math.max(...longLoadingSessions)} ms`,
        count: longLoadingSessions.length
      });
    }
  }

  private async findLogAnomaliesForBookletBatch(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions,
    recordLogCoverage?: (bookletId: number) => void
  ): Promise<Map<number, LogAnomalySummary[]>> {
    let uniqueBookletIds = Array.from(
      new Set(bookletIds.map(id => Number(id)).filter(id => id > 0))
    );
    const result = new Map<number, LogAnomalySummary[]>();
    if (uniqueBookletIds.length === 0) {
      return result;
    }

    const shouldApplyExclusions = this.hasResolvedExclusions(exclusions);
    const bookletNamesById = shouldApplyExclusions ?
      await this.getBookletNamesById(uniqueBookletIds) :
      new Map<number, string>();

    if (shouldApplyExclusions) {
      uniqueBookletIds = uniqueBookletIds.filter(bookletId => (
        !isExcludedByResolvedExclusions(
          exclusions,
          bookletNamesById.get(bookletId),
          undefined
        )
      ));
      if (uniqueBookletIds.length === 0) {
        return result;
      }
    }

    const [bookletLogs, sessions, units] = await Promise.all([
      this.loadLogAnomalyRowsInBatches(
        uniqueBookletIds,
        batchIds => this.bookletLogRepository
          .createQueryBuilder('bookletLog')
          .where('bookletLog.bookletid IN (:...bookletIds)', {
            bookletIds: batchIds
          })
          .select([
            'bookletLog.id',
            'bookletLog.bookletid',
            'bookletLog.key',
            'bookletLog.parameter',
            'bookletLog.ts'
          ])
          .orderBy('bookletLog.bookletid', 'ASC')
          .addOrderBy('bookletLog.ts', 'ASC', 'NULLS LAST')
          .addOrderBy('bookletLog.id', 'ASC')
          .getMany()
      ),
      this.loadLogAnomalyRowsInBatches(
        uniqueBookletIds,
        batchIds => this.sessionRepository
          .createQueryBuilder('session')
          .where('session.bookletid IN (:...bookletIds)', {
            bookletIds: batchIds
          })
          .select('session.id', 'id')
          .addSelect('session.bookletid', 'bookletid')
          .addSelect('session.browser', 'browser')
          .addSelect('session.os', 'os')
          .addSelect('session.screen', 'screen')
          .addSelect('session.ts', 'ts')
          .addSelect('session.loadcompletems', 'loadcompletems')
          .orderBy('session.bookletid', 'ASC')
          .addOrderBy('session.id', 'ASC')
          .getRawMany<LogAnomalySessionRow>()
      ),
      this.loadLogAnomalyRowsInBatches(
        uniqueBookletIds,
        batchIds => this.unitRepository
          .createQueryBuilder('unit')
          .where('unit.bookletid IN (:...bookletIds)', {
            bookletIds: batchIds
          })
          .select(['unit.id', 'unit.bookletid', 'unit.name', 'unit.alias'])
          .orderBy('unit.bookletid', 'ASC')
          .addOrderBy('unit.id', 'ASC')
          .getMany()
      )
    ]);

    const visibleUnits = shouldApplyExclusions ?
      (units || []).filter(unit => (
        !isExcludedByResolvedExclusions(
          exclusions,
          bookletNamesById.get(unit.bookletid),
          unit.name
        )
      )) :
      (units || []);
    const unitIds = visibleUnits.map(unit => Number(unit.id)).filter(id => id > 0);
    const unitLogs = unitIds.length > 0 ?
      await this.loadLogAnomalyRowsInBatches(
        unitIds,
        batchIds => this.unitLogRepository
          .createQueryBuilder('unitLog')
          .where('unitLog.unitid IN (:...unitIds)', { unitIds: batchIds })
          .select([
            'unitLog.id',
            'unitLog.unitid',
            'unitLog.key',
            'unitLog.parameter',
            'unitLog.ts'
          ])
          .orderBy('unitLog.unitid', 'ASC')
          .addOrderBy('unitLog.ts', 'ASC', 'NULLS LAST')
          .addOrderBy('unitLog.id', 'ASC')
          .getMany()
      ) :
      [];

    const logsByBooklet = new Map<number, BookletLog[]>();
    const sessionsByBooklet = new Map<number, LogAnomalySessionRow[]>();
    const unitsByBooklet = new Map<number, Unit[]>();
    const unitLogsByUnit = new Map<number, UnitLog[]>();

    (bookletLogs || []).forEach(log => {
      const list = logsByBooklet.get(log.bookletid) || [];
      list.push(log);
      logsByBooklet.set(log.bookletid, list);
    });
    (sessions || []).forEach(session => {
      const bookletId = Number(session.bookletid);
      const list = sessionsByBooklet.get(bookletId) || [];
      list.push(session);
      sessionsByBooklet.set(bookletId, list);
    });
    visibleUnits.forEach(unit => {
      const list = unitsByBooklet.get(unit.bookletid) || [];
      list.push(unit);
      unitsByBooklet.set(unit.bookletid, list);
    });
    (unitLogs || []).forEach(log => {
      const list = unitLogsByUnit.get(log.unitid) || [];
      list.push(log);
      unitLogsByUnit.set(log.unitid, list);
    });

    uniqueBookletIds.forEach(bookletId => {
      const logs = logsByBooklet.get(bookletId) || [];
      const bookletSessions = sessionsByBooklet.get(bookletId) || [];
      const bookletUnits = unitsByBooklet.get(bookletId) || [];
      if (!logs.length && !bookletSessions.length && !bookletUnits.some(unit => unitLogsByUnit.has(unit.id))) return;
      // Presence in the map distinguishes covered booklets with zero rule matches from missing logs.
      result.set(bookletId, []);
      recordLogCoverage?.(bookletId);
      const controllerLogs = logs.filter(log => log.key === 'CONTROLLER');
      const startedLogs = controllerLogs.filter(log => ['LOADING', 'RUNNING'].includes(String(log.parameter || '')));
      const allTimestamps = [
        ...logs.map(log => this.toLogTimestamp(log.ts)),
        ...bookletSessions.map(session => this.toLogTimestamp(session.ts))
      ].filter((ts): ts is number => ts !== null);

      this.addControllerError(result, bookletId, logs, controllerLogs);

      const endAnomaly = controllerEndAnomaly(controllerLogs);
      if (endAnomaly) this.addLogAnomaly(result, bookletId, endAnomaly);

      const connectionLostCount = logs.filter(
        log => log.key === 'CONNECTION' && log.parameter === 'LOST'
      ).length;
      if (connectionLostCount > 0) {
        this.addLogAnomaly(result, bookletId, {
          code: 'connection_lost',
          severity: 'info',
          label: 'LOST gemeldet',
          evidence: `${connectionLostCount} CONNECTION : LOST Eintrag/Einträge`,
          count: connectionLostCount
        });
      }

      const unitLogZeroCount = bookletUnits
        .flatMap(unit => unitLogsByUnit.get(unit.id) || [])
        .filter(log => Number(log.ts || 0) === 0).length;
      const timestampZeroCount =
        logs.filter(log => Number(log.ts || 0) === 0).length + unitLogZeroCount;
      if (timestampZeroCount > 0) {
        this.addLogAnomaly(result, bookletId, {
          code: 'timestamp_zero',
          severity: 'info',
          label: 'Timestamp 0',
          evidence: `${timestampZeroCount} Logeintrag/Logeinträge ohne echte Clientzeit`,
          count: timestampZeroCount
        });
      }

      const loadingCount = controllerLogs.filter(log => log.parameter === 'LOADING').length;
      if (loadingCount >= thresholds.repeatedStartThreshold) {
        this.addLogAnomaly(result, bookletId, {
          code: 'repeated_start',
          severity: 'info',
          label: 'Mehrere Controller-Ladestarts',
          evidence: `${loadingCount} CONTROLLER : LOADING Einträge`,
          count: loadingCount
        });
      }

      this.addSessionAnomalies(result, bookletId, bookletSessions, thresholds);

      this.addTimerAnomalies(result, bookletId, logs);

      this.addFocusAnomaly(result, bookletId, logs, thresholds);

      this.addUnitAnomalies(result, bookletId, logs, bookletUnits, unitLogsByUnit);

      const debugCommands = logs.filter(
        log => log.key === 'command executed' &&
          String(log.parameter || '').toLowerCase().includes('debug')
      );
      if (debugCommands.length > 0) {
        this.addLogAnomaly(result, bookletId, {
          code: 'debug_command',
          severity: 'info',
          label: 'Debug-Befehl',
          evidence: `${debugCommands.length} command executed : debug Eintrag/Einträge`,
          count: debugCommands.length
        });
      }

      if (allTimestamps.length > 1) {
        const span = Math.max(...allTimestamps) - Math.min(...allTimestamps);
        if (span >= thresholds.sessionSpanThresholdMs) {
          this.addLogAnomaly(result, bookletId, {
            code: 'session_span_long',
            severity: 'info',
            label: 'Lange Zeitspanne',
            evidence: `Logs verteilen sich über ${this.formatDurationForEvidence(span)}`,
            count: 1
          });
        }
      }

      if (logs.length > 0 && startedLogs.length === 0) {
        this.addLogAnomaly(result, bookletId, {
          code: 'orphan_logs',
          severity: 'info',
          label: 'Logs ohne Start',
          evidence: 'Booklet-Logs vorhanden, aber kein CONTROLLER-Start gefunden.',
          count: 1
        });
      }
    });

    result.forEach(list => list.sort((a, b) => {
      const severityDelta =
        this.getLogAnomalySortValue(a.severity) -
        this.getLogAnomalySortValue(b.severity);
      return severityDelta || a.label.localeCompare(b.label);
    }));

    return result;
  }

  private async forEachLogAnomalyBatch(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions: ResolvedWorkspaceExclusions | undefined,
    consumeBatch: (
      anomaliesByBooklet: Map<number, LogAnomalySummary[]>
    ) => void | Promise<void>,
    recordLogCoverage?: (bookletId: number) => void
  ): Promise<void> {
    const uniqueBookletIds = Array.from(
      new Set(bookletIds.map(id => Number(id)).filter(id => id > 0))
    );
    const batches = this.getLogAnomalyIdBatches(uniqueBookletIds);

    for (const [batchIndex, batchIds] of batches.entries()) {
      let phase = 'load-and-analysis';
      try {
        const anomaliesByBooklet =
          await this.findLogAnomaliesForBookletBatch(
            batchIds,
            thresholds,
            exclusions,
            recordLogCoverage
          );
        phase = 'aggregation';
        await consumeBatch(anomaliesByBooklet);
      } catch (error) {
        this.logger.error(
          `Log anomaly batch ${batchIndex + 1}/${batches.length} failed ` +
          `for ${batchIds.length} booklet(s) during ${phase}`,
          error instanceof Error ? error.stack : String(error)
        );
        throw error;
      }
    }
  }

  async findLogAnomaliesForBooklets(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions
  ): Promise<Map<number, LogAnomalySummary[]>> {
    const result = new Map<number, LogAnomalySummary[]>();
    await this.forEachLogAnomalyBatch(
      bookletIds,
      thresholds,
      exclusions,
      anomaliesByBooklet => {
        anomaliesByBooklet.forEach((anomalies, bookletId) => {
          result.set(bookletId, anomalies);
        });
      }
    );
    return result;
  }

  async getLogAnomalySummary(
    workspaceId: number,
    options: {
      longLoadingThresholdMs?: number | string;
      focusLostThresholdMs?: number | string;
      sessionSpanThresholdMs?: number | string;
      repeatedStartThreshold?: number | string;
    } = {}
  ): Promise<LogAnomalyDashboardSummary> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }

    const emptySummary: LogAnomalyDashboardSummary = {
      totalBooklets: 0,
      bookletsWithLogs: 0,
      affectedBooklets: 0,
      criticalBooklets: 0,
      warningBooklets: 0,
      infoBooklets: 0,
      totalAnomalyRules: 0,
      totalAnomalyEvents: 0,
      byCode: {}
    };

    const exclusions =
      await this.workspaceExclusionService.resolveExclusionsForQueries(
        workspaceId
      );
    const qb = this.bookletRepository
      .createQueryBuilder('bookletEntity')
      .innerJoin('bookletEntity.person', 'person')
      .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
      .select('bookletEntity.id', 'id')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true });

    applyIgnoredBookletsToQuery(qb, exclusions.ignoredBooklets, 'bookletinfo');

    const bookletRows = await qb.getRawMany<{ id: number | string }>();
    const bookletIds = bookletRows
      .map(row => Number(row.id))
      .filter(id => Number.isFinite(id) && id > 0);

    if (bookletIds.length === 0) {
      return emptySummary;
    }

    const summary: LogAnomalyDashboardSummary = {
      ...emptySummary,
      totalBooklets: bookletIds.length,
      byCode: {}
    };

    await this.forEachLogAnomalyBatch(
      bookletIds,
      this.buildLogAnomalyThresholds(options),
      exclusions,
      anomaliesByBooklet => {
        anomaliesByBooklet.forEach(anomalies => {
          if (anomalies.length === 0) {
            return;
          }
          summary.affectedBooklets += 1;
          summary.totalAnomalyRules += anomalies.length;

          if (anomalies.some(anomaly => anomaly.severity === 'critical')) {
            summary.criticalBooklets += 1;
          }
          if (anomalies.some(anomaly => anomaly.severity === 'warning')) {
            summary.warningBooklets += 1;
          }
          if (anomalies.some(anomaly => anomaly.severity === 'info')) {
            summary.infoBooklets += 1;
          }

          anomalies.forEach(anomaly => {
            summary.totalAnomalyEvents += anomaly.count;
            summary.byCode[anomaly.code] =
              (summary.byCode[anomaly.code] || 0) + 1;
          });
        });
      },
      () => { summary.bookletsWithLogs += 1; }
    );

    return summary;
  }

  async getLogAnomalyDetails(
    workspaceId: number,
    options: {
      longLoadingThresholdMs?: number | string;
      focusLostThresholdMs?: number | string;
      sessionSpanThresholdMs?: number | string;
      repeatedStartThreshold?: number | string;
      limit?: number | string;
    } = {}
  ): Promise<LogAnomalyDetailsResponse> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }

    const parsedLimit = Number(String(options.limit ?? '').trim() || 200);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ?
      Math.min(Math.round(parsedLimit), 1000) :
      200;

    const exclusions =
      await this.workspaceExclusionService.resolveExclusionsForQueries(
        workspaceId
      );
    const rows = await this.bookletRepository
      .createQueryBuilder('bookletEntity')
      .innerJoin('bookletEntity.person', 'person')
      .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
      .select('bookletEntity.id', 'bookletId')
      .addSelect('bookletinfo.name', 'booklet')
      .addSelect('person.id', 'personId')
      .addSelect('person.code', 'code')
      .addSelect('person.group', 'group')
      .addSelect('person.login', 'login')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .orderBy('person.code', 'ASC')
      .addOrderBy('bookletinfo.name', 'ASC')
      .getRawMany<{
      bookletId: number | string;
      booklet: string | null;
      personId: number | string;
      code: string | null;
      group: string | null;
      login: string | null;
    }>();

    const ignoredBooklets = new Set(
      exclusions.ignoredBooklets.map(normalizeExclusionBookletId)
    );
    const filteredRows = rows.filter(row => {
      if (ignoredBooklets.size === 0) {
        return true;
      }
      const normalizedBooklet = normalizeExclusionBookletId(
        String(row.booklet || '')
      );
      return !ignoredBooklets.has(normalizedBooklet);
    });
    const bookletIds = filteredRows
      .map(row => Number(row.bookletId))
      .filter(id => Number.isFinite(id) && id > 0);

    const anomaliesByBooklet = await this.findLogAnomaliesForBooklets(
      bookletIds,
      this.buildLogAnomalyThresholds(options),
      exclusions
    );

    const details = filteredRows
      .map((row): LogAnomalyDetailRow | null => {
        const bookletId = Number(row.bookletId);
        const anomalies = anomaliesByBooklet.get(bookletId) || [];
        if (anomalies.length === 0) {
          return null;
        }
        const maxSeverity = anomalies.reduce<LogAnomalySeverity>(
          (current, anomaly) => {
            const anomalySort = this.getLogAnomalySortValue(anomaly.severity);
            const currentSort = this.getLogAnomalySortValue(current);
            return anomalySort < currentSort ? anomaly.severity : current;
          },
          'info'
        );
        return {
          bookletId,
          booklet: String(row.booklet || ''),
          personId: Number(row.personId),
          code: String(row.code || ''),
          group: String(row.group || ''),
          login: String(row.login || ''),
          maxSeverity,
          anomalies
        };
      })
      .filter((row): row is LogAnomalyDetailRow => row !== null)
      .sort((a, b) => {
        const severityDelta =
          this.getLogAnomalySortValue(a.maxSeverity) -
          this.getLogAnomalySortValue(b.maxSeverity);
        return severityDelta ||
          a.code.localeCompare(b.code) ||
          a.booklet.localeCompare(b.booklet);
      });

    return {
      total: details.length,
      data: details.slice(0, limit)
    };
  }
}
