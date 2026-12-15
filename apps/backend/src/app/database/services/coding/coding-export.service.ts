import { Injectable } from '@nestjs/common';
import { Readable } from 'stream';
import { Response } from 'express';
import {
  AggregatedExportOptions, ByVariableExportEstimate, CoderExportOptions, DetailedCodingResultsExportOptions,
  VariableExportOptions, ScopedCodingExportOptions, VariableExportEstimateOptions
} from './coding-export.types';
import { CodingExportDownloadService } from './coding-export-download.service';
import { CodingVariableExportService } from './coding-variable-export.service';
import { CodingAggregatedExportService } from './coding-aggregated-export.service';
import { CodingCoderExportService } from './coding-coder-export.service';
import { CodingCompactExportService } from './coding-compact-export.service';
import { CodingDetailedExportService } from './coding-detailed-export.service';
import { CodingTimingReportExportService } from './coding-timing-report-export.service';

export type { ByVariableExportEstimate } from './coding-export.types';

/** Compatibility facade; export providers own queries, rendering and downloads. */
@Injectable()
export class CodingExportService {
  constructor(
    private readonly downloads: CodingExportDownloadService,
    private readonly byVariable: CodingVariableExportService,
    private readonly aggregated: CodingAggregatedExportService,
    private readonly byCoder: CodingCoderExportService,
    private readonly compact: CodingCompactExportService,
    private readonly detailed: CodingDetailedExportService,
    private readonly times: CodingTimingReportExportService
  ) {}

  async exportCodingListAsCsv(
    workspaceId: number,
    authToken: string,
    serverUrl: string,
    res: Response
  ): Promise<void> {
    return this.downloads.exportCodingListAsCsv(workspaceId, authToken, serverUrl, res);
  }

  async exportCodingListAsExcel(
    workspaceId: number,
    authToken: string,
    serverUrl: string,
    res: Response
  ): Promise<void> {
    return this.downloads.exportCodingListAsExcel(workspaceId, authToken, serverUrl, res);
  }

  async exportCodingListAsJson(
    workspaceId: number,
    authToken: string,
    serverUrl: string,
    res: Response
  ): Promise<void> {
    return this.downloads.exportCodingListAsJson(workspaceId, authToken, serverUrl, res);
  }

  async exportCodingListForJobAsCsv(
    workspaceId: number,
    authToken: string,
    serverUrl: string,
    progressCallback?: (percentage: number) => Promise<void>,
    trainingRequired?: boolean,
    checkCancellation?: () => Promise<void>
  ): Promise<Readable> {
    return this.downloads.exportCodingListForJobAsCsv(workspaceId, authToken, serverUrl, progressCallback, trainingRequired, checkCancellation);
  }

  async exportCodingListForJobAsExcel(
    workspaceId: number,
    authToken: string,
    serverUrl: string,
    progressCallback?: (percentage: number) => Promise<void>,
    trainingRequired?: boolean,
    checkCancellation?: () => Promise<void>
  ): Promise<Buffer> {
    return this.downloads.exportCodingListForJobAsExcel(workspaceId, authToken, serverUrl, progressCallback, trainingRequired, checkCancellation);
  }

  async exportCodingListForJobAsExcelToFile(
    filePath: string,
    workspaceId: number,
    authToken: string,
    serverUrl: string,
    progressCallback?: (percentage: number) => Promise<void>,
    trainingRequired?: boolean,
    checkCancellation?: () => Promise<void>
  ): Promise<void> {
    return this.downloads.exportCodingListForJobAsExcelToFile(filePath, workspaceId, authToken, serverUrl, progressCallback, trainingRequired, checkCancellation);
  }

  async exportCodingListForJobAsJson(
    workspaceId: number,
    authToken: string,
    serverUrl: string,
    progressCallback?: (percentage: number) => Promise<void>,
    trainingRequired?: boolean,
    checkCancellation?: () => Promise<void>
  ): Promise<Readable> {
    return this.downloads.exportCodingListForJobAsJson(workspaceId, authToken, serverUrl, progressCallback, trainingRequired, checkCancellation);
  }

