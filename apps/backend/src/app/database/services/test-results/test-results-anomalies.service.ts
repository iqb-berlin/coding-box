import {
  Inject,
  Injectable, Logger
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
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
import { evaluateLogStates, expandLogFilters, matchesLogFilters } from './test-results-log-rules';
import { findLoadingAnomaly, findSessionTimingAnomalies } from './test-results-log-timing';
import { applyIgnoredBookletsToQuery } from './test-results.util';
import {
  LogAnomalyDashboardSummary, LogAnomalyDetailRow, LogAnomalyDetailsResponse, LogAnomalySessionRow, LogAnomalySeverity, LogAnomalySummary, LogAnomalyThresholds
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
        30000
      ),
      focusLostThresholdMs: parseNumber(options.focusLostThresholdMs, 300000),
      sessionSpanThresholdMs: parseNumber(
        options.sessionSpanThresholdMs,
        24 * 60 * 60 * 1000
      ),
      repeatedStartThreshold: Math.max(
        2,
        Math.round(parseNumber(options.repeatedStartThreshold, 3))
      )
    };
  }

  async filterBookletIds(
    ids: number[],
    rawFilters: string[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions
  ): Promise<number[]> {
    const filters = expandLogFilters(rawFilters);
    const matches: number[] = [];
    // Temporal filters only need booklet logs and sessions, even on large workspaces.
    const timingOnly = [...filters].every(key => key === 'focus_lost_long' || key === 'session_span_long');
    await this.forEachLogAnomalyBatch(ids, thresholds, exclusions, batch => {
      batch.forEach((items, id) => {
        if (matchesLogFilters(items, filters)) matches.push(id);
      });
    }, timingOnly);
    return matches;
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
      // A single batch of IDs can produce more rows than V8 accepts as arguments.
      for (const row of await loadBatch(batchIds)) {
        rows.push(row);
      }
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

  private async findLogAnomaliesForBookletBatch(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions,
    timingOnly = false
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
          .select('bookletLog.id', 'id')
          .addSelect('bookletLog.bookletid', 'bookletid')
          .addSelect('bookletLog.key', 'key')
          .addSelect('bookletLog.parameter', 'parameter')
          .addSelect('bookletLog.ts', 'ts')
          .orderBy('bookletLog.bookletid', 'ASC')
          .addOrderBy('bookletLog.ts', 'ASC', 'NULLS LAST')
          .addOrderBy('bookletLog.id', 'ASC')
          .getRawMany<BookletLog>()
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
      timingOnly ? [] : this.loadLogAnomalyRowsInBatches(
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
          .andWhere(
            '(unitLog.key IN (:...analysisKeys) OR COALESCE(unitLog.ts, 0) = 0)',
            { analysisKeys: ['STARTED', 'ENDED', 'PLAYER', 'PRESENTATION_PROGRESS', 'RESPONSE_PROGRESS'] }
          )
          .select('unitLog.id', 'id')
          .addSelect('unitLog.unitid', 'unitid')
          .addSelect('unitLog.key', 'key')
          .addSelect('unitLog.parameter', 'parameter')
          .addSelect('unitLog.ts', 'ts')
          .orderBy('unitLog.unitid', 'ASC')
          .addOrderBy('unitLog.ts', 'ASC', 'NULLS LAST')
          .addOrderBy('unitLog.id', 'ASC')
          .getRawMany<UnitLog>()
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
      const findings = findSessionTimingAnomalies(logs, bookletSessions, thresholds);
      if (!timingOnly) {
        const loading = findLoadingAnomaly(bookletSessions, bookletUnits, unitLogsByUnit, thresholds);
        if (loading) findings.push(loading);
        findings.push(...evaluateLogStates(logs, bookletUnits, unitLogsByUnit, thresholds.repeatedStartThreshold));
      }
      if (findings.length) result.set(bookletId, findings);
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
    timingOnly = false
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
            timingOnly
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
          summary.totalAnomalyRules += anomalies.length;
          const highest = anomalies[0].severity;
          if (highest === 'critical') summary.criticalBooklets += 1;
          if (highest === 'warning') summary.warningBooklets += 1;
          if (highest === 'info') summary.infoBooklets += 1;
          if (highest !== 'info') summary.affectedBooklets += 1;

          anomalies.forEach(anomaly => {
            summary.totalAnomalyEvents += anomaly.count;
            summary.byCode[anomaly.code] =
              (summary.byCode[anomaly.code] || 0) + 1;
          });
        });
      });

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
        const maxSeverity = anomalies[0]?.severity;
        if (!maxSeverity || maxSeverity === 'info') return null;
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
