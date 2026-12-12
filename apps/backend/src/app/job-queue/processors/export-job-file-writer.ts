import { Injectable, Inject } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import {
  CodingExportOrchestratorService, CodingExportService, CodingPsychometricExportService
} from '../../database/services/coding';
import type { ExportProgressCallback } from '../../database/services/coding/coding-export-orchestrator.service';
import { ExportArtifactService } from '../../database/services/coding/export-artifact.service';
import { ItemMatrixExportIncompleteError } from '../../database/services/coding/item-matrix-export-incomplete.error';
import { ItemMatrixDiagnosticsWriter } from '../../database/services/coding/item-matrix-diagnostics-writer';
import { WorkspaceTestResultsService } from '../../database/services/test-results';
import type { ExportJobData } from '../data-export-queue-jobs';
import { ExportJobCancelledException } from '../exceptions/export-job-cancelled.exception';
import type {
  ItemMatrixExportDiagnosticsDto, OtherBackgroundExportRequest
} from '../../../../../../api-dto/coding/export-request.dto';

interface ExportFileTarget {
  filePath: string;
  tempDir: string;
  jobId: string;
  checkCancellation: () => Promise<void>;
  cancellationSignal: AbortSignal;
  onProgress: ExportProgressCallback;
  onFinalizing: () => Promise<void>;
}

type CodingExportJob = Extract<ExportJobData, OtherBackgroundExportRequest>;

export function exportFileExtension(data: ExportJobData): string {
  switch (data.exportType) {
    case 'results-by-version':
      if (data.format === 'excel' && data.includeGeoGebraFiles) return 'zip';
      return data.format === 'excel' ? 'xlsx' : 'csv';
    case 'coding-list':
      if (data.format === 'json') return 'json';
      return data.format === 'excel' ? 'xlsx' : 'csv';
    case 'item-matrix':
    case 'psychometrics':
      return data.format === 'excel' ? 'xlsx' : 'csv';
    case 'detailed':
    case 'by-variable-compact':
    case 'test-results':
    case 'test-logs':
      return 'csv';
    default:
      return 'xlsx';
  }
}

@Injectable()
export class ExportJobFileWriter {
  constructor(
    @Inject(CodingExportService) private readonly coding: CodingExportService,
    @Inject(CodingExportOrchestratorService) private readonly orchestrator: CodingExportOrchestratorService,
    @Inject(WorkspaceTestResultsService) private readonly testResults: WorkspaceTestResultsService,
    private readonly psychometrics: CodingPsychometricExportService,
    private readonly artifacts: ExportArtifactService
  ) {}

  async write(data: ExportJobData, target: ExportFileTarget): Promise<void> {
    switch (data.exportType) {
      case 'results-by-version':
        return this.writeVersionedResults(data, target);
      case 'coding-list':
        return this.writeCodingList(data, target);
      case 'item-matrix':
        return this.writeItemMatrix(data, target);
      case 'psychometrics':
        return this.writePsychometrics(data, target);
      case 'test-results':
        return this.testResults.exportTestResultsToFile(data.workspaceId, target.filePath, data.testResultFilters, target.onProgress);
      case 'test-logs':
        return this.testResults.exportTestLogsToFile(data.workspaceId, target.filePath, data.testResultFilters, target.onProgress);
      default:
        return this.writeCodingResults(data, target);
    }
  }

  private async writeCodingResults(data: CodingExportJob, target: ExportFileTarget): Promise<void> {
    const { filePath, checkCancellation } = target;
    const {
      workspaceId, jobDefinitionIds, coderTrainingIds, coderIds, anonymizeCoders, usePseudoCoders,
      excludeAutoCoded, outputCommentsInsteadOfCodes, includeReplayUrl, authToken, serverUrl,
      includeModalValue, includeDoubleCoded, includeComments, doubleCodingMethod, includeResponseValues
    } = data;
    const scope = {
      workspaceId,
      jobDefinitionIds,
      coderTrainingIds,
      coderIds,
      checkCancellation,
      anonymizeCoders,
      usePseudoCoders,
      excludeAutoCoded
    };
    const coderOptions = {
      ...scope, outputCommentsInsteadOfCodes, includeReplayUrl, authToken, serverUrl
    };
    const variableOptions = {
      ...coderOptions, includeModalValue, includeDoubleCoded, includeComments
    };

    switch (data.exportType) {
      case 'aggregated':
        return this.coding.exportCodingResultsAggregatedToFile({
          ...coderOptions, outputFilePath: filePath, doubleCodingMethod, includeComments, includeModalValue, includeResponseValues
        });
      case 'by-coder':
        return this.coding.exportCodingResultsByCoderToFile({ ...coderOptions, outputFilePath: filePath });
      case 'by-variable':
        return this.coding.exportCodingResultsByVariableToFile({ ...variableOptions, outputFilePath: filePath });
      case 'by-variable-compact':
        return this.writeStreamToFile(this.coding.exportCodingResultsByVariableCompactAsCsvStream(variableOptions), target, 'csv');
      case 'detailed':
        return this.orchestrator.exportDetailedToFile(filePath, { ...coderOptions, includeResponseValues });
      case 'coding-times':
        return this.coding.exportCodingTimesReportToFile({ ...scope, outputFilePath: filePath });
      default:
        throw new Error(`Unsupported coding export: ${data.exportType}`);
    }
  }

