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
import { logAnomalyCodes, logAnomalyFilter } from './log-anomaly-sql';
import { analyzeBookletEvents, severityOrder } from './log-anomaly-rules';
import { Booklet } from '../../entities/booklet.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import {
  ResolvedWorkspaceExclusions,
  WorkspaceExclusionService,
  isExcludedByResolvedExclusions,
  normalizeExclusionBookletId
} from '../workspace/workspace-exclusion.service';
import { applyIgnoredBookletsToQuery } from './test-results.util';
import {
  LogAnomalyCode, LogAnomalyDashboardSummary, LogAnomalyDetailRow, LogAnomalyDetailsResponse, LogAnomalySessionRow, LogAnomalySeverity, LogAnomalySummary, LogAnomalyThresholds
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
    const allCodes = logAnomalyCodes;
    const groups: Record<string, LogAnomalyCode[]> = {
      any: allCodes,
      all: allCodes,
      critical: [
        'controller_error',
        'missing_termination',
        'connection_lost',
        'player_stuck_loading'
      ],
      warning: [
        'repeated_start',
        'long_loading',
        'timer_left_on_exit',
        'timer_never_finished',
        'focus_lost_long',
        'unit_progress_incomplete',
        'progress_incomplete'
      ],
      info: ['timestamp_zero', 'debug_command', 'session_span_long', 'orphan_logs'],
      technical: [
        'controller_error',
        'connection_lost',
        'timestamp_zero',
        'player_stuck_loading',
        'long_loading'
      ],
      incomplete: [
        'missing_termination',
        'unit_progress_incomplete',
        'progress_incomplete',
        'timer_left_on_exit',
        'timer_never_finished',
        'orphan_logs'
      ],
      connection: ['connection_lost'],
      connection_lost: ['connection_lost'],
      timer: ['timer_left_on_exit', 'timer_never_finished'],
      focus: ['focus_lost_long'],
      debug: ['debug_command'],
      reloads: ['repeated_start'],
      span: ['session_span_long']
    };
    const expanded = rawCodes.flatMap(raw => {
      const key = raw.trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(groups, key)) {
        return groups[key];
      }
      return allCodes.includes(key as LogAnomalyCode) ?
        [key as LogAnomalyCode] :
        [];
    });

    return Array.from(new Set(expanded));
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
    const fragments = codes.map((code, index) => logAnomalyFilter(code, {
      thresholds, exclusions, parameterPrefix: `logAnomaly${index}`
    }));
    const params = fragments.reduce<Record<string, string | string[]>>(
      (acc, fragment) => ({ ...acc, ...fragment.params }),
      {}
    );
    const anomalySql = fragments.map(fragment => `(${fragment.sql})`);
    qb.andWhere(`(${anomalySql.join(' OR ')})`, params);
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
      // A batch of IDs can produce more rows than V8 accepts as function arguments.
      for (const row of await loadBatch(batchIds)) rows.push(row);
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

  private async loadBookletEvents(uniqueBookletIds: number[]) {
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
    return { bookletLogs, sessions, units };
  }

  private async findLogAnomaliesForBookletBatch(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions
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

    const { bookletLogs, sessions, units } = await this.loadBookletEvents(uniqueBookletIds);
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

    for (const bookletId of uniqueBookletIds) {
      const findings = analyzeBookletEvents({
        logs: logsByBooklet.get(bookletId) || [],
        bookletSessions: sessionsByBooklet.get(bookletId) || [],
        bookletUnits: unitsByBooklet.get(bookletId) || [],
        unitLogsByUnit,
        thresholds
      });
      if (findings.length) result.set(bookletId, findings);
    }
    return result;
  }

  private async forEachLogAnomalyBatch(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions: ResolvedWorkspaceExclusions | undefined,
    consumeBatch: (
      anomaliesByBooklet: Map<number, LogAnomalySummary[]>
    ) => void | Promise<void>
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
            exclusions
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
      });

    return summary;
  }

  private async loadDetailBooklets(workspaceId: number, exclusions: ResolvedWorkspaceExclusions) {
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
    return rows.filter(row => {
      if (ignoredBooklets.size === 0) {
        return true;
      }
      const normalizedBooklet = normalizeExclusionBookletId(
        String(row.booklet || '')
      );
      return !ignoredBooklets.has(normalizedBooklet);
    });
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
    const filteredRows = await this.loadDetailBooklets(workspaceId, exclusions);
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
            const anomalySort = severityOrder[anomaly.severity];
            const currentSort = severityOrder[current];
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
          severityOrder[a.maxSeverity] -
          severityOrder[b.maxSeverity];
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
