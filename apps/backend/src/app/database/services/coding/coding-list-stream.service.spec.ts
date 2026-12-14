import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import AdmZip = require('adm-zip');
import { WORKSPACE_FILE_METADATA_READER } from '../workspace/workspace-file-metadata-reader.token';
import { CodingListStreamService } from './coding-list-stream.service';
import { CodingResponseFilterService } from './coding-response-filter.service';
import { CodingItemBuilderService, CodingItemVersionRow } from './coding-item-builder.service';
import { CodingFileCacheService } from './coding-file-cache.service';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import { ResponseEntity } from '../../entities/response.entity';
import { Setting } from '../../entities/setting.entity';
import { CodingReplayAnchorService } from './coding-replay-anchor.service';
import { getManualCodingScopeKey } from '../../utils/manual-coding-scope.util';
import type {
  MissingsProfilesService,
  ResolvedMissingsProfile
} from './missings-profiles.service';

jest.mock('libxmljs2', () => ({}));

describe('CodingListStreamService', () => {
  let service: CodingListStreamService;
  let mockResponseFilterService: jest.Mocked<CodingResponseFilterService>;
  let mockItemBuilderService: jest.Mocked<CodingItemBuilderService>;
  let mockFileCacheService: jest.Mocked<CodingFileCacheService>;
  let mockConfigService: jest.Mocked<ConfigService>;
  let mockReplayAnchorService: jest.Mocked<CodingReplayAnchorService>;
  let mockWorkspaceFilesService: jest.Mocked<WorkspaceFilesService>;
  let mockSettingRepository: { findOne: jest.Mock };

  const createMockResponse = (id: number): ResponseEntity => ({
    id,
    unitid: 1,
    variableid: `var${id}`,
    status: 1,
    value: 'test',
    subform: null,
    status_v1: null,
    code_v1: null,
    score_v1: null,
    status_v2: null,
    code_v2: null,
    score_v2: null,
    status_v3: null,
    code_v3: null,
    score_v3: null,
    unit: {
      id: 1,
      bookletid: 1,
      name: 'unit1',
      alias: 'Unit 1',
      unitLogs: [],
      unitLastStates: [],
      chunks: [],
      responses: [],
      tags: [],
      notes: [],
      booklet: {
        id: 1,
        personid: 1,
        bookletname: 'booklet1',
        infoid: 1,
        lastts: 0,
        firstts: 0,
        sessions: [],
        bookletLogs: [],
        units: [],
        person: {
          id: 1,
          login: 'user1',
          code: 'code1',
          group: 'group1',
          workspace_id: 1
        },
        bookletinfo: { id: 1, name: 'Booklet 1' }
      }
    }
  }) as unknown as ResponseEntity;

  const createMockVersionRow = (id: number): CodingItemVersionRow => ({
    id,
    unitKey: 'unit1',
    unitAlias: 'Unit 1',
    personLogin: 'user1',
    personCode: 'code1',
    personGroup: 'group1',
    bookletName: 'booklet1',
    variableId: `var${id}`,
    value: 'test',
    statusV1: null,
    codeV1: null,
    scoreV1: null,
    statusV2: null,
    codeV2: null,
    scoreV2: null,
    statusV3: null,
    codeV3: null,
    scoreV3: null
  });

  async function* versionedBatches(...batches: CodingItemVersionRow[][]) {
    for (const rows of batches) yield { rows, resolvePage: async () => '1' };
  }

  beforeEach(async () => {
    mockResponseFilterService = {
      getResponsesBatch: jest.fn(),
      readCodingListResponseBatches: jest.fn(() => versionedBatches()),
      getVersionedResponsesBatchRaw: jest.fn(),
      readVersionedResponseBatches: jest.fn(() => versionedBatches()),
      countResponses: jest.fn().mockResolvedValue(0)
    } as unknown as jest.Mocked<CodingResponseFilterService>;

    mockItemBuilderService = {
      buildCodingItem: jest.fn(),
      buildCodingItemFromRow: jest.fn(),
      buildCodingItemWithVersionRow: jest.fn(),
      getHeadersForVersion: jest.fn().mockReturnValue([
        'unit_key',
        'unit_alias',
        'person_login',
        'person_code',
        'person_group',
        'booklet_name',
        'variable_id',
        'variable_page',
        'variable_anchor',
        'value',
        'status_v1',
        'code_v1',
        'score_v1'
      ])
    } as unknown as jest.Mocked<CodingItemBuilderService>;

    mockFileCacheService = {
      clearCaches: jest.fn(),
      loadVoudData: jest.fn()
    } as unknown as jest.Mocked<CodingFileCacheService>;

    mockConfigService = {
      get: jest.fn().mockReturnValue(undefined)
    } as unknown as jest.Mocked<ConfigService>;

    mockReplayAnchorService = {
      getWorkspaceVariableAnchorMaps: jest.fn().mockResolvedValue(new Map()),
      getVariableAnchorMaps: jest.fn().mockResolvedValue(new Map())
    } as unknown as jest.Mocked<CodingReplayAnchorService>;
    mockWorkspaceFilesService = {
      getCoderTrainingRequiredVariableMap: jest.fn().mockResolvedValue(new Map()),
      getUnitVariableMap: jest.fn().mockResolvedValue(new Map()),
      getManualInstructionVariableMap: jest.fn().mockResolvedValue(new Map()),
      getDerivedVariablesBySourceMap: jest.fn().mockResolvedValue(new Map())
    } as unknown as jest.Mocked<WorkspaceFilesService>;
    mockSettingRepository = {
      findOne: jest.fn().mockResolvedValue(null)
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CodingListStreamService,
        {
          provide: CodingResponseFilterService,
          useValue: mockResponseFilterService
        },
        { provide: CodingItemBuilderService, useValue: mockItemBuilderService },
        { provide: CodingFileCacheService, useValue: mockFileCacheService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: CodingReplayAnchorService, useValue: mockReplayAnchorService },
        {
          provide: WORKSPACE_FILE_METADATA_READER,
          useValue: mockWorkspaceFilesService
        },
        { provide: getRepositoryToken(Setting), useValue: mockSettingRepository }
      ]
    }).compile();

    service = module.get<CodingListStreamService>(CodingListStreamService);
    (service as unknown as {
      loadVersionedExportProfile: jest.Mock
    }).loadVersionedExportProfile = jest.fn().mockResolvedValue({
      id: 7,
      label: 'Test',
      byId: new Map(),
      byCode: new Map()
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('Stream creation', () => {
    it('forwards the workspace DERIVE_ERROR scope through CSV, Excel and JSON exports', async () => {
      mockSettingRepository.findOne.mockResolvedValue({
        key: 'workspace-1-include-derive-error-in-manual-coding',
        content: JSON.stringify({ enabled: true })
      });
      mockWorkspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([[
        'UNIT1',
        new Set(['SOURCE_VAR', 'DERIVED_VAR'])
      ]]));
      mockWorkspaceFilesService.getManualInstructionVariableMap.mockResolvedValue(
        new Map([['UNIT1', new Set(['DERIVED_VAR'])]])
      );
      mockWorkspaceFilesService.getDerivedVariablesBySourceMap.mockResolvedValue(
        new Map([[
          getManualCodingScopeKey('UNIT1', 'SOURCE_VAR'),
          new Set(['DERIVED_VAR'])
        ]])
      );

      const expectedFilterOptions = {
        manualCodingCandidatesOnly: true,
        deriveErrorManualCodingPairKeys: ['UNIT1\u001FDERIVED_VAR']
      };
      mockResponseFilterService.getResponsesBatch
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      const csvStream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );
      csvStream.on('data', () => {});
      await new Promise<void>(resolve => {
        csvStream.on('end', resolve);
      });

      await service.getCodingListAsExcel(1, 'token', 'http://server');

      const jsonStream = service.getCodingListJsonStream(
        1,
        'token',
        'http://server'
      );
      await new Promise<void>(resolve => {
        jsonStream.on('end', resolve);
        jsonStream.on('data', () => {});
      });

      expect(mockResponseFilterService.countResponses).toHaveBeenCalledTimes(3);
      expect(mockResponseFilterService.getResponsesBatch).toHaveBeenCalledTimes(2);
      expect(mockResponseFilterService.readCodingListResponseBatches).toHaveBeenCalledWith(1, 500, expectedFilterOptions);
      mockResponseFilterService.countResponses.mock.calls.forEach(call => {
        expect(call).toEqual([1, expectedFilterOptions]);
      });
      mockResponseFilterService.getResponsesBatch.mock.calls.forEach(call => {
        expect(call).toEqual([1, 0, 500, expectedFilterOptions]);
      });
    });

    it('should create CSV stream', async () => {
      mockResponseFilterService.getResponsesBatch.mockResolvedValueOnce([]);

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );

      expect(stream).toBeDefined();
      expect(mockFileCacheService.clearCaches).toHaveBeenCalled();
    });

    it('should create JSON stream', () => {
      const stream = service.getCodingListJsonStream(
        1,
        'token',
        'http://server'
      );

      expect(stream).toBeDefined();
      expect(stream.on).toBeDefined();
      expect(mockFileCacheService.clearCaches).toHaveBeenCalled();
    });

    it('should create versioned CSV stream', async () => {
      const stream = await service.getCodingResultsByVersionCsvStream(
        1,
        'v1',
        1,
        'token',
        'http://server'
      );

      expect(stream).toBeDefined();
      expect(mockFileCacheService.clearCaches).toHaveBeenCalled();
    });

    it('should emit cancellation before reading versioned CSV batches', async () => {
      const cancellationError = new Error('cancelled');
      const checkCancellation = jest.fn(async () => {
        await new Promise(resolve => {
          setImmediate(resolve);
        });
        throw cancellationError;
      });

      const stream = await service.getCodingResultsByVersionCsvStream(
        1,
        'v1',
        1,
        'token',
        'http://server',
        false,
        undefined,
        true,
        false,
        checkCancellation
      );

      await expect(new Promise((resolve, reject) => {
        stream.on('end', resolve);
        stream.on('error', reject);
      })).rejects.toThrow('cancelled');

      expect(mockResponseFilterService.countResponses).not.toHaveBeenCalled();
      expect(mockResponseFilterService.getResponsesBatch).not.toHaveBeenCalled();
      expect(mockResponseFilterService.readVersionedResponseBatches).not.toHaveBeenCalled();
    });

    it('releases the coding list CSV writer when closed while waiting for drain', async () => {
      const responses = Array.from({ length: 250 }, (_, i) => createMockResponse(i + 1));
      mockResponseFilterService.getResponsesBatch.mockResolvedValueOnce(responses).mockResolvedValueOnce([]);
      mockItemBuilderService.buildCodingItem.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        url: 'x'.repeat(4096)
      });
      const stream = await service.getCodingListCsvStream(1, '', '');
      const cleaned = new Promise<void>(resolve => {
        mockFileCacheService.clearCaches.mockImplementationOnce(() => resolve());
      });
      const tick = () => new Promise<void>(resolve => { setImmediate(resolve); });
      for (let i = 0; i < 100 && !stream.writableNeedDrain; i += 1) await tick();
      expect(stream.writableNeedDrain).toBe(true);
      expect(stream.listenerCount('drain')).toBeGreaterThan(0);
      const closed = new Promise<void>(resolve => { stream.once('close', resolve); });
      const built = mockItemBuilderService.buildCodingItem.mock.calls.length;
      stream.destroy();
      await closed;
      await cleaned;
      expect(mockItemBuilderService.buildCodingItem).toHaveBeenCalledTimes(built);
      expect(mockResponseFilterService.getResponsesBatch).toHaveBeenCalledTimes(1);
      expect({
        drainListeners: stream.listenerCount('drain'),
        cacheClears: mockFileCacheService.clearCaches.mock.calls.length
      }).toEqual({ drainListeners: 0, cacheClears: 2 });
    });

    it('closes the batch iterator when the CSV stream closes during backpressure', async () => {
      let closeBatches!: () => void;
      const batchesClosed = new Promise<void>(resolve => { closeBatches = resolve; });
      const rows = Array.from({ length: 250 }, (_, index) => createMockVersionRow(index + 1));
      mockResponseFilterService.readVersionedResponseBatches.mockImplementationOnce(async function* trackBatchClosure() {
        try {
          yield { rows, resolvePage: async () => '1' };
        } finally {
          closeBatches();
        }
      });
      mockItemBuilderService.buildCodingItemWithVersionRow.mockResolvedValue({
        value: 'x'.repeat(4096)
      } as Awaited<ReturnType<CodingItemBuilderService['buildCodingItemWithVersionRow']>>);
      const stream = await service.getCodingResultsByVersionCsvStream(1, 'v1', 1, '', '');

      for (let attempt = 0; attempt < 20 && !stream.writableNeedDrain; attempt += 1) {
        await new Promise(resolve => { setImmediate(resolve); });
      }
      expect(stream.writableNeedDrain).toBe(true);
      expect(stream.listenerCount('drain')).toBeGreaterThan(0);
      const built = mockItemBuilderService.buildCodingItemWithVersionRow.mock.calls.length;
      stream.destroy();
      await batchesClosed;
      expect(mockItemBuilderService.buildCodingItemWithVersionRow).toHaveBeenCalledTimes(built);
      expect(stream.listenerCount('drain')).toBe(0);
    });

    it('should write headers for empty versioned CSV exports', async () => {
      const stream = await service.getCodingResultsByVersionCsvStream(
        1,
        'v1',
        1,
        'token',
        'http://server'
      );
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));

      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      expect(Buffer.concat(chunks).toString()).toBe([
        'unit_key',
        'unit_alias',
        'person_login',
        'person_code',
        'person_group',
        'booklet_name',
        'variable_id',
        'variable_page',
        'variable_anchor',
        'value',
        'status_v1',
        'code_v1',
        'score_v1'
      ].join(';'));
      expect(mockItemBuilderService.getHeadersForVersion).toHaveBeenCalledWith('v1', true);
    });

    it('resolves NOT_REACHED through the selected profile in v1 CSV exports', async () => {
      const profile: ResolvedMissingsProfile = {
        id: 7,
        label: 'Custom',
        byId: new Map([
          ['mir', {
            id: 'mir', label: 'MIR', code: -18, score: 0
          }],
          ['mci', {
            id: 'mci', label: 'MCI', code: -17, score: null
          }],
          ['mbi_mbo', {
            id: 'mbi_mbo', label: 'MBO', code: -19, score: 0
          }],
          ['mnr', {
            id: 'mnr', label: 'MNR', code: -16, score: null
          }],
          ['mbd', {
            id: 'mbd', label: 'MBD', code: -15, score: null
          }]
        ]),
        byCode: new Map()
      };
      const missingsProfilesService = {
        getResolvedMissingsProfileForExport: jest.fn().mockResolvedValue(profile)
      };
      const realItemBuilderService = new CodingItemBuilderService(
        mockFileCacheService,
        mockReplayAnchorService
      );
      const integrationService = new CodingListStreamService(
        mockResponseFilterService,
        realItemBuilderService,
        mockFileCacheService,
        {} as WorkspaceFilesService,
        mockConfigService,
        mockReplayAnchorService,
        missingsProfilesService as unknown as MissingsProfilesService
      );
      mockFileCacheService.loadVoudData.mockResolvedValue(new Map([
        ['var1', '1']
      ]));
      mockResponseFilterService.countResponses.mockResolvedValueOnce(1);
      mockResponseFilterService.readVersionedResponseBatches
        .mockReturnValueOnce(versionedBatches([{
          ...createMockVersionRow(1),
          statusV1: 1
        }]));

      const stream = await integrationService.getCodingResultsByVersionCsvStream(
        1,
        'v1',
        7,
        '',
        'http://server',
        false,
        undefined,
        true,
        false,
        undefined
      );
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));

      await new Promise<void>((resolve, reject) => {
        stream.on('end', resolve);
        stream.on('error', reject);
      });

      expect(missingsProfilesService.getResolvedMissingsProfileForExport)
        .toHaveBeenCalledWith(
          1,
          7,
          ['mir', 'mci', 'mbi_mbo', 'mnr', 'mbd']
        );
      expect(Buffer.concat(chunks).toString()).toContain(
        ';NOT_REACHED;-16;NA'
      );
    });

    it('should include replay URL column in versioned CSV exports when requested', async () => {
      const versionRow = createMockVersionRow(1);
      mockResponseFilterService.readVersionedResponseBatches
        .mockReturnValueOnce(versionedBatches([versionRow]));
      mockItemBuilderService.buildCodingItemWithVersionRow.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        value: 'answer',
        status_v1: 'VALUE_CHANGED',
        code_v1: '',
        score_v1: '',
        url: 'http://server/#/replay/user1@code1@group1@booklet1/unit1/1/var1?auth=token'
      } as never);

      const stream = await service.getCodingResultsByVersionCsvStream(
        1,
        'v1',
        1,
        'token',
        'http://server',
        true
      );
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));

      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      const [header, row] = Buffer.concat(chunks).toString().split('\n');

      expect(header.split(';')).toContain('url');
      expect(row).toContain(
        'http://server/#/replay/user1@code1@group1@booklet1/unit1/1/var1?auth=token'
      );
      expect(mockItemBuilderService.buildCodingItemWithVersionRow).toHaveBeenCalledWith(
        versionRow, {
          version: 'v1',
          authToken: 'token',
          serverUrl: 'http://server',
          workspaceId: 1,
          includeReplayUrls: true,
          includeResponseValues: true,
          includeGeoGebraResponseValues: false,
          variableAnchorMaps: expect.any(Map),
          exportProfile: expect.objectContaining({ id: 7 }),
          snapshotPage: '1'
        }
      );
    });

    it('should pass response value option to versioned CSV item builder', async () => {
      const row = createMockVersionRow(1);
      mockResponseFilterService.readVersionedResponseBatches
        .mockReturnValueOnce(versionedBatches([row]));
      mockItemBuilderService.buildCodingItemWithVersionRow.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        status_v1: 'VALUE_CHANGED',
        code_v1: '',
        score_v1: ''
      } as never);

      const stream = await service.getCodingResultsByVersionCsvStream(
        1,
        'v1',
        1,
        'token',
        'http://server',
        false,
        undefined,
        false
      );
      stream.on('data', () => {});
      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      const versionExportOptions = {
        version: 'v1',
        validCodingVariablesOnly: true,
        givenResponsesOnly: true,
        includePartlyDisplayed: true
      };
      expect(mockResponseFilterService.countResponses).toHaveBeenCalledWith(
        1,
        versionExportOptions
      );
      expect(mockResponseFilterService.readVersionedResponseBatches).toHaveBeenCalledWith(
        1,
        250,
        versionExportOptions,
        false
      );
      expect(mockItemBuilderService.buildCodingItemWithVersionRow).toHaveBeenCalledWith(
        row, {
          version: 'v1',
          authToken: 'token',
          serverUrl: 'http://server',
          workspaceId: 1,
          includeReplayUrls: false,
          includeResponseValues: false,
          includeGeoGebraResponseValues: false,
          variableAnchorMaps: expect.any(Map),
          exportProfile: expect.objectContaining({ id: 7 }),
          snapshotPage: '1'
        }
      );
    });

    it('reports versioned CSV progress based on counted rows', async () => {
      const rows = [
        createMockVersionRow(1),
        createMockVersionRow(2),
        createMockVersionRow(3),
        createMockVersionRow(4)
      ];
      const progressCallback = jest.fn().mockResolvedValue(undefined);
      mockResponseFilterService.countResponses.mockResolvedValueOnce(rows.length);
      mockResponseFilterService.readVersionedResponseBatches
        .mockReturnValueOnce(versionedBatches(rows.slice(0, 2), rows.slice(2)));
      mockItemBuilderService.buildCodingItemWithVersionRow.mockImplementation(async row => ({
        unit_key: row.unitKey,
        unit_alias: row.unitAlias,
        person_login: row.personLogin,
        person_code: row.personCode,
        person_group: row.personGroup,
        booklet_name: row.bookletName,
        variable_id: row.variableId,
        value: row.value,
        status_v1: 'VALUE_CHANGED',
        code_v1: '',
        score_v1: ''
      } as never));

      const stream = await service.getCodingResultsByVersionCsvStream(
        1,
        'v1',
        1,
        'token',
        'http://server',
        false,
        progressCallback
      );
      stream.on('data', () => {});
      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      expect(progressCallback).toHaveBeenNthCalledWith(1, 0, { phase: 'counting' });
      expect(progressCallback).toHaveBeenNthCalledWith(2, 1, {
        phase: 'writing',
        processedRows: 0,
        totalRows: 4
      });
      expect(progressCallback).toHaveBeenNthCalledWith(3, 50, {
        phase: 'writing',
        processedRows: 2,
        totalRows: 4
      });
      expect(progressCallback).toHaveBeenNthCalledWith(4, 99, {
        phase: 'writing',
        processedRows: 4,
        totalRows: 4
      });
      expect(progressCallback).toHaveBeenLastCalledWith(100, {
        phase: 'finalizing',
        processedRows: 4,
        totalRows: 4
      });
    });
  });

  describe('CSV formatting', () => {
    it('should write CSV headers', async () => {
      mockResponseFilterService.getResponsesBatch
        .mockResolvedValueOnce([createMockResponse(1)])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.buildCodingItem.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        url: 'http://test'
      });

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));

      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      const output = Buffer.concat(chunks).toString();
      expect(output).toContain('unit_key;unit_alias');
    });

    it('should format data with semicolon delimiter', async () => {
      const mockItem = {
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        url: 'http://test'
      };
      mockResponseFilterService.getResponsesBatch.mockResolvedValueOnce([
        createMockResponse(1)
      ]);
      mockItemBuilderService.buildCodingItem.mockResolvedValue(mockItem);
      mockResponseFilterService.getResponsesBatch.mockResolvedValueOnce([]);

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));

      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      const output = Buffer.concat(chunks).toString();
      expect(output).toContain(';');
    });
  });

  describe('Excel streaming', () => {
    it('should create an Excel buffer and clear the caches', async () => {
      const result = await service.getCodingListAsExcel(
        1,
        'token',
        'http://server'
      );

      expect(result).toBeInstanceOf(Buffer);
      expect(mockFileCacheService.clearCaches).toHaveBeenCalledTimes(2);
    });

    it('uses the configured batch size for coding-list Excel exports', async () => {
      mockConfigService.get.mockImplementation((key: string) => (
        key === 'EXPORT_CODING_LIST_BATCH_SIZE' ? '37' : undefined
      ));

      await service.getCodingListAsExcel(1, 'token', 'http://server');

      expect(mockResponseFilterService.readCodingListResponseBatches).toHaveBeenCalledWith(
        1,
        37,
        {
          manualCodingCandidatesOnly: true
        }
      );
    });

    it('checks cancellation during large coding-list Excel batches', async () => {
      const responses = Array(51)
        .fill(null)
        .map((_, index) => createMockVersionRow(index + 1));
      const cancellationError = new Error('cancelled');
      const checkCancellation = jest.fn(async () => {
        if (mockItemBuilderService.buildCodingItemFromRow.mock.calls.length >= 50) {
          throw cancellationError;
        }
      });
      mockResponseFilterService.countResponses.mockResolvedValueOnce(responses.length);
      mockResponseFilterService.readCodingListResponseBatches.mockReturnValueOnce(versionedBatches(responses));
      mockItemBuilderService.buildCodingItemFromRow.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        url: 'http://test'
      });

      await expect(service.getCodingListAsExcel(
        1,
        'token',
        'http://server',
        undefined,
        undefined,
        checkCancellation
      )).rejects.toThrow('cancelled');

      expect(mockItemBuilderService.buildCodingItemFromRow).toHaveBeenCalledTimes(50);
    });

    it('should handle versioned Excel export', async () => {
      mockResponseFilterService.getVersionedResponsesBatchRaw.mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'status_v1'
      ]);

      const result = await service.getCodingResultsByVersionAsExcel(
        1,
        'v1',
        1,
        'token',
        'http://server'
      );

      expect(result).toBeInstanceOf(Buffer);
    });

    it('should write versioned Excel exports directly to a file', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-export-'));
      const filePath = path.join(tempDir, 'results.xlsx');
      const row = createMockVersionRow(1);
      mockResponseFilterService.countResponses.mockResolvedValueOnce(1);
      mockResponseFilterService.getVersionedResponsesBatchRaw
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'status_v1'
      ]);
      mockItemBuilderService.buildCodingItemWithVersionRow.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        value: 'answer',
        status_v1: 'VALUE_CHANGED'
      });

      try {
        await service.writeCodingResultsByVersionExcelToFile(
          filePath,
          1,
          'v1',
          1,
          'token',
          'http://server'
        );

        expect(fs.statSync(filePath).size).toBeGreaterThan(0);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.readFile(filePath);
        const worksheet = workbook.getWorksheet('Coding Results');
        expect(worksheet?.getRow(2).getCell(1).value).toBe('unit1');
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('reports direct-to-file versioned Excel row progress', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-export-'));
      const filePath = path.join(tempDir, 'results.xlsx');
      const rows = [
        createMockVersionRow(1),
        createMockVersionRow(2)
      ];
      const progressCallback = jest.fn().mockResolvedValue(undefined);
      mockResponseFilterService.countResponses.mockResolvedValueOnce(rows.length);
      mockResponseFilterService.getVersionedResponsesBatchRaw
        .mockResolvedValueOnce(rows)
        .mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'status_v1'
      ]);
      mockItemBuilderService.buildCodingItemWithVersionRow.mockImplementation(async row => ({
        unit_key: row.unitKey,
        unit_alias: row.unitAlias,
        person_login: row.personLogin,
        person_code: row.personCode,
        person_group: row.personGroup,
        booklet_name: row.bookletName,
        variable_id: row.variableId,
        status_v1: 'VALUE_CHANGED'
      } as never));

      try {
        await service.writeCodingResultsByVersionExcelToFile(
          filePath,
          1,
          'v1',
          1,
          'token',
          'http://server',
          false,
          progressCallback
        );

        expect(progressCallback).toHaveBeenCalledWith(1, {
          phase: 'writing',
          processedRows: 0,
          totalRows: 2
        });
        expect(progressCallback).toHaveBeenCalledWith(99, {
          phase: 'writing',
          processedRows: 2,
          totalRows: 2
        });
        expect(progressCallback).toHaveBeenLastCalledWith(100, {
          phase: 'finalizing',
          processedRows: 2,
          totalRows: 2
        });
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('does not leave an unhandled stream rejection when cancelling direct-to-file versioned Excel exports', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-export-'));
      const filePath = path.join(tempDir, 'results.xlsx');
      const rows = Array(51)
        .fill(null)
        .map((_, index) => createMockVersionRow(index + 1));
      const cancellationError = new Error('cancelled');
      const unhandledRejections: unknown[] = [];
      const unhandledRejectionHandler = (reason: unknown) => {
        unhandledRejections.push(reason);
      };
      let cancellationChecks = 0;
      const checkCancellation = jest.fn(async () => {
        cancellationChecks += 1;
        if (cancellationChecks >= 10) {
          throw cancellationError;
        }
      });

      mockResponseFilterService.countResponses.mockResolvedValueOnce(rows.length);
      mockResponseFilterService.getVersionedResponsesBatchRaw.mockResolvedValueOnce(rows);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'status_v1'
      ]);
      mockItemBuilderService.buildCodingItemWithVersionRow.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        status_v1: 'VALUE_CHANGED'
      });

      process.on('unhandledRejection', unhandledRejectionHandler);
      try {
        await expect(service.writeCodingResultsByVersionExcelToFile(
          filePath,
          1,
          'v1',
          1,
          'token',
          'http://server',
          false,
          undefined,
          true,
          false,
          checkCancellation
        )).rejects.toThrow('cancelled');

        await new Promise(resolve => {
          setImmediate(resolve);
        });
        expect(unhandledRejections).toEqual([]);
      } finally {
        process.off('unhandledRejection', unhandledRejectionHandler);
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('should pass response value option to versioned Excel headers', async () => {
      mockResponseFilterService.getVersionedResponsesBatchRaw.mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'status_v1'
      ]);

      await service.getCodingResultsByVersionAsExcel(
        1,
        'v1',
        1,
        'token',
        'http://server',
        false,
        undefined,
        false
      );

      expect(mockItemBuilderService.getHeadersForVersion).toHaveBeenCalledWith('v1', false);
      expect(mockResponseFilterService.countResponses).toHaveBeenCalledWith(
        1,
        {
          version: 'v1',
          validCodingVariablesOnly: true,
          givenResponsesOnly: true,
          includePartlyDisplayed: true
        }
      );
    });

    it('uses the configured smaller batch size for versioned Excel exports', async () => {
      mockConfigService.get.mockImplementation((key: string) => (
        key === 'EXPORT_VERSIONED_BATCH_SIZE' ? '25' : undefined
      ));
      mockResponseFilterService.getVersionedResponsesBatchRaw.mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'status_v1'
      ]);

      await service.getCodingResultsByVersionAsExcel(
        1,
        'v1',
        1,
        'token',
        'http://server'
      );

      expect(mockResponseFilterService.getVersionedResponsesBatchRaw).toHaveBeenCalledWith(
        1,
        0,
        25,
        {
          version: 'v1',
          validCodingVariablesOnly: true,
          givenResponsesOnly: true,
          includePartlyDisplayed: true
        },
        true
      );
    });

    it('should export GeoGebra values as linked .ggb files in a ZIP package', async () => {
      const geoGebraRow = createMockVersionRow(1);
      const plainRow = createMockVersionRow(2);
      mockResponseFilterService.countResponses.mockResolvedValue(2);
      mockResponseFilterService.getVersionedResponsesBatchRaw
        .mockResolvedValueOnce([geoGebraRow, plainRow])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'unit_alias',
        'person_login',
        'person_code',
        'person_group',
        'booklet_name',
        'variable_id',
        'variable_page',
        'variable_anchor',
        'value',
        'status_v1',
        'code_v1',
        'score_v1'
      ]);
      mockItemBuilderService.buildCodingItemWithVersionRow
        .mockResolvedValueOnce({
          unit_key: 'Unit/1',
          unit_alias: 'Unit 1',
          person_login: 'login',
          person_code: 'code',
          person_group: 'group',
          booklet_name: 'Booklet',
          variable_id: 'Geo:Var',
          variable_page: '1',
          variable_anchor: 'Geo:Var',
          value: 'UEsDBA==',
          status_v1: 'VALUE_CHANGED',
          code_v1: '',
          score_v1: ''
        } as never)
        .mockResolvedValueOnce({
          unit_key: 'Unit 1',
          unit_alias: 'Unit 1',
          person_login: 'login',
          person_code: 'code',
          person_group: 'group',
          booklet_name: 'Booklet',
          variable_id: 'Plain',
          variable_page: '1',
          variable_anchor: 'Plain',
          value: 'plain answer',
          status_v1: 'VALUE_CHANGED',
          code_v1: '',
          score_v1: ''
        } as never);

      const result = await service.getCodingResultsByVersionAsGeoGebraZip(
        1,
        'v1',
        1,
        'token',
        'http://server'
      );

      const zip = new AdmZip(result);
      const entries = zip.getEntries().map(entry => entry.entryName);
      expect(entries).toContain('coding-results-v1.xlsx');
      expect(entries).toContain('geogebra/login__code__Booklet__Unit_1__Geo_Var__response-1.ggb');

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(zip.readFile('coding-results-v1.xlsx')! as unknown as Parameters<typeof workbook.xlsx.load>[0]);
      const worksheet = workbook.getWorksheet('Coding Results')!;
      expect(worksheet.getCell('J2').value).toEqual(expect.objectContaining({
        text: 'login__code__Booklet__Unit_1__Geo_Var__response-1.ggb',
        hyperlink: 'geogebra/login__code__Booklet__Unit_1__Geo_Var__response-1.ggb'
      }));
      expect(worksheet.getCell('J3').value).toBe('plain answer');
    });

    it('should write GeoGebra ZIP exports directly to a file', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'geogebra-export-'));
      const filePath = path.join(tempDir, 'geogebra.zip');
      mockResponseFilterService.countResponses.mockResolvedValue(1);
      mockResponseFilterService.getVersionedResponsesBatchRaw
        .mockResolvedValueOnce([createMockVersionRow(1)])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'unit_alias',
        'person_login',
        'person_code',
        'person_group',
        'booklet_name',
        'variable_id',
        'variable_page',
        'variable_anchor',
        'value',
        'status_v1',
        'code_v1',
        'score_v1'
      ]);
      mockItemBuilderService.buildCodingItemWithVersionRow.mockResolvedValue({
        unit_key: 'Unit/1',
        unit_alias: 'Unit 1',
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'Booklet',
        variable_id: 'Geo:Var',
        variable_page: '1',
        variable_anchor: 'Geo:Var',
        value: 'UEsDBA==',
        status_v1: 'VALUE_CHANGED',
        code_v1: '',
        score_v1: ''
      } as never);

      try {
        await service.writeCodingResultsByVersionGeoGebraZipToFile(
          filePath,
          1,
          'v1',
          1,
          'token',
          'http://server'
        );

        expect(fs.statSync(filePath).size).toBeGreaterThan(0);
        const zip = new AdmZip(filePath);
        const entries = zip.getEntries().map(entry => entry.entryName);
        expect(entries).toContain('coding-results-v1.xlsx');
        expect(entries).toContain('geogebra/login__code__Booklet__Unit_1__Geo_Var__response-1.ggb');
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('should abort GeoGebra ZIP export when configured file count limit is exceeded', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'GEOGEBRA_EXPORT_MAX_FILES') return '1';
        return undefined;
      });
      mockResponseFilterService.countResponses.mockResolvedValue(2);
      mockResponseFilterService.getVersionedResponsesBatchRaw
        .mockResolvedValueOnce([createMockVersionRow(1), createMockVersionRow(2)])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'person_login',
        'person_code',
        'booklet_name',
        'variable_id',
        'value'
      ]);
      mockItemBuilderService.buildCodingItemWithVersionRow
        .mockResolvedValueOnce({
          unit_key: 'Unit 1',
          person_login: 'login',
          person_code: 'code',
          booklet_name: 'Booklet',
          variable_id: 'Geo 1',
          value: 'UEsDBA=='
        } as never)
        .mockResolvedValueOnce({
          unit_key: 'Unit 1',
          person_login: 'login',
          person_code: 'code',
          booklet_name: 'Booklet',
          variable_id: 'Geo 2',
          value: 'UEsDBA=='
        } as never);

      await expect(service.getCodingResultsByVersionAsGeoGebraZip(
        1,
        'v1',
        1,
        'token',
        'http://server'
      )).rejects.toThrow(
        'GeoGebra-ZIP-Export abgebrochen: 2 GeoGebra-Dateien überschreiten das Limit von 1.'
      );
    });

    it('should abort GeoGebra ZIP export when configured byte limit is exceeded', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'GEOGEBRA_EXPORT_MAX_BYTES') return '3';
        return undefined;
      });
      mockResponseFilterService.countResponses.mockResolvedValue(1);
      mockResponseFilterService.getVersionedResponsesBatchRaw
        .mockResolvedValueOnce([createMockVersionRow(1)])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.getHeadersForVersion.mockReturnValue([
        'unit_key',
        'person_login',
        'person_code',
        'booklet_name',
        'variable_id',
        'value'
      ]);
      mockItemBuilderService.buildCodingItemWithVersionRow.mockResolvedValue({
        unit_key: 'Unit 1',
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'Booklet',
        variable_id: 'Geo 1',
        value: 'UEsDBA=='
      } as never);

      await expect(service.getCodingResultsByVersionAsGeoGebraZip(
        1,
        'v1',
        1,
        'token',
        'http://server'
      )).rejects.toThrow(
        'GeoGebra-ZIP-Export abgebrochen: 4 Bytes GeoGebra-Daten überschreiten das Limit von 3 Bytes.'
      );
    });
  });

  describe('Memory efficiency', () => {
    it('should process data in batches', async () => {
      const responses = Array(10)
        .fill(null)
        .map((_, i) => createMockResponse(i + 1));
      mockResponseFilterService.getResponsesBatch
        .mockResolvedValueOnce(responses)
        .mockResolvedValueOnce([]);
      mockItemBuilderService.buildCodingItem.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        url: 'http://test'
      });

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );
      stream.on('data', () => {});
      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      expect(mockResponseFilterService.getResponsesBatch).toHaveBeenCalledTimes(
        2
      );
    });

    it('should load replay anchor maps once per batch and pass them to item builder', async () => {
      const responses = [createMockResponse(1), createMockResponse(2)];
      const variableAnchorMaps = new Map([
        ['unit1', new Map([['var1', 'anchor1']])]
      ]);
      mockResponseFilterService.getResponsesBatch
        .mockResolvedValueOnce(responses)
        .mockResolvedValueOnce([]);
      mockReplayAnchorService.getVariableAnchorMaps.mockResolvedValueOnce(variableAnchorMaps);
      mockItemBuilderService.buildCodingItem.mockResolvedValue({
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'anchor1',
        url: 'http://test'
      });

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );
      stream.on('data', () => {});
      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      expect(mockReplayAnchorService.getVariableAnchorMaps).toHaveBeenCalledTimes(1);
      expect(mockReplayAnchorService.getVariableAnchorMaps).toHaveBeenCalledWith(
        ['unit1'],
        1
      );
      expect(mockItemBuilderService.buildCodingItem).toHaveBeenNthCalledWith(
        1,
        responses[0],
        'token',
        'http://server',
        1,
        variableAnchorMaps
      );
      expect(mockItemBuilderService.buildCodingItem).toHaveBeenNthCalledWith(
        2,
        responses[1],
        'token',
        'http://server',
        1,
        variableAnchorMaps
      );
    });
  });

  describe('Error handling in streams', () => {
    it('should emit error on CSV stream failure', async () => {
      mockResponseFilterService.getResponsesBatch.mockImplementation(
        async () => {
          await new Promise(resolve => {
            setImmediate(resolve);
          });
          throw new Error('DB error');
        }
      );

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );

      const errorPromise = new Promise((_, reject) => {
        stream.on('error', reject);
      });
      stream.on('data', () => {});

      await expect(errorPromise).rejects.toThrow('DB error');
    });

    it('should handle null items from builder', async () => {
      mockResponseFilterService.getResponsesBatch
        .mockResolvedValueOnce([createMockResponse(1)])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.buildCodingItem.mockResolvedValue(null);

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));

      await new Promise(resolve => {
        stream.on('end', resolve);
      });

      const output = Buffer.concat(chunks).toString();
      expect(output).toBe('');
    });

    it('should emit item-building failures and clear caches', async () => {
      mockResponseFilterService.getResponsesBatch
        .mockResolvedValueOnce([createMockResponse(1)])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.buildCodingItem.mockRejectedValue(
        new Error('Build error')
      );

      const stream = await service.getCodingListCsvStream(
        1,
        'token',
        'http://server'
      );
      const failure = new Promise((_, reject) => { stream.on('error', reject); });
      stream.resume();
      await expect(failure).rejects.toThrow('Build error');

      expect(mockFileCacheService.clearCaches).toHaveBeenCalledTimes(2);
    });

    it('should emit error on JSON stream processing failure', async () => {
      mockResponseFilterService.getResponsesBatch.mockRejectedValue(
        new Error('Stream error')
      );

      const stream = service.getCodingListJsonStream(
        1,
        'token',
        'http://server'
      );

      await expect(
        new Promise((_, reject) => {
          stream.on('error', reject);
          stream.on('data', () => {});
        })
      ).rejects.toThrow('Stream error');
    });
  });

  describe('JSON stream', () => {
    it('uses the configured batch size for coding-list JSON exports', async () => {
      mockConfigService.get.mockImplementation((key: string) => (
        key === 'EXPORT_CODING_LIST_BATCH_SIZE' ? '41' : undefined
      ));
      mockResponseFilterService.getResponsesBatch.mockResolvedValueOnce([]);

      const stream = service.getCodingListJsonStream(
        1,
        'token',
        'http://server'
      );

      await new Promise<void>(resolve => {
        stream.on('end', resolve);
        stream.on('data', () => {});
      });

      expect(mockResponseFilterService.getResponsesBatch).toHaveBeenCalledWith(
        1,
        0,
        41,
        {
          manualCodingCandidatesOnly: true
        }
      );
    });

    it('should emit data events', async () => {
      const mockItem = {
        unit_key: 'unit1',
        unit_alias: 'Unit 1',
        person_login: 'user1',
        person_code: 'code1',
        person_group: 'group1',
        booklet_name: 'booklet1',
        variable_id: 'var1',
        variable_page: '1',
        variable_anchor: 'var1',
        url: 'http://test'
      };
      mockResponseFilterService.getResponsesBatch
        .mockResolvedValueOnce([createMockResponse(1)])
        .mockResolvedValueOnce([]);
      mockItemBuilderService.buildCodingItem.mockResolvedValue(mockItem);

      const stream = service.getCodingListJsonStream(
        1,
        'token',
        'http://server'
      );
      const items: unknown[] = [];

      await new Promise<void>(resolve => {
        stream.on('data', item => items.push(item));
        stream.on('end', resolve);
      });

      expect(items.length).toBe(1);
      expect(items[0]).toEqual(mockItem);
    });

    it('should call end listener when complete', async () => {
      mockResponseFilterService.getResponsesBatch.mockResolvedValueOnce([]);

      const stream = service.getCodingListJsonStream(
        1,
        'token',
        'http://server'
      );
      let endCalled = false;

      await new Promise<void>(resolve => {
        stream.on('end', () => {
          endCalled = true;
          resolve();
        });
        stream.on('data', () => {});
      });

      expect(endCalled).toBe(true);
    });
  });
});
