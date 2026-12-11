import {
  Inject,
  Injectable, Logger
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  QueryRunner,
  Repository,
  SelectQueryBuilder
} from 'typeorm';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import {
  assertValidRegexSearchPattern,
  InvalidRegexSearchPatternException,
  toRegexSearchException,
  withRegexSearchStatementTimeout
} from '../../../utils/regex-search.util';
import Persons from '../../entities/persons.entity';
import { ResponseEntity } from '../../entities/response.entity';
import {
  CodingVersion,
  getEffectiveCodingStatusExpression
} from '../../utils/effective-coding-status-expression.util';
import {
  STATISTICS_IGNORED_STATUSES,
  statusNumberToString,
  statusStringToNumber
} from '../../utils/response-status-converter';
import { MANUAL_CODING_SCOPE_KEY_SEPARATOR } from '../../utils/manual-coding-scope.util';
import { CodingListService } from '../coding/coding-list.service';
import {
  WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';
import {
  applyExclusionsToQuery, applyVariableRegexFilter, createGeoGebraValueCondition, excludeAutocoderGeneratedResponses,
  exactVariableIdFromRegex, isLiteralVariablePattern, parseQuotedExactSearchFilter
} from './test-results.util';
import {
  EFFECTIVE_CODING_STATUS_OUTPUT_ALIAS, ResponseSearchSortBy, ResponseSearchSortDirection
} from './workspace-test-results.types';

import { selectResponseIdPage } from './response-id-page';

interface ResponseSearchFilters {
  value?: string;
  variableId?: string;
  unitName?: string;
  bookletName?: string;
  status?: string;
  codedStatus?: string;
  group?: string;
  code?: string;
  codingCode?: string;
  score?: string;
  version?: 'v1' | 'v2' | 'v3';
  geogebra?: boolean;
  derivedOnly?: boolean;
  responseSource?: 'base' | 'derived' | 'all';
  personLogin?: string;
  regexSearch?: boolean;
}

function usesRegexFilter(filters: ResponseSearchFilters): boolean {
  if (!filters.regexSearch) return false;
  const variable = filters.variableId?.trim();
  if (variable && !isLiteralVariablePattern(variable)) return true;
  return [
    filters.unitName,
    filters.bookletName,
    filters.group,
    filters.code,
    filters.personLogin
  ].some(pattern => pattern?.trim());
}

function getIdPageOptions(filters: ResponseSearchFilters, sortBy?: ResponseSearchSortBy) {
  const exactVariableId = filters.regexSearch ? exactVariableIdFromRegex(filters.variableId?.trim() || '') : undefined;
  const reuseMatchIds = Boolean((filters.value || exactVariableId) && !filters.geogebra && !sortBy);
  return { exactVariableId, reuseMatchIds };
}

interface ResponseStatusFilter {
  value: number | null;
  grouped: boolean;
  expression: string;
}

function shouldBoundIdScan(
  version: CodingVersion, filters: ResponseSearchFilters, status: ResponseStatusFilter, sortBy?: ResponseSearchSortBy
): boolean {
  if (sortBy || filters.geogebra) return false;
  // A common v1 status can make PostgreSQL scan earlier workspaces in ID order
  // before finding even the first page. Reuse the minimum ID from the count.
  return status.grouped || !filters.codedStatus ||
    (version === 'v1' && status.value === statusStringToNumber('CODING_COMPLETE'));
}

const RESPONSE_SEARCH_COLUMNS = [
  'response.id', 'response.variableid', 'response.value', 'response.status',
  'response.status_v1', 'response.status_v2', 'response.status_v3',
  'response.code_v1', 'response.code_v2', 'response.code_v3',
  'unit.id', 'unit.name', 'unit.alias', 'booklet.id', 'bookletinfo.id', 'bookletinfo.name',
  'person.id', 'person.login', 'person.code', 'person.group'
];

@Injectable()
export class TestResultsSearchService {
  private readonly logger = new Logger('WorkspaceTestResultsService');
  private static readonly codingResponseStatuses = [
    statusStringToNumber('NOT_REACHED') || 1,
    statusStringToNumber('DISPLAYED') || 2,
    statusStringToNumber('VALUE_CHANGED') || 3
  ];

  private static readonly ignoredDerivedCodingStatuses = STATISTICS_IGNORED_STATUSES;

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    private readonly connection: DataSource,
    @Inject(CodingListService)
    private readonly codingListService: CodingListService,
    @Inject(WorkspaceExclusionService)
    private readonly workspaceExclusionService: WorkspaceExclusionService
  ) {}

  async getResponsesByStatus(
    workspace_id: number,
    status: string,
    version: 'v1' | 'v2' | 'v3' = 'v1',
    options?: { page: number; limit: number }
  ): Promise<[ResponseEntity[], number]> {
    this.logger.log(
      `Getting responses with status ${status} for workspace ${workspace_id} (version: ${version})`
    );

    try {
      const effectiveStatusExpression = getEffectiveCodingStatusExpression(version);
      const queryBuilder = this.responseRepository
        .createQueryBuilder('response')
        .leftJoinAndSelect('response.unit', 'unit')
        .leftJoinAndSelect('unit.booklet', 'booklet')
        .leftJoinAndSelect('booklet.person', 'person')
        .leftJoinAndSelect('booklet.bookletinfo', 'bookletinfo')
        .where('response.status IN (:...codingResponseStatuses)', {
          codingResponseStatuses: TestResultsSearchService.codingResponseStatuses
        })
        .andWhere('person.workspace_id = :workspace_id_param', {
          workspace_id_param: workspace_id
        })
        .andWhere('person.consider = :consider', { consider: true })
        .orderBy('response.id', 'ASC');
      const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspace_id);
      applyExclusionsToQuery(queryBuilder, exclusions);

      if (status === 'null') {
        return [[], 0];
      }

      const statusNumber = statusStringToNumber(status);
      if (
        statusNumber === null ||
        TestResultsSearchService.ignoredDerivedCodingStatuses.includes(statusNumber)
      ) {
        this.logger.warn(`Invalid or ignored coding status filter: ${status}`);
        return [[], 0];
      }

      queryBuilder.andWhere(`${effectiveStatusExpression} = :statusParam`, {
        statusParam: statusNumber
      });
      await this.applyValidCodingVariableFilter(queryBuilder, workspace_id);

      let result: [ResponseEntity[], number];

      if (options) {
        const { page, limit } = options;
        const MAX_LIMIT = 500;
        const validPage = Math.max(1, page);
        const validLimit = Math.min(Math.max(1, limit), MAX_LIMIT);

        queryBuilder.skip((validPage - 1) * validLimit).take(validLimit);

        result = await queryBuilder.getManyAndCount();
        this.logger.log(
          `Found ${result[0].length} responses with status ${status} (page ${validPage}, limit ${validLimit}, total ${result[1]}) for workspace ${workspace_id}`
        );
      } else {
        result = await queryBuilder.getManyAndCount();
        this.logger.log(
          `Found ${result[0].length} responses with status ${status} for workspace ${workspace_id}`
        );
      }

      return result;
    } catch (error) {
      this.logger.error(`Error getting responses by status: ${getErrorMessage(error)}`);
      return [[], 0];
    }
  }

  async searchResponses(
    workspaceId: number,
    searchParams: ResponseSearchFilters,
    options: {
      page?: number;
      limit?: number;
      sortBy?: ResponseSearchSortBy;
      sortDirection?: ResponseSearchSortDirection;
    } = {}
  ): Promise<{
    data: {
      responseId: number;
      variableId: string;
      value: string;
      status: string;
      code?: number | null;
      score?: number | null;
      codedStatus?: string;
      unitId: number;
      unitName: string;
      unitAlias: string | null;
      bookletId: number;
      bookletName: string;
      personId: number;
      personLogin: string;
      personCode: string;
      personGroup: string;
      variablePage?: string;
    }[];
    total: number;
  }> {
    if (!workspaceId) {
      throw new Error('workspaceId is required.');
    }

    const page = options.page || 1;
    const limit = options.limit || 10;
    const version = this.normalizeCodingVersion(searchParams.version);
    const hasRegexFilter = usesRegexFilter(searchParams);
    const { exactVariableId, reuseMatchIds } = getIdPageOptions(searchParams, options.sortBy);

    this.logger.log(`Searching for responses in workspace ${workspaceId}`);

    try {
      const requestedResponseSource = searchParams.derivedOnly ? 'derived' : searchParams.responseSource || 'base';
      const responseSource = searchParams.geogebra && requestedResponseSource === 'all' ?
        'base' :
        requestedResponseSource;

      // An unknown exact person code can be answered from the workspace/code
      // index before loading the workspace's coding scheme metadata.
      if (searchParams.code && !searchParams.regexSearch && responseSource !== 'base') {
        const exists = await this.connection.getRepository(Persons).existsBy({
          workspace_id: workspaceId, code: searchParams.code, consider: true
        });
        if (!exists) return { data: [], total: 0 };
      }

      const statusFilter = this.createStatusFilter(version, searchParams);
      const buildQuery = async () => {
        const query = this.responseRepository
          .createQueryBuilder('response')
          .innerJoin('response.unit', 'unit')
          .innerJoin('unit.booklet', 'booklet')
          .innerJoin('booklet.person', 'person')
          .innerJoin('booklet.bookletinfo', 'bookletinfo')
          .select([...RESPONSE_SEARCH_COLUMNS, `response.score_${version}`])
          .where('person.workspace_id = :workspaceId', { workspaceId })
          .andWhere('person.consider = :consider', { consider: true });

        const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
        applyExclusionsToQuery(query, exclusions);

        if (searchParams.value) {
          query.andWhere('CASE WHEN person.workspace_id = :workspaceId THEN response.value ILIKE :value END', {
            value: `%${searchParams.value}%`
          });
        }

        if (searchParams.variableId) {
          this.applyVariableIdFilter(query, searchParams.variableId, searchParams.regexSearch);
        }

        if (searchParams.unitName) {
          if (searchParams.regexSearch) {
            const unitNameRegex = assertValidRegexSearchPattern(searchParams.unitName, 'unitName');
            if (unitNameRegex) {
              query.andWhere('unit.name ~ :unitNameRegex', { unitNameRegex });
            }
          } else {
            query.andWhere('unit.name ILIKE :unitName', {
              unitName: `%${searchParams.unitName}%`
            });
          }
        }

        if (searchParams.bookletName) {
          if (searchParams.regexSearch) {
            const bookletNameRegex = assertValidRegexSearchPattern(searchParams.bookletName, 'bookletName');
            if (bookletNameRegex) {
              query.andWhere('bookletinfo.name ~ :bookletNameRegex', { bookletNameRegex });
            }
          } else {
            query.andWhere('bookletinfo.name ILIKE :bookletName', {
              bookletName: `%${searchParams.bookletName}%`
            });
          }
        }

        if (searchParams.status) {
          query.andWhere('response.status = :status', {
            status: searchParams.status
          });
        }

        if (searchParams.codedStatus) {
          if (statusFilter.value === null) {
            query.andWhere('1=0');
          } else {
            query.andWhere(`${statusFilter.expression} = :codedStatus`, {
              codedStatus: statusFilter.value
            });
          }
        }

        if (searchParams.group) {
          if (searchParams.regexSearch) {
            const groupRegex = assertValidRegexSearchPattern(searchParams.group, 'group');
            if (groupRegex) {
              query.andWhere('person.group ~ :groupRegex', { groupRegex });
            }
          } else {
            query.andWhere('person.group = :group', { group: searchParams.group });
          }
        }

        if (searchParams.code) {
          if (searchParams.regexSearch) {
            const codeRegex = assertValidRegexSearchPattern(searchParams.code, 'code');
            if (codeRegex) {
              query.andWhere('person.code ~ :codeRegex', { codeRegex });
            }
          } else {
            query.andWhere('person.code = :code', { code: searchParams.code });
          }
        }

        if (searchParams.codingCode) {
          const codingCodeFilter = searchParams.codingCode.trim();
          const codingCode = Number(codingCodeFilter);
          if (codingCodeFilter !== '' && Number.isInteger(codingCode)) {
            query.andWhere(`response.code_${version} = :codingCode`, { codingCode });
          } else {
            query.andWhere('1=0');
          }
        }

        if (searchParams.score) {
          const scoreFilter = searchParams.score.trim();
          const score = Number(scoreFilter);
          if (scoreFilter !== '' && Number.isInteger(score)) {
            query.andWhere(`response.score_${version} = :score`, { score });
          } else {
            query.andWhere('1=0');
          }
        }

        if (searchParams.personLogin) {
          if (searchParams.regexSearch) {
            const personLoginRegex = assertValidRegexSearchPattern(searchParams.personLogin, 'personLogin');
            if (personLoginRegex) {
              query.andWhere('person.login ~ :personLoginRegex', { personLoginRegex });
            }
          } else {
            query.andWhere('person.login ILIKE :personLogin', {
              personLogin: `%${searchParams.personLogin}%`
            });
          }
        }

        if (searchParams.geogebra) {
          query.andWhere(
            createGeoGebraValueCondition('response')
          );
        }

        await this.applyResponseSourceFilter(query, workspaceId, responseSource, statusFilter, exactVariableId);
        return query;
      };

      const query = await buildQuery();
      const boundIdScan = shouldBoundIdScan(version, searchParams, statusFilter, options.sortBy);
      const { total, entities, raw } = await this.readResponseSearchPage(
        runner => this.loadSearchPage(query, version, searchParams, options, page, limit, boundIdScan, reuseMatchIds, runner),
        hasRegexFilter,
        boundIdScan || reuseMatchIds
      );
      this.logger.log(
        `Found ${total} responses matching the criteria in workspace: ${workspaceId}, returning ${entities.length} for page ${page}`
      );
      const data = await this.mapResponseSearchRows(workspaceId, version, entities, raw);
      return { data, total };
    } catch (error) {
      const regexError = hasRegexFilter ? toRegexSearchException(error) : null;
      if (regexError) throw regexError;
      if (error instanceof InvalidRegexSearchPatternException) throw error;

      this.logger.error(
        `Failed to search for responses in workspace: ${workspaceId}`,
        getErrorStack(error)
      );
      throw new Error(
        `An error occurred while searching for responses: ${getErrorMessage(error)}`
      );
    }
  }

  private async loadSearchPage(
    query: SelectQueryBuilder<ResponseEntity>, version: CodingVersion, filters: ResponseSearchFilters,
    options: { sortBy?: ResponseSearchSortBy; sortDirection?: ResponseSearchSortDirection },
    page: number, limit: number, boundIdScan: boolean, reuseMatchIds: boolean, runner?: QueryRunner
  ) {
    if (runner) query.setQueryRunner(runner);
    let offset = (page - 1) * limit;
    let total: number;
    if (reuseMatchIds && runner) {
      const selected = await selectResponseIdPage(query, runner, offset, limit, options.sortDirection === 'desc');
      total = Number(selected.total);
      if (!selected.ids.length) return { total, entities: [], raw: [] };
      query.andWhere('response.id = ANY(:pageIds)', { pageIds: selected.ids });
      offset = 0;
    } else {
      total = await this.countMatchingResponses(query, boundIdScan);
    }
    this.applyResponseSearchSorting(query, version, filters.geogebra === true, options.sortBy, options.sortDirection);
    if (offset >= total) return { total, entities: [], raw: [] };
    query.offset(offset).limit(limit);
    query.addSelect(`(${getEffectiveCodingStatusExpression(version)})`, EFFECTIVE_CODING_STATUS_OUTPUT_ALIAS);
    return { total, ...await query.getRawAndEntities() };
  }

  private readResponseSearchPage<T>(
    readPage: (queryRunner?: QueryRunner) => Promise<T>, hasRegexFilter: boolean, boundIdScan: boolean
  ): Promise<T> {
    // The ID bound is valid only if count and page see the same committed rows.
    if (hasRegexFilter) {
      return withRegexSearchStatementTimeout(this.connection, readPage, undefined, boundIdScan ? 'REPEATABLE READ' : undefined);
    }
    if (boundIdScan) {
      return this.connection.transaction('REPEATABLE READ', manager => readPage(manager.queryRunner));
    }
    return readPage();
  }

  private async mapResponseSearchRows(
    workspaceId: number, version: CodingVersion, responses: ResponseEntity[], rawResponses: Record<string, unknown>[]
  ) {
    // Pre-load variable page maps for all unique units
    const uniqueUnitNames = [...new Set(responses.map(r => r.unit.name))];
    const variablePageMaps = new Map<string, Map<string, string>>();
    for (const unitName of uniqueUnitNames) {
      const pageMap = await this.codingListService.getVariablePageMap(
        unitName,
        workspaceId
      );
      variablePageMaps.set(unitName, pageMap);
    }

    return responses.map((response, responseIndex) => {
      const code = response[
        `code_${version}` as keyof ResponseEntity
      ] as number;
      const score = response[
        `score_${version}` as keyof ResponseEntity
      ] as number;
      const codedStatus = Number(rawResponses[responseIndex]?.[EFFECTIVE_CODING_STATUS_OUTPUT_ALIAS]);
      const variablePage =
        variablePageMaps.get(response.unit.name)?.get(response.variableid) ||
      '0';

      return {
        responseId: response.id,
        variableId: response.variableid,
        value: response.value || '',
        status: statusNumberToString(response.status) || 'UNSET',
        code,
        score,
        codedStatus: statusNumberToString(codedStatus) || 'UNSET',
        code_v1: response.code_v1,
        code_v2: response.code_v2,
        code_v3: response.code_v3,
        status_v1: statusNumberToString(response.status_v1) || 'UNSET',
        status_v2: statusNumberToString(response.status_v2) || 'UNSET',
        status_v3: statusNumberToString(response.status_v3) || 'UNSET',
        unitId: response.unit.id,
        unitName: response.unit.name,
        unitAlias: response.unit.alias,
        bookletId: response.unit.booklet.id,
        bookletName: response.unit.booklet.bookletinfo.name,
        personId: response.unit.booklet.person.id,
        personLogin: response.unit.booklet.person.login,
        personCode: response.unit.booklet.person.code,
        personGroup: response.unit.booklet.person.group,
        variablePage
      };
    });
  }

  private createStatusFilter(version: CodingVersion, filters: ResponseSearchFilters): ResponseStatusFilter {
    // Use indexed job lookups when the response set is already narrowed by person, unit or GeoGebra.
    const exactPerson = Boolean(filters.code) && !filters.regexSearch;
    const grouped = version !== 'v1' && !exactPerson && !filters.geogebra && !filters.unitName;
    const expression = grouped ?
      `(CASE WHEN person.workspace_id = :workspaceId THEN ${getEffectiveCodingStatusExpression(version, 'response', 'grouped')} END)` :
      getEffectiveCodingStatusExpression(version);
    return { grouped, expression, value: filters.codedStatus ? statusStringToNumber(filters.codedStatus) : null };
  }

  private async applyResponseSourceFilter(
    query: SelectQueryBuilder<ResponseEntity>,
    workspaceId: number,
    responseSource: NonNullable<ResponseSearchFilters['responseSource']>,
    status: ResponseStatusFilter, exactVariableId?: string
  ): Promise<void> {
    if (responseSource === 'derived') {
      query.andWhere('response.is_autocoder_generated = :derivedOnly', { derivedOnly: true });
    }
    if (responseSource === 'derived' || responseSource === 'all') {
      if (!status.grouped) query.andWhere(`${status.expression} IS NOT NULL`);
      // A selected, eligible status already excludes NULL and ignored statuses.
      if (!status.grouped || status.value === null ||
          TestResultsSearchService.ignoredDerivedCodingStatuses.includes(status.value)) {
        query.andWhere(`${status.expression} NOT IN (:...ignoredDerivedCodingStatuses)`, {
          ignoredDerivedCodingStatuses: TestResultsSearchService.ignoredDerivedCodingStatuses
        });
      }
      await this.applyValidCodingVariableFilter(query, workspaceId, exactVariableId);
    } else {
      excludeAutocoderGeneratedResponses(query);
    }
  }

  private async countMatchingResponses(query: SelectQueryBuilder<ResponseEntity>, boundIdScan: boolean): Promise<number> {
    // The joins are to-one. For eligible ID-ordered pages, start the ordered
    // scan at the first matching ID instead of reading earlier workspaces.
    const count = query.clone().select('COUNT(*)', 'total');
    if (boundIdScan) count.addSelect('MIN(response.id)', 'firstId');
    const [row] = await count.getRawMany<{ total: string; firstId?: number | null }>();
    if (row.firstId != null) query.andWhere('response.id >= :firstId', { firstId: row.firstId });
    return Number(row.total);
  }

  private applyVariableIdFilter(
    query: SelectQueryBuilder<ResponseEntity>, variableId: string, regexSearch?: boolean
  ): void {
    const variableIdFilter = parseQuotedExactSearchFilter(variableId);
    if (regexSearch) {
      const variableIdRegex = assertValidRegexSearchPattern(variableId, 'variableId');
      if (variableIdRegex) {
        applyVariableRegexFilter(query, variableIdRegex, 'variableIdRegex');
      }
    } else if (variableIdFilter.exact) {
      query.andWhere('CASE WHEN person.workspace_id = :workspaceId THEN LOWER(response.variableid) = LOWER(:variableId) END', {
        variableId: variableIdFilter.value
      });
    } else {
      query.andWhere('response.variableid ILIKE :variableId', {
        variableId: `%${variableIdFilter.value}%`
      });
    }
  }

  private applyResponseSearchSorting(
    query: SelectQueryBuilder<ResponseEntity>,
    version: CodingVersion,
    geogebra: boolean,
    sortBy?: ResponseSearchSortBy,
    sortDirection?: ResponseSearchSortDirection
  ): void {
    const direction = sortDirection === 'desc' ? 'DESC' : 'ASC';
    if (!sortBy && geogebra) {
      query
        .orderBy(`response.code_${version}`, 'ASC')
        .addOrderBy('person.code', 'ASC')
        .addOrderBy('response.id', 'ASC');
      return;
    }

    if (sortBy === 'codedstatus') {
      query
        .orderBy(EFFECTIVE_CODING_STATUS_OUTPUT_ALIAS, direction)
        .addOrderBy('response.id', 'ASC');
      return;
    }

    const sortExpression = this.getResponseSearchSortExpression(version, sortBy);

    query.orderBy(sortExpression, direction);
    if (sortExpression !== 'response.id') {
      query.addOrderBy('response.id', 'ASC');
    }
  }

  private getResponseSearchSortExpression(
    version: CodingVersion,
    sortBy?: ResponseSearchSortBy
  ): string {
    switch (sortBy) {
      case 'unitname':
        return 'unit.name';
      case 'variableid':
        return 'response.variableid';
      case 'value':
        return 'response.value';
      case 'code':
        return `response.code_${version}`;
      case 'score':
        return `response.score_${version}`;
      case 'person_code':
        return 'person.code';
      case 'person_login':
        return 'person.login';
      case 'person_group':
        return 'person.group';
      case 'booklet_id':
        return 'bookletinfo.name';
      default:
        return 'response.id';
    }
  }

  private normalizeCodingVersion(version: unknown): CodingVersion {
    return version === 'v2' || version === 'v3' ? version : 'v1';
  }

  private async applyValidCodingVariableFilter(
    query: SelectQueryBuilder<ResponseEntity>,
    workspaceId: number, exactVariableId?: string
  ): Promise<void> {
    const validVariablePairKeys = await this.codingListService.getValidVariablePairKeys(workspaceId);
    if (exactVariableId) {
      // The response equality already fixes the variable. Restrict its units directly
      // so PostgreSQL can use the unit/variable index before joining the other rows.
      const suffix = MANUAL_CODING_SCOPE_KEY_SEPARATOR + exactVariableId;
      const unitNames = validVariablePairKeys.filter(key => key.endsWith(suffix)).map(key => key.slice(0, -suffix.length));
      query.andWhere('unit.name = ANY(:eligibleUnitNames)', { eligibleUnitNames: unitNames });
      return;
    }
    if (validVariablePairKeys.length === 0) {
      query.andWhere('1 = 0');
      return;
    }

    query.andWhere(
      'CONCAT(unit.name, CHR(31), response.variableid) IN (:...validVariablePairKeys)',
      { validVariablePairKeys }
    );
  }
}
