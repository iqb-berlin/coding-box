import { Repository } from 'typeorm';
import * as ExcelJS from 'exceljs';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createCodingExportService } from './coding-export-test.factory';
import { ResponseEntity } from '../../entities/response.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import User from '../../entities/user.entity';
import { CodingListService } from './coding-list.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { statusStringToNumber } from '../../utils/response-status-converter';

jest.mock('./coding-list.service', () => ({
  CodingListService: function MockCodingListService() {}
}));
jest.mock('../workspace/workspace-core.service', () => ({
  WorkspaceCoreService: function MockWorkspaceCoreService() {}
}));

describe('CodingExportService (WS-Admin export smoke)', () => {
  it('keeps uncertain codes visible in most-frequent aggregated export', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => {
      const qb = {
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
        getRawMany: jest.fn().mockResolvedValue(rawRows)
      };
      return qb;
    };

    const variableRecordsQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'VAR',
      bookletName: 'BOOKLET-A'
    }]);
    const manualCodingQuery = createQueryBuilder([
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'VAR',
        cju_code: '7',
        coding_issue_option: '-1',
        code_v1: null,
        code_v2: null,
        code_v3: null,
        notes: null,
        username: 'Coder A',
        jobId: '1',
        trainingId: null,
        responseId: '100'
      },
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'VAR',
        cju_code: '7',
        coding_issue_option: '-2',
        code_v1: null,
        code_v2: null,
        code_v3: null,
        notes: null,
        username: 'Coder B',
        jobId: '2',
        trainingId: null,
        responseId: '100'
      },
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'VAR',
        cju_code: '8',
        coding_issue_option: null,
        code_v1: null,
        code_v2: null,
        code_v3: null,
        notes: null,
        username: 'Coder C',
        jobId: '3',
        trainingId: null,
        responseId: '100'
      },
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'VAR',
        cju_code: '8',
        coding_issue_option: '-3',
        code_v1: null,
        code_v2: null,
        code_v3: null,
        notes: null,
        username: 'Coder D',
        jobId: '4',
        trainingId: null,
        responseId: '100'
      }
    ]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const autoVariablesQuery = createQueryBuilder([]);
    const autoCodingQuery = createQueryBuilder([]);

    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(variableRecordsQuery)
        .mockReturnValueOnce(manualCodingQuery)
    };
    const responseRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(autoVariablesQuery)
        .mockReturnValueOnce(personResultsQuery)
        .mockReturnValueOnce(autoCodingQuery)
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

    const buffer = await service.exportCodingResultsAggregated({
      workspaceId: 7,
      doubleCodingMethod: 'most-frequent',
      includeModalValue: true
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results');

    expect(worksheet?.getRow(1).getCell(4).value).toBe('UNIT_VAR');
    expect(worksheet?.getRow(1).getCell(5).value).toBe('UNIT_VAR Modalwert-Gleichstand');
    expect(worksheet?.getRow(1).getCell(6).value).toBe('UNIT_VAR Modalwert-Kandidaten');
    expect(worksheet?.getRow(2).getCell(4).value).toBe('7 (unsicher; neuer Code nötig)');
    expect(worksheet?.getRow(2).getCell(5).value).toBe('Ja');
    expect(worksheet?.getRow(2).getCell(6).value).toBe('7 (unsicher; neuer Code nötig),8 (ungültig)');
    expect(manualCodingQuery.addSelect).toHaveBeenCalledWith(
      'cju.coding_issue_option',
      'coding_issue_option'
    );
  });

  it('uses marker-aware v3 tuples for auto-only current results', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => ({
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
      getRawMany: jest.fn().mockResolvedValue(rawRows)
    });

    const variableRecordsQuery = createQueryBuilder([]);
    const manualCodingQuery = createQueryBuilder([]);
    const autoVariablesQuery = createQueryBuilder([
      { unitName: 'UNIT', variableId: 'CURRENT' },
      { unitName: 'UNIT', variableId: 'EMPTY' }
    ]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const autoCodingQuery = createQueryBuilder([
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'CURRENT',
        code_v1: '1',
        score_v1: '10',
        code_v2: '2',
        score_v2: '20',
        code_v3: '9',
        score_v3: '90',
        autocoder_invalidated_version: 'v2'
      },
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'EMPTY',
        code_v1: '3',
        score_v1: '30',
        code_v2: '4',
        score_v2: '40',
        code_v3: null,
        score_v3: null,
        autocoder_invalidated_version: 'v2'
      }
    ]);

    const service = createCodingExportService({
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(autoVariablesQuery)
        .mockReturnValueOnce(personResultsQuery)
        .mockReturnValueOnce(autoCodingQuery)
    } as unknown as Repository<ResponseEntity>,
    {} as Repository<CodingJob>,
    {} as Repository<CodingJobVariable>,
    {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(variableRecordsQuery)
        .mockReturnValueOnce(manualCodingQuery)
    } as unknown as Repository<CodingJobUnit>,
    { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
    { findBy: jest.fn() } as unknown as Repository<User>,
    {} as CodingListService,
    {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    } as unknown as WorkspaceExclusionService
    );

    const buffer = await service.exportCodingResultsAggregated({ workspaceId: 7 });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results')!;

    expect(worksheet.getRow(1).getCell(4).value).toBe('UNIT_CURRENT');
    expect(worksheet.getRow(1).getCell(5).value).toBe('UNIT_EMPTY');
    expect(worksheet.getRow(2).getCell(4).value).toBe('9');
    expect(worksheet.getRow(2).getCell(5).value).toBeNull();
    expect(autoVariablesQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('autocoder_invalidated_version IS NOT NULL')
    );
    expect(autoCodingQuery.addSelect).toHaveBeenCalledWith(
      'resp.autocoder_invalidated_version',
      'autocoder_invalidated_version'
    );
  });

  const aggregationMethods = ['most-frequent', 'new-row-per-variable', 'new-column-per-coder'] as const;
  it.each(aggregationMethods)('exports a marked v3 result with %s and keeps manual coder values separate', async doubleCodingMethod => {
    const createQueryBuilder = (rawRows: unknown[] = []) => ({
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
      getRawMany: jest.fn().mockResolvedValue(rawRows)
    });

    const variableRecordsQuery = createQueryBuilder([
      { unitName: 'UNIT', variableId: 'VAR', userName: 'Coder A' },
      { unitName: 'UNIT', variableId: 'VAR', userName: 'Coder B' }
    ]);
    const autoVariablesQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'VAR'
    }]);
    const coderRecordsQuery = createQueryBuilder([
      { userName: 'Coder A' },
      { userName: 'Coder B' }
    ]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const markedResponseValues = {
      code_v1: '1',
      score_v1: '10',
      code_v2: '2',
      score_v2: '20',
      code_v3: '9',
      score_v3: '90',
      autocoder_invalidated_version: 'v2'
    };
    const manualCodingQuery = createQueryBuilder([
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'VAR',
        cju_code: '7',
        cju_score: '70',
        coding_issue_option: null,
        ...markedResponseValues,
        notes: 'Review note',
        username: 'Coder A',
        jobId: '1',
        trainingId: null,
        missingsProfileId: null,
        responseId: '100',
        responseValue: 'sample answer'
      },
      {
        personId: '10',
        unitName: 'UNIT',
        variableId: 'VAR',
        cju_code: '8',
        cju_score: '80',
        coding_issue_option: null,
        ...markedResponseValues,
        notes: null,
        username: 'Coder B',
        jobId: '2',
        trainingId: null,
        missingsProfileId: null,
        responseId: '100',
        responseValue: 'sample answer'
      }
    ]);
    const autoCodingQuery = createQueryBuilder([{
      personId: '10',
      unitName: 'UNIT',
      variableId: 'VAR',
      responseValue: 'sample answer',
      ...markedResponseValues
    }]);

    const createService = () => createCodingExportService({
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(autoVariablesQuery)
        .mockReturnValueOnce(personResultsQuery)
        .mockReturnValueOnce(autoCodingQuery)
    } as unknown as Repository<ResponseEntity>,
    {
      createQueryBuilder: jest.fn().mockReturnValue(coderRecordsQuery)
    } as unknown as Repository<CodingJob>,
    {} as Repository<CodingJobVariable>,
    {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(variableRecordsQuery)
        .mockReturnValueOnce(manualCodingQuery)
    } as unknown as Repository<CodingJobUnit>,
    { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
    { findBy: jest.fn() } as unknown as Repository<User>,
    { getVariablePageMap: jest.fn().mockResolvedValue(new Map([['VAR', '2']])) } as unknown as CodingListService,
    {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    } as unknown as WorkspaceExclusionService
    );

    const options = {
      workspaceId: 7,
      includeReplayUrl: true,
      anonymizeCoders: true,
      doubleCodingMethod,
      includeComments: true,
      includeModalValue: true,
      serverUrl: 'https://replay.example',
      includeResponseValues: true
    };
    const buffer = await createService().exportCodingResultsAggregated(options);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results')!;
    const sheetValues = worksheet.getSheetValues().slice(1);
    expect(sheetValues).toMatchSnapshot();

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aggregated-export-'));
    try {
      const outputFilePath = path.join(directory, 'results.xlsx');
      await createService().exportCodingResultsAggregatedToFile({ ...options, outputFilePath });
      const fileWorkbook = new ExcelJS.Workbook();
      await fileWorkbook.xlsx.readFile(outputFilePath);
      expect(fileWorkbook.getWorksheet('Coding Results')?.getSheetValues().slice(1)).toEqual(sheetValues);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
    expect(autoCodingQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('NOT EXISTS')
    );
    expect(autoCodingQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('autocoder_invalidated_version IS NOT NULL')
    );
  });

  it('exports a score-only v2 tuple instead of falling back to v1', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => ({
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
      getRawMany: jest.fn().mockResolvedValue(rawRows)
    });

    const variableRecordsQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'VAR'
    }]);
    const autoVariablesQuery = createQueryBuilder([]);
    const coderRecordsQuery = createQueryBuilder([{ userName: 'Coder A' }]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const manualCodingQuery = createQueryBuilder([{
      personId: '10',
      unitName: 'UNIT',
      variableId: 'VAR',
      cju_code: null,
      cju_score: null,
      coding_issue_option: null,
      code_v1: '1',
      score_v1: '10',
      code_v2: null,
      score_v2: '20',
      code_v3: null,
      score_v3: null,
      autocoder_invalidated_version: null,
      notes: null,
      username: 'Coder A',
      jobId: '1',
      trainingId: null,
      missingsProfileId: null,
      responseId: '100',
      responseValue: ''
    }]);
    const autoCodingQuery = createQueryBuilder([]);

    const service = createCodingExportService({
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(autoVariablesQuery)
        .mockReturnValueOnce(personResultsQuery)
        .mockReturnValueOnce(autoCodingQuery)
    } as unknown as Repository<ResponseEntity>,
    {
      createQueryBuilder: jest.fn().mockReturnValue(coderRecordsQuery)
    } as unknown as Repository<CodingJob>,
    {} as Repository<CodingJobVariable>,
    {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(variableRecordsQuery)
        .mockReturnValueOnce(manualCodingQuery)
    } as unknown as Repository<CodingJobUnit>,
    { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
    { findBy: jest.fn() } as unknown as Repository<User>,
    {} as CodingListService,
    {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    } as unknown as WorkspaceExclusionService
    );

    const buffer = await service.exportCodingResultsAggregated({
      workspaceId: 7,
      doubleCodingMethod: 'new-row-per-variable'
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results')!;
    const headers = worksheet.getRow(1).values as unknown[];

    expect(worksheet.getRow(2).getCell(headers.indexOf('Coder A Code')).value).toBeNull();
    expect(worksheet.getRow(2).getCell(headers.indexOf('Coder A Score')).value).toBe(20);
  });

  it('exports profile-specific manual missing scores in score-bearing aggregated export', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => {
      const qb = {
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
        getRawMany: jest.fn().mockResolvedValue(rawRows)
      };
      return qb;
    };

    const variableRecordsQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'VAR',
      bookletName: 'BOOKLET-A'
    }]);
    const manualCodingQuery = createQueryBuilder([{
      personId: '10',
      unitName: 'UNIT',
      variableId: 'VAR',
      cju_code: '-3',
      cju_score: null,
      coding_issue_option: null,
      code_v1: null,
      score_v1: null,
      code_v2: null,
      score_v2: null,
      code_v3: null,
      score_v3: null,
      notes: null,
      username: 'Coder A',
      jobId: '1',
      trainingId: null,
      missingsProfileId: '77',
      responseId: '100',
      responseValue: '{"answer":"A"}'
    }]);
    const coderRecordsQuery = createQueryBuilder([{ userName: 'Coder A' }]);
    const autoVariablesQuery = createQueryBuilder([]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const autoCodingQuery = createQueryBuilder([]);
    const responseRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(autoVariablesQuery)
        .mockReturnValueOnce(personResultsQuery)
        .mockReturnValueOnce(autoCodingQuery)
    };
    const codingJobRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(coderRecordsQuery)
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(variableRecordsQuery)
        .mockReturnValueOnce(manualCodingQuery)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };
    const missingsProfilesService = {
      getMissingByIdForProfileOrDefault: jest.fn().mockResolvedValue({
        id: 'mir',
        label: 'MIR',
        code: -97,
        score: null
      })
    };

    const service = createCodingExportService(responseRepository as unknown as Repository<ResponseEntity>,
      codingJobRepository as unknown as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService,
      missingsProfilesService as never
    );

    const buffer = await service.exportCodingResultsAggregated({
      workspaceId: 7,
      doubleCodingMethod: 'new-row-per-variable',
      includeResponseValues: true
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results')!;
    const headerValues = worksheet.getRow(1).values as unknown[];
    const codeColumn = headerValues.findIndex(value => value === 'Coder A Code');
    const scoreColumn = headerValues.findIndex(value => value === 'Coder A Score');
    const responseValueColumn = headerValues.findIndex(value => value === 'value');

    expect(missingsProfilesService.getMissingByIdForProfileOrDefault).toHaveBeenCalledWith(7, 77, 'mir');
    expect(worksheet.getRow(2).getCell(codeColumn).value).toBe('-97');
    expect(worksheet.getRow(2).getCell(scoreColumn).value).toBe('NA');
    expect(worksheet.getRow(2).getCell(responseValueColumn).value).toBe('{"answer":"A"}');
    expect(manualCodingQuery.addSelect).toHaveBeenCalledWith('resp.value', 'responseValue');
  });

  it('does not fall back to response scores for discussion manager rows without stored score', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => ({
      innerJoin: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      addGroupBy: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rawRows)
    });

    const variableRecordsQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'VAR',
      bookletName: 'BOOKLET-A'
    }]);
    const coderRecordsQuery = createQueryBuilder([{ userName: 'Coder A' }]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const manualCodingQuery = createQueryBuilder([{
      personId: '10',
      unitName: 'UNIT',
      variableId: 'VAR',
      cju_code: '7',
      cju_score: '1',
      coding_issue_option: null,
      code_v1: '3',
      score_v1: '9',
      code_v2: null,
      score_v2: null,
      code_v3: null,
      score_v3: null,
      notes: null,
      username: 'Coder A',
      jobId: '1',
      trainingId: '5',
      missingsProfileId: null,
      responseId: '100'
    }]);
    const discussionResult = {
      training_id: 5,
      response_id: 100,
      code: 4,
      score: null,
      notes: 'Stored note',
      manager_user_id: 2,
      manager_name: null,
      updated_at: new Date('2026-04-14T11:00:00.000Z')
    };

    const service = createCodingExportService({ createQueryBuilder: jest.fn().mockReturnValue(personResultsQuery) } as unknown as Repository<ResponseEntity>,
      { createQueryBuilder: jest.fn().mockReturnValue(coderRecordsQuery) } as unknown as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      {
        createQueryBuilder: jest.fn()
          .mockReturnValueOnce(variableRecordsQuery)
          .mockReturnValueOnce(manualCodingQuery)
      } as unknown as Repository<CodingJobUnit>,
      { find: jest.fn().mockResolvedValue([discussionResult]) } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn().mockResolvedValue([{ id: 2, username: 'manager1' }]) } as unknown as Repository<User>,
      {} as CodingListService,
      {
        resolveExclusionsForQueries: jest.fn().mockResolvedValue({
          globalIgnoredUnits: [],
          ignoredBooklets: [],
          testletIgnoredUnits: []
        })
      } as unknown as WorkspaceExclusionService
    );

    const buffer = await service.exportCodingResultsAggregated({
      workspaceId: 7,
      doubleCodingMethod: 'new-row-per-variable',
      includeComments: true,
      coderTrainingIds: [5]
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results')!;
    const headerValues = worksheet.getRow(1).values as unknown[];
    const managerCodeColumn = headerValues.findIndex(value => value === 'manager1 Code');
    const managerScoreColumn = headerValues.findIndex(value => value === 'manager1 Score');
    const managerNoteColumn = headerValues.findIndex(value => value === 'manager1 Note');

    expect(worksheet.getRow(2).getCell(managerCodeColumn).value).toBe('4');
    expect(worksheet.getRow(2).getCell(managerScoreColumn).value).toBeNull();
    expect(worksheet.getRow(2).getCell(managerNoteColumn).value).toBe('Stored note');
  });

  it('includes DERIVE_ERROR job-only variables in the active manual-only aggregated export', async () => {
    const createQueryBuilder = (rawRows: unknown[] = []) => {
      const qb = {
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
        getRawMany: jest.fn().mockResolvedValue(rawRows)
      };
      return qb;
    };

    const manualJobVariablesQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'DERIVED'
    }]);
    const variableRecordsQuery = createQueryBuilder([{
      unitName: 'UNIT',
      variableId: 'DERIVED',
      bookletName: 'BOOKLET-A'
    }]);
    const manualCodingQuery = createQueryBuilder([{
      personId: '10',
      unitName: 'UNIT',
      variableId: 'DERIVED',
      cju_code: '4',
      coding_issue_option: null,
      code_v1: null,
      code_v2: null,
      code_v3: null,
      notes: null,
      username: 'Coder A',
      jobId: '1',
      trainingId: null,
      missingsProfileId: null,
      responseId: '100'
    }]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const responseRepository = {
      createQueryBuilder: jest.fn().mockReturnValueOnce(personResultsQuery)
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(manualJobVariablesQuery)
        .mockReturnValueOnce(variableRecordsQuery)
        .mockReturnValueOnce(manualCodingQuery)
    };
    const codingListService = {
      getCodingListVariables: jest.fn().mockResolvedValue([])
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
      { find: jest.fn().mockResolvedValue([]) } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      codingListService as unknown as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    const buffer = await service.exportCodingResultsAggregated({
      workspaceId: 7,
      doubleCodingMethod: 'most-frequent',
      excludeAutoCoded: true
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results');

    expect(statusStringToNumber('DERIVE_ERROR')).not.toBeNull();
    expect(codingListService.getCodingListVariables).toHaveBeenCalledWith(7);
    expect(manualJobVariablesQuery.andWhere).toHaveBeenCalledWith('cj.training_id IS NULL');
    expect(variableRecordsQuery.andWhere).toHaveBeenCalledWith('cj.training_id IS NULL');
    expect(manualCodingQuery.andWhere).toHaveBeenCalledWith('cj.training_id IS NULL');
    expect(worksheet?.getRow(1).getCell(4).value).toBe('UNIT_DERIVED');
    expect(worksheet?.getRow(1).getCell(5).value).toBeNull();
    expect(worksheet?.getRow(2).getCell(4).value).toBe('4');
  });

  it('includes selected training job variables in the manual-only aggregated export', async () => {
    const trainingOnlyVariable = {
      unitName: 'TRAINING_UNIT',
      // Keep an id ending in 0 because these can be absent from the coding-list-derived manual set.
      variableId: '10'
    };
    const createQueryBuilder = (rawRows: unknown[] = []) => {
      const qb = {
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
        getRawMany: jest.fn().mockResolvedValue(rawRows)
      };
      return qb;
    };

    const manualJobVariablesQuery = createQueryBuilder([{
      unitName: trainingOnlyVariable.unitName,
      variableId: trainingOnlyVariable.variableId
    }]);
    const variableRecordsQuery = createQueryBuilder([{
      unitName: trainingOnlyVariable.unitName,
      variableId: trainingOnlyVariable.variableId,
      bookletName: 'BOOKLET-A'
    }]);
    const manualCodingQuery = createQueryBuilder([{
      personId: '10',
      unitName: trainingOnlyVariable.unitName,
      variableId: trainingOnlyVariable.variableId,
      cju_code: '1',
      coding_issue_option: null,
      code_v1: null,
      code_v2: null,
      code_v3: null,
      notes: null,
      username: 'Coder A',
      jobId: '1',
      trainingId: '21',
      missingsProfileId: null,
      responseId: '100'
    }]);
    const personResultsQuery = createQueryBuilder([{
      id: '10',
      login: 'login-a',
      code: 'code-a',
      group: 'group-a',
      bookletName: 'BOOKLET-A'
    }]);
    const responseRepository = {
      createQueryBuilder: jest.fn().mockReturnValueOnce(personResultsQuery)
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn()
        .mockReturnValueOnce(manualJobVariablesQuery)
        .mockReturnValueOnce(variableRecordsQuery)
        .mockReturnValueOnce(manualCodingQuery)
    };
    const codingListService = {
      getCodingListVariables: jest.fn().mockResolvedValue([])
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
      { find: jest.fn().mockResolvedValue([]) } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      codingListService as unknown as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    const buffer = await service.exportCodingResultsAggregated({
      workspaceId: 7,
      doubleCodingMethod: 'most-frequent',
      excludeAutoCoded: true,
      coderTrainingIds: [21]
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Coding Results');

    expect(codingListService.getCodingListVariables).toHaveBeenCalledWith(7);
    expect(manualJobVariablesQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('cj.training_id IN (:...coderTrainingIds)'),
      { coderTrainingIds: [21] }
    );
    expect(manualJobVariablesQuery.andWhere).not.toHaveBeenCalledWith('cj.training_id IS NULL');
    expect(variableRecordsQuery.andWhere).not.toHaveBeenCalledWith('cj.training_id IS NULL');
    expect(manualCodingQuery.andWhere).not.toHaveBeenCalledWith('cj.training_id IS NULL');
    expect(worksheet?.getRow(1).getCell(4).value).toBe('TRAINING_UNIT_10');
    expect(worksheet?.getRow(2).getCell(4).value).toBe('1');
  });
});
