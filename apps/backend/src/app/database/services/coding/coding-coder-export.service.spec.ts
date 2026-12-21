import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMock } from '@golevelup/ts-jest';
import { Workbook } from 'exceljs';
import { ObjectLiteral, Repository, SelectQueryBuilder } from 'typeorm';
import { toManualCodingVariablePairKey } from '../../utils/manual-coding-candidate.util';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { createCodingExportFixture } from './coding-export-test.factory';

function rows<T extends ObjectLiteral>(result: unknown[]): SelectQueryBuilder<T> {
  const builder = createMock<SelectQueryBuilder<T>>();
  for (const method of ['innerJoin', 'leftJoin', 'select', 'addSelect', 'distinct', 'where', 'andWhere', 'groupBy', 'orderBy', 'addOrderBy'] as const) {
    builder[method].mockReturnThis();
  }
  builder.getRawMany.mockResolvedValue(result);
  return builder;
}

const variable = { unitName: 'UNIT', variableId: 'V', bookletName: 'BOOK' };
const person = {
  id: '1', login: 'login', code: 'code', group: 'group'
};

function setup() {
  const jobs = createMock<Repository<CodingJob>>();
  const units = createMock<Repository<CodingJobUnit>>();
  const responses = createMock<Repository<ResponseEntity>>();
  const exclusions = createMock<WorkspaceExclusionService>();
  exclusions.resolveExclusionsForQueries.mockResolvedValue({
    globalIgnoredUnits: ['HIDDEN'], ignoredBooklets: [], testletIgnoredUnits: []
  });
  const { service, query, replay } = createCodingExportFixture(
    responses, jobs, createMock(), units, createMock(), createMock(), createMock(), exclusions
  );
  jobs.createQueryBuilder.mockReturnValue(rows<CodingJob>([
    {
      jobId: '10', trainingId: '3', userId: '11', username: 'Alice'
    },
    {
      jobId: '20', trainingId: '3', userId: '12', username: 'Bob'
    }
  ]));
  units.createQueryBuilder.mockReturnValue(rows<CodingJobUnit>([
    variable, { ...variable, variableId: 'A' }, { ...variable, unitName: 'HIDDEN' }, variable
  ]));
  jest.spyOn(query, 'getTrainingManagerUsernames').mockResolvedValue(['Manager']);
  jest.spyOn(query, 'getTrainingDiscussionResultsMap').mockResolvedValue(new Map([
    ['3|99', {
      code: 2, score: 1, notes: 'Consensus', managerUsername: 'Manager', updatedAt: null
    }]
  ]));
  const people = rows<ResponseEntity>([person, { ...person, id: '2', login: 'empty' }]);
  for (const [index, notes] of ['first', 'second'].entries()) {
    responses.createQueryBuilder.mockReturnValueOnce(people).mockReturnValueOnce(rows<ResponseEntity>([
      {
        ...variable, pId: '1', cju_code: String(index), notes
      },
      {
        ...variable, variableId: 'A', pId: '1', cju_code: '9', notes: 'note'
      }
    ]));
  }
  responses.createQueryBuilder.mockReturnValueOnce(people).mockReturnValueOnce(rows<ResponseEntity>([
    {
      ...variable, pId: '1', trainingId: '3', responseId: '99'
    }
  ]));
  return {
    service, query, replay, jobs, exclusions
  };
}

describe('Excel export by coder', () => {
  const options = { workspaceId: 7, coderTrainingIds: [3] };

  it.each([false, true])('writes distinct coder and manager rows, comments=%s', async comments => {
    const { service, exclusions } = setup();
    const book = new Workbook();
    const buffer = await service.exportCodingResultsByCoder({ ...options, outputCommentsInsteadOfCodes: comments });
    await book.xlsx.read(Readable.from([buffer]));
    expect(exclusions.resolveExclusionsForQueries).toHaveBeenCalledTimes(1);
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(['Alice', 'Bob', 'Manager']);
    for (const sheet of book.worksheets) {
      expect(sheet.rowCount).toBe(2);
      expect(sheet.columnCount).toBe(5);
      expect(sheet.getCell('D1').value).toBe('UNIT | A');
      expect(sheet.getCell('E1').value).toBe('UNIT | V');
      expect(sheet.getCell('A2').value).toBe('login');
      expect(sheet.getCell('B2').value).toBe('code');
      expect(sheet.getCell('C2').value).toBe('group');
    }
    expect(book.worksheets.map(sheet => sheet.getCell('E2').value))
      .toEqual(comments ? ['first', 'second', 'Consensus'] : [0, 1, 2]);
  });

  it('streams pseudonyms and the replay link for the first manual variable to disk', async () => {
    const { service, query, replay } = setup();
    jest.spyOn(query, 'getManualCodingVariableSet').mockResolvedValue(new Set([toManualCodingVariablePairKey('UNIT', 'V')]));
    jest.spyOn(replay, 'generateReplayUrlWithPageLookup').mockResolvedValue('https://example.test/replay');
    const folder = await mkdtemp(join(tmpdir(), 'by-coder-'));
    const outputFilePath = join(folder, 'results.xlsx');
    try {
      await service.exportCodingResultsByCoderToFile({
        ...options,
        outputFilePath,
        anonymizeCoders: true,
        usePseudoCoders: true,
        excludeAutoCoded: true,
        includeReplayUrl: true,
        serverUrl: 'https://example.test'
      });
      const book = new Workbook();
      await book.xlsx.readFile(outputFilePath);
      expect(book.worksheets.map(sheet => sheet.name)).toEqual(['K1', 'K2', 'K3']);
      expect(book.worksheets[0].getCell('D2').value).toBe('https://example.test/replay');
      expect(book.worksheets[0].getCell('E1').value).toBe('UNIT | V');
      expect(book.worksheets[0].getCell('E2').value).toBe(0);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('rejects a selection with no matching jobs', async () => {
    const { service, jobs } = setup();
    jobs.createQueryBuilder.mockReturnValue(rows<CodingJob>([]));
    await expect(service.exportCodingResultsByCoder(options)).rejects.toThrow();
  });
});
