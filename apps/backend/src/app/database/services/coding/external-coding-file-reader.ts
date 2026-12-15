import type { Logger } from '@nestjs/common';
import * as fastCsv from 'fast-csv';
import ExcelJS from 'exceljs';
import { statusStringToNumber, statusNumberToString } from '../../utils/response-status-converter';
import { type ExternalCodingImportDto, getExternalCodingFileType } from '../../../../../../../api-dto/coding/external-coding-import.dto';

export interface ExternalCodingRow {
  unit_key?: string;
  unit_alias?: string;
  variable_id?: string;
  status?: string;
  score?: string | number;
  code?: string | number;
  person_code?: string;
  person_login?: string;
  person_group?: string;
  booklet_name?: string;
  rowNumber?: number;
  [key: string]: string | number | undefined;
}

type ExternalCodingSourceFormat = NonNullable<ExternalCodingImportDto['sourceFormat']>;
type ExternalCodingDetectedFormat = ExternalCodingSourceFormat | 'test-results' | 'test-logs' | 'unknown';
type ExternalCodingSourceVersion = NonNullable<ExternalCodingImportDto['sourceVersion']>;
export interface ImportContext {
  detectedFormat: ExternalCodingDetectedFormat;
  sourceFormat?: ExternalCodingSourceFormat;
  sourceVersion?: ExternalCodingSourceVersion;
  headers: string[];
  canImport: boolean;
  errors: string[];
}

export interface ParsedCoding {
  unitIdentifier: string;
  variableId: string;
  code: number | null;
  score: number | null;
  status: string | null;
  rowPrefix: string;
}

type ImportFile = Pick<ExternalCodingImportDto, 'file' | 'fileName' | 'sourceFormat' | 'sourceVersion'>;

/** Decode the source file and interpret its columns before looking up responses. */
export class ExternalCodingFileReader {
  constructor(private readonly logger: Pick<Logger, 'log' | 'error'>) {}

  async parseImportFile(body: ImportFile) {
    const fileName = body.fileName || 'external-coding.csv';
    const type = getExternalCodingFileType(fileName);
    if (type === 'csv') return this.parseCSVFile(body.file);
    if (type === 'excel') return this.parseExcelFile(body.file);
    this.logger.error(`Unsupported file format: ${fileName}. Please use CSV or Excel files.`);
    return null;
  }

  parseCoding(
    row: ExternalCodingRow, importContext: ImportContext, state: { errors: string[]; skippedRowsWithoutCoding: number }
  ): ParsedCoding | null {
    const {
      unit_key: unitKey, unit_alias: unitAlias, variable_id: variableId, code, score, status
    } = row;
    const { errors } = state;
    const rowPrefix = this.getRowPrefix(row);

    // Use unit_key if provided, otherwise fall back to unit_alias for backward compatibility
    const unitIdentifier = unitKey || unitAlias;

    if (!unitIdentifier || !variableId) {
      errors.push(`${rowPrefix}Pflichtfelder fehlen: unit_key/unit_alias=${unitIdentifier || ''}, variable_id=${variableId || ''}`);
      return null;
    }

    if (!this.hasCodingValue(row)) {
      if (importContext.sourceFormat === 'coding-list' || importContext.sourceFormat === 'coding-results') {
        state.skippedRowsWithoutCoding += 1;
        return null;
      }
      errors.push(`${rowPrefix}Keine Kodierungsspalte mit Wert gefunden. Erwartet wird mindestens 'code', 'score' oder 'status'.`);
      return null;
    }

    const parsedCode = this.parseOptionalInteger(code);
    if (!parsedCode.valid) {
      errors.push(`${rowPrefix}Ungültiger Code '${code}'. Bitte eine ganze Zahl verwenden.`);
      return null;
    }

    const parsedScore = this.parseOptionalInteger(score);
    if (!parsedScore.valid) {
      errors.push(`${rowPrefix}Ungültiger Score '${score}'. Bitte eine ganze Zahl verwenden.`);
      return null;
    }

    const parsedStatus = this.parseOptionalStatus(status);
    if (!parsedStatus.valid) {
      errors.push(`${rowPrefix}Ungültiger Status '${status}'. Bitte einen bekannten Status wie CODING_COMPLETE oder CODING_INCOMPLETE verwenden.`);
      return null;
    }
    return {
      unitIdentifier, variableId, rowPrefix, code: parsedCode.value, score: parsedScore.value, status: parsedStatus.value
    };
  }

