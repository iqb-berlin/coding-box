import { Injectable, Logger } from '@nestjs/common';
import {
  calculateModalValue, getCurrentCoding, getCurrentManualCoding, getModalTieLabel, mapCodeForExport
} from '../../../utils/coding-utils';
import { AggregatedExportOptions, AggregatedMostFrequentVariableData } from './coding-export.types';
import { createStreamingWorkbookTarget, getStreamingWorkbookBuffer } from './coding-export.util';
import { AggregatedBatch } from './aggregated-export-reader';
import { CodingExportQueryService } from './coding-export-query.service';
import { CodingExportFormattingService } from './coding-export-formatting.service';
import { CodingExportReplayService } from './coding-export-replay.service';
import { CodingAggregatedRowsExportService } from './coding-aggregated-rows-export.service';
import { CodingAggregatedColumnsExportService } from './coding-aggregated-columns-export.service';

@Injectable()
export class CodingAggregatedExportService {
  private readonly logger = new Logger(CodingAggregatedExportService.name);

  constructor(
    private readonly query: CodingExportQueryService,
    private readonly formatting: CodingExportFormattingService,
    private readonly replay: CodingExportReplayService,
    private readonly rows: CodingAggregatedRowsExportService,
    private readonly columns: CodingAggregatedColumnsExportService
  ) {}

  async exportCodingResultsAggregated(options: AggregatedExportOptions): Promise<Buffer> {
    const {
      workspaceId, doubleCodingMethod = 'most-frequent', outputCommentsInsteadOfCodes,
      includeReplayUrl, includeModalValue,
      checkCancellation, outputFilePath
    } = options;
    this.logger.log(`Exporting aggregated coding results for workspace ${workspaceId} with method: ${doubleCodingMethod}`);

    this.replay.clearPageMapsCache();
    const filters = this.query.normalizeJobFilters(options.jobDefinitionIds, options.coderTrainingIds, options.coderIds);
    const layoutOptions = { ...options, ...filters };
    if (doubleCodingMethod === 'new-row-per-variable') {
      return this.rows.exportAggregatedNewRowPerVariable(layoutOptions);
    }
    if (doubleCodingMethod === 'new-column-per-coder') {
      return this.columns.exportAggregatedNewColumnPerCoder(layoutOptions);
    }

    this.logger.log(`Exporting aggregated results with most-frequent method for workspace ${workspaceId}`);
    if (checkCancellation) await checkCancellation();
    const reader = this.query.aggregated(layoutOptions);
    const { sortedVariables: variables, variableUnitNames } = await reader.variables();
    const personResults = await reader.persons();

    const { workbook, chunks } = createStreamingWorkbookTarget(outputFilePath);
    const worksheet = workbook.addWorksheet('Coding Results');

    const baseHeaders = ['Test Person Login', 'Test Person Code', 'Test Person Group'];
    if (includeReplayUrl) baseHeaders.push('Replay URL');
    const includeMostFrequentModalMetadata = includeModalValue && !outputCommentsInsteadOfCodes;
    const variableHeaders = variables.flatMap(variable => {
      if (!includeMostFrequentModalMetadata) {
        return [variable];
      }

      return [
        variable,
        this.formatting.getMostFrequentModalTieHeader(variable),
        this.formatting.getMostFrequentModalCandidatesHeader(variable)
      ];
    });
    const headers = [...baseHeaders, ...variableHeaders];

    worksheet.columns = headers.map(header => ({ header, key: header, width: header === 'Replay URL' ? 60 : 15 }));

    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE0E0E0' }
    };

    const batchSize = 100;
    for (let i = 0; i < personResults.length; i += batchSize) {
      if (checkCancellation) await checkCancellation();
      const batch = personResults.slice(i, i + batchSize);
      const batchPersonIds = batch.map(p => p.id);
      const personData = await this.group(await reader.batch(batchPersonIds), workspaceId);
      // Write rows
      for (const p of batch) {
        const pid = parseInt(p.id, 10);
        const row: Record<string, string | number | null> = {
          'Test Person Login': p.login,
          'Test Person Code': p.code,
          'Test Person Group': p.group || ''
        };

        const varData = personData.get(pid);
        let firstVariable: string | undefined;
        for (const vKey of variables) {
          const data = varData?.get(vKey);
          if (data?.codings.length) firstVariable ??= vKey;
          this.writeVariable(row, vKey, data, options);
        }

        await this.replay.addReplayUrl(row, options, p, firstVariable ? {
          unitName: variableUnitNames.get(firstVariable) || '',
          variableId: firstVariable.split('_').slice(1).join('_')
        } : undefined);
        worksheet.addRow(row).commit();
      }

      // Garbage collection hint
      if (global.gc) global.gc();

      await new Promise<void>(resolve => { setImmediate(resolve); });
    }

