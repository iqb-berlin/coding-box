import { Injectable, Logger } from '@nestjs/common';
import {
  getCurrentCoding, getCurrentManualCoding, mapCodeForExport
} from '../../../utils/coding-utils';
import type { AggregatedExportOptions } from './coding-export.types';
import { createStreamingWorkbookTarget, getStreamingWorkbookBuffer } from './coding-export.util';
import { AggregatedBatch } from './aggregated-export-reader';
import { COMMENTS_HEADER, MODAL_HEADERS, writeModalColumns } from './aggregated-modal-columns';
import { CodingExportQueryService } from './coding-export-query.service';
import { CodingExportFormattingService } from './coding-export-formatting.service';

type ColumnCell = {
  code: number | null,
  comment: string | null,
  codingIssueOption: number | null
};

@Injectable()
export class CodingAggregatedColumnsExportService {
  private readonly logger = new Logger(CodingAggregatedColumnsExportService.name);

  constructor(
    private readonly query: CodingExportQueryService,
    private readonly formatting: CodingExportFormattingService
  ) {}

  async exportAggregatedNewColumnPerCoder(options: AggregatedExportOptions): Promise<Buffer> {
    const {
      workspaceId,
      includeComments, includeModalValue, checkCancellation, outputFilePath
    } = options;
    this.logger.log(`Exporting aggregated results with new-column-per-coder method for workspace ${workspaceId}`);
    if (checkCancellation) await checkCancellation();

    const reader = this.query.aggregated(options);
    const { sortedColumns, coderMapping } = await reader.columns();
    const personResults = await reader.persons();

    const { workbook, chunks } = createStreamingWorkbookTarget(outputFilePath);
    const worksheet = workbook.addWorksheet('Coding Results');

    const baseHeaders = ['Test Person Login', 'Test Person Code', 'Test Person Group'];
    const headers = [...baseHeaders, ...sortedColumns];
    if (includeModalValue) {
      headers.push(...MODAL_HEADERS);
    }
    if (includeComments) headers.push(COMMENTS_HEADER);

    worksheet.columns = headers.map(h => ({ header: h, key: h, width: 25 }));
    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E0E0' } };

    const batchSize = 100;
    for (let i = 0; i < personResults.length; i += batchSize) {
      if (checkCancellation) await checkCancellation();
      const batch = personResults.slice(i, i + batchSize);
      const batchPersonIds = batch.map(p => p.id);
      const personData = await this.group(await reader.batch(batchPersonIds), options, coderMapping);

      for (const p of batch) {
        const pid = parseInt(p.id, 10);
        const dataMapForPerson = personData.get(pid);
        const row: Record<string, unknown> = {
          'Test Person Login': p.login,
          'Test Person Code': p.code,
          'Test Person Group': p.group || ''
        };

        this.writeColumns(row, dataMapForPerson, sortedColumns, options);
        worksheet.addRow(row).commit();
      }

      if (global.gc) global.gc();
      await new Promise<void>(resolve => { setImmediate(resolve); });
    }

    await workbook.commit();
    return getStreamingWorkbookBuffer(chunks, outputFilePath);
  }

  private writeColumns(
    row: Record<string, unknown>, dataMapForPerson: Map<string, ColumnCell> | undefined,
    sortedColumns: string[], options: AggregatedExportOptions
  ): void {
    const { outputCommentsInsteadOfCodes, includeModalValue, includeComments } = options;
    const codes: number[] = [];
    const comments: string[] = [];

    for (const col of sortedColumns) {
      const data = dataMapForPerson?.get(col);
      row[col] = outputCommentsInsteadOfCodes ?
        data?.comment || '' :
        this.formatting.formatCodeWithIssueSuffix(data?.code ?? null, data?.codingIssueOption ?? null);
      if (data?.code !== null && data?.code !== undefined) codes.push(data.code);
      if (data?.comment) {
        const coderName = col.split('_').pop();
        comments.push(`${coderName}: ${data.comment}`);
      }
    }

    if (includeModalValue) writeModalColumns(row, codes);

    if (includeComments) {
      row[COMMENTS_HEADER] = comments.join(' | ');
    }
  }

  private async group({ manualCoding, autoCoding }: AggregatedBatch, options: AggregatedExportOptions, coderMapping: Map<string, string>) {
    const { workspaceId, anonymizeCoders } = options;
    const personData = new Map<number, Map<string, ColumnCell>>();

    for (const row of manualCoding) {
      const pid = parseInt(row.personId, 10);
      const coderName = row.username || `Job ${row.jobId}`;
      const displayName = anonymizeCoders ? coderMapping.get(coderName)! : coderName;
      const columnKey = `${row.unitName}_${row.variableId}_${displayName}`;

      if (!personData.has(pid)) personData.set(pid, new Map());
      const dataMapForPerson = personData.get(pid)!;

      const rawCode = getCurrentManualCoding(row, {
        code: row.cju_code
      }).code;
      const mapped = await this.formatting.mapCodeAndScoreForExport(
        workspaceId,
        rawCode !== null && rawCode !== undefined ? parseInt(rawCode, 10) : null,
        null,
        this.formatting.toIntegerOrNull(row.missingsProfileId)
      );
      dataMapForPerson.set(columnKey, {
        code: mapped.code,
        comment: row.notes,
        codingIssueOption: row.coding_issue_option !== null && row.coding_issue_option !== undefined ?
          parseInt(row.coding_issue_option, 10) :
          null
      });
    }

    autoCoding.forEach(row => {
      const pid = parseInt(row.personId, 10);
      const columnKey = `${row.unitName}_${row.variableId}_Autocoder`;
      if (!personData.has(pid)) personData.set(pid, new Map());
      const dataMapForPerson = personData.get(pid)!;
      const rawCode = getCurrentCoding(row).code;
      dataMapForPerson.set(columnKey, {
        code: mapCodeForExport(this.formatting.toIntegerOrNull(rawCode)),
        comment: null,
        codingIssueOption: null
      });
    });
    return personData;
  }
}