  createImportContext(
    parsedData: ExternalCodingRow[],
    body: ImportFile
  ): ImportContext {
    const headers = this.getHeaders(parsedData);
    const detectedFormat = body.sourceFormat || this.detectFormat(headers);
    const errors = this.getFormatErrors(detectedFormat, headers);

    if (errors.length > 0) {
      return {
        detectedFormat,
        headers,
        canImport: false,
        errors
      };
    }

    if (detectedFormat === 'coding-results') {
      const sourceVersion = this.resolveSourceVersion(headers, body.sourceVersion);
      if (!sourceVersion) {
        return {
          detectedFormat,
          headers,
          canImport: false,
          errors: [
            'Die Datei wurde als Kodierergebnis-Export erkannt, aber es wurde keine importierbare Version gefunden. Erwartet werden Spalten wie status_v1/code_v1/score_v1, status_v2/code_v2/score_v2 oder status_v3/code_v3/score_v3.'
          ]
        };
      }

      return {
        detectedFormat,
        sourceFormat: 'coding-results',
        sourceVersion,
        headers,
        canImport: true,
        errors: []
      };
    }

    return {
      detectedFormat,
      sourceFormat: detectedFormat === 'coding-list' ? 'coding-list' : 'external-coding',
      headers,
      canImport: true,
      errors: []
    };
  }

  private getHeaders(parsedData: ExternalCodingRow[]): string[] {
    const headerSet = new Set<string>();
    parsedData.forEach(row => {
      Object.keys(row)
        .filter(key => key !== 'rowNumber')
        .forEach(key => headerSet.add(this.normalizeHeader(key)));
    });
    return Array.from(headerSet);
  }

  private detectFormat(headers: string[]): ExternalCodingDetectedFormat {
    const has = (header: string) => headers.includes(header);
    const hasAny = (candidates: string[]) => candidates.some(candidate => has(candidate));
    const hasCodingListIdentity =
      has('variable_id') && (has('unit_key') || has('unit_alias'));
    const hasUnversionedCodingValue = hasAny(['status', 'code', 'score']);
    const hasVersionedCodeOrScore = hasAny([
      'code_v1', 'score_v1',
      'code_v2', 'score_v2',
      'code_v3', 'score_v3'
    ]);
    const hasCodingListContext = hasAny([
      'person_login',
      'person_code',
      'person_group',
      'booklet_name',
      'variable_page',
      'variable_anchor'
    ]);

    const testcenter = ['groupname', 'loginname', 'code', 'bookletname', 'unitname'].every(has);
    if (testcenter && has('timestamp') && has('logentry')) return 'test-logs';
    if (testcenter && has('responses')) return 'test-results';

    if (
      hasCodingListIdentity &&
        (hasUnversionedCodingValue || hasCodingListContext) &&
        !hasVersionedCodeOrScore
    ) {
      return hasCodingListContext ? 'coding-list' : 'external-coding';
    }

    if (
      has('variable_id') &&
        hasAny([
          'status_v1', 'code_v1', 'score_v1',
          'status_v2', 'code_v2', 'score_v2',
          'status_v3', 'code_v3', 'score_v3'
        ])
    ) {
      return 'coding-results';
    }

    if (hasCodingListIdentity) {
      if (
        hasUnversionedCodingValue ||
          hasCodingListContext
      ) {
        return hasCodingListContext ? 'coding-list' : 'external-coding';
      }
    }

    return 'unknown';
  }

