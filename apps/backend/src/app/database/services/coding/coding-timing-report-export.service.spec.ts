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

jest.mock('./coding-list.service', () => ({
  CodingListService: function MockCodingListService() {}
}));
jest.mock('../workspace/workspace-core.service', () => ({
  WorkspaceCoreService: function MockWorkspaceCoreService() {}
}));

describe('Coding time reports', () => {
  it('rejects coding-times export when scoped filters match no coded units', async () => {
    const codingTimesQueryBuilder = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([])
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(codingTimesQueryBuilder)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };

    const service = createCodingExportService({} as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );

    await expect(service.exportCodingTimesReport(
      1,
      false,
      false,
      false,
      undefined,
      [123]
    )).rejects.toThrow('Keine Kodierergebnisse für den gewählten Job-/Training-/Kodierer-Filter');
    expect(codingTimesQueryBuilder.andWhere).toHaveBeenCalledWith('cj.training_id IS NULL');
  });

  it('writes coding-times reports through the streaming file path', async () => {
    const codingTimesQueryBuilder = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([0, 600000, 1200001].map((elapsed, index) => (
        {
          id: index + 1,
          variableId: 'VAR',
          updatedAt: new Date(Date.UTC(2026, 3, 14, 10) + elapsed),
          unitName: 'UNIT',
          bookletName: 'BOOKLET-A',
          coderAssignmentId: 100,
          coderName: 'Coder A'
        }
      )))
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(codingTimesQueryBuilder)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };
    const service = createCodingExportService({} as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-times-export-'));
    const filePath = path.join(tempDir, 'coding-times.xlsx');

    try {
      await service.exportCodingTimesReportToFile({ outputFilePath: filePath, workspaceId: 1 });

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(filePath);
      const worksheet = workbook.getWorksheet('Kodierzeiten-Bericht');

      expect(worksheet?.getRow(1).getCell(1).font?.bold).toBe(true);
      expect(worksheet?.getRow(2).getCell(1).value).toBe('UNIT');
      expect(worksheet?.getRow(2).getCell(2).value).toBe('VAR');
      // Keep exactly ten minutes and discard the interval one millisecond longer.
      expect(worksheet?.getRow(2).getCell(3).value).toBe(600);
      expect(worksheet?.getRow(2).getCell(4).value).toBe(600);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('checks cancellation throughout coding-times raw batch export', async () => {
    const firstBatch = Array.from({ length: 501 }, (_, index) => ({
      id: index + 1,
      variableId: 'VAR',
      updatedAt: new Date(`2026-04-14T10:${String(index % 60).padStart(2, '0')}:00.000Z`),
      unitName: `UNIT_${index}`,
      bookletName: 'BOOKLET-A',
      coderAssignmentId: 100,
      coderName: 'Coder A'
    }));
    const codingTimesQueryBuilder = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(firstBatch)
    };
    const codingJobUnitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(codingTimesQueryBuilder)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };
    const service = createCodingExportService({} as Repository<ResponseEntity>,
      {} as Repository<CodingJob>,
      {} as Repository<CodingJobVariable>,
      codingJobUnitRepository as unknown as Repository<CodingJobUnit>,
      { find: jest.fn() } as unknown as Repository<CoderTrainingDiscussionResult>,
      { findBy: jest.fn() } as unknown as Repository<User>,
      {} as CodingListService,
      workspaceExclusionService as unknown as WorkspaceExclusionService
    );
    const checkCancellation = jest.fn().mockResolvedValue(undefined);

    await service.exportCodingTimesReport(
      1,
      false,
      false,
      false,
      checkCancellation
    );

    expect(codingTimesQueryBuilder.getRawMany).toHaveBeenCalledTimes(1);
    expect(checkCancellation.mock.calls.length).toBeGreaterThan(4);
  });
});