    await workbook.commit();
    return getStreamingWorkbookBuffer(chunks, outputFilePath);
  }

  private writeVariable(
    row: Record<string, string | number | null>, vKey: string,
    data: AggregatedMostFrequentVariableData | undefined, options: AggregatedExportOptions
  ): void {
    const { includeModalValue, outputCommentsInsteadOfCodes } = options;
    const includeMostFrequentModalMetadata = includeModalValue && !outputCommentsInsteadOfCodes;
    if (!data?.codings.length) {
      row[vKey] = '';
      if (includeMostFrequentModalMetadata) {
        row[this.formatting.getMostFrequentModalTieHeader(vKey)] = '';
        row[this.formatting.getMostFrequentModalCandidatesHeader(vKey)] = '';
      }
      return;
    }
    const codes = data.codings.map(coding => coding.code);
    const modalResult = calculateModalValue(codes);
    const codingIssueOptions = this.formatting.getCodingIssueOptionsForModalCode(
      data.codings,
      modalResult.modalValue
    );
    row[vKey] = outputCommentsInsteadOfCodes ?
      data.comments.join(' | ') :
      this.formatting.formatCodeWithIssueSuffixes(modalResult.modalValue, codingIssueOptions);
    if (includeMostFrequentModalMetadata) {
      row[this.formatting.getMostFrequentModalTieHeader(vKey)] = getModalTieLabel(modalResult);
      row[this.formatting.getMostFrequentModalCandidatesHeader(vKey)] =
        this.formatting.formatModalCandidatesWithIssueSuffixes(modalResult, data.codings);
    }
  }

  private async group({ manualCoding, autoCoding }: AggregatedBatch, workspaceId: number) {
    const personData = new Map<number, Map<string, AggregatedMostFrequentVariableData>>();

    for (const row of manualCoding) {
      const pid = parseInt(row.personId, 10);
      const compositeKey = `${row.unitName}_${row.variableId}`;
      if (!personData.has(pid)) personData.set(pid, new Map());
      const varData = personData.get(pid)!;
      if (!varData.has(compositeKey)) varData.set(compositeKey, { codings: [], comments: [] });
      const d = varData.get(compositeKey)!;
      const rawCode = getCurrentManualCoding(row, {
        code: row.cju_code
      }).code;
      const mapped = await this.formatting.mapCodeAndScoreForExport(
        workspaceId,
        rawCode !== null && rawCode !== undefined ? parseInt(rawCode, 10) : null,
        null,
        this.formatting.toIntegerOrNull(row.missingsProfileId)
      );
      const code = mapped.code;
      if (code !== null) {
        d.codings.push({
          code,
          codingIssueOption: row.coding_issue_option !== null && row.coding_issue_option !== undefined ?
            parseInt(row.coding_issue_option, 10) :
            null
        });
      }
      if (row.notes) {
        const coderName = row.username || `Job ${row.jobId}`;
        d.comments.push(`${coderName}: ${row.notes}`);
      }
    }

    autoCoding.forEach(row => {
      const pid = parseInt(row.personId, 10);
      const compositeKey = `${row.unitName}_${row.variableId}`;
      if (!personData.has(pid)) personData.set(pid, new Map());
      const varData = personData.get(pid)!;
      if (!varData.has(compositeKey)) varData.set(compositeKey, { codings: [], comments: [] });
      const d = varData.get(compositeKey)!;
      const rawCode = getCurrentCoding(row).code;
      const code = mapCodeForExport(this.formatting.toIntegerOrNull(rawCode));
      if (code !== null) {
        d.codings.push({ code, codingIssueOption: null });
      }
    });
    return personData;
  }
}
