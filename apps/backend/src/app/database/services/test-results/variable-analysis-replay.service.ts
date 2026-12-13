import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Like, QueryRunner, Repository } from 'typeorm';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import FileUpload from '../../entities/file_upload.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { VariableAnalysisItemDto } from '../../../../../../../api-dto/coding/variable-analysis-item.dto';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import { CodingListService } from '../coding/coding-list.service';
import {
  applyResolvedExclusionsToQuery,
  type ResolvedWorkspaceExclusions,
  WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';
import {
  assertValidRegexSearchPattern,
  toRegexSearchException,
  withRegexSearchStatementTimeout
} from '../../../utils/regex-search.util';
import { generateReplayUrl } from '../../../utils/replay-url.util';
import { STATISTICS_IGNORED_STATUSES } from '../../utils/response-status-converter';

interface CodingScheme {
  variableCodings?: {
    id: string;
    alias?: string;
    sourceType?: string;
    label?: string;
  }[];
  [key: string]: unknown;
}

interface UnitVariablePair {
  unitId: string;
  variableId: string;
}

interface VariableAnalysisAggregationRow {
  unitId: string;
  variableId: string;
  code_v1: string | null;
  occurrenceCount: string;
  score_V1: string;
}

interface VariableAnalysisSampleInfoRow {
  unitId: string;
  variableId: string;
  code_v1: string | null;
  loginName: string;
  loginCode: string;
  loginGroup: string;
  bookletId: string;
}

type ReplaySample = Pick<VariableAnalysisSampleInfoRow, 'loginName' | 'loginCode' | 'loginGroup' | 'bookletId'>;

interface ReplayContext {
  workspaceId: number;
  authToken: string;
  serverUrl?: string;
  totals: Map<string, number>;
  samples: Map<string, ReplaySample>;
  schemes: Map<string, CodingScheme>;
}

interface AnalysisScope {
  workspaceId: number;
  exclusions: ResolvedWorkspaceExclusions;
  queryRunner?: QueryRunner;
  unitId?: string;
  variableId?: string;
  variableIdRegex?: string | null;
}

type AnalysisPage = {
  data: VariableAnalysisItemDto[];
  total: number;
  page: number;
  limit: number;
};

@Injectable()
export class VariableAnalysisReplayService {
  private readonly logger = new Logger(VariableAnalysisReplayService.name);

  constructor(
    @InjectRepository(FileUpload)
    private fileUploadRepository: Repository<FileUpload>,
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    private workspaceFilesService: WorkspaceFilesService,
    private codingListService: CodingListService,
    private workspaceExclusionService: WorkspaceExclusionService
  ) {}

  async getVariableAnalysis(
    workspace_id: number,
    authToken: string,
    serverUrl?: string,
    page: number = 1,
    limit: number = 100,
    unitIdFilter?: string,
    variableIdFilter?: string,
    derivationFilter?: string,
    regexSearch?: boolean
  ): Promise<AnalysisPage> {
    const startedAt = performance.now();
    try {
      const runAnalysis = async (queryRunner?: QueryRunner): Promise<AnalysisPage> => {
        const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspace_id);
        const variables = await this.workspaceFilesService.getUnitVariableMap(workspace_id);
        const schemes = await this.loadSchemes(workspace_id);
        const keys = this.getValidVariablePairKeys(variables, schemes, derivationFilter);
        if (!keys.length) {
          return {
            data: [], total: 0, page, limit
          };
        }

        const scope: AnalysisScope = {
          workspaceId: workspace_id,
          queryRunner,
          exclusions,
          unitId: unitIdFilter,
          variableId: regexSearch ? undefined : variableIdFilter,
          variableIdRegex: regexSearch ? assertValidRegexSearchPattern(variableIdFilter, 'variableId') : null
        };
        const count = await this.analysisQuery(scope, keys)
          .select('COUNT(DISTINCT CONCAT(unit.name, CHR(31), response.variableid, CHR(31), response.code_v1))', 'count')
          .getRawOne();
        const total = parseInt(count?.count || '0', 10);
        const rows = await this.analysisQuery(scope, keys)
          .select('unit.name', 'unitId')
          .addSelect('response.variableid', 'variableId')
          .addSelect('response.code_v1', 'code_v1')
          .addSelect('COUNT(response.id)', 'occurrenceCount')
          .addSelect('MAX(response.score_v1)', 'score_V1')
          .groupBy('unit.name')
          .addGroupBy('response.variableid')
          .addGroupBy('response.code_v1')
          .orderBy('unit.name', 'ASC')
          .addOrderBy('response.variableid', 'ASC')
          .addOrderBy('response.code_v1', 'ASC')
          .offset((page - 1) * limit)
          .limit(limit)
          .getRawMany<VariableAnalysisAggregationRow>();
        if (!rows.length) {
          return {
            data: [], total, page, limit
          };
        }

        const pairs = this.getUniqueUnitVariablePairs(rows);
        const pageKeys = pairs.map(pair => this.toVariablePairKey(pair.unitId, pair.variableId));
        const totals = await this.loadTotals(scope, pageKeys);
        const samples = await this.loadReplaySamples(scope, pageKeys);
        const data = await this.buildReplayItems(rows, {
          workspaceId: workspace_id, authToken, serverUrl, totals, samples, schemes
        });
        return {
          data, total, page, limit
        };
      };

      const result = regexSearch ?
        await withRegexSearchStatementTimeout(this.responseRepository.manager.dataSource, runAnalysis) :
        await runAnalysis();
      this.logger.log({
        message: 'Variable analysis completed',
        workspaceId: workspace_id,
        page,
        limit,
        returned: result.data.length,
        total: result.total,
        durationMs: Math.round(performance.now() - startedAt)
      });
      return result;
    } catch (error) {
      const regexError = toRegexSearchException(error);
      if (regexError) {
        throw regexError;
      }

      this.logger.error(`Error getting variable analysis: ${getErrorMessage(error)}`, getErrorStack(error));
      throw new Error('Could not retrieve variable analysis data. Please check the database connection or query.');
    }
  }

  private getValidVariablePairKeys(
    unitVariablesMap: Map<string, Set<string>>,
    codingSchemeMap: Map<string, CodingScheme>,
    derivationFilter?: string
  ): string[] {
    const normalizedDerivationFilter = derivationFilter?.trim().toLowerCase();
    const validVariablePairKeys: string[] = [];

    for (const [unitId, variableIds] of unitVariablesMap.entries()) {
      for (const variableId of variableIds) {
        if (normalizedDerivationFilter) {
          const variableCoding = this.getVariableCoding(codingSchemeMap, unitId, variableId);
          const derivation = variableCoding?.sourceType || '';
          if (!derivation.toLowerCase().includes(normalizedDerivationFilter)) {
            continue;
          }
        }

        validVariablePairKeys.push(this.toVariablePairKey(unitId, variableId));
      }
    }

    return validVariablePairKeys;
  }

  private async loadSchemes(workspace_id: number): Promise<Map<string, CodingScheme>> {
    const codingSchemes = await this.fileUploadRepository.find({
      where: {
        workspace_id,
        file_type: 'Resource',
        file_id: Like('%.VOCS')
      }
    });

    const codingSchemeMap = new Map<string, CodingScheme>();
    for (const scheme of codingSchemes) {
      try {
        const unitId = scheme.file_id.replace('.VOCS', '');
        const parsedScheme = JSON.parse(scheme.data) as CodingScheme;
        codingSchemeMap.set(unitId, parsedScheme);
      } catch (error) {
        this.logger.error(`Error parsing coding scheme ${scheme.file_id}: ${getErrorMessage(error)}`, getErrorStack(error));
      }
    }
    return codingSchemeMap;
  }

  private analysisQuery(scope: AnalysisScope, pairKeys: string[], purpose: 'results' | 'sample' = 'results') {
    const query = this.responseRepository.createQueryBuilder('response', scope.queryRunner)
      .leftJoin('response.unit', 'unit')
      .leftJoin('unit.booklet', 'booklet')
      .leftJoin('booklet.bookletinfo', 'bookletinfo')
      .leftJoin('booklet.person', 'person')
      .where('person.workspace_id = :workspace_id', { workspace_id: scope.workspaceId });
    applyResolvedExclusionsToQuery(query, scope.exclusions);
    query.andWhere('person.consider = :analysisConsider', { analysisConsider: true })
      .andWhere('response.status_v1 IS NOT NULL')
      .andWhere('response.status_v1 NOT IN (:...analysisIgnoredStatuses)', { analysisIgnoredStatuses: STATISTICS_IGNORED_STATUSES });
    if (!pairKeys.length) return query.andWhere('1 = 0');
    query.andWhere('CONCAT(unit.name, CHR(31), response.variableid) IN (:...pairKeys)', { pairKeys });

    // Samples already use the exact pairs on the filtered page. Keep their lookup independent of text search.
    if (purpose === 'sample') return query;
    if (scope.unitId) query.andWhere('unit.name LIKE :unitId', { unitId: `%${scope.unitId}%` });
    if (scope.variableIdRegex) {
      query.andWhere('response.variableid ~ :variableIdRegex', { variableIdRegex: scope.variableIdRegex });
    } else if (scope.variableId) {
      query.andWhere('response.variableid LIKE :variableId', { variableId: `%${scope.variableId}%` });
    }
    return query;
  }

  private async loadTotals(scope: AnalysisScope, pageKeys: string[]): Promise<Map<string, number>> {
    const rows = await this.analysisQuery(scope, pageKeys)
      .select('unit.name', 'unitId')
      .addSelect('response.variableid', 'variableId')
      .addSelect('COUNT(response.id)', 'totalCount')
      .groupBy('unit.name')
      .addGroupBy('response.variableid')
      .getRawMany<UnitVariablePair & { totalCount: string }>();
    return new Map(rows.map(row => [this.toVariablePairKey(row.unitId, row.variableId), parseInt(row.totalCount, 10)]));
  }

  private async loadReplaySamples(scope: AnalysisScope, pageKeys: string[]) {
    const sampleInfoResults = await this.analysisQuery(scope, pageKeys, 'sample')
      .select('unit.name', 'unitId')
      .addSelect('response.variableid', 'variableId')
      .addSelect('response.code_v1', 'code_v1')
      .addSelect('person.login', 'loginName')
      .addSelect('person.code', 'loginCode')
      .addSelect('person.group', 'loginGroup')
      .addSelect('bookletinfo.name', 'bookletId')
      .groupBy('unit.name')
      .addGroupBy('response.variableid')
      .addGroupBy('response.code_v1')
      .addGroupBy('person.login')
      .addGroupBy('person.code')
      .addGroupBy('person.group')
      .addGroupBy('bookletinfo.name')
      .getRawMany<VariableAnalysisSampleInfoRow>();
    const sampleInfoMap = new Map<string, ReplaySample>();
    for (const result of sampleInfoResults) {
      const key = this.toAggregationKey(result.unitId, result.variableId, result.code_v1);
      if (sampleInfoMap.has(key)) {
        continue;
      }

      sampleInfoMap.set(key, {
        loginName: result.loginName || '',
        loginCode: result.loginCode || '',
        loginGroup: result.loginGroup || '',
        bookletId: result.bookletId || ''
      });
    }

    return sampleInfoMap;
  }

  private async buildReplayItems(
    aggregatedResults: VariableAnalysisAggregationRow[],
    context: ReplayContext
  ): Promise<VariableAnalysisItemDto[]> {
    const {
      workspaceId, authToken, serverUrl, totals, samples, schemes
    } = context;
    const result: VariableAnalysisItemDto[] = [];

    // Pre-load variable page maps for all unique units
    const uniqueUnitIds = new Set(aggregatedResults.map(item => item.unitId));
    const variablePageMaps = new Map<string, Map<string, string>>();
    for (const unitId of uniqueUnitIds) {
      const pageMap = await this.codingListService.getVariablePageMap(unitId, workspaceId);
      variablePageMaps.set(unitId, pageMap);
    }

    for (const item of aggregatedResults) {
      const unitId = item.unitId;
      const variableId = item.variableId;
      const code = item.code_v1?.toString() ?? '';
      const occurrenceCount = parseInt(item.occurrenceCount, 10);
      const score = parseFloat(item.score_V1) || 0;

      const variableTotalCount = totals.get(this.toVariablePairKey(unitId, variableId)) || 0;

      const relativeOccurrence = variableTotalCount > 0 ? occurrenceCount / variableTotalCount : 0;

      const variableCoding = this.getVariableCoding(schemes, unitId, variableId);
      const derivation = variableCoding?.sourceType || '';
      const description = variableCoding?.label || '';

      const sample = samples.get(this.toAggregationKey(unitId, variableId, code)) ?? {
        loginName: '', loginCode: '', loginGroup: '', bookletId: ''
      };

      // Get variable page from VOUD data
      const variablePage = variablePageMaps.get(unitId)?.get(variableId) || '0';
      const replayUrl = generateReplayUrl({
        serverUrl: serverUrl || '',
        ...sample,
        unitId,
        variablePage,
        variableAnchor: variableId,
        authToken,
        workspaceId
      });

      result.push({
        replayUrl,
        unitId,
        variableId,
        derivation,
        code,
        description,
        score,
        occurrenceCount,
        totalCount: variableTotalCount,
        relativeOccurrence
      });
    }

    return result;
  }

  private getUniqueUnitVariablePairs(rows: VariableAnalysisAggregationRow[]): UnitVariablePair[] {
    const pairs = new Map<string, UnitVariablePair>();

    for (const row of rows) {
      const key = this.toVariablePairKey(row.unitId, row.variableId);
      if (!pairs.has(key)) {
        pairs.set(key, {
          unitId: row.unitId,
          variableId: row.variableId
        });
      }
    }

    return Array.from(pairs.values());
  }

  private getVariableCoding(
    codingSchemeMap: Map<string, CodingScheme>,
    unitId: string,
    variableId: string
  ): { id: string; alias?: string; sourceType?: string; label?: string } | undefined {
    const codingScheme = codingSchemeMap.get(unitId);
    if (!codingScheme?.variableCodings || !Array.isArray(codingScheme.variableCodings)) {
      return undefined;
    }

    const normalizedVariableId = String(variableId || '').trim();
    return codingScheme.variableCodings.find(vc => (
      String(vc.alias || '').trim() === normalizedVariableId
    )) || codingScheme.variableCodings.find(vc => (
      String(vc.id || '').trim() === normalizedVariableId
    ));
  }

  private toVariablePairKey(unitId: string, variableId: string): string {
    return `${unitId}\u001F${variableId}`;
  }

  private toAggregationKey(unitId: string, variableId: string, code: string | number | null | undefined): string {
    return `${this.toVariablePairKey(unitId, variableId)}\u001F${code ?? ''}`;
  }
}
