import {
  Inject,
  Injectable, Logger, Optional
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryRunner, Repository } from 'typeorm';
import { isExcludedLogUnit, resolveLogExclusions } from './log-exclusions';
import { CacheService } from '../../../cache/cache.service';
import { LOG_DIAGNOSTICS_VERSION_PREFIX } from '../workspace/workspace-constants';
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
import {
  collectUnitStates, evaluateLogStates, expandLogFilters, matchesLogFilters, UnitLogState
} from './test-results-log-rules';
import { findLoadingAnomalies, findSessionTimingAnomalies } from './test-results-log-timing';
import { applyExclusionsToQuery, applyIgnoredBookletsToQuery, excludeAutocoderGeneratedResponses } from './test-results.util';
import {
  LogAnomalyDashboardSummary, LogAnomalyDetailRow, LogAnomalyDetailsResponse, LogAnomalySessionRow, LogAnomalySeverity, LogAnomalySummary, LogAnomalyThresholds
} from './workspace-test-results.types';

@Injectable()
export class TestResultsAnomaliesService {
  private readonly logger = new Logger('WorkspaceTestResultsService');
  private static readonly logAnomalyQueryBatchSize = 1000;

  private readonly snapshots = new Map<string, {
    expires: number;
    ids: Set<number>;
    findings: Map<number, LogAnomalySummary[]>;
  }>();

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
    private readonly workspaceExclusionService: WorkspaceExclusionService,
    @Optional() private readonly cacheService?: CacheService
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
    exclusions?: ResolvedWorkspaceExclusions,
    workspaceId?: number,
    runner?: QueryRunner
  ): Promise<number[]> {
    const filters = expandLogFilters(rawFilters);
    const matches: number[] = [];
    // Temporal filters only need booklet logs and sessions, even on large workspaces.
    const timingOnly = [...filters].every(key => ['focus_lost_long', 'focus_interval_open', 'session_span_long'].includes(key));
    await this.forEachLogAnomalyBatch(ids, thresholds, exclusions, batch => {
      batch.forEach((items, id) => {
        if (matchesLogFilters(items, filters)) matches.push(id);
      });
    }, timingOnly, workspaceId, runner);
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
    bookletIds: number[], runner?: QueryRunner
  ): Promise<Map<number, string>> {
    if (bookletIds.length === 0) {
      return new Map();
    }

    const rows = await this.loadLogAnomalyRowsInBatches(
      bookletIds,
      batchIds => this.bookletRepository
        .createQueryBuilder('bookletEntity', runner)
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

  private async collectUnitLogs(unitIds: number[], runner?: QueryRunner) {
    const states = new Map<number, UnitLogState>();
    const pageSize = 25000;
    for (const batchIds of this.getLogAnomalyIdBatches(unitIds)) {
      let cursor: UnitLog | undefined;
      do {
        const query = this.unitLogRepository
          .createQueryBuilder('unitLog', runner)
          .where('unitLog.unitid IN (:...unitIds)', { unitIds: batchIds })
          // All keys contribute to the timeline. Only state events need their payloads.
          .select('unitLog.id', 'id')
          .addSelect('unitLog.unitid', 'unitid')
          .addSelect('unitLog.key', 'key')
          .addSelect("CASE WHEN unitLog.key IN ('PLAYER', 'PRESENTATION_PROGRESS', 'RESPONSE_PROGRESS') THEN unitLog.parameter END", 'parameter')
          .addSelect('unitLog.ts', 'ts')
          .orderBy('unitLog.unitid', 'ASC')
          .addOrderBy('unitLog.id', 'ASC')
          .limit(pageSize);
        if (cursor) {
          query.andWhere('(unitLog.unitid, unitLog.id) > (:lastUnit, :lastId)', {
            lastUnit: cursor.unitid, lastId: cursor.id
          });
        }
        const page = await query.getRawMany<UnitLog>();
        collectUnitStates(page, states);
        cursor = page.length === pageSize ? page[page.length - 1] : undefined;
      } while (cursor);
    }
    return states;
  }

  private async loadBatchRows(uniqueBookletIds: number[], timingOnly: boolean, runner?: QueryRunner) {
    const loadLogs = () => this.loadLogAnomalyRowsInBatches(
      uniqueBookletIds,
      batchIds => this.bookletLogRepository
        .createQueryBuilder('bookletLog', runner)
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
    );
    const loadSessions = () => this.loadLogAnomalyRowsInBatches(
      uniqueBookletIds,
      batchIds => this.sessionRepository
        .createQueryBuilder('session', runner)
        .where('session.bookletid IN (:...bookletIds)', {
          bookletIds: batchIds
        })
        .select('session.id', 'id')
        .addSelect('session.bookletid', 'bookletid')
        .addSelect('session.ts', 'ts')
        .addSelect('session.loadcompletems', 'loadcompletems')
        .orderBy('session.bookletid', 'ASC')
        .addOrderBy('session.id', 'ASC')
        .getRawMany<LogAnomalySessionRow>()
    );
    const loadUnits = () => (timingOnly ? [] : this.loadLogAnomalyRowsInBatches(
      uniqueBookletIds,
      batchIds => this.unitRepository
        .createQueryBuilder('unit', runner)
        .where('unit.bookletid IN (:...bookletIds)', {
          bookletIds: batchIds
        })
        .select(['unit.id', 'unit.bookletid', 'unit.name', 'unit.alias'])
        .orderBy('unit.bookletid', 'ASC')
        .addOrderBy('unit.id', 'ASC')
        .getMany()
    ));

    // A transactional search already holds its connection. Never queue parallel SQL on it.
    return runner ?
      [await loadLogs(), await loadSessions(), await loadUnits()] as const :
      Promise.all([loadLogs(), loadSessions(), loadUnits()]);
  }

  private async findLogAnomaliesForBookletBatch(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions,
    timingOnly = false,
    runner?: QueryRunner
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
      await this.getBookletNamesById(uniqueBookletIds, runner) :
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

    const [bookletLogs, sessions, units] = await this.loadBatchRows(uniqueBookletIds, timingOnly, runner);
    const visibleUnits = shouldApplyExclusions ?
      (units || []).filter(unit => (
        !isExcludedLogUnit(
          exclusions,
          bookletNamesById.get(unit.bookletid),
          unit
        )
      )) :
      (units || []);
    const unitIds = visibleUnits.map(unit => Number(unit.id)).filter(id => id > 0);
    const unitLogsByUnit = await this.collectUnitLogs(unitIds, runner);

    const logsByBooklet = new Map<number, BookletLog[]>();
    const sessionsByBooklet = new Map<number, LogAnomalySessionRow[]>();
    const unitsByBooklet = new Map<number, Unit[]>();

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

    uniqueBookletIds.forEach(bookletId => {
      const logs = logsByBooklet.get(bookletId) || [];
      const bookletSessions = sessionsByBooklet.get(bookletId) || [];
      const bookletUnits = unitsByBooklet.get(bookletId) || [];
      const findings = findSessionTimingAnomalies(logs, bookletSessions, thresholds, bookletUnits, unitLogsByUnit);
      if (!timingOnly) {
        findings.push(...findLoadingAnomalies(bookletSessions, bookletUnits, unitLogsByUnit, thresholds));
        findings.push(...evaluateLogStates(logs, bookletUnits, unitLogsByUnit, thresholds.repeatedStartThreshold, bookletSessions));
      }
      if (findings.length || !timingOnly) result.set(bookletId, findings);
    });

    result.forEach(list => list.sort((a, b) => {
      const severityDelta =
        this.getLogAnomalySortValue(a.severity) -
        this.getLogAnomalySortValue(b.severity);
      return severityDelta || a.label.localeCompare(b.label);
    }));

    return result;
  }

  // The generation is shared by all workers and changes on result invalidation.
  private async snapshotKey(workspaceId: number, thresholds: LogAnomalyThresholds, exclusions?: ResolvedWorkspaceExclusions) {
    if (!this.cacheService) return undefined;
    try {
      const version = await this.cacheService.getStrict<number>(LOG_DIAGNOSTICS_VERSION_PREFIX + workspaceId);
      return JSON.stringify([workspaceId, version, thresholds, exclusions]);
    } catch {
      this.snapshots.clear();
      return undefined;
    }
  }

  private coveringSnapshot(key: string, ids: number[]) {
    const snapshot = this.snapshots.get(key);
    return snapshot && snapshot.expires > Date.now() && ids.every(id => snapshot.ids.has(id)) ? snapshot : undefined;
  }

  private selectSnapshot(fullKey: string | undefined, ids: number[], timingOnly: boolean) {
    if (!fullKey) return {};
    // A complete snapshot can answer either query. Timing snapshots never supply other rules.
    const key = timingOnly ? `timing:${fullKey}` : fullKey;
    const cached = this.coveringSnapshot(fullKey, ids) || (timingOnly ? this.coveringSnapshot(key, ids) : undefined);
    return { key, cached };
  }

  private async forEachLogAnomalyBatch(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions: ResolvedWorkspaceExclusions | undefined,
    consumeBatch: (
      anomaliesByBooklet: Map<number, LogAnomalySummary[]>
    ) => void | Promise<void>,
    timingOnly = false,
    workspaceId?: number,
    runner?: QueryRunner
  ): Promise<void> {
    const uniqueBookletIds = Array.from(
      new Set(bookletIds.map(id => Number(id)).filter(id => id > 0))
    );
    const fullKey = workspaceId && uniqueBookletIds.length <= 10000 ?
      await this.snapshotKey(workspaceId, thresholds, exclusions) : undefined;
    const { key, cached } = this.selectSnapshot(fullKey, uniqueBookletIds, timingOnly);
    if (cached) {
      const subset = new Map<number, LogAnomalySummary[]>();
      for (const id of uniqueBookletIds) {
        const match = cached.findings.get(id);
        if (match) subset.set(id, match);
      }
      await consumeBatch(subset);
      return;
    }
    const findings = key ? new Map<number, LogAnomalySummary[]>() : undefined;
    const batches = this.getLogAnomalyIdBatches(uniqueBookletIds);

    for (const [batchIndex, batchIds] of batches.entries()) {
      let phase = 'load-and-analysis';
      try {
        const anomaliesByBooklet =
          await this.findLogAnomaliesForBookletBatch(
            batchIds,
            thresholds,
            exclusions,
            timingOnly,
            runner
          );
        if (findings) anomaliesByBooklet.forEach((items, id) => findings.set(id, items));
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
    if (key && findings) {
      this.snapshots.delete(key);
      const oldest = this.snapshots.keys().next().value;
      if (oldest && this.snapshots.size >= 2) this.snapshots.delete(oldest);
      this.snapshots.set(key, {
        ids: new Set(uniqueBookletIds), findings, expires: Date.now() + 60000
      });
    }
  }

  async findLogAnomaliesForBooklets(
    bookletIds: number[],
    thresholds: LogAnomalyThresholds,
    exclusions?: ResolvedWorkspaceExclusions,
    workspaceId?: number,
    runner?: QueryRunner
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
      },
      false,
      workspaceId,
      runner
    );
    return result;
  }

  private async withVisibleResponses(ids: number[], exclusions: ResolvedWorkspaceExclusions) {
    if (!ids.length) return new Set<number>();
    const query = this.unitRepository.createQueryBuilder('unit')
      .innerJoin('unit.booklet', 'bookletEntity')
      .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
      .innerJoin('unit.responses', 'response')
      .select('unit.bookletid', 'id')
      .distinct(true)
      .where('unit.bookletid = ANY(CAST(:ids AS int[]))', { ids });
    applyExclusionsToQuery(query, exclusions, { bookletInfoAlias: 'bookletinfo' });
    excludeAutocoderGeneratedResponses(query);
    const rows = await query.getRawMany<{ id: number }>();
    return new Set(rows.map(row => Number(row.id)));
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
      bookletsWithLogs: 0,
      reviewWithResponses: 0,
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

    const reviewIds: number[] = [];
    const summary: LogAnomalyDashboardSummary = {
      ...emptySummary,
      totalBooklets: bookletIds.length,
      byCode: {}
    };

    await this.forEachLogAnomalyBatch(
      bookletIds,
      this.buildLogAnomalyThresholds(options),
      await resolveLogExclusions(workspaceId, this.workspaceExclusionService, this.unitRepository.manager, exclusions),
      anomaliesByBooklet => {
        anomaliesByBooklet.forEach((anomalies, id) => {
          if (!anomalies.some(item => item.noLogs)) summary.bookletsWithLogs += 1;
          if (anomalies.length === 0) {
            return;
          }
          summary.totalAnomalyRules += anomalies.length;
          const highest = anomalies[0].severity;
          if (highest === 'critical') summary.criticalBooklets += 1;
          if (highest === 'warning') summary.warningBooklets += 1;
          if (highest === 'info') summary.infoBooklets += 1;
          if (highest !== 'info') reviewIds.push(id);

          anomalies.forEach(anomaly => {
            summary.totalAnomalyEvents += anomaly.count;
            summary.byCode[anomaly.code] =
              (summary.byCode[anomaly.code] || 0) + 1;
          });
        });
      },
      false,
      workspaceId);
    summary.affectedBooklets = reviewIds.length;
    summary.reviewWithResponses = (await this.withVisibleResponses(reviewIds, exclusions)).size;
    return summary;
  }

  async getLogAnomalyDetails(
    workspaceId: number,
    options: Partial<Record<keyof LogAnomalyThresholds | 'limit' | 'offset', number | string>> & { filter?: string } = {}
  ): Promise<LogAnomalyDetailsResponse> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }

    const parsedLimit = Number(options.limit);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ?
      Math.min(Math.max(1, Math.floor(parsedLimit)), 1000) :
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
      await resolveLogExclusions(workspaceId, this.workspaceExclusionService, this.unitRepository.manager, exclusions),
      workspaceId
    );
    const filters = expandLogFilters([typeof options.filter === 'string' ? options.filter || 'review' : 'review']);
    const offset = Math.max(0, Math.trunc(Number(options.offset) || 0));

    const details = filteredRows
      .map((row): LogAnomalyDetailRow | null => {
        const bookletId = Number(row.bookletId);
        const anomalies = anomaliesByBooklet.get(bookletId) || [];
        const maxSeverity = anomalies[0]?.severity;
        if (!maxSeverity || !matchesLogFilters(anomalies, filters)) return null;
        return {
          bookletId,
          booklet: String(row.booklet || ''),
          personId: Number(row.personId),
          code: String(row.code || ''),
          group: String(row.group || ''),
          login: String(row.login || ''),
          hasResponses: false,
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
          a.booklet.localeCompare(b.booklet) || a.bookletId - b.bookletId;
      });

    const data = details.slice(offset, offset + limit);
    const visible = await this.withVisibleResponses(details.map(row => row.bookletId), exclusions);
    return {
      total: details.length,
      withResponses: visible.size,
      data: data.map(row => ({ ...row, hasResponses: visible.has(row.bookletId) }))
    };
  }
}
