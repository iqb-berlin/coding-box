import { Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { Job } from 'bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { VariableAnalysisResultStore } from '../variable-analysis-result-store';
import {
  FrequencyCounts,
  getSchemaFrequencyCounts,
  getTopMultipleResponseCounts,
  MultipleResponseObservedCounts,
  shouldSkipSchemaFrequency
} from './variable-analysis-frequency.util';
import { WorkspaceWorkerHost } from '../workspace-worker-host';
import { rethrowJobError } from '../job-queue.util';
import { getErrorMessage, getErrorStack } from '../../utils/error.util';
import { ResponseEntity } from '../../database/entities/response.entity';
import { CacheService } from '../../cache/cache.service';
import {
  VariableAnalysisJobData,
  VariableAnalysisJobResult
} from '../job-queue.service';
import { VARIABLE_ANALYSIS_RESULT_VERSION, VariableAnalysisResultDto, VariableCombo } from '../../admin/variable-analysis/dto/variable-analysis-result.dto';
import { variableComboKey } from '../../../../../../api-dto/coding/variable-analysis-rows';
import type { VariableFrequencyDto } from '../../../../../../api-dto/coding/variable-analysis-result.dto';
import {
  applyResolvedExclusionsToQuery,
  WorkspaceExclusionService
} from '../../database/services/workspace/workspace-exclusion.service';
import { WorkspaceFilesService } from '../../database/services/workspace/workspace-files.service';
import { VariableDetailDto } from '../../models/unit-variable-details.dto';
import { VariableAnalysisOptions } from '../../../../../../api-dto/coding/variable-analysis-options';
import { isEmptyVariableAnalysisValue, isValidVariableAnalysisRawValue } from '../../../../../../api-dto/coding/variable-analysis-rules';
import { resolveSchemaValue, SchemaValueDefinition } from './variable-analysis-schema.util';
import {
  enrichSchemaValueDefinition, getFrequencySchemaMetadata, getVariableAnalysisMetadata,
  VariableAnalysisCategoryDefinition, VariableAnalysisMetadata
} from './variable-analysis-metadata.util';
import {
  formatMultipleResponseValue, getMultipleResponseCodeMetadata, MultipleResponseCategoryKey, MultipleResponseCodeCache,
  MultipleResponseCodes, ParsedMultipleCategory, parseMultipleResponse, recordMultipleResponseCode, resolveMultipleResponseCode
} from './variable-analysis-multiple-response.util';
import {
  AnalysisValueRow, getDedupedAnalysisSql, MultipleResponseRow, VariableAnalysisQueries
} from './variable-analysis-queries';
import {
  calculateFrequencies, parseCount, responseCounts, statusCount
} from './variable-analysis-counts.util';

interface AnalyzedVariableScopeEntry extends VariableAnalysisMetadata {
  combo: VariableCombo;
  comboKey: string;
  logicalKey: string;
}

interface VariableAnalysisScopeOptions extends VariableAnalysisOptions {
  unitId?: number;
  variableId?: string;
}

interface MultipleResponseSummary {
  totalCount: number;
  validCount: number;
  emptyCount: number;
  counts: Map<MultipleResponseCategoryKey, number>;
  validCounts: Map<MultipleResponseCategoryKey, number>;
  categories: Map<MultipleResponseCategoryKey, ParsedMultipleCategory>;
  codes: MultipleResponseCodes;
}

@Processor('variable-analysis', { concurrency: 1 })
export class VariableAnalysisProcessor extends WorkspaceWorkerHost {
  private readonly logger = new Logger(VariableAnalysisProcessor.name);

  private readonly MAX_VALUES_PER_VARIABLE = 20;
  private readonly MAX_VALUE_PREVIEW_LENGTH = 500;
  private readonly SCHEMA_VALUE_ROW_BATCH_SIZE = 20;
  private readonly results: VariableAnalysisResultStore;
  private readonly queries: VariableAnalysisQueries;

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    cacheService: CacheService,
    private workspaceExclusionService: WorkspaceExclusionService,
    private workspaceFilesService: WorkspaceFilesService
  ) {
    super();
    this.queries = new VariableAnalysisQueries(responseRepository);
    this.results = new VariableAnalysisResultStore(cacheService);
  }

  async processWorkspaceJob(job: Job<VariableAnalysisJobData>): Promise<VariableAnalysisJobResult> {
    this.logger.log(`Processing variable analysis job ${job.id} for workspace ${job.data.workspaceId}`);

    try {
      await job.updateProgress(0);

      const workspaceId = job.data.workspaceId;
      const { unitId, variableId } = job.data;
      const cacheKey = job.data.cacheKey || this.createResultCacheKey(workspaceId, job.id);
      const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);

      const query = this.responseRepository
        .createQueryBuilder('response')
        .innerJoin('response.unit', 'unit')
        .innerJoin('unit.booklet', 'booklet')
        .innerJoin('booklet.person', 'person')
        .innerJoin('booklet.bookletinfo', 'bookletinfo')
        .where('person.workspace_id = :workspaceId', { workspaceId })
        .andWhere('person.consider = :consider', { consider: true });
      applyResolvedExclusionsToQuery(query, exclusions);

      // Add filters
      if (unitId) {
        query.andWhere('unit.id = :unitId', { unitId });
      }

      const scopeEntries = await this.getAnalysisScope(
        workspaceId,
        query,
        { ...job.data, unitId, variableId }
      );
      const variableCombos = scopeEntries.map(entry => entry.combo);

      if (variableCombos.length === 0) {
        return await this.cacheAndReturnMetadata(job, cacheKey, {
          variableCombos: [],
          frequencies: {},
          total: 0
        });
      }

      const total = variableCombos.length;

      const frequencies: { [key: string]: VariableFrequencyDto[] } = {};
      const scopeByLogicalKey = new Map<string, AnalyzedVariableScopeEntry>();
      scopeEntries.forEach(entry => {
        const comboKey = entry.comboKey;
        scopeByLogicalKey.set(entry.logicalKey, entry);
        frequencies[comboKey] = [];
      });
      const metadataByComboKey = new Map(scopeEntries.map(entry => [entry.comboKey, entry]));
      const categoryDefinitionsByComboKey = this.getCategoryDefinitionsByComboKey(
        metadataByComboKey
      );
      const analysisSql = getDedupedAnalysisSql(
        query,
        scopeEntries.map(entry => entry.logicalKey),
        job.data
      );

      await job.updateProgress(25);

      for (const row of await this.queries.summaries(analysisSql)) {
        const entry = this.getScopeEntryForRow(scopeByLogicalKey, row.unitName, row.variableId);
        if (entry) Object.assign(entry.combo, responseCounts(row));
      }

      await job.updateProgress(40);

      const valueRows = await this.queries.topValues(analysisSql, this.MAX_VALUES_PER_VARIABLE, this.MAX_VALUE_PREVIEW_LENGTH);
      await this.addObservedValueFrequencies(valueRows, scopeByLogicalKey, frequencies);

      const multipleObservedCounts = await this.recalculateMultipleVariableFrequencies(
        query,
        scopeEntries,
        frequencies
      );

      await this.addSchemaCodeFrequencies(
        query,
        scopeEntries,
        frequencies,
        categoryDefinitionsByComboKey,
        multipleObservedCounts
      );

      this.finalizeFrequencies(variableCombos, frequencies);

      await job.updateProgress(70);

      for (const row of await this.queries.statuses(analysisSql)) {
        const entry = this.getScopeEntryForRow(scopeByLogicalKey, row.unitName, row.variableId);
        if (!entry) continue;
        const { combo } = entry;
        combo.statusCounts = [...(combo.statusCounts || []), statusCount(row, combo.totalCount || 0)];
      }

      return await this.cacheAndReturnMetadata(job, cacheKey, {
        variableCombos,
        frequencies,
        total
      });
    } catch (error) {
      this.logger.error(`Error processing job ${job.id}: ${getErrorMessage(error)}`, getErrorStack(error));
      return rethrowJobError(error, job, () => this.worker);
    }
  }

  private async cacheAndReturnMetadata(
    job: Job<VariableAnalysisJobData>,
    cacheKey: string,
    result: VariableAnalysisResultDto
  ): Promise<VariableAnalysisJobResult> {
    const manifest = await this.results.write(cacheKey, job.data.workspaceId, result);

    if (!manifest) {
      throw new Error(`Failed to cache variable analysis result for job ${job.id}`);
    }

    await job.updateProgress(100);
    this.logger.log(`Job ${job.id} completed successfully`);
    return {
      cacheKey,
      resultVersion: VARIABLE_ANALYSIS_RESULT_VERSION,
      ...manifest
    };
  }

  private createResultCacheKey(workspaceId: number, jobId: Job['id']): string {
    return `variable-analysis:${workspaceId}:${jobId}`;
  }

  private formatValuePreview(value: string, valueLength: number, valueHash?: string): string {
    if (!Number.isFinite(valueLength) || valueLength <= this.MAX_VALUE_PREVIEW_LENGTH) {
      return value;
    }

    return `${value}... [truncated ${valueLength} chars, md5:${valueHash || 'unknown'}]`;
  }

  private async addObservedValueFrequencies(
    valueRows: AnalysisValueRow[],
    scopeByLogicalKey: Map<string, AnalyzedVariableScopeEntry>,
    frequencies: Record<string, VariableFrequencyDto[]>
  ): Promise<void> {
    for (let index = 0; index < valueRows.length; index += this.SCHEMA_VALUE_ROW_BATCH_SIZE) {
      const batch = valueRows.slice(index, index + this.SCHEMA_VALUE_ROW_BATCH_SIZE);
      const longResponseIds = batch.filter(row => {
        const entry = this.getScopeEntryForRow(scopeByLogicalKey, row.unitName, row.variableId);
        return parseCount(row.valueLength) > this.MAX_VALUE_PREVIEW_LENGTH &&
          entry?.coding?.codes?.length && !entry.multiple && !['json', 'attachment'].includes(entry.type);
      }).map(row => row.responseId);
      // Only fetch complete answers that require coding, then discard them after this batch.
      const longRows = await this.queries.longValues(longResponseIds);
      const longValues = new Map(longRows.map(row => [String(row.responseId), row.value]));

      batch.forEach(row => {
        const entry = this.getScopeEntryForRow(scopeByLogicalKey, row.unitName, row.variableId);
        if (!entry) return;
        const count = parseCount(row.count);
        const rawValue = parseCount(row.valueLength) > this.MAX_VALUE_PREVIEW_LENGTH ?
          longValues.get(String(row.responseId)) : row.value;
        const definition = this.resolveObservedSchemaValue(rawValue, count, parseCount(row.nullCount), entry);
        frequencies[entry.comboKey].push({
          unitId: entry.combo.unitId,
          unitName: row.unitName,
          variableId: row.variableId,
          value: this.formatValuePreview(row.value || '', parseCount(row.valueLength), row.valueHash),
          isEmptyValue: row.isEmptyValue ?? isEmptyVariableAnalysisValue(row.value),
          ...getFrequencySchemaMetadata(definition),
          count,
          validOccurrenceCount: parseCount(row.validCount),
          percentage: 0
        });
      });
    }
  }

  private resolveObservedSchemaValue(
    value: string | null | undefined,
    count: number,
    nullCount: number,
    variable: VariableAnalysisMetadata
  ): SchemaValueDefinition | undefined {
    // NULL and empty strings share a display row, but may match different coding rules.
    if (value === undefined || (value === '' && nullCount > 0 && nullCount < count)) {
      return undefined;
    }
    return resolveSchemaValue(value === '' && nullCount > 0 ? null : value, variable);
  }

  private formatSchemaValuePreview(value: string): string {
    if (value.length <= this.MAX_VALUE_PREVIEW_LENGTH) {
      return value;
    }
    // PostgreSQL LEFT/LENGTH count Unicode code points, rather than UTF-16 units.
    const characters = Array.from(value);
    return this.formatValuePreview(
      characters.slice(0, this.MAX_VALUE_PREVIEW_LENGTH).join(''),
      characters.length,
      createHash('md5').update(value).digest('hex')
    );
  }

  private finalizeFrequencies(
    variableCombos: VariableCombo[],
    frequencies: Record<string, VariableFrequencyDto[]>
  ): void {
    variableCombos.forEach(combo => {
      const comboKey = variableComboKey(combo);
      const result = calculateFrequencies(combo, frequencies[comboKey] || []);
      combo.invalidCount = result.invalidCount;
      combo.emptyPercentage = result.emptyPercentage;
      frequencies[comboKey] = result.frequencies;
    });
  }

  private async getAnalysisScope(
    workspaceId: number,
    query: SelectQueryBuilder<ResponseEntity>,
    options: VariableAnalysisScopeOptions
  ): Promise<AnalyzedVariableScopeEntry[]> {
    const unitVariableDetails =
      await this.workspaceFilesService.getUnitVariableDetails(workspaceId, { includeCodingRules: true });

    if (unitVariableDetails.length === 0) {
      return [];
    }

    const representativeUnitIds =
      await this.getRepresentativeUnitIdsByUnitName(query);
    const allowedUnitNames = new Set(representativeUnitIds.keys());

    if (allowedUnitNames.size === 0) {
      return [];
    }
    const normalizedVariableFilter = options.variableId?.trim().toLowerCase();
    const syntheticUnitIds = new Map<string, number>();
    let nextSyntheticUnitId = -1;

    const getUnitId = (normalizedUnitName: string): number => {
      const observedUnitId = representativeUnitIds.get(normalizedUnitName);
      if (observedUnitId !== undefined) {
        return observedUnitId;
      }

      const existingSyntheticUnitId = syntheticUnitIds.get(normalizedUnitName);
      if (existingSyntheticUnitId !== undefined) {
        return existingSyntheticUnitId;
      }

      const syntheticUnitId = nextSyntheticUnitId;
      nextSyntheticUnitId -= 1;
      syntheticUnitIds.set(normalizedUnitName, syntheticUnitId);
      return syntheticUnitId;
    };

    const entries: AnalyzedVariableScopeEntry[] = [];
    const seenLogicalKeys = new Set<string>();

    unitVariableDetails.forEach(details => {
      const unitName = String(details.unitName || '').trim();
      const normalizedUnitName = this.normalizeUnitName(unitName);

      if (!unitName) {
        return;
      }

      if (!allowedUnitNames.has(normalizedUnitName)) {
        return;
      }

      details.variables.forEach(variable => {
        if (!this.isAnalyzableVariable(variable)) {
          return;
        }

        const variableAlias = String(variable.alias || variable.id || '').trim();
        const sourceVariableId = String(variable.id || variableAlias).trim();

        if (!variableAlias) {
          return;
        }

        if (
          normalizedVariableFilter &&
          !variableAlias.toLowerCase().includes(normalizedVariableFilter) &&
          !sourceVariableId.toLowerCase().includes(normalizedVariableFilter)
        ) {
          return;
        }

        const logicalKey = this.getLogicalKey(unitName, variableAlias);
        if (seenLogicalKeys.has(logicalKey)) {
          return;
        }
        seenLogicalKeys.add(logicalKey);

        const unitId = getUnitId(normalizedUnitName);
        const metadata = getVariableAnalysisMetadata(variable, options);
        const combo = this.createVariableCombo(unitId, unitName, variableAlias, sourceVariableId, variable, options);

        entries.push({
          ...metadata,
          combo,
          comboKey: variableComboKey(combo),
          logicalKey
        });
      });
    });

    return entries.sort((a, b) => (
      a.combo.unitName.localeCompare(b.combo.unitName, 'de', {
        numeric: true,
        sensitivity: 'base'
      }) ||
      a.combo.variableId.localeCompare(b.combo.variableId, 'de', {
        numeric: true,
        sensitivity: 'base'
      })
    ));
  }

  private createVariableCombo(
    unitId: number,
    unitName: string,
    variableAlias: string,
    sourceVariableId: string,
    variable: VariableDetailDto,
    options: VariableAnalysisOptions
  ): VariableCombo {
    return {
      unitId,
      unitName,
      variableId: variableAlias,
      sourceVariableId,
      variableAlias: variableAlias !== sourceVariableId ?
        variableAlias :
        undefined,
      selectionSource: this.getSelectionSource(variable),
      sourceType: variable.sourceType,
      isDerived: variable.isDerived,
      hasCodingScheme: variable.hasCodingScheme,
      analysisMode: options.analysisMode ?? 'values',
      codingVersion: options.analysisMode === 'codes' ? options.codingVersion ?? 'v1' : undefined,
      totalCount: 0,
      emptyCount: 0,
      emptyPercentage: 0,
      distinctValueCount: 0,
      statusCounts: []
    };
  }

  private async getRepresentativeUnitIdsByUnitName(
    query: SelectQueryBuilder<ResponseEntity>
  ): Promise<Map<string, number>> {
    const rows = await query.clone()
      .select('unit.name', 'unitName')
      .addSelect('MIN(unit.id)', 'unitId')
      .groupBy('unit.name')
      .getRawMany();

    return new Map(
      rows
        .filter(row => row.unitName !== undefined && row.unitName !== null)
        .map(row => [
          this.normalizeUnitName(row.unitName),
          Number(row.unitId)
        ])
        .filter(([, unitId]) => Number.isFinite(unitId)) as [string, number][]
    );
  }

  private getSelectionSource(variable: VariableDetailDto): string {
    if (variable.isDerived) {
      return variable.hasCodingScheme ?
        'coding-scheme-derived' :
        'unit-metadata-derived';
    }

    return variable.hasCodingScheme ? 'coding-scheme' : 'unit-metadata';
  }

  private isAnalyzableVariable(variable: VariableDetailDto): boolean {
    if (variable.type === 'no-value') {
      return false;
    }

    if (variable.sourceType === 'BASE_NO_VALUE') {
      return false;
    }

    return !(variable.isDerived === true && variable.sourceType === 'BASE');
  }

  private getScopeEntryForRow(
    scopeByLogicalKey: Map<string, AnalyzedVariableScopeEntry>,
    unitName: string,
    variableId: string
  ): AnalyzedVariableScopeEntry | undefined {
    return scopeByLogicalKey.get(this.getLogicalKey(unitName, variableId));
  }

  private normalizeUnitName(unitName: string | null | undefined): string {
    return String(unitName || '').trim().toUpperCase();
  }

  private normalizeVariableId(variableId: string | null | undefined): string {
    return String(variableId || '').trim();
  }

  private getLogicalKey(unitName: string, variableId: string): string {
    return `${this.normalizeUnitName(unitName)}\u001F${this.normalizeVariableId(variableId)}`;
  }

  private getCategoryDefinitionsByComboKey(
    metadataByComboKey: Map<string, VariableAnalysisMetadata>
  ): Map<string, VariableAnalysisCategoryDefinition[]> {
    const categoryDefinitionsByComboKey = new Map<string, VariableAnalysisCategoryDefinition[]>();

    metadataByComboKey.forEach((metadata, comboKey) => {
      if (metadata.categoryDefinitions.length > 0) {
        categoryDefinitionsByComboKey.set(
          comboKey,
          metadata.categoryDefinitions
        );
      }
    });

    return categoryDefinitionsByComboKey;
  }

  private async recalculateMultipleVariableFrequencies(
    query: SelectQueryBuilder<ResponseEntity>,
    scopeEntries: AnalyzedVariableScopeEntry[],
    frequencies: Record<string, VariableFrequencyDto[]>
  ): Promise<Map<string, MultipleResponseObservedCounts>> {
    const multipleEntries = scopeEntries.filter(entry => entry.multiple);
    const observedCounts = new Map<string, MultipleResponseObservedCounts>();

    const summariesByComboKey = new Map<string, MultipleResponseSummary>();
    const scopeByLogicalKey = new Map(
      multipleEntries.map(entry => [entry.logicalKey, entry])
    );

    multipleEntries.forEach(entry => {
      summariesByComboKey.set(entry.comboKey, {
        totalCount: 0,
        validCount: 0,
        emptyCount: 0,
        counts: new Map(),
        validCounts: new Map(),
        categories: new Map(),
        codes: new Map()
      });
    });

    const keys = multipleEntries.map(entry => entry.logicalKey);
    for await (const responseRows of this.queries.multipleResponsePages(query, keys)) {
      const batchCodeCache: MultipleResponseCodeCache = new Map();
      responseRows.forEach(row => this.addMultipleResponseRowToSummary(
        row,
        scopeByLogicalKey,
        summariesByComboKey,
        batchCodeCache
      ));
    }

    multipleEntries.forEach(({ combo, comboKey }) => {
      const summary = summariesByComboKey.get(comboKey);

      if (!summary) {
        return;
      }

      // Raw emptiness is independent of the selected code/status tuple.
      combo.emptyCount = summary.emptyCount;
      if (combo.analysisMode === 'codes') return;

      combo.totalCount = summary.totalCount;
      combo.validCount = summary.validCount;
      combo.invalidCount = Math.max(0, summary.totalCount - summary.validCount);
      combo.distinctValueCount = summary.counts.size + Number(summary.emptyCount > 0);
      observedCounts.set(comboKey, { counts: summary.counts, validCounts: summary.validCounts, codes: summary.codes });

      const sortedValues = getTopMultipleResponseCounts(summary.counts, summary.emptyCount, this.MAX_VALUES_PER_VARIABLE);

      frequencies[comboKey] = sortedValues.map(([key, count]) => {
        const category = summary.categories.get(key);
        return {
          unitId: combo.unitId,
          unitName: combo.unitName,
          variableId: combo.variableId,
          value: String(key),
          position: category?.position,
          label: category?.label,
          ...getMultipleResponseCodeMetadata(summary.codes.get(key), category?.schemaMatch),
          schemaOrder: category?.schemaOrder,
          isEmptyValue: key === '',
          count,
          validOccurrenceCount: summary.validCounts.get(key) || 0,
          percentage: 0
        };
      });
    });

    return observedCounts;
  }

  private addMultipleResponseRowToSummary(
    row: MultipleResponseRow,
    scopeByLogicalKey: Map<string, AnalyzedVariableScopeEntry>,
    summariesByComboKey: Map<string, MultipleResponseSummary>,
    batchCodeCache: MultipleResponseCodeCache
  ): void {
    const scopeEntry = scopeByLogicalKey.get(
      this.getLogicalKey(row.unitName, row.variableId)
    );
    if (!scopeEntry) return;
    const summary = summariesByComboKey.get(scopeEntry.comboKey);
    if (!summary) return;

    summary.totalCount += 1;
    const { value, categories } = parseMultipleResponse(row.value, scopeEntry, this.MAX_VALUE_PREVIEW_LENGTH);

    if (categories.length === 0) {
      summary.emptyCount += 1;
      return;
    }

    if (scopeEntry.combo.analysisMode === 'codes') return;

    const isValidResponse = isValidVariableAnalysisRawValue(row.value, Number(row.status ?? 0));
    const coding = resolveMultipleResponseCode(row.value, value, scopeEntry, batchCodeCache);
    if (isValidResponse) {
      summary.validCount += 1;
    }

    const uniqueCategories = new Map<MultipleResponseCategoryKey, ParsedMultipleCategory>();
    categories.forEach(category => {
      const key = category.position ?? category.value;
      if (!uniqueCategories.has(key)) {
        uniqueCategories.set(key, category);
      }
    });

    uniqueCategories.forEach((category, key) => {
      summary.counts.set(
        key,
        (summary.counts.get(key) || 0) + 1
      );
      if (isValidResponse) {
        summary.validCounts.set(
          key,
          (summary.validCounts.get(key) || 0) + 1
        );
      }
      summary.categories.set(key, category);
      if (scopeEntry.coding?.codes?.length) recordMultipleResponseCode(summary.codes, key, coding);
    });
  }

  private async addSchemaCodeFrequencies(
    query: SelectQueryBuilder<ResponseEntity>,
    scopeEntries: AnalyzedVariableScopeEntry[],
    frequencies: Record<string, VariableFrequencyDto[]>,
    schemaCodesByComboKey: Map<string, VariableAnalysisCategoryDefinition[]>,
    multipleCountsByComboKey = new Map<string, MultipleResponseObservedCounts>()
  ): Promise<void> {
    if (schemaCodesByComboKey.size === 0) {
      return;
    }

    const observedSchemaCounts = await this.getObservedSchemaValueCounts(
      query,
      scopeEntries.filter(entry => !multipleCountsByComboKey.has(entry.comboKey)),
      schemaCodesByComboKey
    );

    scopeEntries.forEach(entry => {
      const combo = entry.combo;
      const schemaCodes = schemaCodesByComboKey.get(entry.comboKey);
      if (!schemaCodes?.length) {
        return;
      }

      const rows = frequencies[entry.comboKey] || [];
      const rowsByKey = new Map(rows.map(row => [row.position ?? row.value, row]));
      const multipleCounts = multipleCountsByComboKey.get(entry.comboKey);
      const observedCountsForCombo = observedSchemaCounts.get(entry.comboKey);

      schemaCodes.forEach(schemaValue => {
        const valuePreview = entry.multiple ?
          formatMultipleResponseValue(schemaValue.value, this.MAX_VALUE_PREVIEW_LENGTH) : this.formatSchemaValuePreview(schemaValue.value);
        const key = schemaValue.position ?? (entry.multiple ? valuePreview : schemaValue.value);
        const { count, validCount, nullCount } = getSchemaFrequencyCounts(
          key, multipleCounts, observedCountsForCombo?.get(schemaValue.value)
        );
        if (shouldSkipSchemaFrequency(schemaValue, count, entry.multiple, rowsByKey)) return;
        let schemaCode = schemaValue;
        if (entry.multiple) {
          const coding = getMultipleResponseCodeMetadata(multipleCounts?.codes?.get(key), schemaValue.schemaMatch);
          schemaCode = { ...schemaValue, ...coding };
        } else if (combo.analysisMode !== 'codes') {
          schemaCode = enrichSchemaValueDefinition(schemaValue, this.resolveObservedSchemaValue(schemaValue.value, count, nullCount, entry));
        }
        const existingRow = rowsByKey.get(schemaValue.position ?? valuePreview);

        if (existingRow) {
          this.enrichSchemaFrequencyRow(existingRow, schemaCode, validCount);
          return;
        }

        rows.push({
          unitId: combo.unitId,
          unitName: combo.unitName,
          variableId: combo.variableId,
          value: valuePreview,
          position: schemaValue.position,
          isEmptyValue: entry.multiple ? count === 0 && schemaCode.value.trim() === '' : isEmptyVariableAnalysisValue(schemaCode.value),
          ...getFrequencySchemaMetadata(schemaCode),
          isSchemaOnly: count === 0,
          isSchemaSupplemental: true,
          count,
          validOccurrenceCount: validCount,
          percentage: 0
        });
      });

      frequencies[entry.comboKey] = rows;
    });
  }

  private enrichSchemaFrequencyRow(
    existingRow: VariableFrequencyDto,
    schemaCode: SchemaValueDefinition,
    validOccurrenceCount: number
  ): void {
    existingRow.label = existingRow.label ?? schemaCode.label;
    if (existingRow.value !== '') {
      existingRow.score = existingRow.score ?? schemaCode.score;
      existingRow.code = existingRow.code ?? schemaCode.code;
      existingRow.isFromSchema = existingRow.isFromSchema || schemaCode.isFromSchema;
      existingRow.schemaMatch ??= schemaCode.schemaMatch;
    }
    existingRow.schemaOrder = existingRow.schemaOrder ?? schemaCode.order;
    existingRow.validOccurrenceCount =
      existingRow.validOccurrenceCount ?? validOccurrenceCount;
  }

  private async getObservedSchemaValueCounts(
    query: SelectQueryBuilder<ResponseEntity>,
    scopeEntries: AnalyzedVariableScopeEntry[],
    schemaCodesByComboKey: Map<string, VariableAnalysisCategoryDefinition[]>
  ): Promise<Map<string, Map<string, FrequencyCounts>>> {
    const countsByComboKey =
      new Map<string, Map<string, FrequencyCounts>>();
    const entriesWithSchemaCodes = scopeEntries.filter(entry => (
      (schemaCodesByComboKey.get(entry.comboKey)?.length || 0) > 0
    ));
    const scopeByLogicalKey = new Map(
      entriesWithSchemaCodes.map(entry => [entry.logicalKey, entry])
    );
    const chunkSize = 100;

    for (let index = 0; index < entriesWithSchemaCodes.length; index += chunkSize) {
      const entryChunk = entriesWithSchemaCodes.slice(index, index + chunkSize);
      const analysisSql = getDedupedAnalysisSql(
        query,
        entryChunk.map(entry => entry.logicalKey),
        entryChunk[0]?.combo
      );
      const schemaValueFilters = entryChunk.flatMap(entry => (
        (schemaCodesByComboKey.get(entry.comboKey) || []).map(schemaCode => ({
          logicalKey: entry.logicalKey,
          value: schemaCode.value
        }))
      ));
      const rows = await this.queries.schemaCounts(analysisSql, schemaValueFilters);

      rows.forEach(row => {
        const entry = scopeByLogicalKey.get(
          this.getLogicalKey(row.unitName, row.variableId)
        );
        if (!entry) {
          return;
        }
        const schemaValues = new Set(
          (schemaCodesByComboKey.get(entry.comboKey) || [])
            .map(schemaCode => schemaCode.value)
        );
        const value = row.value || '';
        if (!schemaValues.has(value)) {
          return;
        }
        const valueCounts = countsByComboKey.get(entry.comboKey) ||
          new Map<string, FrequencyCounts>();
        valueCounts.set(value, {
          count: parseCount(row.count),
          validCount: parseCount(row.validCount),
          nullCount: parseCount(row.nullCount)
        });
        countsByComboKey.set(entry.comboKey, valueCounts);
      });
    }

    return countsByComboKey;
  }
}
