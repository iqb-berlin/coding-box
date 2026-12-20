import {
  Inject,
  BadRequestException, Injectable, Logger
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import type { BookletLogsForUnitResponse, UnitLogRow } from '../../../../../../../api-dto/test-results/test-result-logs.dto';
import { CacheService } from '../../../cache/cache.service';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { Booklet } from '../../entities/booklet.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import Persons from '../../entities/persons.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { Session } from '../../entities/session.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import {
  statusNumberToString
} from '../../utils/response-status-converter';
import { buildPersonResults, PersonBookletResult } from './person-results';
import { UnitTagService } from '../workspace/unit-tag.service';
import { OVERVIEW_STATS_CACHE_PREFIX } from '../workspace/workspace-constants';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import {
  applyExclusionsToQuery, applyIgnoredBookletsToQuery, excludeAutocoderGeneratedResponses, nonAutocoderGeneratedResponseCondition
} from './test-results.util';
import { QuickSearchResult, QuickSearchResultKind, WorkspaceOverviewStats } from './workspace-test-results.types';
import { formatQuickSearchResults, selectQuickResponseRows } from './quick-search-results';
import { TestResultsResponsesService } from './test-results-responses.service';

@Injectable()
export class TestResultsQueryService {
  private readonly logger = new Logger(TestResultsQueryService.name);

  constructor(
    @InjectRepository(Persons)
    private personsRepository: Repository<Persons>,
    @InjectRepository(Unit)
    private unitRepository: Repository<Unit>,
    @InjectRepository(Booklet)
    private bookletRepository: Repository<Booklet>,
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    @InjectRepository(BookletLog)
    private bookletLogRepository: Repository<BookletLog>,
    @InjectRepository(Session)
    private sessionRepository: Repository<Session>,
    @InjectRepository(UnitLog)
    private unitLogRepository: Repository<UnitLog>,
    private readonly unitTagService: UnitTagService,
    private readonly cacheService: CacheService,
    @Inject(WorkspaceExclusionService)
    private readonly workspaceExclusionService: WorkspaceExclusionService,
    private readonly responses: TestResultsResponsesService
  ) {}

  private mapSessionCounts(
    rows: Array<{ value: string | null; count: string | number }>
  ): Record<string, number> {
    const out: Record<string, number> = {};
    (rows || []).forEach(r => {
      const key = String((r.value || '').trim() || 'unknown');
      out[key] = Number(r.count) || 0;
    });
    return out;
  }