  private getFormatErrors(
    detectedFormat: ExternalCodingDetectedFormat,
    headers: string[]
  ): string[] {
    if (headers.length === 0) {
      return [
        'Die Datei enthält keine lesbaren Spaltenüberschriften. Bitte prüfen Sie, ob die erste Zeile die Header enthält.'
      ];
    }

    if (detectedFormat === 'test-results') {
      return [
        'Die Datei wurde als Testergebnisse-Export erkannt. Bitte importieren Sie diese Datei über "Testergebnisse > Import > Antworten hochladen"; sie ist kein Code-/Score-Import.',
        `Erkannte Spalten: ${headers.join(', ')}`
      ];
    }

    if (detectedFormat === 'test-logs') {
      return [
        'Die Datei wurde als Testlogs-Export erkannt. Bitte importieren Sie diese Datei über "Testergebnisse > Import > Logs hochladen"; sie ist kein Code-/Score-Import.',
        `Erkannte Spalten: ${headers.join(', ')}`
      ];
    }

    if (detectedFormat === 'unknown') {
      return [
        'Die Datei konnte keinem unterstützten Kodierungsformat zugeordnet werden.',
        'Erwartet wird entweder eine Kodierliste mit unit_key oder unit_alias, variable_id und mindestens einer Spalte code, score oder status, oder ein Kodierergebnis-Export mit status_v*/code_v*/score_v*.',
        `Erkannte Spalten: ${headers.join(', ')}`
      ];
    }

    const hasCodingValue = ['status', 'code', 'score'].some(header => headers.includes(header));
    if ((detectedFormat === 'external-coding' || detectedFormat === 'coding-list') && !hasCodingValue) {
      return [
        'Die Datei wurde als Kodierliste erkannt, enthält aber keine importierbaren Kodierungsspalten.',
        'Bitte ergänzen Sie mindestens eine der Spalten code, score oder status.'
      ];
    }

    return [];
  }

  private resolveSourceVersion(
    headers: string[],
    requestedVersion?: ExternalCodingSourceVersion
  ): ExternalCodingSourceVersion | undefined {
    const hasVersion = (version: ExternalCodingSourceVersion) => (
      headers.includes(`status_${version}`) ||
        headers.includes(`code_${version}`) ||
        headers.includes(`score_${version}`)
    );

    if (requestedVersion && hasVersion(requestedVersion)) {
      return requestedVersion;
    }

    return (['v3', 'v2', 'v1'] as ExternalCodingSourceVersion[])
      .find(version => hasVersion(version));
  }

  normalizeRowForImport(
    row: ExternalCodingRow,
    context: ImportContext
  ): ExternalCodingRow {
    if (context.sourceFormat !== 'coding-results' || !context.sourceVersion) {
      return row;
    }

    return {
      ...row,
      status: this.normalizeCellValue(row[`status_${context.sourceVersion}`]),
      code: row[`code_${context.sourceVersion}`],
      score: row[`score_${context.sourceVersion}`]
    };
  }

  private hasCodingValue(row: ExternalCodingRow): boolean {
    return [row.status, row.code, row.score]
      .some(value => this.normalizeCellValue(value) !== '');
  }

  private getRowPrefix(row: ExternalCodingRow): string {
    return row.rowNumber ? `Zeile ${row.rowNumber}: ` : '';
  }

  private parseOptionalInteger(value: string | number | undefined): { value: number | null; valid: boolean } {
    const normalized = this.normalizeCellValue(value);
    if (normalized === '') {
      return { value: null, valid: true };
    }

    const parsed = Number(normalized.replace(',', '.'));
    return Number.isInteger(parsed) ?
      { value: parsed, valid: true } :
      { value: null, valid: false };
  }

  private parseOptionalStatus(value: string | number | undefined): { value: string | null; valid: boolean } {
    const normalized = this.normalizeCellValue(value);
    if (normalized === '') {
      return { value: null, valid: true };
    }

    const statusCandidate = /^\d+$/.test(normalized) ?
      statusNumberToString(Number(normalized)) :
      normalized.toUpperCase();

    if (!statusCandidate || statusStringToNumber(statusCandidate) === null) {
      return { value: null, valid: false };
    }

    return { value: statusCandidate, valid: true };
  }

  private normalizeHeader(header: unknown): string {
    return String(header ?? '')
      .replace(/^\uFEFF/, '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
  }

  private normalizeCellValue(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }
    return String(value).trim();
  }

