import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as ExcelJS from 'exceljs';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import { ResponseEntity } from '../../entities/response.entity';
import User from '../../entities/user.entity';
import { DERIVE_ERROR_STATUS } from '../../utils/manual-coding-candidate.util';
import type { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import type { CodingListService } from './coding-list.service';
import { createCodingExportFixture } from './coding-export-test.factory';
import { KappaPostgresFixture } from './kappa-query.postgres.test.factory';

const serverUrl = process.env.KAPPA_QUERY_TEST_DATABASE_URL;
const describePostgres = serverUrl ? describe : describe.skip;

describePostgres('Aggregated Excel exports', () => {
  const fixture = new KappaPostgresFixture();
  let workspaceId: number;
  let services: ReturnType<typeof createCodingExportFixture>;
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'aggregated-export-'));
    await fixture.open(serverUrl!);
    const workspace = await fixture.workspace('Modal value');
    workspaceId = workspace.workspaceId;
    const response = await fixture.response(workspaceId, 'UNIT', 'VAR', 'login');
    const { db } = fixture;
    await db.getRepository(ResponseEntity).update(response, { status_v1: DERIVE_ERROR_STATUS, value: 'sample answer' });
    const [{ bookletid }] = await db.query('SELECT u.bookletid FROM unit u JOIN response r ON r.unitid = u.id WHERE r.id = $1', [response]);
    const hiddenUnit = await fixture.insert('unit', { bookletid, name: 'HIDDEN' });
    const hiddenResponse = await fixture.insert('response', { unitid: hiddenUnit, variableid: 'OMITTED', status: 1 });
    for (const code of [7, 8]) {
      const coder = await fixture.insert('user', { username: `Coder ${code}`, identity: String(code), issuer: 'test' });
      const job = await fixture.job(workspaceId, workspace.profileId, coder);
      await fixture.result(job, response, 'UNIT', 'VAR', { code, score: code === 7 ? 2 : 0 });
      await fixture.result(job, hiddenResponse, 'HIDDEN', 'OMITTED', { code: 9 });
    }
    const exclusions = {
      resolveExclusionsForQueries: async () => ({ globalIgnoredUnits: ['HIDDEN'], ignoredBooklets: [], testletIgnoredUnits: [] })
    } as unknown as WorkspaceExclusionService;
    const codingList = { getCodingListVariables: async () => [] } as unknown as CodingListService;
    services = createCodingExportFixture(db.getRepository(ResponseEntity), db.getRepository(CodingJob), db.getRepository(CodingJobVariable), db.getRepository(CodingJobUnit), db.getRepository(CoderTrainingDiscussionResult), db.getRepository(User), codingList, exclusions);
  }, 60000);

  afterAll(async () => {
    await fixture.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('exports the manually coded DERIVE_ERROR variable even when the coding list is empty', async () => {
    const outputFilePath = path.join(directory, 'variables.xlsx');
    await services.service.exportCodingResultsByVariableToFile({
      workspaceId, outputFilePath, excludeAutoCoded: true, includeModalValue: true
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(outputFilePath);
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['UNIT_VAR']);
    const sheet = workbook.worksheets[0];
    const values = new Map<string, string>();
    sheet.getRow(1).eachCell((cell, column) => values.set(cell.text, sheet.getCell(2, column).text));
    expect(values.get('Coder 7')).toBe('7');
    expect(values.get('Coder 8')).toBe('8');
    expect(values.get('Modalwert-Kandidaten')).toBe('7,8');
  });

  it('includes the response and scores when calling the row export without an explicit layout', async () => {
    const outputFilePath = path.join(directory, 'direct-rows.xlsx');
    await services.rows.exportAggregatedNewRowPerVariable({
      workspaceId, includeResponseValues: true, outputFilePath
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(outputFilePath);
    const sheet = workbook.getWorksheet('Coding Results')!;
    const cells = new Map<string, ExcelJS.CellValue>();
    sheet.getRow(1).eachCell((cell, column) => cells.set(cell.text, sheet.getCell(2, column).value));
    expect(cells.get('value')).toBe('sample answer');
    expect(cells.get('Coder 7 Score')).toBe(2);
    expect(cells.get('Coder 8 Score')).toBe(0);
  });

  it.each(['most-frequent', 'new-row-per-variable', 'new-column-per-coder'] as const)(
    'writes the eligible tied codes in the %s workbook', async doubleCodingMethod => {
      const outputFilePath = path.join(directory, `${doubleCodingMethod}.xlsx`);
      await services.service.exportCodingResultsAggregatedToFile({
        workspaceId, doubleCodingMethod, includeModalValue: true, outputFilePath
      });
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(outputFilePath);
      const sheet = workbook.getWorksheet('Coding Results')!;
      expect(sheet.rowCount).toBe(2);
      const cells = new Map<string, string>();
      sheet.getRow(1).eachCell((cell, column) => cells.set(cell.text, sheet.getCell(2, column).text));
      expect(cells.get('Test Person Login')).toBe('login');
      expect([...cells.keys()].join(' ')).not.toContain('OMITTED');
      const prefix = doubleCodingMethod === 'most-frequent' ? 'UNIT_VAR ' : '';
      expect(cells.get(`${prefix}Modalwert-Gleichstand`)).toBe('Ja');
      expect(cells.get(`${prefix}Modalwert-Kandidaten`)).toBe('7,8');
      expect(cells.get(doubleCodingMethod === 'most-frequent' ? 'UNIT_VAR' : 'Häufigster Wert')).toBe('7');
    }
  );
});
