import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import ExcelJS from 'exceljs';
import * as fastCsv from 'fast-csv';
import { VariableAnalysisOptions } from '../../../../../../../api-dto/coding/variable-analysis-options';
import type { VariableFrequencyDto } from '../../../../../../../api-dto/coding/variable-analysis-result.dto';
import {
  matchesVariableCombo, variableAnalysisRows, variableComboKey, variableCombosForRows
} from '../../../../../../../api-dto/coding/variable-analysis-rows';
import { compareVariableAnalysisRows, normalizeVariableAnalysisSort, VariableAnalysisSort } from '../../../../../../../api-dto/coding/variable-analysis-sort';
import { requireJobId, numericJobProgress } from '../../../job-queue/job-queue.util';
import {
  VariableAnalysisResultDto,
  VariableAnalysisResultPageDto,
  VariableAnalysisTableRowDto,
  VARIABLE_ANALYSIS_COMPATIBLE_CODE_RESULT_VERSIONS,
  VARIABLE_ANALYSIS_RESULT_VERSION,
  VariableCombo
} from '../../../admin/variable-analysis/dto/variable-analysis-result.dto';
import { statusNumberToString } from '../../utils/response-status-converter';
import {
  JobQueueService,
  VariableAnalysisJobData,
  VariableAnalysisResultCacheManifest
} from '../../../job-queue/job-queue.service';
import { VariableAnalysisJobDto } from '../../../admin/variable-analysis/dto/variable-analysis-job.dto';
import { CacheService } from '../../../cache/cache.service';
import {
  VARIABLE_ANALYSIS_EXPORT_COLUMNS, VARIABLE_ANALYSIS_SCHEMA_MATCH_LABELS, VariableAnalysisExportCell, VariableAnalysisExportRow
} from './variable-analysis-export-columns';

interface NormalizedVariableAnalysisPaging extends NormalizedVariableAnalysisFilter, VariableAnalysisSort {
  page: number;
  pageSize: number;
}

interface VariableAnalysisResultOptions {
  includeSchemaCodes?: boolean | string;
}

interface NormalizedVariableAnalysisFilter {
  search: string;
  onlyEmpty: boolean;
  includeSchemaCodes: boolean;
}

@Injectable()
export class VariableAnalysisService {
  private readonly logger = new Logger(VariableAnalysisService.name);
  private readonly RESULT_CACHE_KEY_PREFIX = 'variable-analysis';
  private readonly DEFAULT_PAGE = 1;
  private readonly DEFAULT_PAGE_SIZE = 50;
  private readonly MAX_PAGE_SIZE = 200;
  private readonly MAX_SORTED_PAGE_WINDOW_ROWS = 100000;

  constructor(
    private jobQueueService: JobQueueService,
    private cacheService: CacheService
  ) {}

  async createAnalysisJob(
    workspaceId: number,
    unitId?: number,
    variableId?: string,
    options: VariableAnalysisOptions = {}
  ): Promise<VariableAnalysisJobDto> {
    if (options.analysisMode !== undefined && !['values', 'codes'].includes(options.analysisMode)) {
      throw new BadRequestException('analysisMode must be values or codes');
    }
    if (options.codingVersion !== undefined && !['v1', 'v2', 'v3'].includes(options.codingVersion)) {
      throw new BadRequestException('codingVersion must be v1, v2 or v3');
    }
    const analysisMode = options.analysisMode ?? 'values';
    const codingVersion = analysisMode === 'codes' ? options.codingVersion ?? 'v1' : undefined;
    const jobData: VariableAnalysisJobData = {
      workspaceId,
      unitId,
      variableId,
      analysisMode,
      codingVersion,
      cacheKey: this.createResultCacheKey(workspaceId)
    };

    const job = await this.jobQueueService.addVariableAnalysisJob(jobData);
    this.logger.log(`Created variable analysis job with ID ${job.id}`);

    // Map Bull job to DTO
    return VariableAnalysisJobDto.fromJob({
      id: requireJobId(job),
      workspaceId,
      unitId,
      variableId,
      analysisMode,
      codingVersion,
      status: 'pending', // Initial status
      progress: 0,
      timestamp: Date.now()
    });
  }

  async getAnalysisJob(
    jobId: number | string,
    workspaceId: number
  ): Promise<VariableAnalysisJobDto> {
    const job = await this.jobQueueService.getVariableAnalysisJob(
      jobId.toString()
    );

    if (!job || !Number.isSafeInteger(workspaceId) || workspaceId < 1 || job.data.workspaceId !== workspaceId) {
      throw new NotFoundException(
        `Job with ID ${jobId} not found in workspace ${workspaceId}`
      );
    }

    const state = await job.getState();
    const progress = numericJobProgress(job);

    return VariableAnalysisJobDto.fromJob({
      id: requireJobId(job),
      workspaceId: job.data.workspaceId,
      unitId: job.data.unitId,
      variableId: job.data.variableId,
      analysisMode: job.data.analysisMode,
      codingVersion: job.data.codingVersion,
      status: state,
      progress,
      error: job.failedReason,
      timestamp: job.timestamp,
      finishedOn: job.finishedOn
    });
  }