  private detectCsvDelimiter(csvText: string): ';' | ',' | '\t' {
    const firstDataLine = csvText
      .split(/\r?\n/)
      .find(line => line.trim().length > 0) || '';
    const candidates: Array<';' | ',' | '\t'> = [';', ',', '\t'];
    let selected: ';' | ',' | '\t' = ',';
    let bestCount = -1;

    candidates.forEach(candidate => {
      const count = this.countDelimiterOutsideQuotes(firstDataLine, candidate);
      if (count > bestCount) {
        bestCount = count;
        selected = candidate;
      }
    });

    return selected;
  }

  private countDelimiterOutsideQuotes(line: string, delimiter: string): number {
    let count = 0;
    let inQuotes = false;

    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (!inQuotes && char === delimiter) {
        count += 1;
      }
    }

    return count;
  }

  private async parseCSVFile(fileData: string): Promise<ExternalCodingRow[]> {
    return new Promise((resolve, reject) => {
      const results: ExternalCodingRow[] = [];
      const buffer = Buffer.from(fileData, 'base64');
      const csvText = buffer.toString().replace(/^\uFEFF/, '');
      const delimiter = this.detectCsvDelimiter(csvText);
      let rowCount = 0;

      fastCsv.parseString(csvText, {
        headers: headers => headers.map(header => this.normalizeHeader(header ?? '')),
        delimiter
      })
        .on('error', error => reject(error))
        .on('data', row => {
          if (Object.values(row).some(value => value && value.toString().trim() !== '')) {
            rowCount += 1;
            const normalizedRow: ExternalCodingRow = {};
            Object.keys(row).forEach(key => {
              normalizedRow[this.normalizeHeader(key)] = this.normalizeCellValue(row[key]);
            });
            normalizedRow.rowNumber = rowCount + 1;
            results.push(normalizedRow);

            // Log progress for large files
            if (rowCount % 10000 === 0) {
              this.logger.log(`Parsed ${rowCount} rows...`);
            }

            // Memory protection: limit to 200k rows to prevent memory overflow
            if (rowCount > 200000) {
              reject(new Error('File too large. Maximum 200,000 rows supported.'));
            }
          }
        })
        .on('end', () => {
          this.logger.log(`CSV parsing completed. Total rows: ${results.length}`);
          resolve(results);
        });
    });
  }

  private async parseExcelFile(fileData: string): Promise<ExternalCodingRow[]> {
    const buffer = Buffer.from(fileData, 'base64');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

    const worksheet = workbook.getWorksheet(1);
    if (!worksheet) {
      throw new Error('No worksheet found in Excel file');
    }

    const results: ExternalCodingRow[] = [];
    const headers: string[] = [];

    const headerRow = worksheet.getRow(1);
    headerRow.eachCell((cell, colNumber) => {
      headers[colNumber] = this.normalizeHeader(cell.text || cell.value?.toString() || '');
    });
    this.logger.log(`Starting Excel parsing. Total rows: ${worksheet.rowCount - 1}`);

    // Memory protection: limit to 200k rows
    const maxRows = Math.min(worksheet.rowCount, 200001); // +1 for header row
    if (worksheet.rowCount > 200001) {
      throw new Error('File too large. Maximum 200,000 rows supported.');
    }

    // Parse data rows
    for (let rowNumber = 2; rowNumber <= maxRows; rowNumber++) {
      const row = worksheet.getRow(rowNumber);
      const rowData: ExternalCodingRow = {};

      row.eachCell((cell, colNumber) => {
        const header = headers[colNumber];
        if (header) {
          rowData[header] = this.normalizeCellValue(cell.text || cell.value?.toString() || '');
        }
      });
      rowData.rowNumber = rowNumber;

      // Only add non-empty rows
      if (Object.entries(rowData).some(([key, value]) => key !== 'rowNumber' && value && value.toString().trim() !== '')) {
        results.push(rowData);
      }

      // Log progress for large files
      if ((rowNumber - 1) % 10000 === 0) {
        this.logger.log(`Parsed ${rowNumber - 1} rows...`);
      }
    }

    this.logger.log(`Excel parsing completed. Total rows: ${results.length}`);
    return results;
  }
}
