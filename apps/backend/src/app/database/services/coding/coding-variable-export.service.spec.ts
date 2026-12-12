import { Repository } from 'typeorm';
import { Readable } from 'stream';
import * as ExcelJS from 'exceljs';
import { createCodingExportService } from './coding-export-test.factory';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import User from '../../entities/user.entity';
import { CodingListService } from './coding-list.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';

jest.mock('./coding-list.service', () => ({
  CodingListService: function MockCodingListService() {}
}));
jest.mock('../workspace/workspace-core.service', () => ({
  WorkspaceCoreService: function MockWorkspaceCoreService() {}
}));

async function streamToString(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', chunk => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf-8'));
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
  });
}

describe('Variable and compact exports', () => {
  it.each([
    ['Manager', '4'],
    ['Coder A', '1']
  ])('scopes variable export queries and fills only absent discussion codes for %s', async (manager, expected) => {
    const createQueryBuilder = (rawRows: unknown[] = []) => {
      const qb = {
        innerJoin: jest.fn().mockReturnThis(),
        innerJoinAndSelect: jest.fn().mockReturnThis(),
        leftJoin: jest.fn().mockReturnThis(),
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        addGroupBy: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue(rawRows)
      };
      return qb;
    };

    const combinationsQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'VAR',
      bookletName: 'BOOKLET-A'
    }]);
    const personIdsQuery = createQueryBuilder([{ pId: 10 }]);
    const managerCasesQuery = createQueryBuilder([{ trainingId: 5, responseId: 100 }]);
    const dataQuery = createQueryBuilder([{
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A',
      cju_code: '1',
      coding_issue_option: null,
      code_v1: '1',
      code_v2: null,
      code_v3: null,
      status_v1: 8,
      username: 'Coder A',
      notes: null,
      pId: '10',
      trainingId: '5',
      responseId: '100'
    }]);
    const responseRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(combinationsQuery)
        .mockReturnValueOnce(personIdsQuery)
        .mockReturnValueOnce(managerCasesQuery)
        .mockReturnValueOnce(dataQuery)
    };
    const coderQuery = createQueryBuilder([{ username: 'Coder A' }]);
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(coderQuery)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };

    const service = createCodingExportService(responseRepository as unknown as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      {
        find: jest.fn().mockResolvedValue([{
          training_id: 5, response_id: 100, code: 4, manager_user_id: 12, manager_name: manager
        }])
      } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn().mockResolvedValue([]) } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    const buffer = await service.exportCodingResultsByVariable(
      7,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      '',
      undefined,
      false,
      undefined,
      undefined,
      [5]
    );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.worksheets[0];
    const values = new Map<string, string>();
    sheet.getRow(1).eachCell((cell, column) => values.set(cell.text, sheet.getCell(2, column).text));
    expect(values.get(manager)).toBe(expected);
    expect(values.get('Coder A')).toBe('1');

    expect(personIdsQuery.innerJoin).toHaveBeenCalledWith('booklet.bookletinfo', 'bookletinfo');
    expect(personIdsQuery.andWhere).toHaveBeenCalledWith('person.workspace_id = :workspaceId', { workspaceId: 7 });
    expect(personIdsQuery.andWhere).toHaveBeenCalledWith('person.consider = :consider', { consider: true });

    expect(managerCasesQuery.innerJoin).toHaveBeenCalledWith('booklet.bookletinfo', 'bookletinfo');
    expect(managerCasesQuery.andWhere).toHaveBeenCalledWith('person.workspace_id = :workspaceId', { workspaceId: 7 });
    expect(managerCasesQuery.andWhere).toHaveBeenCalledWith('person.consider = :consider', { consider: true });

    expect(dataQuery.andWhere).toHaveBeenCalledWith('person.workspace_id = :workspaceId', { workspaceId: 7 });
    expect(dataQuery.andWhere).toHaveBeenCalledWith('person.consider = :consider', { consider: true });
    expect(dataQuery.andWhere).toHaveBeenCalledWith('cj.workspace_id = :workspaceId', { workspaceId: 7 });
  });

  it('rejects oversized by-variable exports with a compact-export recommendation', async () => {
    const originalLimit = process.env.EXPORT_MAX_WORKSHEETS;
    process.env.EXPORT_MAX_WORKSHEETS = '2';
    const combinationsQuery = {
      innerJoin: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      distinct: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      addGroupBy: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        { unitName: 'UNIT_1', variableId: 'VAR_1' },
        { unitName: 'UNIT_2', variableId: 'VAR_2' },
        { unitName: 'UNIT_3', variableId: 'VAR_3' }
      ])
    };
    const responseRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(combinationsQuery)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };

    const service = createCodingExportService(responseRepository as unknown as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      {} as Repository<CodingJobUnit>,
      { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    try {
      await service.exportCodingResultsByVariable(7);
      throw new Error('Expected oversized by-variable export to fail.');
    } catch (error) {
      expect((error as Error).message).toContain(
        'Bitte die Auswahl einschraenken oder den kompakten Nach-Variable-Export verwenden.'
      );
      expect((error as Error).message).not.toContain('EXPORT_MAX_WORKSHEETS');
    } finally {
      if (originalLimit === undefined) {
        delete process.env.EXPORT_MAX_WORKSHEETS;
      } else {
        process.env.EXPORT_MAX_WORKSHEETS = originalLimit;
      }
    }
  });

  it('streams compact by-variable export rows from batched coding-unit queries', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => {
      const qb = {
        innerJoin: jest.fn().mockReturnThis(),
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        offset: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue(rawRows)
      };
      return qb;
    };

    const firstBatchQuery = createQueryBuilder([
      {
        cjuId: '1',
        unitName: 'UNIT',
        variableId: 'VAR',
        login: 'login-a',
        personCode: 'code-a',
        personGroup: 'group-a',
        bookletName: 'BOOKLET-A',
        cju_code: '5',
        coding_issue_option: null,
        updatedAt: new Date('2026-04-14T10:00:00.000Z'),
        code_v1: null,
        code_v2: null,
        code_v3: null,
        status_v1: 8,
        username: 'Coder A',
        notes: 'note-a',
        pId: '10',
        trainingId: null,
        responseId: '100'
      },
      {
        cjuId: '2',
        unitName: 'UNIT',
        variableId: 'VAR',
        login: 'login-a',
        personCode: 'code-a',
        personGroup: 'group-a',
        bookletName: 'BOOKLET-A',
        cju_code: '7',
        coding_issue_option: null,
        updatedAt: new Date('2026-04-14T10:05:00.000Z'),
        code_v1: null,
        code_v2: null,
        code_v3: null,
        status_v1: 8,
        username: 'Coder B',
        notes: 'note-b',
        pId: '10',
        trainingId: null,
        responseId: '100'
      }
    ]);
    const emptyBatchQuery = createQueryBuilder([]);
    const responseRepository = {
      createQueryBuilder: jest.fn()
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(firstBatchQuery)
        .mockReturnValueOnce(emptyBatchQuery)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };

    const service = createCodingExportService(responseRepository as unknown as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    const csv = await streamToString(service.exportCodingResultsByVariableCompactAsCsvStream({
      workspaceId: 7, includeModalValue: true, includeDoubleCoded: true, includeComments: true
    }));

    expect(csv).toContain('"Unit";"Variable";"Test Person Login"');
    expect(csv).toContain('"Häufigster Wert";"Anzahl der Abweichungen";"Modalwert-Gleichstand";"Modalwert-Kandidaten";"Doppelkodierung"');
    expect(csv).toContain('"UNIT";"VAR";"login-a";"code-a";"group-a";"Coder A";"5";"note-a";');
    expect(csv).toContain('"UNIT";"VAR";"login-a";"code-a";"group-a";"Coder B";"7";"note-b";');
    expect(csv).toContain('"5";"1";"Ja";"5,7";"Ja"');
    expect(csv).toContain('"Ja"');
    expect(responseRepository.createQueryBuilder).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.createQueryBuilder).toHaveBeenCalledTimes(2);
    expect(firstBatchQuery.offset).toHaveBeenCalledWith(0);
    expect(emptyBatchQuery.offset).toHaveBeenCalledWith(2);
  });

  it('limits compact by-variable export rows and anonymization mapping to selected coders', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => {
      const qb = {
        innerJoin: jest.fn().mockReturnThis(),
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        offset: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue(rawRows)
      };
      return qb;
    };

    const coderMappingQuery = createQueryBuilder([{ username: 'Coder A' }]);
    const firstBatchQuery = createQueryBuilder([
      {
        cjuId: '1',
        unitName: 'UNIT',
        variableId: 'VAR',
        login: 'login-a',
        personCode: 'code-a',
        personGroup: 'group-a',
        bookletName: 'BOOKLET-A',
        cju_code: '5',
        coding_issue_option: null,
        updatedAt: new Date('2026-04-14T10:00:00.000Z'),
        code_v1: null,
        code_v2: null,
        code_v3: null,
        status_v1: 8,
        username: 'Coder A',
        notes: null,
        pId: '10',
        trainingId: null,
        responseId: '100'
      }
    ]);
    const emptyBatchQuery = createQueryBuilder([]);
    const responseRepository = {
      createQueryBuilder: jest.fn()
    };
    const codingJobRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(coderMappingQuery)
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(firstBatchQuery)
        .mockReturnValueOnce(emptyBatchQuery)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };

    const service = createCodingExportService(responseRepository as unknown as Repository<ResponseEntity>,
      codingJobRepository as unknown as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    const csv = await streamToString(service.exportCodingResultsByVariableCompactAsCsvStream({
      workspaceId: 7, anonymizeCoders: true, coderIds: [101]
    }));

    expect(csv).toContain('"UNIT";"VAR";"login-a";"code-a";"group-a";"K1";"5"');
    expect(firstBatchQuery.andWhere).toHaveBeenCalledWith(
      'cjc.user_id IN (:...selectedCoderIds)',
      { selectedCoderIds: [101] }
    );
    expect(coderMappingQuery.andWhere).toHaveBeenCalledWith(
      'cjc.user_id IN (:...selectedCoderIds)',
      { selectedCoderIds: [101] }
    );
  });
});
