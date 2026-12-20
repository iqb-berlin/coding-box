import {
  Inject,
  Injectable
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  QueryRunner,
  Repository,
  SelectQueryBuilder
} from 'typeorm';
import {
  toRegexSearchException,
  toResponseValueSearchException,
  validatePostgresRegexSearchPatterns,
  withRegexSearchStatementTimeout,
  withResponseValueSearchStatementTimeout
} from '../../../utils/regex-search.util';
import { Booklet } from '../../entities/booklet.entity';
import { ResponseEntity } from '../../entities/response.entity';
import {
  statusNumberToString
} from '../../utils/response-status-converter';
import {
  ResolvedWorkspaceExclusions, WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';
import { TestResultsAnomaliesService } from './test-results-anomalies.service';
import { FlatResponseCounts } from './flat-response-counts';
import { resolveLogExclusions } from './log-exclusions';
import {
  applyExclusionsToQuery, applyFlatResponseTextFilters, applyIgnoredBookletsToQuery, excludeAutocoderGeneratedResponses
} from './test-results.util';
import {
  FlatResponseOptions, FlatResponseResult, LogAnomalySummary, LogAnomalyThresholds
} from './workspace-test-results.types';
import {
  applyFlatResponseFilters, buildLongLoadingFilter, FlatResponseFilters, normalizeFlatResponseFilters, RESPONSE_VALUE_SEARCH_PREFIX_LENGTH
} from './flat-response-filters';

const MAX_FLAT_RESPONSE_PAGE_SIZE = 500;
// For short skips, reading the page in parallel with COUNT is faster than waiting
// for the count to calculate a reverse offset (measured with 250,000 responses).
const DEEP_PAGE_OFFSET = 40_000;

@Injectable()
export class TestResultsResponsesService {
  private readonly counts = new FlatResponseCounts();

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    private readonly connection: DataSource,
    @Inject(WorkspaceExclusionService)
    private readonly workspaceExclusionService: WorkspaceExclusionService,
    private readonly anomalies: TestResultsAnomaliesService
  ) {}

  getResponseStatusCounts(workspaceId: number, exclusions: ResolvedWorkspaceExclusions) {
    const query = this.createFlatResponseQuery(workspaceId);
    applyExclusionsToQuery(query, exclusions, { bookletInfoAlias: 'bookletinfo' });
    return this.counts.byStatus(query);
  }

  async findFlatResponses(
    workspaceId: number,
    options: FlatResponseOptions,
    queryRunner?: QueryRunner
  ): Promise<FlatResponseResult> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }

    const hasRegexTextFilter = options.regexSearch === true && [
      options.code,
      options.group,
      options.login,
      options.booklet,
      options.unit,
      options.response
    ].some(value => String(value || '').trim().length > 0);
    const hasResponseValueFilter = String(options.responseValue || '')
      .trim().length > 0;

    if (hasRegexTextFilter && !queryRunner) {
      try {
        return await withRegexSearchStatementTimeout(
          this.connection,
          async runner => {
            await validatePostgresRegexSearchPatterns(runner, [
              { fieldName: 'code', pattern: options.code },
              { fieldName: 'group', pattern: options.group },
              { fieldName: 'login', pattern: options.login },
              { fieldName: 'booklet', pattern: options.booklet },
              { fieldName: 'unit', pattern: options.unit },
              { fieldName: 'response', pattern: options.response }
            ]);
            return this.findFlatResponses(workspaceId, options, runner);
          }
        );
      } catch (error) {
        const regexError = toRegexSearchException(error);
        if (regexError) {
          throw regexError;
        }
        throw error;
      }
    }

    if (hasResponseValueFilter && !queryRunner) {
      try {
        return await withResponseValueSearchStatementTimeout(
          this.connection,
          runner => this.findFlatResponses(workspaceId, options, runner)
        );
      } catch (error) {
        const searchError = toResponseValueSearchException(error);
        if (searchError) {
          throw searchError;
        }
        throw error;
      }
    }

    return this.queryFlatResponses(workspaceId, options, queryRunner);
  }

  private async prepareFlatFilters(workspaceId: number, options: FlatResponseOptions, queryRunner?: QueryRunner) {
    const filters = normalizeFlatResponseFilters(options);
    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId, queryRunner?.manager);
    const logAnomalyThresholds = this.anomalies.buildLogAnomalyThresholds({
      longLoadingThresholdMs: filters.longLoadingThresholdMs,
      focusLostThresholdMs: options.focusLostThresholdMs,
      sessionSpanThresholdMs: options.sessionSpanThresholdMs,
      repeatedStartThreshold: options.repeatedStartThreshold
    });
    const logAnomalyCodes = filters.logAnomalies;
    const logExclusions = filters.includeLogAnomalies || logAnomalyCodes.length || filters.unitProgress.length || filters.includeUnitTime ?
      await resolveLogExclusions(workspaceId, this.workspaceExclusionService, queryRunner?.manager ?? this.connection.manager, exclusions) : exclusions;
    const matchingBooklets = logAnomalyCodes.length ?
      await this.findMatchingBookletIds(workspaceId, logAnomalyCodes, logAnomalyThresholds, logExclusions, filters, queryRunner) :
      undefined;
    return {
      filters, exclusions, logExclusions, logAnomalyThresholds, matchingBooklets
    };
  }

  private async queryFlatResponses(
    workspaceId: number,
    options: FlatResponseOptions,
    queryRunner?: QueryRunner
  ): Promise<FlatResponseResult> {
    const {
      filters, exclusions, logExclusions, logAnomalyThresholds, matchingBooklets
    } = await this.prepareFlatFilters(workspaceId, options, queryRunner);
    if (matchingBooklets?.length === 0) return [[], 0];

    const loadingFilter = await buildLongLoadingFilter(queryRunner || this.connection, workspaceId, filters, logExclusions);
    const createQuery = (runner = queryRunner) => {
      const query = this.createFlatResponseQuery(workspaceId, runner);
      applyFlatResponseFilters(query, filters, logExclusions);
      applyExclusionsToQuery(query, exclusions, { bookletInfoAlias: 'bookletinfo' });
      if (matchingBooklets) {
        // A semi-join lets PostgreSQL hash the matching IDs once for broad log filters.
        query.andWhere('bookletEntity.id IN (SELECT unnest(CAST(:matchingBooklets AS int[])))', { matchingBooklets });
      }
      if (loadingFilter) query.andWhere(loadingFilter.condition, loadingFilter.parameters);
      return query;
    };
    const validPage = Math.max(1, Number(options.page || 1));
    const validLimit = Math.min(Math.max(1, Number(options.limit || 50)), MAX_FLAT_RESPONSE_PAGE_SIZE);
    const offset = (validPage - 1) * validLimit;
    const countRows = (runner = queryRunner) => createQuery(runner)
      .select('COUNT(response.id)', 'cnt')
      .getRawOne()
      .then(r => Number(r?.cnt || 0));
    const createPage = (runner = queryRunner) => this.createFlatResponsePageQuery(
      createQuery(runner), validPage, validLimit, Boolean(filters.tags)
    );
    let total: number;
    let raw: Record<string, unknown>[];
    if (filters.responseValue || (filters.regexSearch && filters.response)) {
      // These searches run sequentially on one transaction. Evaluate their text predicate once.
      raw = await createPage().addSelect('COUNT(*) OVER()', 'matchedCount').getRawMany();
      if (raw.length) total = Number(raw[0].matchedCount);
      else total = validPage === 1 ? 0 : await countRows();
    } else if (queryRunner) {
      total = await countRows();
      raw = await createPage().getRawMany();
    } else if (validPage === 1 && !matchingBooklets && !loadingFilter) {
      [total, raw] = await this.counts.firstPage(createPage(), createQuery());
    } else if (offset >= DEEP_PAGE_OFFSET) {
      // The reverse offset depends on the exact count, even if an import commits between reads.
      [total, raw] = await this.connection.transaction('REPEATABLE READ', async manager => {
        const count = await this.counts.inRepeatableRead(manager, createQuery(manager.queryRunner));
        if (offset >= count) return [count, []];
        const page = createPage(manager.queryRunner);
        return [count, await this.readOffsetPage(page, offset, validLimit, count)];
      });
    } else {
      const pageQuery = createPage();
      const rows = validPage === 1 && matchingBooklets ?
        this.readFirstLogPage(pageQuery, validLimit, matchingBooklets.length) :
        pageQuery.getRawMany();
      [total, raw] = await Promise.all([countRows(), rows]);
    }

    const mapped = this.mapFlatResponses(raw);
    const anomaliesByBooklet = filters.includeLogAnomalies ?
      await this.anomalies.findLogAnomaliesForBooklets(
        mapped.map(row => row.bookletId),
        logAnomalyThresholds,
        logExclusions,
        workspaceId,
        queryRunner
      ) :
      new Map<number, LogAnomalySummary[]>();

    // A row carries the booklet status only. Unit links belong to the details dialog.
    anomaliesByBooklet.forEach((items, id) => {
      if (items.some(item => item.units)) {
        anomaliesByBooklet.set(id, items.map(item => ({ ...item, units: undefined })));
      }
    });
    return [
      mapped.map(row => ({
        ...row,
        hasImportedLogs: filters.includeLogAnomalies ? !anomaliesByBooklet.get(row.bookletId)?.some(item => item.noLogs) : undefined,
        logAnomalies: (anomaliesByBooklet.get(row.bookletId) || []).filter(item => !item.noLogs)
      })),
      total
    ];
  }

  private mapFlatResponses(raw: Record<string, unknown>[]) {
    return (raw || []).map(r => {
      const tagsStr = String(r.tags || '');
      const tagList = tagsStr ?
        tagsStr
          .split(',')
          .map(t => t.trim())
          .filter(Boolean) :
        [];

      const statusNum = Number(r.responseStatus);
      const statusLabel = statusNumberToString(statusNum);
      return {
        bookletId: Number(r.bookletId),
        responseId: Number(r.responseId),
        unitId: Number(r.unitId),
        personId: Number(r.personId),
        code: String(r.code || ''),
        group: String(r.group || ''),
        login: String(r.login || ''),
        booklet: String(r.booklet || ''),
        unit: String(r.unit || ''),
        response: String(r.response || ''),
        responseStatus: statusLabel || String(r.responseStatus ?? ''),
        responseValue: String(r.responseValue ?? ''),
        tags: tagList,
        logAnomalies: []
      };
    });
  }

  private async readOffsetPage(
    page: SelectQueryBuilder<ResponseEntity>, offset: number, limit: number, total: number
  ): Promise<Record<string, unknown>[]> {
    const size = Math.min(limit, total - offset);
    const fromEnd = total - offset - size;
    const reverse = fromEnd < offset;
    // Skip only IDs. The outer query computes values and tags for at most one page,
    // and restores the public order, including NULL aliases and ties on variable ID.
    const ids = this.orderResponses(page.clone().select('response.id'), reverse ? 'DESC' : 'ASC')
      .offset(reverse ? fromEnd : offset)
      .limit(size);
    return page
      .where(`response.id IN (${ids.getQuery()})`)
      .offset(0)
      .limit(size)
      .getRawMany();
  }

  private async readFirstLogPage(page: SelectQueryBuilder<ResponseEntity>, limit: number, bookletCount: number) {
    if (bookletCount <= limit) return page.getRawMany();
    // All rows of these booklets precede the rest under the page's first two sort keys.
    // WITH TIES retains booklets from different people sharing the same code and name.
    const prefix = await page.clone().andWhere(`bookletEntity.id IN (
      SELECT b.id FROM booklet b
      JOIN persons p ON p.id = b.personid JOIN bookletinfo bi ON bi.id = b.infoid
      WHERE b.id IN (SELECT unnest(CAST(:matchingBooklets AS int[])))
      ORDER BY p.code, bi.name FETCH FIRST (:bookletLimit) ROWS WITH TIES
    )`, { bookletLimit: limit }).getRawMany();
    // Other filters or empty booklets can leave fewer than a full page in the prefix.
    return prefix.length === limit ? prefix : page.getRawMany();
  }

  private async findMatchingBookletIds(
    workspaceId: number,
    codes: string[],
    thresholds: LogAnomalyThresholds,
    exclusions: ResolvedWorkspaceExclusions,
    filters: FlatResponseFilters,
    runner?: QueryRunner
  ): Promise<number[]> {
    const query = this.connection.getRepository(Booklet).createQueryBuilder('bookletEntity', runner)
      .innerJoin('bookletEntity.person', 'person')
      .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
      .select('bookletEntity.id', 'id')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = TRUE');
    if (filters.unit) query.innerJoin('bookletEntity.units', 'unit').distinct(true);
    applyFlatResponseTextFilters(query, { ...filters, response: '' });
    applyIgnoredBookletsToQuery(query, exclusions.ignoredBooklets, 'bookletinfo');
    const rows = await query.getRawMany<{ id: number }>();
    return this.anomalies.filterBookletIds(rows.map(row => row.id), codes, thresholds, exclusions, workspaceId, runner);
  }

  private createFlatResponseQuery(
    workspaceId: number,
    queryRunner?: QueryRunner
  ): SelectQueryBuilder<ResponseEntity> {
    const query = this.responseRepository.createQueryBuilder('response', queryRunner)
      .innerJoin('response.unit', 'unit')
      .innerJoin('unit.booklet', 'bookletEntity')
      .innerJoin('bookletEntity.person', 'person')
      .innerJoin('bookletEntity.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true });
    excludeAutocoderGeneratedResponses(query);
    return query;
  }

  private createFlatResponsePageQuery(
    qb: SelectQueryBuilder<ResponseEntity>,
    validPage: number,
    validLimit: number,
    filterTags: boolean
  ) {
    const tagPredicate = filterTags ? 'AND page_tag.tag ILIKE :tags' : '';
    return this.orderResponses(qb, 'ASC')
      .select([
        'bookletEntity.id AS "bookletId"',
        'response.id AS "responseId"',
        'unit.id AS "unitId"',
        'person.id AS "personId"',
        'person.code AS "code"',
        'person.group AS "group"',
        'person.login AS "login"',
        'bookletinfo.name AS "booklet"',
        'COALESCE(unit.alias, unit.name) AS "unit"',
        'response.variableid AS "response"',
        'response.status AS "responseStatus"',
        'SUBSTRING(response.value, 1, :maxResponseValueLen) AS "responseValue"',
        `COALESCE((
          SELECT string_agg(DISTINCT page_tag.tag, ',')
          FROM unit_tag page_tag
          WHERE page_tag."unitId" = unit.id ${tagPredicate}
        ), '') AS "tags"`
      ])
      .setParameter(
        'maxResponseValueLen',
        RESPONSE_VALUE_SEARCH_PREFIX_LENGTH
      )
      .offset((validPage - 1) * validLimit)
      .limit(validLimit);
  }

  private orderResponses(qb: SelectQueryBuilder<ResponseEntity>, direction: 'ASC' | 'DESC') {
    return qb
      .orderBy('person.code', direction)
      .addOrderBy('bookletinfo.name', direction)
      .addOrderBy('unit.alias', direction)
      .addOrderBy('response.variableid', direction)
      .addOrderBy('response.id', direction);
  }
}
