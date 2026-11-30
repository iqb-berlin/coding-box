import { ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Job } from 'bullmq';
import { WORKSPACE_FILE_METADATA_READER } from '../workspace/workspace-file-metadata-reader.token';
import { WorkspaceFileMetadataService } from '../workspace/workspace-file-metadata.service';
import FileUpload from '../../entities/file_upload.entity';
import { getCodingStatisticsCacheKey, getCodingStatisticsGenerationKey } from './coding-statistics-cache-key.util';
import { CodingStatisticsService } from './coding-statistics.service';
import { ResponseEntity } from '../../entities/response.entity';
import { CacheService } from '../../../cache/cache.service';
import { JobQueueService } from '../../../job-queue/job-queue.service';
import { WorkspaceCoreService } from '../workspace/workspace-core.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';

describe('CodingStatisticsService', () => {
  let service: CodingStatisticsService;
  let mockResponseRepository: jest.Mocked<Repository<ResponseEntity>>;
  let mockCacheService: jest.Mocked<CacheService>;
  let mockJobQueueService: jest.Mocked<JobQueueService>;
  let mockWorkspaceCoreService: jest.Mocked<WorkspaceCoreService>;
  let mockWorkspaceExclusionService: jest.Mocked<WorkspaceExclusionService>;
  let mockWorkspaceFilesService: jest.Mocked<WorkspaceFilesService>;

  const mockFileUploadRepository = {
    find: jest.fn()
  };

  beforeEach(async () => {
    mockResponseRepository = {
      query: jest.fn(),
      manager: {
        getRepository: jest.fn(() => mockFileUploadRepository)
      }
    } as unknown as jest.Mocked<Repository<ResponseEntity>>;

    mockCacheService = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn(),
      publishIfMarkerMatches: jest.fn().mockResolvedValue(true),
      delete: jest.fn(),
      incr: jest.fn().mockResolvedValue(1)
    } as unknown as jest.Mocked<CacheService>;

    mockJobQueueService = {
      getTestPersonCodingJob: jest.fn(),
      getWorkspaceJob: jest.fn(),
      getCodingStatisticsJob: jest.fn(),
      getActiveCodingStatisticsJob: jest.fn().mockResolvedValue(undefined),
      addCodingStatisticsJob: jest.fn(),
      cancelTestPersonCodingJob: jest.fn(),
      deleteTestPersonCodingJob: jest.fn(),
      assertNoDependencyConflicts: jest.fn().mockResolvedValue(undefined)
    } as unknown as jest.Mocked<JobQueueService>;

    mockJobQueueService.getWorkspaceJob.mockImplementation(async (workspaceId, queueName, jobId) => {
      const job = await (queueName === 'test-person-coding' ?
        mockJobQueueService.getTestPersonCodingJob(jobId) :
        mockJobQueueService.getCodingStatisticsJob(jobId));
      return job?.data?.workspaceId === workspaceId ? job as never : null;
    });

    mockWorkspaceCoreService = {
      getIgnoredUnits: jest.fn()
    } as unknown as jest.Mocked<WorkspaceCoreService>;

    mockWorkspaceFilesService = {
      getUnitVariableMap: jest.fn().mockResolvedValue(new Map([
        ['Unit1', new Set(['var1'])]
      ])),
      getDerivedVariableMap: jest.fn().mockResolvedValue(new Map())
    } as unknown as jest.Mocked<WorkspaceFilesService>;

    mockWorkspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    } as unknown as jest.Mocked<WorkspaceExclusionService>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CodingStatisticsService,
        {
          provide: getRepositoryToken(ResponseEntity),
          useValue: mockResponseRepository
        },
        { provide: CacheService, useValue: mockCacheService },
        { provide: JobQueueService, useValue: mockJobQueueService },
        { provide: WorkspaceCoreService, useValue: mockWorkspaceCoreService },
        { provide: WORKSPACE_FILE_METADATA_READER, useValue: mockWorkspaceFilesService },
        {
          provide: WorkspaceExclusionService,
          useValue: mockWorkspaceExclusionService
        }
      ]
    }).compile();

    service = module.get<CodingStatisticsService>(CodingStatisticsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    'timeout exceeded when trying to connect',
    'Connection terminated due to connection timeout'
  ])('retries a cold metadata refresh after %s without caching empty statistics', async message => {
    const entries = new Map<string, unknown>();
    mockCacheService.get.mockImplementation(async <T>(key: string) => (entries.get(key) as T | undefined) ?? null);
    mockCacheService.set.mockImplementation(async (key, value) => {
      entries.set(key, value);
      return true;
    });
    mockCacheService.publishIfMarkerMatches.mockImplementation(async (key, value) => {
      entries.set(key, value);
      return true;
    });
    const timeout = new Error(message);
    mockFileUploadRepository.find.mockRejectedValueOnce(timeout).mockResolvedValueOnce([{
      data: '<Unit><Metadata><Id>Unit1</Id></Metadata><BaseVariables><Variable alias="var1"/></BaseVariables></Unit>'
    }]).mockResolvedValueOnce([]);
    const metadata = new WorkspaceFileMetadataService(
      mockFileUploadRepository as unknown as Repository<FileUpload>, mockCacheService, mockWorkspaceExclusionService
    );
    const statistics = new CodingStatisticsService(
      mockResponseRepository, mockCacheService, mockJobQueueService, mockWorkspaceExclusionService, metadata
    );
    const key = getCodingStatisticsCacheKey(1, 'v1');
    await expect(statistics.getCodingStatistics(1)).rejects.toBe(timeout);
    expect(entries.has(key)).toBe(false);
    expect(mockResponseRepository.query).not.toHaveBeenCalled();

    mockResponseRepository.query.mockResolvedValue([{ statusValue: 5, isDerived: false, count: '7' }]);
    const result = await statistics.getCodingStatistics(1);
    expect(result.totalResponses).toBe(7);
    expect(entries.get(key)).toEqual(result);
  });

  describe('Unit scope for the statistics query', () => {
    it.each(['v1', 'v2', 'v3'] as const)('restricts %s to exact metadata unit names while retaining the pair filter', async version => {
      mockWorkspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
        ['Mixed.Case.xml', new Set(['one', 'two'])],
        ['OTHER', new Set(['one'])]
      ]));
      mockWorkspaceExclusionService.resolveExclusionsForQueries.mockResolvedValue({
        globalIgnoredUnits: ['IGNORED'],
        ignoredBooklets: ['BOOKLET'],
        testletIgnoredUnits: [{ bookletId: 'CONTEXT', unitId: 'HIDDEN' }]
      });
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1, version, true);

      const [sql, parameters] = mockResponseRepository.query.mock.calls[0];
      expect(sql).toContain('unit.name = ANY($10::text[])');
      expect(parameters?.[9]).toEqual(['Mixed.Case.xml', 'OTHER']);
      expect(sql).toContain("(unit.name || E'\\u001F' || response.variableid) = ANY($4::text[])");
      expect(parameters?.[3]).toEqual(['Mixed.Case.xml\u001Fone', 'Mixed.Case.xml\u001Ftwo', 'OTHER\u001Fone']);
    });

    it.each([
      ['UNIT\u001FPART', 'variable'],
      ['UNIT', 'part\u001Fvariable']
    ])('preserves the legacy pair-key semantics for separator-bearing metadata', async (unitName, variableId) => {
      mockWorkspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([[unitName, new Set([variableId])]]));
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1, 'v1', true);

      const [sql, parameters] = mockResponseRepository.query.mock.calls[0];
      expect(sql).not.toContain('unit.name = ANY(');
      expect(parameters?.[3]).toEqual([`${unitName}\u001F${variableId}`]);
    });
  });

  describe('Statistics calculation (v1, v2, v3)', () => {
    beforeEach(() => {
      jest
        .spyOn(
          service as unknown as {
            getUnitVariables: (
              workspaceId: number
            ) => Promise<Record<string, string[]>>;
          },
          'getUnitVariables'
        )
        .mockResolvedValue({ Unit1: ['var1'] });
    });

    it('should calculate statistics for v1 version', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([
        { statusValue: 5, isDerived: false, count: '10' },
        { statusValue: 8, isDerived: false, count: '20' }
      ]);

      const result = await service.getCodingStatistics(1, 'v1');

      expect(result.totalResponses).toBe(30);
      expect(result.baseResponseCount).toBe(30);
      expect(result.derivedResponseCount).toBe(0);
      expect(result.statusCounts).toEqual({ 5: 10, 8: 20 });
      expect(mockCacheService.publishIfMarkerMatches).toHaveBeenCalled();
    });

    it('should calculate statistics for v2 version', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([
        { statusValue: 5, isDerived: false, count: '15' },
        { statusValue: 9, isDerived: false, count: '25' }
      ]);

      const result = await service.getCodingStatistics(1, 'v2');

      expect(result.totalResponses).toBe(40);
      expect(mockCacheService.publishIfMarkerMatches).toHaveBeenCalled();
    });

    it('should calculate statistics for v3 version', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([
        { statusValue: 5, isDerived: false, count: '5' }
      ]);

      const result = await service.getCodingStatistics(1, 'v3');

      expect(result.totalResponses).toBe(5);
    });

    it('should use numeric status_v3 before falling back to effective earlier versions', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1, 'v3');

      const queryCall = mockResponseRepository.query.mock.calls[0];
      expect(queryCall[0]).not.toContain('response.status_v3::smallint');
      expect(queryCall[0]).not.toContain("response.status_v3 ~ '^-?[0-9]+$'");
      expect(queryCall[0]).toContain('COALESCE(response.status_v3');
      expect(queryCall[0]).toContain('response.status_v2 = 8');
      expect(queryCall[0]).toContain('response.status_v2, response.status_v1');
    });

    it('should ignore open manual-coding placeholders in effective v2/v3 status', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1, 'v2');

      const queryCall = mockResponseRepository.query.mock.calls[0];
      expect(queryCall[0]).toContain('FROM coding_job_unit effective_status_cju');
      expect(queryCall[0]).toContain("effective_status_cj.status <> 'results_applied'");
      expect(queryCall[0]).toContain("effective_status_applied_cj.status = 'results_applied'");
      expect(queryCall[0]).toContain('THEN response.status_v1');
    });

    it('should default to v1 when no version specified', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1);

      expect(mockResponseRepository.query).toHaveBeenCalledWith(
        expect.stringContaining('response.status_v1'),
        expect.any(Array)
      );
    });
  });

  describe('Status aggregation', () => {
    beforeEach(() => {
      jest
        .spyOn(
          service as unknown as {
            getUnitVariables: (
              workspaceId: number
            ) => Promise<Record<string, string[]>>;
          },
          'getUnitVariables'
        )
        .mockResolvedValue({ Unit1: ['var1'] });
    });

    it('should aggregate status counts correctly', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([
        { statusValue: 5, isDerived: false, count: '100' },
        { statusValue: 8, isDerived: false, count: '50' },
        { statusValue: 9, isDerived: false, count: '25' }
      ]);

      const result = await service.getCodingStatistics(1);

      expect(result.totalResponses).toBe(175);
      expect(Object.keys(result.statusCounts).length).toBe(3);
    });

    it('should handle NaN counts gracefully', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([
        { statusValue: 5, isDerived: false, count: 'invalid' }
      ]);

      const result = await service.getCodingStatistics(1);

      expect(result.totalResponses).toBe(0);
      expect(result.statusCounts[5]).toBe(0);
    });

    it('should include autocoder-generated responses in derived answer counts', async () => {
      mockCacheService.get.mockResolvedValue(null);
      jest
        .spyOn(
          service as unknown as {
            getUnitVariables: (
              workspaceId: number
            ) => Promise<Record<string, string[]>>;
          },
          'getUnitVariables'
        )
        .mockResolvedValue({ Unit1: ['baseVar', 'derivedVar'] });
      mockWorkspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
        ['Unit1', new Set(['baseVar', 'derivedVar'])]
      ]));
      mockWorkspaceFilesService.getDerivedVariableMap.mockResolvedValue(new Map([
        ['Unit1', new Set(['derivedVar'])]
      ]));
      mockResponseRepository.query.mockResolvedValue([
        { statusValue: 5, isDerived: false, count: '7' },
        { statusValue: 5, isDerived: true, count: '3' },
        { statusValue: 8, isDerived: true, count: '2' }
      ]);

      const result = await service.getCodingStatistics(1);

      expect(result.totalResponses).toBe(12);
      expect(result.baseResponseCount).toBe(7);
      expect(result.derivedResponseCount).toBe(5);
      expect(result.derivedVariableCount).toBe(1);
      expect(result.statusCounts).toEqual({ 5: 10, 8: 2 });
      expect(result.derivedStatusCounts).toEqual({ 5: 3, 8: 2 });
      expect(mockResponseRepository.query).toHaveBeenCalledWith(
        expect.stringContaining('response.is_autocoder_generated = TRUE'),
        expect.arrayContaining([
          expect.arrayContaining(['Unit1\u001FbaseVar', 'Unit1\u001FderivedVar'])
        ])
      );
      expect(mockResponseRepository.query.mock.calls[0][0]).not.toContain(
        'OR response.is_autocoder_generated = TRUE'
      );
    });

    it('should exclude raw response states from statistics totals', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([
        { statusValue: 5, isDerived: false, count: '4' }
      ]);

      const result = await service.getCodingStatistics(1);

      expect(result.totalResponses).toBe(4);
      expect(mockResponseRepository.query.mock.calls[0][0]).toContain(
        '<> ALL($5::smallint[])'
      );
      expect(mockResponseRepository.query.mock.calls[0][1]).toEqual(
        expect.arrayContaining([[0, 1, 2, 3, 10]])
      );
    });
  });

  describe('Cache invalidation', () => {
    it('should invalidate cache for specific version', async () => {
      mockCacheService.delete.mockResolvedValue(true);

      await service.invalidateCache(1, 'v1');

      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v5:1:v1'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v4:1:v1'
      );
    });

    it('should invalidate all versions when no version specified', async () => {
      mockCacheService.delete.mockResolvedValue(true);

      await service.invalidateCache(1);

      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v5:1:v1'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v5:1:v2'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v5:1:v3'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v4:1:v1'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v4:1:v2'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding-statistics:schema-v4:1:v3'
      );
    });

    it('should invalidate incomplete variables cache', async () => {
      mockCacheService.delete.mockResolvedValue(true);

      await expect(service.invalidateIncompleteVariablesCache(1)).resolves.toBe(true);

      expect(mockCacheService.incr).toHaveBeenCalledWith(
        'coding_incomplete_variables_version:1'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding_incomplete_variables_v9:1'
      );
      expect(mockCacheService.delete).toHaveBeenCalledWith(
        'coding_incomplete_variables_scope_v2:1'
      );
    });

    it('reports an incomplete invalidation if the planning cache version could not be incremented', async () => {
      mockCacheService.incr.mockResolvedValueOnce(0);
      mockCacheService.delete.mockResolvedValue(true);

      await expect(service.invalidateIncompleteVariablesCache(1)).resolves.toBe(false);
      expect(mockCacheService.delete).toHaveBeenCalledTimes(2);
    });

    it('should skip cache when skipCache is true', async () => {
      jest
        .spyOn(
          service as unknown as {
            getUnitVariables: (
              workspaceId: number
            ) => Promise<Record<string, string[]>>;
          },
          'getUnitVariables'
        )
        .mockResolvedValue({ Unit1: ['var1'] });
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1, 'v1', true);

      expect(mockCacheService.get).not.toHaveBeenCalledWith(getCodingStatisticsCacheKey(1, 'v1'));
    });
  });

  describe('Version-specific logic', () => {
    beforeEach(() => {
      jest
        .spyOn(
          service as unknown as {
            getUnitVariables: (
              workspaceId: number
            ) => Promise<Record<string, string[]>>;
          },
          'getUnitVariables'
        )
        .mockResolvedValue({ Unit1: ['var1'] });
    });

    it('should use COALESCE for v2 version query', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1, 'v2');

      const queryCall = mockResponseRepository.query.mock.calls[0];
      expect(queryCall[0]).toContain('response.status_v2 = 8');
      expect(queryCall[0]).toContain('COALESCE(response.status_v2, response.status_v1)');
      expect(queryCall[0]).toContain('code_v2');
    });

    it('should use v3 effective status expression', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.getCodingStatistics(1, 'v3');

      const queryCall = mockResponseRepository.query.mock.calls[0];
      expect(queryCall[0]).toContain('COALESCE(response.status_v3');
      expect(queryCall[0]).toContain('code_v2');
    });
  });

  describe('Cache operations', () => {
    it('should return cached statistics when available', async () => {
      const cachedStats = { totalResponses: 100, statusCounts: { 1: 100 } };
      mockCacheService.get.mockResolvedValue(cachedStats);

      const result = await service.getCodingStatistics(1);

      expect(result).toEqual({
        ...cachedStats,
        baseResponseCount: 0,
        derivedResponseCount: 0,
        derivedVariableCount: 0,
        derivedStatusCounts: {}
      });
      expect(mockResponseRepository.query).not.toHaveBeenCalled();
    });
  });

  describe('Unit variable parsing', () => {
    it('should filter out ignored units', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockResponseRepository.query.mockResolvedValueOnce([
        { workspace_id: '1' }
      ]);
      mockWorkspaceExclusionService.resolveExclusionsForQueries.mockResolvedValue({
        globalIgnoredUnits: ['UNIT1'],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      });
      mockWorkspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
        ['Unit1', new Set(['var1'])]
      ]));
      mockWorkspaceFilesService.getDerivedVariableMap.mockResolvedValue(new Map());

      const result = await service.getCodingStatistics(1);

      // When all units are filtered out, returns empty statistics
      expect(result.totalResponses).toBe(0);
      expect(result.statusCounts).toEqual({});
      expect(mockCacheService.publishIfMarkerMatches).toHaveBeenCalled();
    });
  });

  describe('Job management', () => {
    it('should create coding statistics job when no cache exists', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockCacheService.delete.mockResolvedValue(true);
      const mockJob: Partial<Job> = { id: 'job-123' };
      mockJobQueueService.addCodingStatisticsJob.mockResolvedValue(
        mockJob as Job
      );

      const result = await service.createCodingStatisticsJob(1, 'v1');

      expect(result.jobId).toBe('job-123');
      expect(mockCacheService.get).toHaveBeenCalledWith(
        'coding-statistics:schema-v5:1:v1'
      );
      expect(mockJobQueueService.addCodingStatisticsJob).toHaveBeenCalledWith(1, 'v1', undefined, 0);
    });

    it('should return empty jobId when cache exists', async () => {
      mockCacheService.get.mockResolvedValue({
        totalResponses: 100,
        statusCounts: {}
      });

      const result = await service.createCodingStatisticsJob(1, 'v1');

      expect(result.jobId).toBe('');
      expect(result.message).toBe('Using cached coding statistics');
      expect(mockCacheService.get).toHaveBeenCalledWith(
        'coding-statistics:schema-v5:1:v1'
      );
    });

    it('should return an active statistics job for the same workspace and version', async () => {
      mockCacheService.get.mockResolvedValue(null);
      const mockJob: Partial<Job> = { id: 'job-active' };
      mockJobQueueService.getActiveCodingStatisticsJob.mockResolvedValue(
        mockJob as Job
      );

      const result = await service.createCodingStatisticsJob(1, 'v1');

      expect(result).toEqual({
        jobId: 'job-active',
        message: 'Using active coding statistics job'
      });
      expect(mockJobQueueService.assertNoDependencyConflicts)
        .toHaveBeenCalledWith('coding-statistics', 1);
      expect(mockJobQueueService.getActiveCodingStatisticsJob)
        .toHaveBeenCalledWith(1, 'v1', 0);
      expect(
        mockJobQueueService.assertNoDependencyConflicts.mock.invocationCallOrder[0]
      ).toBeLessThan(
        mockJobQueueService.getActiveCodingStatisticsJob.mock.invocationCallOrder[0]
      );
      expect(mockCacheService.delete).not.toHaveBeenCalled();
      expect(mockJobQueueService.addCodingStatisticsJob).not.toHaveBeenCalled();
    });

    it('should not reuse an active statistics job when dependency conflicts exist', async () => {
      mockCacheService.get.mockResolvedValue(null);
      const conflict = new ConflictException('Auto-coding is still active');
      const mockJob: Partial<Job> = { id: 'job-active' };
      mockJobQueueService.assertNoDependencyConflicts.mockRejectedValue(conflict);
      mockJobQueueService.getActiveCodingStatisticsJob.mockResolvedValue(
        mockJob as Job
      );

      await expect(service.createCodingStatisticsJob(1, 'v1'))
        .rejects.toBe(conflict);

      expect(mockJobQueueService.assertNoDependencyConflicts)
        .toHaveBeenCalledWith('coding-statistics', 1);
      expect(mockJobQueueService.getActiveCodingStatisticsJob)
        .not.toHaveBeenCalled();
      expect(mockCacheService.delete).not.toHaveBeenCalled();
      expect(mockJobQueueService.addCodingStatisticsJob).not.toHaveBeenCalled();
    });

    it('should reuse an in-flight statistics job request for the same workspace and version', async () => {
      mockCacheService.get.mockResolvedValue(null);
      mockCacheService.delete.mockResolvedValue(true);
      const mockJob: Partial<Job> = { id: 'job-123' };
      mockJobQueueService.addCodingStatisticsJob.mockResolvedValue(
        mockJob as Job
      );

      const [firstResult, secondResult] = await Promise.all([
        service.createCodingStatisticsJob(1, 'v1'),
        service.createCodingStatisticsJob(1, 'v1')
      ]);

      expect(firstResult).toEqual(secondResult);
      expect(mockCacheService.get.mock.calls.filter(([key]) => key === getCodingStatisticsCacheKey(1, 'v1'))).toHaveLength(1);
      expect(mockJobQueueService.addCodingStatisticsJob).toHaveBeenCalledTimes(1);
    });

    it('starts a new request if the generation changes while an older job is being looked up', async () => {
      let generation = 1;
      mockCacheService.get.mockImplementation(async <T>(key: string) => (
        key === getCodingStatisticsGenerationKey(1) ? generation as T : null
      ));
      let signalLookup!: () => void;
      let releaseLookup!: () => void;
      const started = new Promise<void>(resolve => { signalLookup = resolve; });
      const resume = new Promise<void>(resolve => { releaseLookup = resolve; });
      mockJobQueueService.getActiveCodingStatisticsJob.mockImplementationOnce(async () => {
        signalLookup();
        await resume;
        return { id: 'old' } as Job;
      });
      mockJobQueueService.addCodingStatisticsJob.mockResolvedValue({ id: 'fresh' } as Job);

      const pending = service.createCodingStatisticsJob(1, 'v1');
      await started;
      generation += 1;
      const current = service.createCodingStatisticsJob(1, 'v1');
      releaseLookup();
      await expect(pending).resolves.toMatchObject({ jobId: 'old' });
      await expect(current).resolves.toMatchObject({ jobId: 'fresh' });
      expect(mockJobQueueService.addCodingStatisticsJob).toHaveBeenCalledWith(1, 'v1', undefined, 2);
    });

    it('should read coding statistics job status only from the statistics queue', async () => {
      const mockAutoCodingJob: Partial<Job> = {
        data: { workspaceId: 1 },
        getState: jest.fn().mockResolvedValue('completed'),
        progress: 100,
        updateProgress: jest.fn().mockReturnValue(100)
      };
      const mockStatisticsJob: Partial<Job> = {
        returnvalue: { totalResponses: 12, statusCounts: { 5: 12 } },
        data: { workspaceId: 1 },
        getState: jest.fn().mockResolvedValue('completed'),
        progress: 100,
        updateProgress: jest.fn().mockReturnValue(100)
      };
      const mockStatistics = { totalResponses: 12, statusCounts: { 5: 12 } };

      mockJobQueueService.getTestPersonCodingJob.mockResolvedValue(
        mockAutoCodingJob as Job
      );
      mockJobQueueService.getCodingStatisticsJob.mockResolvedValue(
        mockStatisticsJob as Job
      );

      const result = await service.getCodingStatisticsJobStatus('job-123', 1);

      expect(mockJobQueueService.getTestPersonCodingJob).not.toHaveBeenCalled();
      expect(mockJobQueueService.getCodingStatisticsJob).toHaveBeenCalledWith('job-123');
      expect(result?.result).toEqual(mockStatistics);
    });

    it('should cancel job successfully', async () => {
      const mockJob: Partial<Job> = {
        data: { workspaceId: 1 },
        getState: jest.fn().mockResolvedValue('waiting')
      };
      mockJobQueueService.getTestPersonCodingJob.mockResolvedValue(
        mockJob as Job
      );
      mockJobQueueService.cancelTestPersonCodingJob.mockResolvedValue(true);

      const result = await service.cancelJob('job-123', 1);

      expect(result.success).toBe(true);
    });

    it('should delete job successfully', async () => {
      const mockJob: Partial<Job> = { data: { workspaceId: 1 } };
      mockJobQueueService.getTestPersonCodingJob.mockResolvedValue(
        mockJob as Job
      );
      mockJobQueueService.deleteTestPersonCodingJob.mockResolvedValue(true);

      const result = await service.deleteJob('job-123', 1);

      expect(result.success).toBe(true);
    });
  });

  describe('Workspace job isolation', () => {
    it('ignores a foreign auto-coding job and finds the owned statistics job with the same ID', async () => {
      const foreignJob = {
        data: { workspaceId: 2 },
        getState: jest.fn(),
        progress: 0,
        updateProgress: jest.fn()
      };
      const readForeignProgress = jest.fn(() => 40);
      Object.defineProperty(foreignJob, 'progress', { get: readForeignProgress });
      const ownJob = {
        returnvalue: { totalResponses: 12, statusCounts: {} },
        data: { workspaceId: 1 },
        getState: jest.fn().mockResolvedValue('completed'),
        progress: 100,
        updateProgress: jest.fn().mockReturnValue(100)
      };
      mockJobQueueService.getTestPersonCodingJob.mockResolvedValue(foreignJob as never);
      mockJobQueueService.getCodingStatisticsJob.mockResolvedValue(ownJob as never);

      await expect(service.getJobStatus('17', 1)).resolves.toMatchObject({
        status: 'completed', result: { totalResponses: 12 }
      });
      expect(foreignJob.getState).not.toHaveBeenCalled();
      expect(readForeignProgress).not.toHaveBeenCalled();
      expect(mockJobQueueService.getWorkspaceJob).toHaveBeenCalledWith(1, 'coding-statistics', '17');
    });

    it('does not disclose foreign statistics or mutate foreign auto-coding jobs', async () => {
      const foreignJob = {
        data: { workspaceId: 2 },
        getState: jest.fn(),
        progress: 0,
        updateProgress: jest.fn()
      };
      const readForeignProgress = jest.fn(() => 40);
      Object.defineProperty(foreignJob, 'progress', { get: readForeignProgress });
      mockJobQueueService.getTestPersonCodingJob.mockResolvedValue(foreignJob as never);
      mockJobQueueService.getCodingStatisticsJob.mockResolvedValue(foreignJob as never);

      await expect(service.getJobStatus('17', 1)).resolves.toBeNull();
      await expect(service.getCodingStatisticsJobStatus('17', 1)).resolves.toBeNull();
      await expect(service.cancelJob('17', 1)).resolves.toMatchObject({ success: false });
      await expect(service.deleteJob('17', 1)).resolves.toMatchObject({ success: false });
      expect(foreignJob.getState).not.toHaveBeenCalled();
      expect(readForeignProgress).not.toHaveBeenCalled();
      expect(mockJobQueueService.cancelTestPersonCodingJob).not.toHaveBeenCalled();
      expect(mockJobQueueService.deleteTestPersonCodingJob).not.toHaveBeenCalled();
    });
  });

  describe('Cohens Kappa calculation', () => {
    it('should calculate perfect agreement correctly', () => {
      const coderPairs = [
        {
          coder1Id: 1,
          coder1Name: 'Coder1',
          coder2Id: 2,
          coder2Name: 'Coder2',
          codes: [
            { code1: 1, code2: 1 },
            { code1: 2, code2: 2 }
          ]
        }
      ];

      const result = service.calculateCohensKappa(coderPairs);

      expect(result[0].kappa).toBe(1);
      expect(result[0].agreement).toBe(1);
    });

    it('should match the REQ-002 code-level reference dataset', () => {
      const result = service.calculateCohensKappa([
        {
          coder1Id: 1,
          coder1Name: 'Coder1',
          coder2Id: 2,
          coder2Name: 'Coder2',
          codes: [
            { code1: 0, code2: 0 },
            { code1: 0, code2: 6 },
            { code1: 6, code2: 6 },
            { code1: 8, code2: 9 },
            { code1: 9, code2: 9 },
            { code1: 0, code2: 0 },
            { code1: 6, code2: 0 },
            { code1: 8, code2: 8 },
            { code1: null, code2: 0 }
          ]
        }
      ]);

      expect(result[0].validPairs).toBe(8);
      expect(result[0].totalItems).toBe(9);
      expect(result[0].agreement).toBe(0.625);
      expect(result[0].kappa).toBeCloseTo(0.489362, 6);
      expect(result[0].brennanPredigerKappa).toBe(0.5);
      expect(service.roundKappaCalculationResult(result[0]).kappa).toBe(0.489);
    });

    it('should match the REQ-002 score-level perfect agreement convention', () => {
      const result = service.calculateCohensKappa(
        [
          {
            coder1Id: 1,
            coder1Name: 'Coder1',
            coder2Id: 2,
            coder2Name: 'Coder2',
            codes: [],
            scores: [
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: null, score2: 0 }
            ]
          }
        ],
        'score'
      );

      expect(result[0].validPairs).toBe(8);
      expect(result[0].totalItems).toBe(9);
      expect(result[0].agreement).toBe(1);
      expect(result[0].kappa).toBe(1);
    });

    it('should match the REQ-002 score-level two-category reference dataset', () => {
      const result = service.calculateCohensKappa(
        [
          {
            coder1Id: 1,
            coder1Name: 'Coder1',
            coder2Id: 2,
            coder2Name: 'Coder2',
            codes: [],
            scores: [
              { score1: 1, score2: 1 },
              { score1: 1, score2: 1 },
              { score1: 1, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 0 },
              { score1: 0, score2: 1 },
              { score1: 1, score2: 1 },
              { score1: 0, score2: 0 }
            ]
          }
        ],
        'score'
      );

      expect(result[0].validPairs).toBe(8);
      expect(result[0].agreement).toBe(0.75);
      expect(result[0].kappa).toBe(0.5);
      expect(result[0].brennanPredigerKappa).toBe(0.5);
    });

    it('should handle no valid coding pairs', () => {
      const coderPairs = [
        {
          coder1Id: 1,
          coder1Name: 'Coder1',
          coder2Id: 2,
          coder2Name: 'Coder2',
          codes: [{ code1: null, code2: 1 }]
        }
      ];

      const result = service.calculateCohensKappa(coderPairs);

      expect(result[0].kappa).toBeNull();
      expect(result[0].validPairs).toBe(0);
    });

    it('should interpret kappa values correctly', () => {
      const testCases = [
        {
          codes: [
            { code1: 1, code2: 1 },
            { code1: 1, code2: 2 }
          ],
          expected: 'kappa.slight'
        },
        {
          codes: [
            { code1: 1, code2: 1 },
            { code1: 1, code2: 2 },
            { code1: 2, code2: 2 }
          ],
          expected: 'kappa.fair'
        }
      ];

      testCases.forEach(testCase => {
        const result = service.calculateCohensKappa([
          {
            coder1Id: 1,
            coder1Name: 'C1',
            coder2Id: 2,
            coder2Name: 'C2',
            codes: testCase.codes
          }
        ]);
        expect(result[0].interpretation).toBe(testCase.expected);
      });
    });

    it('should use the updated good and almost perfect kappa boundaries', () => {
      const buildCodes = (
        matchingOnes: number,
        oneVsTwo: number,
        twoVsOne: number,
        matchingTwos: number
      ): Array<{ code1: number; code2: number }> => [
        ...Array.from({ length: matchingOnes }, () => ({ code1: 1, code2: 1 })),
        ...Array.from({ length: oneVsTwo }, () => ({ code1: 1, code2: 2 })),
        ...Array.from({ length: twoVsOne }, () => ({ code1: 2, code2: 1 })),
        ...Array.from({ length: matchingTwos }, () => ({ code1: 2, code2: 2 }))
      ];

      [
        {
          codes: buildCodes(90, 10, 9, 91),
          expectedKappa: 0.81,
          expectedInterpretation: 'kappa.good'
        },
        {
          codes: buildCodes(98, 2, 3, 97),
          expectedKappa: 0.95,
          expectedInterpretation: 'kappa.good'
        },
        {
          codes: buildCodes(99, 1, 1, 99),
          expectedKappa: 0.98,
          expectedInterpretation: 'kappa.almost_perfect'
        }
      ].forEach(testCase => {
        const result = service.calculateCohensKappa([
          {
            coder1Id: 1,
            coder1Name: 'C1',
            coder2Id: 2,
            coder2Name: 'C2',
            codes: testCase.codes
          }
        ]);

        expect(result[0].kappa).toBeCloseTo(testCase.expectedKappa, 10);
        expect(result[0].interpretation).toBe(testCase.expectedInterpretation);
      });
    });

    it('should summarize variable-level kappa and agreement over valid coder pairs', () => {
      const summary = service.calculateKappaVariableSummary([
        {
          kappa: 0.5,
          brennanPredigerKappa: 0.6,
          agreement: 0.8,
          validPairs: 10
        },
        {
          kappa: 0.7,
          brennanPredigerKappa: 0.8,
          agreement: 0.9,
          validPairs: 5
        },
        {
          kappa: null,
          brennanPredigerKappa: null,
          agreement: 0,
          validPairs: 0
        }
      ]);

      expect(summary.meanKappa).toBeCloseTo(0.6, 10);
      expect(summary.meanBrennanPredigerKappa).toBeCloseTo(0.7, 10);
      expect(summary.meanAgreement).toBeCloseTo(0.85, 10);
      expect(summary.validPairCount).toBe(15);
      expect(summary.coderPairCount).toBe(2);
    });

    it('should define empty variable summaries when no coder pair has valid pairs', () => {
      const summary = service.calculateKappaVariableSummary([
        {
          kappa: null,
          agreement: 0,
          validPairs: 0
        }
      ]);

      expect(summary).toEqual({
        meanKappa: null,
        meanBrennanPredigerKappa: null,
        meanAgreement: null,
        validPairCount: 0,
        coderPairCount: 0
      });
    });

    it('should weight variable summaries by valid pairs when requested', () => {
      const summary = service.calculateKappaVariableSummary([
        {
          kappa: 0.5,
          brennanPredigerKappa: 0.6,
          agreement: 0.8,
          validPairs: 10
        },
        {
          kappa: 0.7,
          brennanPredigerKappa: 0.8,
          agreement: 0.9,
          validPairs: 5
        }
      ], true);

      expect(summary.meanKappa).toBeCloseTo(0.566667, 6);
      expect(summary.meanBrennanPredigerKappa).toBeCloseTo(0.666667, 6);
      expect(summary.meanAgreement).toBeCloseTo(0.833333, 6);
    });

    it('should match REQ-002 reference dataset C against irr::kappam.fleiss', () => {
      const result = service.calculateFleissKappa([
        [0, 0, 0],
        [0, 0, 1],
        [0, 1, 1],
        [1, 1, 1],
        [1, 2, 2],
        [2, 2, 2]
      ]);

      expect(result).toEqual({
        fleissKappa: 0.495,
        completeCaseCount: 6,
        raterCount: 3
      });
    });

    it('should match irr::kappam.fleiss and omit incomplete cases listwise', () => {
      const result = service.calculateFleissKappa([
        [1, 1, 1],
        [1, 1, 2],
        [1, 2, 2],
        [2, 2, 2],
        [1, null, 2]
      ]);

      expect(result).toEqual({
        fleissKappa: 0.333,
        completeCaseCount: 4,
        raterCount: 3
      });
    });

    it('should return N/A for Fleiss kappa when no case is complete', () => {
      expect(service.calculateFleissKappa([
        [1, null, 1],
        [null, 2, 2]
      ])).toEqual({
        fleissKappa: null,
        completeCaseCount: 0,
        raterCount: 3
      });
    });

    it('should return N/A for Fleiss kappa with fewer than three raters', () => {
      expect(service.calculateFleissKappa([
        [1, 1],
        [1, 2],
        [null, 2]
      ])).toEqual({
        fleissKappa: null,
        completeCaseCount: 2,
        raterCount: 2
      });
    });
  });

  describe('Application bootstrap', () => {
    it('should preload statistics for all workspaces on bootstrap', async () => {
      mockResponseRepository.query.mockResolvedValue([
        { workspace_id: '1' },
        { workspace_id: '2' }
      ]);
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockFileUploadRepository.find.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.onApplicationBootstrap();

      expect(mockResponseRepository.query).toHaveBeenCalledWith(
        expect.stringContaining('SELECT DISTINCT person.workspace_id'),
        expect.any(Array)
      );
    });
  });

  describe('Error handling', () => {
    it('propagates query failures instead of returning valid-looking empty statistics', async () => {
      mockCacheService.get.mockResolvedValue(null);
      const failure = new Error('DB error');
      mockResponseRepository.query.mockRejectedValue(failure);

      await expect(service.getCodingStatistics(1)).rejects.toBe(failure);
      expect(mockCacheService.publishIfMarkerMatches).not.toHaveBeenCalled();
    });

    it('does not confuse a failed queue read with a missing statistics job', async () => {
      const failure = new Error('Redis unavailable');
      mockJobQueueService.getWorkspaceJob.mockRejectedValue(failure);
      await expect(service.getCodingStatisticsJobStatus('job-123', 1)).rejects.toBe(failure);
    });

    it('should handle null job result', async () => {
      mockJobQueueService.getTestPersonCodingJob.mockResolvedValue(null);
      mockJobQueueService.getCodingStatisticsJob.mockResolvedValue(null);

      const result = await service.getJobStatus('job-123', 1);

      expect(result).toBeNull();
    });
  });

  describe('Refresh statistics', () => {
    it('should refresh statistics by skipping cache', async () => {
      jest
        .spyOn(
          service as unknown as {
            getUnitVariables: (
              workspaceId: number
            ) => Promise<Record<string, string[]>>;
          },
          'getUnitVariables'
        )
        .mockResolvedValue({ Unit1: ['var1'] });
      mockWorkspaceCoreService.getIgnoredUnits.mockResolvedValue([]);
      mockResponseRepository.query.mockResolvedValue([]);

      await service.refreshStatistics(1, 'v1');

      expect(mockCacheService.get).not.toHaveBeenCalledWith(getCodingStatisticsCacheKey(1, 'v1'));
    });
  });
});
