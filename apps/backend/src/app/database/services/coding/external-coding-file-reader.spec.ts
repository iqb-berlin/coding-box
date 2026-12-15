import ExcelJS from 'exceljs';
import { ExternalCodingFileReader } from './external-coding-file-reader';

describe('ExternalCodingFileReader', () => {
  const reader = new ExternalCodingFileReader({ log: jest.fn(), error: jest.fn() });

  it.each(['csv', 'CSV', 'Csv', 'xlsx', 'XLSX', 'Xlsx'])('normalizes column names and retains zeros from the selected version in %s', async format => {
    const headers = ['Unit Key', 'Variable-ID', 'Code v1', 'Code v2', 'Score v2', 'Status v2'];
    const values = ['U', 'V', 3, 0, 0, 'CODING_COMPLETE'];
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Results').addRows([headers, values]);
    const file = format.toLowerCase() === 'csv' ?
      Buffer.from([headers.join(';'), values.join(';')].join('\n')) :
      Buffer.from(await book.xlsx.writeBuffer());
    const body = { file: file.toString('base64'), fileName: `results.${format}` };
    const rows = await reader.parseImportFile(body);
    expect(rows).toHaveLength(1);
    const context = reader.createImportContext(rows!, body);
    expect(context).toMatchObject({ canImport: true, sourceFormat: 'coding-results', sourceVersion: 'v2' });
    const row = reader.normalizeRowForImport(rows![0], context);
    expect(reader.parseCoding(row, context, { errors: [], skippedRowsWithoutCoding: 0 })).toMatchObject({
      unitIdentifier: 'U', variableId: 'V', code: 0, score: 0, status: 'CODING_COMPLETE'
    });
  });

  it.each(['results.CSV.txt', 'xlsx', 'results.csvx'])('rejects unsupported names like %s', async fileName => {
    await expect(reader.parseImportFile({ fileName, file: '' })).resolves.toBeNull();
  });
});
