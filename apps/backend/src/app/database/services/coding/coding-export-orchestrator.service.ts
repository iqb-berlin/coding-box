import { Injectable } from '@nestjs/common';
import { Readable } from 'stream';
import type { DetailedCodingResultsExportOptions } from './coding-export.types';
import { CodingExportService } from './coding-export.service';
import { CodingListService } from './coding-list.service';
import {
  CodingItemMatrixExportService,
  ItemMatrixExportConfiguration,
  ItemMatrixValue,
  ItemMatrixVersion
} from './coding-item-matrix-export.service';
import {
  ItemDatasetOptionsDto,
  ItemMatrixExportDiagnosticsDto
} from '../../../../../../../api-dto/coding/export-request.dto';

export type { DetailedCodingResultsExportOptions } from './coding-export.types';

type CodingVersion = 'v1' | 'v2' | 'v3';

export interface ExportProgressDetails {
  phase?: 'counting' | 'writing' | 'finalizing';
  processedRows?: number;
  totalRows?: number;
}

export type ExportProgressCallback = (
  percentage: number,
  details?: ExportProgressDetails
) => Promise<void>;

export interface VersionedCodingResultsExportOptions {
  workspaceId: number;
  version?: CodingVersion;
  authToken?: string;
  serverUrl?: string;
  includeReplayUrl?: boolean;
  includeResponseValues?: boolean;
  includeGeoGebraResponseValues?: boolean;
  includeGeoGebraFiles?: boolean;
  missingsProfileId: number;
  onProgress?: ExportProgressCallback;
  checkCancellation?: () => Promise<void>;
}

export interface ItemMatrixExportOptions {
  onDiagnostic?: ItemMatrixExportConfiguration['onDiagnostic'];
  workspaceId: number;
  missingsProfileId: number;
  matrixValue?: ItemMatrixValue;
  version?: ItemMatrixVersion;
  notReachedScope?: ItemMatrixExportConfiguration['notReachedScope'];
  recodeTrailingOmissions?: boolean;
  items?: ItemMatrixExportConfiguration['items'];
  onProgress?: ExportProgressCallback;
  checkCancellation?: () => Promise<void>;
}

@Injectable()
export class CodingExportOrchestratorService {
  constructor(
    private readonly codingExportService: CodingExportService,
    private readonly codingListService: CodingListService,
    private readonly codingItemMatrixExportService: CodingItemMatrixExportService
  ) { }

  exportResultsByVersionAsCsv(
    options: VersionedCodingResultsExportOptions
  ): Promise<Readable> {
    return this.codingListService.getCodingResultsByVersionCsvStream(
      options.workspaceId,
      options.version || 'v2',
      options.missingsProfileId,
      options.authToken || '',
      options.serverUrl || '',
      options.includeReplayUrl || false,
      options.onProgress,
      options.includeResponseValues !== false,
      options.includeGeoGebraResponseValues === true,
      options.checkCancellation
    );
  }

  exportResultsByVersionAsExcel(
    options: VersionedCodingResultsExportOptions
  ): Promise<Buffer> {
    if (options.includeGeoGebraFiles) {
      return this.codingListService.getCodingResultsByVersionAsGeoGebraZip(
        options.workspaceId,
        options.version || 'v2',
        options.missingsProfileId,
        options.authToken || '',
        options.serverUrl || '',
        options.includeReplayUrl || false,
        options.onProgress,
        options.checkCancellation
      );
    }

    return this.codingListService.getCodingResultsByVersionAsExcel(
      options.workspaceId,
      options.version || 'v2',
      options.missingsProfileId,
      options.authToken || '',
      options.serverUrl || '',
      options.includeReplayUrl || false,
      options.onProgress,
      options.includeResponseValues !== false,
      options.includeGeoGebraResponseValues === true,
      options.checkCancellation
    );
  }

  async exportResultsByVersionAsExcelToFile(
    filePath: string,
    options: VersionedCodingResultsExportOptions
  ): Promise<void> {
    if (options.includeGeoGebraFiles) {
      await this.codingListService.writeCodingResultsByVersionGeoGebraZipToFile(
        filePath,
        options.workspaceId,
        options.version || 'v2',
        options.missingsProfileId,
        options.authToken || '',
        options.serverUrl || '',
        options.includeReplayUrl || false,
        options.onProgress,
        options.checkCancellation
      );
      return;
    }

    await this.codingListService.writeCodingResultsByVersionExcelToFile(
      filePath,
      options.workspaceId,
      options.version || 'v2',
      options.missingsProfileId,
      options.authToken || '',
      options.serverUrl || '',
      options.includeReplayUrl || false,
      options.onProgress,
      options.includeResponseValues !== false,
      options.includeGeoGebraResponseValues === true,
      options.checkCancellation
    );
  }

  exportDetailed(options: DetailedCodingResultsExportOptions): Promise<Buffer> {
    return this.codingExportService.exportCodingResultsDetailed(options);
  }

  exportDetailedToFile(filePath: string, options: DetailedCodingResultsExportOptions): Promise<void> {
    return this.codingExportService.exportCodingResultsDetailedToFile(filePath, options);
  }

  exportItemMatrixAsCsv(options: ItemMatrixExportOptions): Promise<Readable> {
    return Promise.resolve(this.codingItemMatrixExportService.exportItemMatrixAsCsvStream(
      options.workspaceId,
      options.matrixValue || 'score',
      options.version || 'v2',
      this.getItemMatrixConfiguration(options),
      options.onProgress,
      options.checkCancellation
    ) as Readable);
  }

  exportItemMatrixAsExcel(options: ItemMatrixExportOptions): Promise<Buffer> {
    return this.codingItemMatrixExportService.exportItemMatrixAsExcel(
      options.workspaceId,
      options.matrixValue || 'score',
      options.version || 'v2',
      this.getItemMatrixConfiguration(options),
      options.onProgress,
      options.checkCancellation
    );
  }

  exportItemMatrixAsExcelToFile(
    filePath: string,
    options: ItemMatrixExportOptions
  ): Promise<ItemMatrixExportDiagnosticsDto> {
    return this.codingItemMatrixExportService.writeItemMatrixExcelToFile(
      filePath,
      options.workspaceId,
      options.matrixValue || 'score',
      options.version || 'v2',
      this.getItemMatrixConfiguration(options),
      options.onProgress,
      options.checkCancellation
    );
  }

  exportItemMatrixAsCsvToFile(
    filePath: string,
    options: ItemMatrixExportOptions
  ): Promise<ItemMatrixExportDiagnosticsDto> {
    return this.codingItemMatrixExportService.writeItemMatrixCsvToFile(
      filePath,
      options.workspaceId,
      options.matrixValue || 'score',
      options.version || 'v2',
      this.getItemMatrixConfiguration(options),
      options.onProgress,
      options.checkCancellation
    );
  }

  getItemDatasetOptions(workspaceId: number): Promise<ItemDatasetOptionsDto> {
    return this.codingItemMatrixExportService.getItemDatasetOptions(workspaceId);
  }

  private getItemMatrixConfiguration(
    options: ItemMatrixExportOptions
  ): ItemMatrixExportConfiguration {
    return {
      onDiagnostic: options.onDiagnostic,
      missingsProfileId: options.missingsProfileId,
      notReachedScope: options.notReachedScope || 'unit',
      recodeTrailingOmissions: options.recodeTrailingOmissions || false,
      items: options.items
    };
  }
}