  private sessionCounts(workspaceId: number, ignoredBooklets: string[], field: 'browser' | 'os' | 'screen') {
    const query = this.sessionRepository
      .createQueryBuilder('session')
      .innerJoin('session.booklet', 'booklet')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true });
    applyIgnoredBookletsToQuery(query, ignoredBooklets);
    return query.select(`session.${field}`, 'value')
      .addSelect('COUNT(session.id)', 'count')
      .groupBy(`session.${field}`)
      .getRawMany<{ value: string | null; count: string | number }>();
  }

  async getWorkspaceTestResultsOverview(workspaceId: number): Promise<WorkspaceOverviewStats> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }

    const cacheKey = `${OVERVIEW_STATS_CACHE_PREFIX}${workspaceId}`;
    const cachedOverview = await this.cacheService.get<WorkspaceOverviewStats>(cacheKey);
    if (cachedOverview) {
      return cachedOverview;
    }

    const testPersonsPromise = this.personsRepository.count({
      where: { workspace_id: workspaceId, consider: true }
    });

    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);

    const testGroupsPromise = this.personsRepository
      .createQueryBuilder('person')
      .select('COUNT(DISTINCT person.group)', 'count')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .getRawOne()
      .then(res => Number(res?.count || 0));

    const uniqueBookletsQuery = this.bookletRepository
      .createQueryBuilder('booklet')
      .innerJoin('booklet.person', 'person')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .select('COUNT(DISTINCT bookletinfo.name)', 'count')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true });
    applyIgnoredBookletsToQuery(uniqueBookletsQuery, exclusions.ignoredBooklets);
    const uniqueBookletsPromise = uniqueBookletsQuery
      .getRawOne()
      .then(res => Number(res?.count || 0));

    const unitKeyQuery = this.unitRepository
      .createQueryBuilder('unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .select('DISTINCT COALESCE(unit.alias, unit.name)', 'unitKey')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true });

    applyExclusionsToQuery(unitKeyQuery, exclusions);
    const uniqueUnitsPromise = unitKeyQuery
      .select('COUNT(DISTINCT COALESCE(unit.alias, unit.name))', 'count')
      .getRawOne()
      .then(res => Number(res?.count || 0));

    const statusRowsPromise = this.responses.getResponseStatusCounts(workspaceId, exclusions);

    const [
      testPersons,
      testGroups,
      uniqueBooklets,
      uniqueUnits,
      statusRows,
      browserRows,
      osRows,
      screenRows
    ] = await Promise.all([
      testPersonsPromise,
      testGroupsPromise,
      uniqueBookletsPromise,
      uniqueUnitsPromise,
      statusRowsPromise,
      this.sessionCounts(workspaceId, exclusions.ignoredBooklets, 'browser'),
      this.sessionCounts(workspaceId, exclusions.ignoredBooklets, 'os'),
      this.sessionCounts(workspaceId, exclusions.ignoredBooklets, 'screen')
    ]);

    const responseStatusCounts: Record<string, number> = {};
    (statusRows || []).forEach(r => {
      const num = Number(r.status);
      const label = statusNumberToString(num) || String(num);
      responseStatusCounts[label] = Number(r.count) || 0;
    });

    const sessionBrowserCounts = this.mapSessionCounts(browserRows);
    const sessionOsCounts = this.mapSessionCounts(osRows);
    const sessionScreenCounts = this.mapSessionCounts(screenRows);

    const result = {
      testPersons,
      testGroups,
      uniqueBooklets,
      uniqueUnits,
      uniqueResponses: Object.values(responseStatusCounts).reduce((total, count) => total + count, 0),
      responseStatusCounts,
      sessionBrowserCounts,
      sessionOsCounts,
      sessionScreenCounts
    };

    await this.cacheService.set(cacheKey, result, 60); // Cache for 1 minute
    return result;
  }

  async findPersonTestResults(
    personId: number,
    workspaceId: number
  ): Promise<PersonBookletResult[]> {
    if (!personId || !workspaceId) {
      throw new Error('Both personId and workspaceId are required.');
    }

    this.logger.log(
      `Fetching booklet data for person ${personId} in workspace ${workspaceId}`
    );

    try {
      this.logger.log(
        `Fetching booklets, bookletInfo data, units, and test results for personId: ${personId} and workspaceId: ${workspaceId}`
      );

      const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
      const bookletsQuery = this.bookletRepository
        .createQueryBuilder('booklet')
        .innerJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
        .where('booklet.personid = :personId', { personId })
        .select(['booklet.id', 'bookletinfo.name']);
      applyIgnoredBookletsToQuery(bookletsQuery, exclusions.ignoredBooklets);
      const booklets = await bookletsQuery
        .getMany();

      if (!booklets || booklets.length === 0) {
        this.logger.log(`No booklets found for personId: ${personId}`);
        return [];
      }

      const bookletIds = booklets.map(booklet => booklet.id);

      const units = await this.unitRepository
        .createQueryBuilder('unit')
        .leftJoinAndSelect(
          'unit.responses',
          'response',
          nonAutocoderGeneratedResponseCondition(
            'response'
          )
        )
        .where('unit.bookletid IN (:...bookletIds)', { bookletIds })
        .select([
          'unit.id',
          'unit.name',
          'unit.alias',
          'unit.bookletid',
          'response.id',
          'response.unitid',
          'response.variableid',
          'response.status',
          'response.value',
          'response.subform',
          'response.code_v1',
          'response.score_v1',
          'response.status_v1'
        ])
        .getMany();

      const unitIds = units.map(unit => unit.id);

      const bookletLogs = await this.bookletLogRepository
        .createQueryBuilder('bookletLog')
        .where('bookletLog.bookletid IN (:...bookletIds)', { bookletIds })
        .select([
          'bookletLog.id',
          'bookletLog.bookletid',
          'bookletLog.ts',
          'bookletLog.parameter',
          'bookletLog.key'
        ])
        .getMany();

      const tags = unitIds.length ? await this.unitTagService.findAllByUnitIds(workspaceId, unitIds) : [];
      return buildPersonResults(booklets, units, bookletLogs, tags, exclusions);
    } catch (error) {
      this.logger.error(
        `Failed to fetch booklets, bookletInfo, units, and results for personId: ${personId} and workspaceId: ${workspaceId}`,
        getErrorStack(error)
      );
      throw new Error(
        'An error occurred while fetching booklets, their info, units, and test results.'
      );
    }
  }

  async findTestResults(
    workspace_id: number,
    options: { page: number; limit: number; searchText?: string }
  ): Promise<[Persons[], number]> {
    const { page, limit, searchText } = options;

    if (!workspace_id || workspace_id <= 0) {
      throw new Error('Invalid workspace_id provided');
    }

    const MAX_LIMIT = 500;
    const validPage = Math.max(1, page); // minimum 1
    const validLimit = Math.min(Math.max(1, limit), MAX_LIMIT); // Between 1 and MAX_LIMIT

    this.logger.log(
      `Fetching test results for workspace ${workspace_id} (page ${validPage}, limit ${validLimit})`
    );

    try {
      const queryBuilder = this.personsRepository
        .createQueryBuilder('person')
        .where('person.workspace_id = :workspace_id', { workspace_id })
        .andWhere('person.consider = :consider', { consider: true })
        .select([
          'person.id',
          'person.group',
          'person.login',
          'person.code',
          'person.uploaded_at'
        ]);

      if (searchText && searchText.trim() !== '') {
        queryBuilder.andWhere(
          '(person.code ILIKE :searchText OR person.group ILIKE :searchText OR person.login ILIKE :searchText)',
          { searchText: `%${searchText.trim()}%` }
        );
      }

      queryBuilder
        .skip((validPage - 1) * validLimit)
        .take(validLimit)
        .orderBy('person.code', 'ASC')
        .addOrderBy('person.id', 'ASC');

      const [results, total] = await queryBuilder.getManyAndCount();
      return [results, total];
    } catch (error) {
      this.logger.error(
        `Failed to fetch test results for workspace_id ${workspace_id}: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error('An error occurred while fetching test results');
    }
  }

  private selectQuickUnits(query: SelectQueryBuilder<Unit>, limit: number) {
    return query
      .select([
        'unit.id AS "unitId"',
        'unit.name AS "unitName"',
        'unit.alias AS "unitAlias"',
        'booklet.id AS "bookletId"',
        'bookletinfo.name AS "bookletName"',
        'person.id AS "personId"',
        'person.code AS "personCode"',
        'person.group AS "personGroup"',
        'person.login AS "personLogin"',
        '(SELECT r.id FROM response r WHERE r.unitid = unit.id AND r.is_autocoder_generated IS NOT TRUE ORDER BY r.id ASC LIMIT 1) AS "responseId"'
      ])
      .orderBy('COALESCE(unit.alias, unit.name)', 'ASC')
      .addOrderBy('person.code', 'ASC')
      .limit(limit)
      .getRawMany();
  }

  private async quickSearchQueries(workspaceId: number, term: string) {
    const likeQuery = `%${term}%`;
    const exclusions =
      await this.workspaceExclusionService.resolveExclusionsForQueries(
        workspaceId
      );

    const personQb = this.personsRepository
      .createQueryBuilder('person')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere(
        '(person.code ILIKE :query OR person.group ILIKE :query OR person.login ILIKE :query)',
        { query: likeQuery }
      );

    const bookletQb = this.bookletRepository
      .createQueryBuilder('booklet')
      .innerJoin('booklet.person', 'person')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere('bookletinfo.name ILIKE :query', { query: likeQuery });
    applyIgnoredBookletsToQuery(bookletQb, exclusions.ignoredBooklets);

    const unitQb = this.unitRepository
      .createQueryBuilder('unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere('(unit.name ILIKE :query OR unit.alias ILIKE :query)', {
        query: likeQuery
      });
    applyExclusionsToQuery(unitQb, exclusions);

    const responseQb = this.responseRepository
      .createQueryBuilder('response')
      .innerJoin('response.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.person', 'person')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('person.consider = :consider', { consider: true })
      .andWhere(
        '(response.variableid ILIKE :query OR response.value ILIKE :query)',
        { query: likeQuery }
      );
    applyExclusionsToQuery(responseQb, exclusions);
    excludeAutocoderGeneratedResponses(responseQb);

    return {
      personQb, bookletQb, unitQb, responseQb
    };
  }

  async quickSearchTestResults(
    workspaceId: number,
    query: string,
    limit = 8,
    kind?: QuickSearchResultKind,
    responsePreview = false
  ): Promise<QuickSearchResult> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }

    if (kind !== undefined && !['person', 'booklet', 'unit', 'response'].includes(kind)) {
      throw new BadRequestException('Invalid quick search category');
    }

    const normalizedQuery = String(query || '').trim();
    const validLimit = Math.min(Math.max(1, Number(limit || 8)), 20);
    if (normalizedQuery.length < 2) {
      return formatQuickSearchResults(normalizedQuery, validLimit, {
        person: [], booklet: [], unit: [], response: []
      }, {
        person: 0, booklet: 0, unit: 0, response: 0
      });
    }

    const {
      personQb, bookletQb, unitQb, responseQb
    } = await this.quickSearchQueries(workspaceId, normalizedQuery);
    const run = <T>(
      category: QuickSearchResultKind, queryFn: () => Promise<T>, fallback: T
    ): T | Promise<T> => ((!kind || kind === category) ? queryFn() : fallback);

    const [
      personTotal,
      bookletTotal,
      unitTotal,
      responseTotal,
      personRows,
      bookletRows,
      unitRows,
      responseRows
    ] = await Promise.all([
      run('person', () => personQb.clone().getCount(), 0),
      run('booklet', () => bookletQb.clone().getCount(), 0),
      run('unit', () => unitQb.clone().getCount(), 0),
      responsePreview ? 0 : run('response', () => responseQb.clone().getCount(), 0),
      run('person', () => personQb
        .clone()
        .select([
          'person.id AS "personId"',
          'person.code AS "personCode"',
          'person.group AS "personGroup"',
          'person.login AS "personLogin"'
        ])
        .orderBy('CASE WHEN lower(person.login) = lower(:exactLogin) THEN 0 ELSE 1 END', 'ASC')
        .setParameter('exactLogin', normalizedQuery)
        .addOrderBy('person.code', 'ASC')
        .addOrderBy('person.login', 'ASC')
        .limit(validLimit)
        .getRawMany(), []),
      run('booklet', () => bookletQb
        .clone()
        .select([
          'booklet.id AS "bookletId"',
          'bookletinfo.name AS "bookletName"',
          'person.id AS "personId"',
          'person.code AS "personCode"',
          'person.group AS "personGroup"',
          'person.login AS "personLogin"'
        ])
        .orderBy('bookletinfo.name', 'ASC')
        .addOrderBy('person.code', 'ASC')
        .limit(validLimit)
        .getRawMany(), []),
      run('unit', () => this.selectQuickUnits(unitQb.clone(), validLimit), []),
      run('response', () => selectQuickResponseRows(responseQb, validLimit, responsePreview), [])
    ]);

    const visibleResponses = responseRows.slice(0, validLimit);
    const result = formatQuickSearchResults(normalizedQuery, validLimit, {
      person: personRows, booklet: bookletRows, unit: unitRows, response: visibleResponses
    }, {
      person: personTotal,
      booklet: bookletTotal,
      unit: unitTotal,
      response: responsePreview ? visibleResponses.length : responseTotal
    });
    if (responsePreview && (!kind || kind === 'response')) {
      result.hasMoreResponses = responseRows.length > validLimit;
    }
    return result;
  }

  async findWorkspaceResponses(
    workspace_id: number,
    options?: { page: number; limit: number }
  ): Promise<[ResponseEntity[], number]> {
    this.logger.log('Returning responses for workspace', workspace_id);

    const queryBuilder = this.responseRepository
      .createQueryBuilder('response')
      .innerJoinAndSelect('response.unit', 'unit')
      .innerJoinAndSelect('unit.booklet', 'booklet')
      .innerJoinAndSelect('booklet.person', 'person')
      .innerJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
      .where('person.workspace_id = :workspace_id', { workspace_id })
      .andWhere('person.consider = :consider', { consider: true })
      .orderBy('response.id', 'ASC');

    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspace_id);
    applyExclusionsToQuery(queryBuilder, exclusions);
    excludeAutocoderGeneratedResponses(queryBuilder);

    if (options) {
      const { page, limit } = options;
      const MAX_LIMIT = 500;
      const validPage = Math.max(1, page);
      const validLimit = Math.min(Math.max(1, limit), MAX_LIMIT);

      queryBuilder.skip((validPage - 1) * validLimit).take(validLimit);
      const result = await queryBuilder.getManyAndCount();

      this.logger.log(
        `Found ${result[0].length} responses (page ${validPage}, limit ${validLimit}, total ${result[1]}) for workspace ${workspace_id}`
      );
      return result;
    }

    const result = await queryBuilder.getManyAndCount();
    this.logger.log(
      `Found ${result[0].length} responses for workspace ${workspace_id}`
    );

    return result;
  }

  async findUnitLogs(workspaceId: number, unitId: number): Promise<UnitLogRow[]> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }
    if (!unitId || unitId <= 0) {
      throw new Error('Invalid unitId provided');
    }

    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const query = this.unitLogRepository
      .createQueryBuilder('unitLog')
      .innerJoin('unitLog.unit', 'unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('unit.id = :unitId', { unitId })
      .select([
        'unitLog.id AS "id"',
        'unitLog.unitid AS "unitid"',
        'unitLog.ts AS "ts"',
        'unitLog.key AS "key"',
        'unitLog.parameter AS "parameter"'
      ])
      .orderBy('unitLog.id', 'ASC');
    applyExclusionsToQuery(query, exclusions);
    const raw = await query
      .getRawMany<{
      id: number;
      unitid: number;
      ts: number | null;
      key: string;
      parameter: string | null;
    }>();

    return (raw || []).map(r => ({
      id: Number(r.id),
      unitid: Number(r.unitid),
      ts: r.ts !== null && r.ts !== undefined ? String(r.ts) : '',
      key: String(r.key || ''),
      parameter:
        r.parameter !== null && r.parameter !== undefined ?
          String(r.parameter) :
          ''
    }));
  }

  async findBookletLogsByUnitId(workspaceId: number, unitId: number): Promise<BookletLogsForUnitResponse> {
    if (!workspaceId || workspaceId <= 0) {
      throw new Error('Invalid workspaceId provided');
    }
    if (!unitId || unitId <= 0) {
      throw new Error('Invalid unitId provided');
    }

    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const unitQuery = this.unitRepository
      .createQueryBuilder('unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .innerJoin('booklet.person', 'person')
      .where('person.workspace_id = :workspaceId', { workspaceId })
      .andWhere('unit.id = :unitId', { unitId })
      .select(['unit.id', 'unit.bookletid']);
    applyExclusionsToQuery(unitQuery, exclusions);
    const unitRow = await unitQuery
      .getOne();

    if (!unitRow) {
      throw new Error('Unit not found.');
    }

    const bookletId = Number(unitRow.bookletid);
    const unitsInBookletQuery = this.unitRepository
      .createQueryBuilder('unit')
      .innerJoin('unit.booklet', 'booklet')
      .innerJoin('booklet.bookletinfo', 'bookletinfo')
      .where('unit.bookletid = :bookletId', { bookletId })
      .select(['unit.id', 'unit.bookletid', 'unit.name', 'unit.alias'])
      .orderBy('unit.id', 'ASC');
    applyExclusionsToQuery(unitsInBookletQuery, exclusions);

    const [bookletLogs, sessions, units] = await Promise.all([
      this.bookletLogRepository
        .createQueryBuilder('bookletLog')
        .where('bookletLog.bookletid = :bookletId', { bookletId })
        .select([
          'bookletLog.id',
          'bookletLog.bookletid',
          'bookletLog.ts',
          'bookletLog.parameter',
          'bookletLog.key'
        ])
        .orderBy('bookletLog.id', 'ASC')
        .getMany(),
      this.sessionRepository
        .createQueryBuilder('session')
        .innerJoin('session.booklet', 'booklet')
        .innerJoin('booklet.person', 'person')
        .where('person.workspace_id = :workspaceId', { workspaceId })
        .andWhere('booklet.id = :bookletId', { bookletId })
        .select([
          'session.id',
          'session.browser',
          'session.os',
          'session.screen',
          'session.ts'
        ])
        .orderBy('session.id', 'ASC')
        .getMany(),
      unitsInBookletQuery.getMany()
    ]);

    return {
      bookletId,
      logs: (bookletLogs || []).map(l => ({
        id: l.id,
        bookletid: l.bookletid,
        ts: l.ts !== null && l.ts !== undefined ? String(l.ts) : '',
        key: l.key,
        parameter: l.parameter || ''
      })),
      sessions: (sessions || []).map(s => ({
        id: s.id,
        browser: s.browser || '',
        os: s.os || '',
        screen: s.screen || '',
        ts: s.ts !== null && s.ts !== undefined ? String(s.ts) : ''
      })),
      units: (units || []).map(u => ({
        id: u.id,
        bookletid: u.bookletid,
        name: u.name,
        alias: u.alias,
        logs: []
      }))
    };
  }
}
