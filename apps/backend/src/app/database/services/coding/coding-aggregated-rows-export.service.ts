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
import { CodingExportReplayService } from './coding-export-replay.service';

interface CoderCell {
  code: number | null;
  score: number | null;
  comment: string | null;
  codingIssueOption: number | null;
}

@Injectable()
export class CodingAggregatedRowsExportService {
  private readonly logger = new Logger(CodingAggregatedRowsExportService.name);

  constructor(
    private readonly query: CodingExportQueryService,
    private readonly formatting: CodingExportFormattingService,
    private readonly replay: CodingExportReplayService
  ) {}

  async exportAggregatedNewRowPerVariable(options: AggregatedExportOptions): Promise<Buffer> {
    const {
      workspaceId, includeReplayUrl, anonymizeCoders,
      includeComments, includeModalValue, excludeAutoCoded,
      checkCancellation, includeResponseValues, outputFilePath
    } = options;
    this.logger.log(`Exporting aggregated results with new-row-per-variable method for workspace ${workspaceId}`);
    if (checkCancellation) await checkCancellation();

    const reader = this.query.aggregated({ ...options, doubleCodingMethod: 'new-row-per-variable' });
    const { sortedVariables, variableUnitNames } = await reader.variables();
    const { allCoderNames, coderMapping } = await this.query.getAggregatedExportCoders(options);

    const personResults = await reader.persons();
    const { workbook, chunks } = createStreamingWorkbookTarget(outputFilePath);
    const worksheet = workbook.addWorksheet('Coding Results');

    const baseHeaders = ['Test Person Login', 'Test Person Code', 'Test Person Group', 'Unit', 'Variable'];
    if (includeResponseValues) baseHeaders.push('value');
    if (includeReplayUrl) baseHeaders.push('Replay URL');

    const coderHeaderNames: string[] = [];
    allCoderNames.forEach(name => {
      const displayName = anonymizeCoders ? coderMapping.get(name)! : name;
      coderHeaderNames.push(`${displayName} Code`, `${displayName} Score`);
      if (includeComments) coderHeaderNames.push(`${displayName} Note`);
    });

    const headers = [...baseHeaders, ...coderHeaderNames];
    if (includeModalValue) {
      headers.push(...MODAL_HEADERS);
    }
    if (includeComments) headers.push(COMMENTS_HEADER);

    worksheet.columns = headers.map(h => ({ header: h, key: h, width: h === 'Replay URL' ? 60 : 15 }));

    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E0E0' } };

    const batchSize = 50;
    for (let i = 0; i < personResults.length; i += batchSize) {
      if (checkCancellation) await checkCancellation();
      const batch = personResults.slice(i, i + batchSize);
      const batchPersonIds = batch.map(p => p.id);
      const { personData, responseValues } = await this.group(await reader.batch(batchPersonIds), options);
      for (const p of batch) {
        const pid = parseInt(p.id, 10);
        const varMap = personData.get(pid);

        for (const vKey of sortedVariables) {
          const coderDataMap = varMap?.get(vKey);
          if (!coderDataMap && excludeAutoCoded) continue;

          const variable = { unitName: variableUnitNames.get(vKey) || '', variableId: vKey.split('_').slice(1).join('_') };
          const row: Record<string, unknown> = {
            'Test Person Login': p.login,
            'Test Person Code': p.code,
            'Test Person Group': p.group || '',
            Unit: variable.unitName,
            Variable: variable.variableId
          };
          if (includeResponseValues) {
            row.value = responseValues.get(pid)?.get(vKey) ?? '';
          }

          this.writeCoders(row, coderDataMap, allCoderNames, coderMapping, options);

          if (includeReplayUrl) {
            await this.replay.addReplayUrl(row, options, p, variable);
          }

          worksheet.addRow(row).commit();
        }
      }

      global.gc?.();
      await new Promise<void>(resolve => { setImmediate(resolve); });
    }

    await workbook.commit();
    return getStreamingWorkbookBuffer(chunks, outputFilePath);
  }

