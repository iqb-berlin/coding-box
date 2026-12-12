import { mapCodeForExport } from '../../../utils/coding-utils';
import { toManualCodingVariablePairKey } from '../../utils/manual-coding-candidate.util';
import { EXCLUDED_STATUSES } from '../../utils/response-status-converter';
import { CodingExportFormattingService } from './coding-export-formatting.service';
import { CodingExportReplayService } from './coding-export-replay.service';
import {
  DetailedCodingResultRawRow as Row, DetailedCodingResultsExportOptions, TrainingDiscussionExportResult
} from './coding-export.types';
import { yieldToEventLoop } from './coding-export.util';

interface CodingFields {
  coder: string;
  notes: string | null;
  updatedAt: string | Date | null;
  code: number | null;
  issue: string;
}

/** One instance per export. A training case may span several database batches. */
export class DetailedCsvWriter {
  private readonly discussions = new Map<string, TrainingDiscussionExportResult>();
  private readonly emitted = new Set<string>();
  private readonly pseudonyms = new Map<string, Map<string, string>>();
  private current?: { key: string; row: Row };
  private readonly columns: {
    header: string;
    value: (row: Row, fields: CodingFields, replayUrl: string) => string;
  }[];

  hasRows = false;

  constructor(
    private readonly options: DetailedCodingResultsExportOptions,
    private readonly formatting: CodingExportFormattingService,
    private readonly replay: CodingExportReplayService,
    private readonly isExcluded: (booklet: string, unit: string) => boolean,
    private readonly manualVariables: Set<string> | null,
    private readonly coderNames: Map<string, string> | null
  ) {
    this.columns = [
      { header: 'Person Login', value: row => row.personLogin || '' },
      { header: 'Person Code', value: row => row.personCode || '' },
      { header: 'Person Group', value: row => row.personGroup || '' },
      { header: 'Kodierer', value: (_, fields) => fields.coder },
      { header: 'Unit', value: row => row.unitName || row.responseUnitName || '' },
      { header: 'Variable', value: row => row.variableId }
    ];
    if (options.includeResponseValues) this.columns.push({ header: 'value', value: row => row.responseValue || '' });
    this.columns.push(
      { header: 'Kommentar', value: (_, fields) => fields.notes || '' },
      {
        header: 'Kodierzeitpunkt',
        value: (_, fields) => (fields.updatedAt ? new Date(fields.updatedAt).toLocaleString('de-DE').replace(',', '') : '')
      },
      { header: 'Code', value: (_, fields) => fields.code?.toString() ?? '' },
      { header: 'Code-Hinweis', value: (_, fields) => fields.issue }
    );
    if (options.includeReplayUrl) this.columns.push({ header: 'Replay URL', value: (_, __, url) => url });
  }

  private csv(fields: string[]): string {
    return `${fields.map(field => this.formatting.escapeCsvField(field)).join(';')}\n`;
  }

  header(): string {
    return this.csv(this.columns.map(column => column.header));
  }

  addDiscussion(key: string, discussion: TrainingDiscussionExportResult): void {
    this.discussions.set(key, discussion);
  }

  private visible(row: Row): boolean {
    const unit = row.unitName || row.responseUnitName || '';
    if (unit && this.isExcluded(row.bookletName || '', unit)) return false;
    if (this.manualVariables && !this.manualVariables.has(toManualCodingVariablePairKey(unit, row.variableId))) return false;
    const status = this.formatting.toIntegerOrNull(row.statusV1);
    return status === null || !EXCLUDED_STATUSES.includes(status);
  }

  private displayName(row: Row): string {
    const coder = row.coderName || '';
    if (!coder || !this.options.anonymizeCoders) return coder;
    if (!this.options.usePseudoCoders) return this.coderNames?.get(coder) || coder;
    const key = `${row.variableId}_${row.personLogin || ''}_${row.personCode || ''}`;
    const names = this.pseudonyms.get(key) ?? new Map<string, string>();
    this.pseudonyms.set(key, names);
    if (!names.has(coder)) names.set(coder, `K${names.size + 1}`);
    return names.get(coder)!;
  }

  private async render(row: Row, fields: CodingFields): Promise<string> {
    const {
      workspaceId, req, authToken, serverUrl, includeReplayUrl
    } = this.options;
    const unit = row.unitName || row.responseUnitName || '';
    let replayUrl = '';
    if (includeReplayUrl && (req || serverUrl)) {
      replayUrl = await this.replay.generateReplayUrlWithPageLookup(
        req, row.personLogin || '', row.personCode || '', row.personGroup || '', row.bookletName || '', row.responseUnitName || unit, row.variableId, workspaceId, authToken || '', serverUrl
      );
    }
    this.hasRows = true;
    return this.csv(this.columns.map(column => column.value(row, fields, replayUrl)));
  }

  async finishCase(): Promise<string> {
    if (!this.current) return '';
    const { row, key } = this.current;
    this.current = undefined;
    const discussion = this.discussions.get(key);
    if (!discussion?.managerUsername || this.emitted.has(key)) return '';
    this.emitted.add(key);
    return this.render(row, {
      coder: discussion.managerUsername,
      notes: discussion.notes,
      updatedAt: discussion.updatedAt,
      code: mapCodeForExport(discussion.code),
      issue: ''
    });
  }

  private id(value: Row['trainingId']): number {
    return this.formatting.toIntegerOrNull(value) ?? 0;
  }

  private compare(a: Row, b: Row): number {
    return this.id(a.trainingId) - this.id(b.trainingId) ||
      this.id(a.responseId) - this.id(b.responseId) ||
      a.variableId.localeCompare(b.variableId) ||
      (a.updatedAt ? new Date(a.updatedAt).getTime() : 0) - (b.updatedAt ? new Date(b.updatedAt).getTime() : 0);
  }

  private async codingRow(row: Row): Promise<string> {
    const raw = this.formatting.toIntegerOrNull(row.code);
    if (raw === null) return '';
    const { code } = await this.formatting.mapCodeAndScoreForExport(
      this.options.workspaceId, raw, null, this.formatting.toIntegerOrNull(row.missingsProfileId)
    );
    return this.render(row, {
      coder: this.displayName(row),
      notes: row.notes,
      updatedAt: row.updatedAt,
      code,
      issue: this.formatting.getCodingIssueText(this.formatting.toIntegerOrNull(row.codingIssueOption))
    });
  }

  async batch(rows: Row[]): Promise<string> {
    const sorted = [...rows].sort((a, b) => this.compare(a, b));
    let csv = '';
    for (const [index, row] of sorted.entries()) {
      if (index > 0 && index % 100 === 0) {
        await this.options.checkCancellation?.();
        await yieldToEventLoop();
      }
      if (!this.visible(row)) continue;
      const key = `${this.id(row.trainingId)}|${this.id(row.responseId)}`;
      if (this.current && key !== this.current.key) csv += await this.finishCase();
      // Keep a representative even when only the discussion has a code.
      this.current ??= { key, row };
      csv += await this.codingRow(row);
    }
    return csv;
  }
}