  async getAnalysisResults(
    jobId: number | string,
    workspaceId: number,
    options: VariableAnalysisResultOptions = {}
  ): Promise<VariableAnalysisResultDto> {
    const job = await this.getCompletedAnalysisJob(jobId, workspaceId);
    const includeSchemaCodes = this.normalizeBooleanOption(
      options.includeSchemaCodes
    );

    const cacheKey = this.getResultCacheKey(job.returnvalue, job.data.cacheKey);

    if (cacheKey) {
      const cachedResult = await this.getCachedResult(cacheKey);
      if (cachedResult) {
        return this.withSchemaCodeVisibility(cachedResult, includeSchemaCodes);
      }

      throw new BadRequestException({ code: 'VARIABLE_ANALYSIS_EXPIRED', message: `Job with ID ${jobId} has no cached results` });
    }

    if (!this.isVariableAnalysisResult(job.returnvalue)) {
      throw new BadRequestException(`Job with ID ${jobId} has no results`);
    }

    return this.withSchemaCodeVisibility(job.returnvalue, includeSchemaCodes);
  }

  async getAnalysisResultsPage(
    jobId: number | string,
    workspaceId: number,
    options: {
      page?: number | string;
      pageSize?: number | string;
      search?: string;
      onlyEmpty?: boolean | string;
      includeSchemaCodes?: boolean | string;
      sortBy?: string;
      sortDirection?: string;
    } = {}
  ): Promise<VariableAnalysisResultPageDto> {
    const job = await this.getCompletedAnalysisJob(jobId, workspaceId);
    const paging = this.normalizePagingOptions(options);
    const cacheKey = this.getResultCacheKey(job.returnvalue, job.data.cacheKey);

    if (cacheKey) {
      const cachedPage = await this.getCachedResultPage(cacheKey, paging);
      if (cachedPage) {
        return cachedPage;
      }

      throw new BadRequestException({ code: 'VARIABLE_ANALYSIS_EXPIRED', message: `Job with ID ${jobId} has no cached results` });
    }

    if (!this.isVariableAnalysisResult(job.returnvalue)) {
      throw new BadRequestException(`Job with ID ${jobId} has no results`);
    }

    return this.getResultPage(
      job.returnvalue as VariableAnalysisResultDto,
      paging
    );
  }

  async exportAnalysisResultsAsCsv(
    jobId: number | string,
    workspaceId: number,
    options: {
      search?: string;
      onlyEmpty?: boolean | string;
      includeSchemaCodes?: boolean | string;
    } = {}
  ): Promise<string> {
    const result = await this.getAnalysisResultsForExport(
      jobId,
      workspaceId,
      options
    );
    const rows = this.createExportRows(result);
    const csvRows = rows.map(row => this.toCsvExportRow(row));
    const csvContent = await fastCsv.writeToString(csvRows, {
      headers: VARIABLE_ANALYSIS_EXPORT_COLUMNS.map(column => column.header),
      alwaysWriteHeaders: true,
      delimiter: ';',
      quote: '"'
    });

    return `\uFEFF${csvContent}`;
  }

  async exportAnalysisResultsAsXlsx(
    jobId: number | string,
    workspaceId: number,
    options: {
      search?: string;
      onlyEmpty?: boolean | string;
      includeSchemaCodes?: boolean | string;
    } = {}
  ): Promise<Buffer> {
    const result = await this.getAnalysisResultsForExport(
      jobId,
      workspaceId,
      options
    );
    const rows = this.createExportRows(result);
    const workbook = new ExcelJS.Workbook();
    workbook.created = new Date();
    workbook.modified = new Date();

    const worksheet = workbook.addWorksheet('Antwortwerte');
    worksheet.columns = VARIABLE_ANALYSIS_EXPORT_COLUMNS.map(column => ({
      header: column.header,
      key: column.key,
      width: column.width
    }));
    worksheet.views = [{ state: 'frozen', ySplit: 1 }];
    worksheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: {
        row: Math.max(1, rows.length + 1),
        column: VARIABLE_ANALYSIS_EXPORT_COLUMNS.length
      }
    };