  private writeCoders(
    row: Record<string, unknown>, coderDataMap: Map<string, CoderCell> | undefined,
    allCoderNames: string[], coderMapping: Map<string, string>, options: AggregatedExportOptions
  ) {
    const {
      outputCommentsInsteadOfCodes, anonymizeCoders, includeComments, includeModalValue
    } = options;
    const codes: number[] = [];
    const comments: string[] = [];

    allCoderNames.forEach(coderName => {
      const data = coderDataMap?.get(coderName) ?? {
        code: null, score: null, comment: null, codingIssueOption: null
      };
      const displayName = anonymizeCoders ? coderMapping.get(coderName)! : coderName;
      row[`${displayName} Code`] = outputCommentsInsteadOfCodes ?
        (data.comment ?? '') :
        this.formatting.formatCodeWithIssueSuffix(data.code, data.codingIssueOption);
      row[`${displayName} Score`] = outputCommentsInsteadOfCodes ?
        '' :
        this.formatting.formatScoreForExport(data.code, data.score);
      if (includeComments) row[`${displayName} Note`] = data.comment ?? '';
      if (data.code !== null) codes.push(data.code);
      if (data.comment) comments.push(`${displayName}: ${data.comment}`);
    });

    // Add AUTO if present
    if (coderDataMap?.has('AUTO')) {
      const data = coderDataMap.get('AUTO')!;
      if (data.code !== null && data.code !== undefined) codes.push(data.code);
    }

    if (includeModalValue) writeModalColumns(row, codes);
    if (includeComments) row[COMMENTS_HEADER] = comments.join(' | ');
  }

  private async group({ manualCoding, autoCoding }: AggregatedBatch, options: AggregatedExportOptions) {
    const { workspaceId, includeResponseValues } = options;
    const personData = new Map<number, Map<string, Map<string, CoderCell>>>();
    const responseValues = new Map<number, Map<string, string>>();

    const cells = (pid: number, compositeKey: string, value: string) => {
      if (includeResponseValues) {
        if (!responseValues.has(pid)) responseValues.set(pid, new Map());
        const personResponseValues = responseValues.get(pid)!;
        if (!personResponseValues.has(compositeKey)) {
          personResponseValues.set(compositeKey, value ?? '');
        }
      }
      if (!personData.has(pid)) personData.set(pid, new Map());
      const varMap = personData.get(pid)!;
      if (!varMap.has(compositeKey)) varMap.set(compositeKey, new Map());
      return varMap.get(compositeKey)!;
    };

    for (const row of manualCoding) {
      const pid = parseInt(row.personId, 10);
      const compositeKey = `${row.unitName}_${row.variableId}`;
      const coderName = row.username || `Job ${row.jobId}`;
      const coderMap = cells(pid, compositeKey, row.responseValue);

      const currentCoding = getCurrentManualCoding(row, {
        code: row.cju_code,
        score: row.cju_score
      });
      const rawCode = currentCoding.code;
      const rawScore = currentCoding.score;
      const mapped = await this.formatting.mapCodeAndScoreForExport(
        workspaceId,
        rawCode !== null && rawCode !== undefined ? parseInt(rawCode, 10) : null,
        rawScore !== null && rawScore !== undefined ? parseInt(rawScore, 10) : null,
        this.formatting.toIntegerOrNull(row.missingsProfileId)
      );
      coderMap.set(coderName, {
        code: mapped.code,
        score: mapped.score,
        comment: row.notes,
        codingIssueOption: row.coding_issue_option !== null && row.coding_issue_option !== undefined ?
          parseInt(row.coding_issue_option, 10) :
          null
      });
    }

    autoCoding.forEach(row => {
      const pid = parseInt(row.personId, 10);
      const compositeKey = `${row.unitName}_${row.variableId}`;
      const coderName = 'AUTO';
      const coderMap = cells(pid, compositeKey, row.responseValue);
      const currentCoding = getCurrentCoding(row);
      const rawCode = currentCoding.code;
      const rawScore = currentCoding.score;
      coderMap.set(coderName, {
        code: mapCodeForExport(this.formatting.toIntegerOrNull(rawCode)),
        score: this.formatting.toIntegerOrNull(rawScore),
        comment: null,
        codingIssueOption: null
      });
    });
    return { personData, responseValues };
  }
}
