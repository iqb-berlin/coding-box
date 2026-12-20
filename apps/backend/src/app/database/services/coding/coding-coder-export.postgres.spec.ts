import { Readable } from 'node:stream';
import { createMock } from '@golevelup/ts-jest';
import { Workbook } from 'exceljs';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import User from '../../entities/user.entity';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { createCodingExportService } from './coding-export-test.factory';
import { KappaPostgresFixture } from './kappa-query.postgres.test.factory';

const describePostgres = process.env.KAPPA_QUERY_TEST_DATABASE_URL ? describe : describe.skip;

describePostgres('Coder worksheets from PostgreSQL', () => {
  const fixture = new KappaPostgresFixture();
  beforeAll(async () => fixture.open(process.env.KAPPA_QUERY_TEST_DATABASE_URL!), 60000);
  afterAll(async () => fixture.close());

  it('scopes coder jobs, discussion decisions and exported columns to the requested training', async () => {
    const { db } = fixture;
    const { workspaceId, profileId } = await fixture.workspace('Coder sheets');
    const trainingId = await fixture.insert('coder_training', { workspace_id: workspaceId, label: 'Selected' });
    const main = await fixture.response(workspaceId, 'UNIT', 'V', 'participant');
    const hidden = await fixture.response(workspaceId, 'HIDDEN', 'V', 'ignored');
    for (const [code, username] of ['Alice', 'Bob'].entries()) {
      const coder = await fixture.insert('user', { username, identity: username, issuer: 'test' });
      const job = await fixture.job(workspaceId, profileId, coder, { training_id: trainingId });
      await fixture.result(job, main, 'UNIT', 'V', { code, notes: username });
      await fixture.result(job, hidden, 'HIDDEN', 'V', { code: 4 });
      const unrelated = await fixture.job(workspaceId, profileId, coder);
      await fixture.result(unrelated, main, 'UNIT', 'V', { code: 8 });
    }
    await fixture.insert('coder_training_discussion_result', {
      workspace_id: workspaceId,
      training_id: trainingId,
      response_id: main,
      code: 2,
      manager_name: 'Manager',
      notes: 'agreed'
    });
    const exclusions = createMock<WorkspaceExclusionService>({
      resolveExclusionsForQueries: async () => ({
        globalIgnoredUnits: ['HIDDEN'], ignoredBooklets: [], testletIgnoredUnits: []
      })
    });
    const service = createCodingExportService(
      db.getRepository(ResponseEntity), db.getRepository(CodingJob), db.getRepository(CodingJobVariable), db.getRepository(CodingJobUnit), db.getRepository(CoderTrainingDiscussionResult), db.getRepository(User), createMock(), exclusions
    );
    for (const outputCommentsInsteadOfCodes of [true, false]) {
      const buffer = await service.exportCodingResultsByCoder({ workspaceId, coderTrainingIds: [trainingId], outputCommentsInsteadOfCodes });
      const book = new Workbook();
      await book.xlsx.read(Readable.from([buffer]));
      expect(book.worksheets.map(sheet => sheet.name).sort()).toEqual(['Alice', 'Bob', 'Manager']);
      for (const sheet of book.worksheets) {
        expect(sheet.rowCount).toBe(2);
        expect(sheet.columnCount).toBe(4);
        expect(sheet.getCell('A2').value).toBe('participant');
        expect(sheet.getCell('D1').value).toBe('UNIT | V');
      }
      expect(['Alice', 'Bob', 'Manager'].map(name => book.getWorksheet(name)?.getCell('D2').value))
        .toEqual(outputCommentsInsteadOfCodes ? ['Alice', 'Bob', 'agreed'] : [0, 1, 2]);
    }
  });
});