  private async writeVersionedResults(data: Extract<ExportJobData, { exportType: 'results-by-version' }>, target: ExportFileTarget): Promise<void> {
    const { filePath, onProgress, checkCancellation } = target;
    const options = {
      workspaceId: data.workspaceId,
      version: data.version || 'v2',
      authToken: data.authToken || '',
      serverUrl: data.serverUrl || '',
      includeReplayUrl: data.includeReplayUrl || false,
      includeResponseValues: data.includeResponseValues !== false,
      includeGeoGebraResponseValues: data.includeGeoGebraResponseValues === true,
      missingsProfileId: data.missingsProfileId,
      onProgress,
      checkCancellation
    };
    if (data.format === 'excel') {
      return this.orchestrator.exportResultsByVersionAsExcelToFile(filePath, { ...options, includeGeoGebraFiles: data.includeGeoGebraFiles === true });
    }
    const stream = await this.orchestrator.exportResultsByVersionAsCsv(options);
    return this.writeStreamToFile(stream, target, 'csv');
  }

  private async writeCodingList(data: CodingExportJob, target: ExportFileTarget): Promise<void> {
    const { filePath, onProgress, checkCancellation } = target;
    const {
      workspaceId, authToken = '', serverUrl = '', trainingRequired
    } = data;
    if (data.format === 'excel') {
      return this.coding.exportCodingListForJobAsExcelToFile(filePath, workspaceId, authToken, serverUrl, onProgress, trainingRequired, checkCancellation);
    }
    const json = data.format === 'json';
    const stream = json ?
      await this.coding.exportCodingListForJobAsJson(workspaceId, authToken, serverUrl, onProgress, trainingRequired, checkCancellation) :
      await this.coding.exportCodingListForJobAsCsv(workspaceId, authToken, serverUrl, onProgress, trainingRequired, checkCancellation);
    return this.writeStreamToFile(stream, target, json ? 'json' : 'csv');
  }

  private async writePsychometrics(data: Extract<ExportJobData, { exportType: 'psychometrics' }>, target: ExportFileTarget): Promise<void> {
    const { filePath, onProgress, checkCancellation } = target;
    const options = {
      workspaceId: data.workspaceId,
      version: data.version || 'v2',
      partWholeCorrection: data.partWholeCorrection !== false,
      missingsProfileId: data.missingsProfileId,
      domain: data.domain || { mode: 'workspace' as const },
      maxCategoryCount: data.maxCategoryCount ?? 10,
      onProgress,
      checkCancellation
    };
    if (data.format === 'excel') return this.psychometrics.writePsychometricsExcelToFile(filePath, options);
    const stream = await this.psychometrics.exportPsychometricsAsCsv(options);
    return this.writeStreamToFile(stream, target, 'csv');
  }

  private async writeItemMatrix(data: Extract<ExportJobData, { exportType: 'item-matrix' }>, target: ExportFileTarget): Promise<void> {
    const {
      filePath, jobId, tempDir, checkCancellation, onProgress
    } = target;
    const {
      workspaceId, userId, exportType, missingsProfileId, version = 'v2', matrixValue = 'score'
    } = data;
    const diagnosticsPath = path.join(path.dirname(filePath), 'diagnose.csv');
    const writer = await ItemMatrixDiagnosticsWriter.create(diagnosticsPath);
    const options = {
      workspaceId,
      version,
      matrixValue,
      missingsProfileId,
      onProgress,
      checkCancellation,
      notReachedScope: data.notReachedScope || 'unit',
      recodeTrailingOmissions: data.recodeTrailingOmissions || false,
      items: data.items,
      onDiagnostic: (cell: Parameters<ItemMatrixDiagnosticsWriter['write']>[0]) => writer.write(cell)
    };
    let diagnostics: ItemMatrixExportDiagnosticsDto;
    try {
      diagnostics = data.format === 'excel' ?
        await this.orchestrator.exportItemMatrixAsExcelToFile(filePath, options) :
        await this.orchestrator.exportItemMatrixAsCsvToFile(filePath, options);
    } finally {
      await writer.close();
    }
    if (diagnostics.total === 0) return;

    await checkCancellation();
    const archiveId = await this.artifacts.publishItemMatrixDiagnostics(workspaceId, {
      jobId, createdAt: Date.now(), total: diagnostics.total, version, matrixValue, missingsProfileId
    }, diagnostics, diagnosticsPath);
    diagnostics.archiveId = archiveId;
    try {
      await target.onFinalizing();
      await this.artifacts.publishIncompleteArtifact({
        diagnosticsPath,
        jobId,
        matrixPath: filePath,
        matrixExtension: data.format === 'excel' ? 'xlsx' : 'csv',
        tempDir,
        workspaceId,
        userId,
        exportType,
        version,
        matrixValue,
        missingsProfileId,
        diagnostics,
        checkCancellation
      });
    } catch (error) {
      if (error instanceof ExportJobCancelledException) await this.artifacts.diagnosticsArchive.remove(workspaceId, archiveId);
      throw error;
    }
    throw new ItemMatrixExportIncompleteError(diagnostics);
  }

  private async writeStreamToFile(
    stream: NodeJS.ReadableStream & { destroy?: (error: Error) => void },
    target: ExportFileTarget,
    format: 'csv' | 'json'
  ): Promise<void> {
    const destination = fs.createWriteStream(target.filePath);
    const cancellationTimer = setInterval(() => {
      target.checkCancellation().catch(error => {
        stream.destroy?.(error);
        destination.destroy(error);
      });
    }, 1000);

    try {
      if (format === 'csv') destination.write('\uFEFF');
      await pipeline(stream, destination, { signal: target.cancellationSignal });
    } catch (error) {
      if (target.cancellationSignal.aborted) await target.checkCancellation();
      throw error;
    } finally {
      clearInterval(cancellationTimer);
    }
  }
}