  async exportCodingResultsByVersionAsCsv(
    workspaceId: number,
    version: 'v1' | 'v2' | 'v3',
    missingsProfileId: number,
    authToken: string,
    serverUrl: string,
    includeReplayUrls: boolean,
    progressCallback?: (percentage: number) => Promise<void>,
    includeResponseValues: boolean = true,
    includeGeoGebraResponseValues: boolean = false
  ): Promise<Readable> {
    return this.downloads.exportCodingResultsByVersionAsCsv(workspaceId, version, missingsProfileId, authToken, serverUrl, includeReplayUrls, progressCallback, includeResponseValues, includeGeoGebraResponseValues);
  }

  async exportCodingResultsByVersionAsExcel(
    workspaceId: number,
    version: 'v1' | 'v2' | 'v3',
    missingsProfileId: number,
    authToken: string,
    serverUrl: string,
    includeReplayUrls: boolean,
    progressCallback?: (percentage: number) => Promise<void>,
    includeResponseValues: boolean = true,
    includeGeoGebraResponseValues: boolean = false
  ): Promise<Buffer> {
    return this.downloads.exportCodingResultsByVersionAsExcel(workspaceId, version, missingsProfileId, authToken, serverUrl, includeReplayUrls, progressCallback, includeResponseValues, includeGeoGebraResponseValues);
  }

  estimateCodingResultsByVariableExport(options: VariableExportEstimateOptions): Promise<ByVariableExportEstimate> {
    return this.byVariable.estimateCodingResultsByVariableExport(options);
  }

  async exportCodingResultsAggregated(options: AggregatedExportOptions): Promise<Buffer> {
    return this.aggregated.exportCodingResultsAggregated(options);
  }

  async exportCodingResultsAggregatedToFile(options: AggregatedExportOptions & { outputFilePath: string }): Promise<void> {
    await this.aggregated.exportCodingResultsAggregated(options);
  }

  exportCodingResultsByCoder(options: CoderExportOptions): Promise<Buffer> {
    return this.byCoder.exportCodingResultsByCoder(options);
  }

  async exportCodingResultsByCoderToFile(options: CoderExportOptions & { outputFilePath: string }): Promise<void> {
    await this.byCoder.exportCodingResultsByCoder(options);
  }

  exportCodingResultsByVariable(options: VariableExportOptions): Promise<Buffer> {
    return this.byVariable.exportCodingResultsByVariable(options);
  }

  async exportCodingResultsByVariableToFile(options: VariableExportOptions & { outputFilePath: string }): Promise<void> {
    await this.byVariable.exportCodingResultsByVariable(options);
  }

  exportCodingResultsByVariableCompactAsCsvStream(options: VariableExportOptions): Readable {
    return this.compact.exportCodingResultsByVariableCompactAsCsvStream(options);
  }

  exportCodingResultsByVariableCompact(options: VariableExportOptions): Promise<Buffer> {
    return this.compact.exportCodingResultsByVariableCompact(options);
  }

  exportCodingResultsDetailed(options: DetailedCodingResultsExportOptions): Promise<Buffer> {
    return this.detailed.exportCodingResultsDetailed(options);
  }

  async exportCodingResultsDetailedToFile(filePath: string, options: DetailedCodingResultsExportOptions): Promise<void> {
    await this.detailed.exportCodingResultsDetailed(options, filePath);
  }

  exportCodingTimesReport(options: ScopedCodingExportOptions): Promise<Buffer> {
    return this.times.exportCodingTimesReport(options);
  }

  async exportCodingTimesReportToFile(options: ScopedCodingExportOptions & { outputFilePath: string }): Promise<void> {
    await this.times.exportCodingTimesReport(options);
  }
}
