import { Repository } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { ExportValidationResultsService } from './export-validation-results.service';
import { ResponseEntity } from '../../entities/response.entity';
import { ValidationResultDto } from '../../../../../../../api-dto/coding/validation-result.dto';
import { CacheService } from '../../../cache/cache.service';

describe('ExportValidationResultsService', () => {
  let service: ExportValidationResultsService;
  let responseRepository: jest.Mocked<Repository<ResponseEntity>>;
  let cacheService: jest.Mocked<CacheService>;

  beforeEach(() => {
    responseRepository = {
      createQueryBuilder: jest.fn()
    } as unknown as jest.Mocked<Repository<ResponseEntity>>;

    cacheService = {
      getCompleteValidationResults: jest.fn()
    } as unknown as jest.Mocked<CacheService>;

    service = new ExportValidationResultsService(
      responseRepository,
      cacheService
    );
  });

  describe('exportValidationResultsAsExcel', () => {
    const cacheKey = 'validation:v2:1:abc123';
    const combination = {
      unit_key: 'UNIT1',
      login_name: 'user1',
      login_code: 'code1',
      booklet_id: 'BOOK1',
      variable_id: 'VAR1'
    };
    const existing: ValidationResultDto = { status: 'EXISTS', combination };
    const missing: ValidationResultDto = {
      status: 'MISSING',
      combination: { ...combination, unit_key: 'UNIT2', variable_id: 'VAR2' }
    };
    const response = {
      id: 1,
      value: 'response-value',
      status: 3,
      unit: {
        name: 'Unit Name',
        booklet: { person: { id: 100 }, bookletinfo: { name: 'Booklet Name' } }
      }
    };

    function cacheResults(results: ValidationResultDto[]) {
      cacheService.getCompleteValidationResults.mockResolvedValue({
        results,
        metadata: {
          total: results.length,
          missing: results.filter(result => result.status === 'MISSING').length,
          timestamp: Date.now()
        }
      });
    }

    function mockResponse(data: typeof response | null) {
      const queryBuilder = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(data)
      };
      responseRepository.createQueryBuilder.mockReturnValue(
        queryBuilder as unknown as ReturnType<Repository<ResponseEntity>['createQueryBuilder']>
      );
      return queryBuilder;
    }

    async function exportSheet() {
      const result = await service.exportValidationResultsAsExcel(1, cacheKey);
      expect(result).toBeInstanceOf(Buffer);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(result as unknown as Parameters<typeof workbook.xlsx.load>[0]);
      const sheet = workbook.getWorksheet('Validation Results');
      if (!sheet) throw new Error('Missing Validation Results worksheet');
      return sheet;
    }

    it('should throw error for invalid cache key', async () => {
      await expect(
        service.exportValidationResultsAsExcel(1, '')
      ).rejects.toThrow('Invalid cache key provided');
      await expect(
        service.exportValidationResultsAsExcel(1, null as unknown as string)
      ).rejects.toThrow('Invalid cache key provided');
      await expect(
        service.exportValidationResultsAsExcel(1, 123 as unknown as string)
      ).rejects.toThrow('Invalid cache key provided');
    });

    it('should throw error when cache returns null', async () => {
      cacheService.getCompleteValidationResults.mockResolvedValue(null);

      await expect(
        service.exportValidationResultsAsExcel(1, cacheKey)
      ).rejects.toThrow('Could not export validation results as Excel');
      expect(cacheService.getCompleteValidationResults).toHaveBeenCalledWith(cacheKey);
    });

    it('should reject legacy validation cache keys', async () => {
      await expect(
        service.exportValidationResultsAsExcel(1, 'validation:1:abc123')
      ).rejects.toThrow('Invalid validation cache key provided');
      expect(cacheService.getCompleteValidationResults).not.toHaveBeenCalled();
    });

    it('exports just the column headers for an empty cached result', async () => {
      cacheResults([]);

      const sheet = await exportSheet();

      expect(cacheService.getCompleteValidationResults).toHaveBeenCalledWith(cacheKey);
      expect(sheet.rowCount).toBe(1);
      expect(sheet.getRow(1).values).toEqual([
        undefined, 'Status', 'Unit Key', 'Login Name', 'Login Code', 'Booklet ID', 'Variable ID',
        'Response Value', 'Response Status', 'Person ID', 'Unit Name', 'Booklet Name', 'Last Modified', 'Issues'
      ]);
    });

    it('exports mixed results in order and looks up only the existing response', async () => {
      cacheResults([existing, missing]);
      mockResponse(response);

      const sheet = await exportSheet();

      expect(responseRepository.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(sheet.getRow(2).values).toEqual([
        undefined, 'EXISTS', 'UNIT1', 'user1', 'code1', 'BOOK1', 'VAR1',
        'response-value', 3, 100, 'Unit Name', 'Booklet Name', '', ''
      ]);
      expect(sheet.getCell('A3').value).toBe('MISSING');
      expect(sheet.getCell('G3').value).toBe('');
    });

    it('includes the response and issue when only the replay asset is missing', async () => {
      cacheResults([{ ...missing, responseFound: true, issues: ['Replay asset unavailable'] }]);
      mockResponse(response);

      const sheet = await exportSheet();

      expect(sheet.getCell('G2').value).toBe('response-value');
      expect(sheet.getCell('H2').value).toBe(3);
      expect(sheet.getCell('M2').value).toBe('Replay asset unavailable');
    });

    it('exports the issue without a database lookup when no response was found', async () => {
      const issue = 'Keine passende Antwort gefunden.';
      cacheResults([{ ...missing, responseFound: false, issues: [issue] }]);

      const sheet = await exportSheet();

      expect(responseRepository.createQueryBuilder).not.toHaveBeenCalled();
      expect(sheet.getCell('A2').value).toBe('MISSING');
      expect(sheet.getCell('G2').value).toBe('');
      expect(sheet.getCell('M2').value).toBe(issue);
    });

    it('leaves response data blank if the cached response no longer exists', async () => {
      cacheResults([existing]);
      mockResponse(null);

      const sheet = await exportSheet();

      expect(sheet.getCell('A2').value).toBe('EXISTS');
      expect(sheet.getCell('G2').value).toBe('');
      expect(sheet.getCell('H2').value).toBe('');
    });

    it('reports database query errors', async () => {
      cacheResults([existing]);
      responseRepository.createQueryBuilder.mockImplementation(() => {
        throw new Error('Database connection failed');
      });

      await expect(service.exportValidationResultsAsExcel(1, cacheKey))
        .rejects.toThrow('Could not export validation results as Excel');
    });

    it('should query database with correct parameters for EXISTS results', async () => {
      cacheResults([existing]);
      const mockQueryBuilder = mockResponse(response);

      await service.exportValidationResultsAsExcel(1, cacheKey);

      expect(mockQueryBuilder.where).toHaveBeenCalledWith(
        'person.workspace_id = :workspaceId',
        { workspaceId: 1 }
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'person.consider = :consider',
        { consider: true }
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'person.login = :loginName',
        { loginName: 'user1' }
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'person.code = :loginCode',
        { loginCode: 'code1' }
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'bookletinfo.name = :bookletId',
        { bookletId: 'BOOK1' }
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'response.variableid = :variableId',
        { variableId: 'VAR1' }
      );
    });
  });
});