    worksheet.getRow(1).font = { bold: true };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE0E0E0' }
    };

    rows.forEach(row => worksheet.addRow(row));
    ['percentageTotal', 'percentageValid', 'emptyPercentage'].forEach(columnKey => {
      worksheet.getColumn(columnKey).numFmt = '0.0';
    });
    [
      'unitId',
      'count',
      'validOccurrenceCount',
      'totalCount',
      'validCount',
      'invalidCount',
      'emptyCount',
      'distinctValueCount',
      'hiddenValueCount'
    ].forEach(columnKey => {
      worksheet.getColumn(columnKey).numFmt = '0';
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  async getAnalysisJobs(
    workspaceId: number
  ): Promise<VariableAnalysisJobDto[]> {
    const jobs =
      await this.jobQueueService.getVariableAnalysisJobs(workspaceId);

    // Map to DTOs and sort by creation date
    const dtos = await Promise.all(
      jobs.map(async job => {
        const state = await job.getState();
        const progress = numericJobProgress(job);
        return VariableAnalysisJobDto.fromJob({
          id: requireJobId(job),
          workspaceId: job.data.workspaceId,
          unitId: job.data.unitId,
          variableId: job.data.variableId,
          analysisMode: job.data.analysisMode,
          codingVersion: job.data.codingVersion,
          status: state,
          progress,
          error: job.failedReason,
          timestamp: job.timestamp,
          finishedOn: job.finishedOn
        });
      })
    );

    return dtos.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  }

  async deleteJob(
    workspaceId: number,
    jobId: string | number
  ): Promise<boolean> {
    const job = await this.jobQueueService.getVariableAnalysisJob(
      jobId.toString()
    );
    if (!job || !Number.isSafeInteger(workspaceId) || workspaceId < 1 || job.data.workspaceId !== workspaceId) return false;
    const deleted = await this.jobQueueService.deleteVariableAnalysisJob(
      jobId.toString(), workspaceId
    );

    if (deleted) {
      await this.deleteCachedResult(job?.data?.cacheKey, job?.returnvalue);
    }

    return deleted;
  }

  async cancelJob(
    workspaceId: number,
    jobId: string | number
  ): Promise<boolean> {
    return this.jobQueueService.cancelVariableAnalysisJob(jobId.toString(), workspaceId);
  }

  async deleteAllJobs(workspaceId: number): Promise<void> {
    const jobs =
      await this.jobQueueService.getVariableAnalysisJobs(workspaceId);
    await this.jobQueueService.deleteVariableAnalysisJobs(workspaceId);
    await Promise.all(
      jobs.map(job => this.deleteCachedResult(job.data.cacheKey, job.returnvalue)
      )
    );
  }

  private createResultCacheKey(workspaceId: number): string {
    return `${this.RESULT_CACHE_KEY_PREFIX}:${workspaceId}:${randomUUID()}`;
  }

  private async getCompletedAnalysisJob(jobId: number | string, workspaceId: number) {
    const job = await this.loadAnalysisJobForWorkspace(jobId, workspaceId);
    const state = await job.getState();
    if (state !== 'completed') {
      throw new BadRequestException(
        `Job with ID ${jobId} is not completed (status: ${state})`
      );
    }

    // BullMQ reads the state separately from the job snapshot.
    const completedJob = job.returnvalue === null || job.returnvalue === undefined ?
      await this.loadAnalysisJobForWorkspace(jobId, workspaceId) :
      job;
    const resultVersion: number | undefined = completedJob.returnvalue?.resultVersion;
    const isCompatibleCodeResult = completedJob.data.analysisMode === 'codes' && VARIABLE_ANALYSIS_COMPATIBLE_CODE_RESULT_VERSIONS.some(version => version === resultVersion);
    if (resultVersion !== VARIABLE_ANALYSIS_RESULT_VERSION && !isCompatibleCodeResult) {
      throw new BadRequestException({
        code: 'VARIABLE_ANALYSIS_OUTDATED',
        message: 'Bitte starten Sie eine neue Antwortwertanalyse. Dieses Ergebnis wurde mit einer älteren Auswertung berechnet.'
      });
    }

    return completedJob;
  }

  private async loadAnalysisJobForWorkspace(jobId: number | string, workspaceId: number) {
    const job = await this.jobQueueService.getVariableAnalysisJob(jobId.toString());
    if (!job) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    if (!Number.isSafeInteger(workspaceId) || workspaceId < 1 || job.data.workspaceId !== workspaceId) {
      throw new NotFoundException(
        `Job with ID ${jobId} not found in workspace ${workspaceId}`
      );
    }
    return job;
  }

  private getResultCacheKey(
    returnvalue: unknown,
    dataCacheKey?: string
  ): string | undefined {
    if (dataCacheKey) {
      return dataCacheKey;
    }

    if (
      typeof returnvalue === 'object' &&
      returnvalue !== null &&
      'cacheKey' in returnvalue &&
      typeof returnvalue.cacheKey === 'string'
    ) {
      return returnvalue.cacheKey;
    }

    return undefined;
  }

  private isVariableAnalysisResult(
    value: unknown
  ): value is VariableAnalysisResultDto {
    return (
      typeof value === 'object' &&
      value !== null &&
      Array.isArray((value as VariableAnalysisResultDto).variableCombos) &&
      typeof (value as VariableAnalysisResultDto).frequencies === 'object' &&
      typeof (value as VariableAnalysisResultDto).total === 'number'
    );
  }

  private isChunkedResultManifest(
    value: unknown
  ): value is VariableAnalysisResultCacheManifest {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as VariableAnalysisResultCacheManifest).storage === 'chunked' &&
      Number.isInteger(
        (value as VariableAnalysisResultCacheManifest).variableComboChunks
      ) &&
      Number.isInteger(
        (value as VariableAnalysisResultCacheManifest).frequencyChunks
      )
    );
  }

  private async getCachedResult(
    cacheKey: string
  ): Promise<VariableAnalysisResultDto | null> {
    const cachedValue = await this.cacheService.get<
    VariableAnalysisResultDto | VariableAnalysisResultCacheManifest
    >(cacheKey);

    if (!cachedValue) {
      return null;
    }

    if (this.isVariableAnalysisResult(cachedValue)) {
      return cachedValue;
    }

    if (this.isChunkedResultManifest(cachedValue)) {
      throw new BadRequestException(
        'Variable analysis result is stored in chunks; use the paginated results endpoint'
      );
    }

    return null;
  }

  private async getCachedResultPage(
    cacheKey: string,
    paging: NormalizedVariableAnalysisPaging
  ): Promise<VariableAnalysisResultPageDto | null> {
    const cachedValue = await this.cacheService.get<
    VariableAnalysisResultDto | VariableAnalysisResultCacheManifest
    >(cacheKey);

    if (!cachedValue) {
      return null;
    }

    if (this.isVariableAnalysisResult(cachedValue)) {
      return this.getResultPage(cachedValue, paging);
    }

    if (!this.isChunkedResultManifest(cachedValue)) {
      return null;
    }

    return this.getChunkedResultPage(cacheKey, cachedValue, paging);
  }

  private async getAnalysisResultsForExport(
    jobId: number | string,
    workspaceId: number,
    options: {
      search?: string;
      onlyEmpty?: boolean | string;
      includeSchemaCodes?: boolean | string;
    }
  ): Promise<VariableAnalysisResultDto> {
    const job = await this.getCompletedAnalysisJob(jobId, workspaceId);
    const filter = this.normalizeFilterOptions(options);
    const cacheKey = this.getResultCacheKey(job.returnvalue, job.data.cacheKey);

    if (cacheKey) {
      const cachedResult = await this.getCachedResultForExport(cacheKey, filter);
      if (cachedResult) {
        return cachedResult;
      }

      throw new BadRequestException({ code: 'VARIABLE_ANALYSIS_EXPIRED', message: `Job with ID ${jobId} has no cached results` });
    }

    if (!this.isVariableAnalysisResult(job.returnvalue)) {
      throw new BadRequestException(`Job with ID ${jobId} has no results`);
    }

    return this.getFilteredResultForExport(
      job.returnvalue as VariableAnalysisResultDto,
      filter
    );
  }

  private async getCachedResultForExport(
    cacheKey: string,
    filter: NormalizedVariableAnalysisFilter
  ): Promise<VariableAnalysisResultDto | null> {
    const cachedValue = await this.cacheService.get<
    VariableAnalysisResultDto | VariableAnalysisResultCacheManifest
    >(cacheKey);

    if (!cachedValue) {
      return null;
    }

    if (this.isVariableAnalysisResult(cachedValue)) {
      return this.getFilteredResultForExport(cachedValue, filter);
    }

    if (!this.isChunkedResultManifest(cachedValue)) {
      return null;
    }

    return this.getChunkedResultForExport(cacheKey, cachedValue, filter);
  }

  private async getChunkedResultForExport(
    cacheKey: string,
    manifest: VariableAnalysisResultCacheManifest,
    filter: NormalizedVariableAnalysisFilter
  ): Promise<VariableAnalysisResultDto | null> {
    const variableCombos: VariableCombo[] = [];

    for (let index = 0; index < manifest.variableComboChunks; index += 1) {
      const chunk = await this.cacheService.get<VariableCombo[]>(
        this.getVariableComboChunkKey(cacheKey, index)
      );
      if (!chunk) {
        return null;
      }

      chunk.forEach(combo => {
        if (matchesVariableCombo(combo, filter)) {
          variableCombos.push(combo);
        }
      });
    }

    const selectedComboKeys = new Set(
      variableCombos.map(combo => variableComboKey(combo))
    );
    const frequencies = await this.getFrequenciesForCombos(
      cacheKey,
      manifest,
      selectedComboKeys,
      filter.includeSchemaCodes
    );
    if (!frequencies) {
      return null;
    }

    return {
      variableCombos,
      frequencies,
      total: variableCombos.length
    };
  }

  private async getChunkedResultPage(
    cacheKey: string,
    manifest: VariableAnalysisResultCacheManifest,
    paging: NormalizedVariableAnalysisPaging
  ): Promise<VariableAnalysisResultPageDto | null> {
    const matchingComboByKey = new Map<string, VariableCombo>();
    const maxPage = this.getMaxSortedPage(paging.pageSize);
    const pageableRowLimit = maxPage * paging.pageSize;
    const requestedPage = Math.min(paging.page, maxPage);

    for (let index = 0; index < manifest.variableComboChunks; index += 1) {
      const chunk = await this.cacheService.get<VariableCombo[]>(
        this.getVariableComboChunkKey(cacheKey, index)
      );
      if (!chunk) {
        return null;
      }

      for (const combo of chunk) {
        if (matchesVariableCombo(combo, paging)) {
          matchingComboByKey.set(variableComboKey(combo), combo);
        }
      }
    }

    if (matchingComboByKey.size === 0) {
      return {
        variableCombos: [],
        frequencies: {},
        total: 0,
        unfilteredTotal: manifest.total,
        rows: [],
        rowTotal: 0,
        pageableRowTotal: 0,
        maxPage,
        page: this.DEFAULT_PAGE,
        pageSize: paging.pageSize,
        totalPages: 0
      };
    }

    const candidateEndIndex = requestedPage * paging.pageSize;
    const pageCandidates: VariableAnalysisTableRowDto[] = [];
    let rowTotal = 0;

    for (let index = 0; index < manifest.frequencyChunks; index += 1) {
      const chunk = await this.cacheService.get<
        Array<[string, VariableFrequencyDto[]]>
      >(this.getFrequencyChunkKey(cacheKey, index));
      if (!chunk) {
        return null;
      }

      for (const [comboKey, frequencyRows] of chunk) {
        const combo = matchingComboByKey.get(comboKey);
        if (!combo) {
          continue;
        }

        const visibleRows = this.getVisibleFrequencyRows(
          frequencyRows,
          paging.includeSchemaCodes
        );
        const tableRows = this.createTableRowsForCombo(combo, visibleRows);
        rowTotal += tableRows.length;
        tableRows.forEach(row => this.addPageCandidate(
          pageCandidates,
          row,
          candidateEndIndex,
          paging
        ));
      }
    }

    const pageableRowTotal = Math.min(rowTotal, pageableRowLimit);
    const totalPages = Math.ceil(pageableRowTotal / paging.pageSize);
    const page = totalPages === 0 ?
      this.DEFAULT_PAGE :
      Math.min(requestedPage, totalPages);
    const startIndex = (page - 1) * paging.pageSize;
    const pageEndIndex = page * paging.pageSize;
    const pageRows = pageCandidates
      .sort((a, b) => compareVariableAnalysisRows(a, b, paging))
      .slice(startIndex, pageEndIndex);
    const matchingCombos = Array.from(matchingComboByKey.values());

    return {
      variableCombos: variableCombosForRows(matchingCombos, pageRows),
      frequencies: this.getFrequenciesForRows(pageRows),
      total: matchingComboByKey.size,
      unfilteredTotal: manifest.total,
      rows: pageRows,
      rowTotal,
      pageableRowTotal,
      maxPage,
      page,
      pageSize: paging.pageSize,
      totalPages
    };
  }

  private getMaxSortedPage(pageSize: number): number {
    return Math.max(
      this.DEFAULT_PAGE,
      Math.floor(this.MAX_SORTED_PAGE_WINDOW_ROWS / pageSize)
    );
  }

  private addPageCandidate(
    pageCandidates: VariableAnalysisTableRowDto[],
    row: VariableAnalysisTableRowDto,
    limit: number,
    paging: NormalizedVariableAnalysisPaging
  ): void {
    if (limit <= 0) {
      return;
    }

    if (pageCandidates.length < limit) {
      pageCandidates.push(row);
      this.siftUpWorstRow(pageCandidates, pageCandidates.length - 1, paging);
      return;
    }

    if (compareVariableAnalysisRows(row, pageCandidates[0], paging) < 0) {
      pageCandidates[0] = row;
      this.siftDownWorstRow(pageCandidates, 0, paging);
    }
  }

  private siftUpWorstRow(
    rows: VariableAnalysisTableRowDto[],
    index: number,
    paging: NormalizedVariableAnalysisPaging
  ): void {
    let currentIndex = index;

    while (currentIndex > 0) {
      const parentIndex = Math.floor((currentIndex - 1) / 2);
      if (!this.isWorseRow(rows[currentIndex], rows[parentIndex], paging)) {
        return;
      }

      [rows[parentIndex], rows[currentIndex]] = [
        rows[currentIndex],
        rows[parentIndex]
      ];
      currentIndex = parentIndex;
    }
  }

  private siftDownWorstRow(
    rows: VariableAnalysisTableRowDto[],
    index: number,
    paging: NormalizedVariableAnalysisPaging
  ): void {
    let currentIndex = index;

    while (currentIndex < rows.length) {
      const leftIndex = currentIndex * 2 + 1;
      const rightIndex = leftIndex + 1;
      let worstIndex = currentIndex;

      if (
        leftIndex < rows.length &&
        this.isWorseRow(rows[leftIndex], rows[worstIndex], paging)
      ) {
        worstIndex = leftIndex;
      }

      if (
        rightIndex < rows.length &&
        this.isWorseRow(rows[rightIndex], rows[worstIndex], paging)
      ) {
        worstIndex = rightIndex;
      }

      if (worstIndex === currentIndex) {
        return;
      }

      [rows[currentIndex], rows[worstIndex]] = [
        rows[worstIndex],
        rows[currentIndex]
      ];
      currentIndex = worstIndex;
    }
  }

  private isWorseRow(
    a: VariableAnalysisTableRowDto,
    b: VariableAnalysisTableRowDto,
    paging: NormalizedVariableAnalysisPaging
  ): boolean {
    return compareVariableAnalysisRows(a, b, paging) > 0;
  }

  private async getFrequenciesForCombos(
    cacheKey: string,
    manifest: VariableAnalysisResultCacheManifest,
    selectedComboKeys: Set<string>,
    includeSchemaCodes: boolean
  ): Promise<Record<string, VariableFrequencyDto[]> | null> {
    const frequencies: Record<string, VariableFrequencyDto[]> = {};
    selectedComboKeys.forEach(comboKey => {
      frequencies[comboKey] = [];
    });

    if (selectedComboKeys.size === 0) {
      return frequencies;
    }

    for (let index = 0; index < manifest.frequencyChunks; index += 1) {
      const chunk = await this.cacheService.get<
        Array<[string, VariableFrequencyDto[]]>
      >(this.getFrequencyChunkKey(cacheKey, index));
      if (!chunk) {
        return null;
      }

      for (const [key, values] of chunk) {
        if (selectedComboKeys.has(key)) {
          frequencies[key] = this.getVisibleFrequencyRows(
            values,
            includeSchemaCodes
          );
        }
      }
    }

    return frequencies;
  }

  private getResultPage(
    result: VariableAnalysisResultDto,
    paging: NormalizedVariableAnalysisPaging
  ): VariableAnalysisResultPageDto {
    const rows: VariableAnalysisTableRowDto[] = [];
    let unfilteredRowTotal = 0;
    let total = 0;
    for (const combo of result.variableCombos) {
      const visible = this.getVisibleFrequencyRows(
        result.frequencies[variableComboKey(combo)] ?? [],
        paging.includeSchemaCodes
      );
      // A variable with no visible frequencies still contributes a placeholder.
      unfilteredRowTotal += Math.max(1, visible.length);
      if (matchesVariableCombo(combo, paging)) {
        total += 1;
        this.createTableRowsForCombo(combo, visible).forEach(row => rows.push(row));
      }
    }

    rows.sort((a, b) => compareVariableAnalysisRows(a, b, paging));
    const startIndex = (paging.page - 1) * paging.pageSize;
    const pageRows = rows.slice(startIndex, startIndex + paging.pageSize);
    return {
      variableCombos: variableCombosForRows(result.variableCombos, pageRows),
      frequencies: this.getFrequenciesForRows(pageRows),
      total,
      unfilteredTotal: result.total,
      rows: pageRows,
      rowTotal: rows.length,
      pageableRowTotal: rows.length,
      unfilteredRowTotal,
      page: paging.page,
      pageSize: paging.pageSize,
      totalPages: Math.ceil(rows.length / paging.pageSize)
    };
  }

  private getVisibleFrequenciesForCombos(
    result: VariableAnalysisResultDto,
    combos: VariableCombo[],
    includeSchemaCodes: boolean
  ): Record<string, VariableFrequencyDto[]> {
    const frequencies: Record<string, VariableFrequencyDto[]> = {};

    combos.forEach(combo => {
      const comboKey = variableComboKey(combo);
      frequencies[comboKey] = this.getVisibleFrequencyRows(
        result.frequencies[comboKey] || [],
        includeSchemaCodes
      );
    });

    return frequencies;
  }

  private createTableRowsForCombo(
    combo: VariableCombo,
    rows: VariableFrequencyDto[]
  ): VariableAnalysisTableRowDto[] {
    return variableAnalysisRows(combo, rows, this.formatStatusSummary(combo.statusCounts ?? []));
  }

  private getFrequenciesForRows(
    rows: VariableAnalysisTableRowDto[]
  ): Record<string, VariableFrequencyDto[]> {
    const frequencies: Record<string, VariableFrequencyDto[]> = {};

    rows.forEach(row => {
      const comboKey = variableComboKey(row);
      // Explicitly copy only frequency fields. A new optional field must also be handled here.
      const frequency = {
        unitId: row.unitId,
        unitName: row.unitName,
        variableId: row.variableId,
        value: row.value,
        position: row.position,
        isEmptyValue: row.isEmptyValue,
        label: row.label,
        score: row.score,
        code: row.code,
        schemaOrder: row.schemaOrder,
        isFromSchema: row.isFromSchema,
        schemaMatch: row.schemaMatch,
        isSchemaOnly: row.isSchemaOnly,
        isSchemaSupplemental: row.isSchemaSupplemental,
        count: row.count,
        validOccurrenceCount: row.validOccurrenceCount,
        percentage: row.percentage,
        percentageTotal: row.percentageTotal,
        percentageValid: row.percentageValid,
        pointBiserial: row.pointBiserial,
        codePbc: row.codePbc,
        categoryPbc: row.categoryPbc
      } satisfies Record<keyof VariableFrequencyDto, unknown>;
      (frequencies[comboKey] ??= []).push(frequency);
    });

    return frequencies;
  }

  private getFilteredResultForExport(
    result: VariableAnalysisResultDto,
    filter: NormalizedVariableAnalysisFilter
  ): VariableAnalysisResultDto {
    const variableCombos = result.variableCombos.filter(combo => matchesVariableCombo(combo, filter));
    return {
      variableCombos,
      frequencies: this.getVisibleFrequenciesForCombos(result, variableCombos, filter.includeSchemaCodes),
      total: variableCombos.length
    };
  }

  private createExportRows(
    result: VariableAnalysisResultDto
  ): VariableAnalysisExportRow[] {
    return result.variableCombos.flatMap(combo => {
      const frequencies = result.frequencies[variableComboKey(combo)] || [];
      return this.createTableRowsForCombo(combo, frequencies).map(row => ({
        unitId: row.unitId,
        unitName: row.unitName,
        variableId: row.variableId,
        value: row.value,
        position: row.position ?? '',
        label: row.label || '',
        analysisMode: row.analysisMode === 'codes' ? 'Codes' : 'Antwortwerte',
        codingVersion: row.analysisMode === 'codes' ? row.codingVersion ?? 'v1' : '',
        score: row.score ?? '',
        isEmptyValue: row.isEmptyValue ? 'ja' : 'nein',
        code: row.code ?? '',
        isFromSchema: row.isFromSchema ? 'ja' : 'nein',
        schemaMatch: row.schemaMatch ? VARIABLE_ANALYSIS_SCHEMA_MATCH_LABELS[row.schemaMatch] : '',
        count: row.count,
        validOccurrenceCount: row.validOccurrenceCount ?? 0,
        percentageTotal: this.roundPercentage(row.percentageTotal ?? row.percentage),
        percentageValid: row.percentageValid === null || row.percentageValid === undefined ?
          '' : this.roundPercentage(row.percentageValid),
        totalCount: row.totalCount,
        validCount: row.validCount ?? 0,
        invalidCount: row.invalidCount ?? 0,
        emptyCount: row.emptyCount,
        emptyPercentage: this.roundPercentage(row.emptyPercentage),
        distinctValueCount: row.distinctValueCount,
        hiddenValueCount: row.hiddenValueCount,
        statusSummary: row.statusSummary
      }));
    });
  }

  private toCsvExportRow(
    row: VariableAnalysisExportRow
  ): Record<string, VariableAnalysisExportCell> {
    return VARIABLE_ANALYSIS_EXPORT_COLUMNS.reduce<
      Record<string, VariableAnalysisExportCell>
    >((csvRow, column) => {
      const value = row[column.key];
      csvRow[column.header] = typeof value === 'string' ?
        this.sanitizeCsvText(value) :
        value;
      return csvRow;
    }, {});
  }

  private sanitizeCsvText(value: string): string {
    const normalized = value.replace(/[\r\n\t]+/g, ' ');
    return /^\s*[=+\-@]/.test(normalized) ? `'${normalized}` : normalized;
  }

  private roundPercentage(value: number): number {
    return Math.round(value * 10) / 10;
  }

  private formatStatusSummary(
    statusCounts: Array<{ status: number; count: number; percentage: number }>
  ): string {
    return statusCounts.map(statusCount => `${this.getStatusLabel(statusCount.status)}: ${statusCount.count} (${this.roundPercentage(statusCount.percentage)}%)`).join(', ');
  }

  private getStatusLabel(status: number): string {
    return statusNumberToString(status) || status.toString();
  }

  private normalizePagingOptions(options: {
    page?: number | string;
    pageSize?: number | string;
    search?: string;
    onlyEmpty?: boolean | string;
    includeSchemaCodes?: boolean | string;
    sortBy?: string;
    sortDirection?: string;
  }): NormalizedVariableAnalysisPaging {
    const page = Math.max(
      this.DEFAULT_PAGE,
      Math.floor(Number(options.page) || this.DEFAULT_PAGE)
    );
    const requestedPageSize = Math.floor(
      Number(options.pageSize) || this.DEFAULT_PAGE_SIZE
    );
    const pageSize = Math.max(
      1,
      Math.min(requestedPageSize, this.MAX_PAGE_SIZE)
    );
    return {
      page,
      pageSize,
      ...this.normalizeFilterOptions(options),
      ...normalizeVariableAnalysisSort(options.sortBy, options.sortDirection)
    };
  }

  private normalizeFilterOptions(options: {
    search?: string;
    onlyEmpty?: boolean | string;
    includeSchemaCodes?: boolean | string;
  }): NormalizedVariableAnalysisFilter {
    return {
      search: (options.search || '').trim().toLowerCase(),
      onlyEmpty: this.normalizeBooleanOption(options.onlyEmpty),
      includeSchemaCodes: this.normalizeBooleanOption(
        options.includeSchemaCodes
      )
    };
  }

  private normalizeBooleanOption(value?: boolean | string): boolean {
    return value === true || value === 'true';
  }

  private withSchemaCodeVisibility(
    result: VariableAnalysisResultDto,
    includeSchemaCodes: boolean
  ): VariableAnalysisResultDto {
    const frequencies = Object.fromEntries(
      Object.entries(result.frequencies).map(([comboKey, rows]) => [
        comboKey,
        this.getVisibleFrequencyRows(rows, includeSchemaCodes)
      ])
    );

    return {
      ...result,
      frequencies
    };
  }

  private getVisibleFrequencyRows(
    rows: VariableFrequencyDto[],
    includeSchemaCodes: boolean
  ): VariableFrequencyDto[] {
    if (!includeSchemaCodes) {
      return rows.filter(row => !row.isSchemaSupplemental || row.count > 0);
    }

    return [...rows].sort((a, b) => {
      const aHasSchemaOrder = Number.isFinite(a.schemaOrder);
      const bHasSchemaOrder = Number.isFinite(b.schemaOrder);

      if (aHasSchemaOrder && bHasSchemaOrder) {
        return (a.schemaOrder as number) - (b.schemaOrder as number);
      }

      if (aHasSchemaOrder !== bHasSchemaOrder) {
        return aHasSchemaOrder ? -1 : 1;
      }

      return 0;
    });
  }

  private async deleteCachedResult(
    dataCacheKey?: string,
    returnvalue?: unknown
  ): Promise<void> {
    const cacheKey = this.getResultCacheKey(returnvalue, dataCacheKey);
    if (cacheKey) {
      await this.deleteChunkedCachedResult(cacheKey);
      await this.cacheService.delete(cacheKey);
    }
  }

  private async deleteChunkedCachedResult(cacheKey: string): Promise<void> {
    const cachedValue =
      await this.cacheService.get<VariableAnalysisResultCacheManifest>(
        cacheKey
      );
    if (!this.isChunkedResultManifest(cachedValue)) {
      return;
    }

    await Promise.all([
      ...Array.from({ length: cachedValue.variableComboChunks }, (_, index) => this.cacheService.delete(this.getVariableComboChunkKey(cacheKey, index))
      ),
      ...Array.from({ length: cachedValue.frequencyChunks }, (_, index) => this.cacheService.delete(this.getFrequencyChunkKey(cacheKey, index))
      )
    ]);
  }

  private getVariableComboChunkKey(cacheKey: string, index: number): string {
    return `${cacheKey}:variable-combos:${index}`;
  }

  private getFrequencyChunkKey(cacheKey: string, index: number): string {
    return `${cacheKey}:frequencies:${index}`;
  }
}
