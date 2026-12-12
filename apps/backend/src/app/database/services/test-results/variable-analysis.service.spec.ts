import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { VariableAnalysisOptions } from '../../../../../../../api-dto/coding/variable-analysis-options';
import { VariableAnalysisService } from './variable-analysis.service';
import { VARIABLE_ANALYSIS_RESULT_VERSION } from '../../../admin/variable-analysis/dto/variable-analysis-result.dto';

const createJob = (
  overrides: Partial<{
    id: string;
    data: VariableAnalysisOptions & {
      workspaceId: number;
      unitId?: number;
      variableId?: string;
      cacheKey?: string;
      resultVersion?: number;
    };
    state: string;
    progress: number;
    returnvalue: Record<string, unknown>;
  }> = {}
) => ({
  id: overrides.id || 'job-1',
  data: overrides.data ?? {
    workspaceId: 1,
    unitId: 2,
    variableId: 'VAR',
    cacheKey: 'variable-analysis:1:job-1'
  },
  getState: jest.fn().mockResolvedValue(overrides.state || 'completed'),
  progress: overrides.progress ?? 100,
  updateProgress: jest.fn().mockResolvedValue(overrides.progress ?? 100),
  failedReason: undefined,
  timestamp: 1000,
  finishedOn: 2000,
  returnvalue: 'returnvalue' in overrides && !overrides.returnvalue ? undefined : {
    resultVersion: VARIABLE_ANALYSIS_RESULT_VERSION,
    ...(overrides.returnvalue ?? {
      cacheKey: 'variable-analysis:1:job-1',
      workspaceId: 1,
      total: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    })
  }
});

describe('VariableAnalysisService', () => {
  let jobQueueService: Record<string, jest.Mock>;
  let cacheService: Record<string, jest.Mock>;
  let service: VariableAnalysisService;

  beforeEach(() => {
    jobQueueService = {
      addVariableAnalysisJob: jest.fn(),
      getVariableAnalysisJob: jest.fn(),
      getVariableAnalysisJobs: jest.fn(),
      deleteVariableAnalysisJob: jest.fn(),
      cancelVariableAnalysisJob: jest.fn(),
      deleteVariableAnalysisJobs: jest.fn()
    };
    cacheService = {
      get: jest.fn(),
      delete: jest.fn()
    };
    service = new VariableAnalysisService(
      jobQueueService as never,
      cacheService as never
    );
    jest
      .spyOn(
        (service as unknown as { logger: { log: jest.Mock } }).logger,
        'log'
      )
      .mockImplementation(jest.fn());
  });

  it.each(['active', 'waiting', 'failed'])('rejects results of a %s job with a client error', async state => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({ state }));
    await expect(service.getAnalysisResults('job-1', 1)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getAnalysisResultsPage('job-1', 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(cacheService.get).not.toHaveBeenCalled();
  });

  it('serves the result when the job completes between loading the job and checking its state', async () => {
    const data = { workspaceId: 1 };
    const activeJob = { ...createJob({ data, state: 'active' }), returnvalue: null };
    const completedJob = createJob({ data });
    let completed = false;
    activeJob.getState.mockImplementationOnce(async () => {
      completed = true;
      return 'completed';
    });
    jobQueueService.getVariableAnalysisJob.mockImplementation(async () => (
      completed ? completedJob : activeJob
    ));
    cacheService.get.mockResolvedValue({
      variableCombos: [{ unitId: 2, unitName: 'UNIT', variableId: 'VAR' }],
      frequencies: {
        '2:VAR': [{
          value: '', count: 2, isEmptyValue: true, percentage: 100
        }]
      },
      total: 1
    });

    await expect(service.getAnalysisResultsPage('job-1', 1)).resolves.toMatchObject({
      rows: [expect.objectContaining({
        variableId: 'VAR', value: '', count: 2, isEmptyValue: true
      })]
    });
  });

  it.each([
    ...[undefined, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map(resultVersion => ({ resultVersion, analysisMode: undefined })),
    { resultVersion: 12, analysisMode: 'values' as const },
    { resultVersion: 13, analysisMode: 'values' as const },
    { resultVersion: 14, analysisMode: 'values' as const },
    { resultVersion: 15, analysisMode: 'values' as const },
    { resultVersion: 16, analysisMode: 'values' as const },
    { resultVersion: 11, analysisMode: 'codes' as const }
  ].flatMap(({ resultVersion, analysisMode }) => ([
    'getAnalysisResults', 'getAnalysisResultsPage', 'exportAnalysisResultsAsCsv', 'exportAnalysisResultsAsXlsx'
  ] as const).map(method => ({ method, resultVersion, analysisMode }))))('$method requires recalculation of version $resultVersion in mode $analysisMode', async ({
    method, resultVersion, analysisMode
  }) => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1, analysisMode, resultVersion: VARIABLE_ANALYSIS_RESULT_VERSION },
      returnvalue: { resultVersion }
    }));
    await expect(service[method]('job-1', 1)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'VARIABLE_ANALYSIS_OUTDATED' })
    });
    expect(cacheService.get).not.toHaveBeenCalled();
  });

  it.each(['direct', 'chunked'])('keeps multiple-response empty rows in %s pages and both exports', async storage => {
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'MULTI',
        totalCount: 3,
        validCount: 2,
        invalidCount: 1,
        emptyCount: 1,
        distinctValueCount: 3
      },
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'ONLY_EMPTY',
        totalCount: 2,
        validCount: 0,
        invalidCount: 2,
        emptyCount: 2,
        distinctValueCount: 1
      }
    ];
    const frequencies = {
      '1:MULTI': [
        {
          value: 'B', count: 2, validOccurrenceCount: 2, percentage: 200 / 3
        },
        {
          value: 'A', count: 1, validOccurrenceCount: 1, percentage: 100 / 3
        },
        {
          value: '', count: 1, validOccurrenceCount: 0, percentage: 100 / 3
        }
      ],
      '1:ONLY_EMPTY': [{
        value: '', count: 2, validOccurrenceCount: 0, percentage: 100
      }]
    };
    const result = { variableCombos, frequencies, total: 2 };
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 2, variableComboChunks: 1, frequencyChunks: 1
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation((key: string) => {
      if (key.endsWith(':variable-combos:0')) return Promise.resolve(variableCombos);
      if (key.endsWith(':frequencies:0')) return Promise.resolve(Object.entries(frequencies));
      return Promise.resolve(storage === 'chunked' ? manifest : result);
    });

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      search: 'MULTI', pageSize: 1, sortBy: 'value', sortDirection: 'asc'
    });
    expect(page.rows).toEqual([expect.objectContaining({
      value: '',
      count: 1,
      validOccurrenceCount: 0,
      totalCount: 3,
      validCount: 2,
      emptyCount: 1,
      percentageValid: 0,
      hiddenValueCount: 0
    })]);
    expect(page.rows![0].isSchemaOnly).not.toBe(true);
    const filtered = await service.getAnalysisResultsPage('job-1', 1, { onlyEmpty: true });
    expect(filtered.rows?.filter(row => row.value === '')).toEqual(expect.arrayContaining([
      expect.objectContaining({ variableId: 'MULTI', count: 1 }),
      expect.objectContaining({
        variableId: 'ONLY_EMPTY', count: 2, percentageTotal: 100, percentageValid: null
      })
    ]));

    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [headers, ...rows] = csv.split(/\r?\n/).map(line => line.split(';'));
    const emptyRows = rows.filter(row => row[headers.indexOf('Wert ist leer')] === 'ja');
    expect(emptyRows.map(row => [
      row[headers.indexOf('Variablen-ID')], row[headers.indexOf('Anzahl Antworten')],
      row[headers.indexOf('Anzahl gültiger Antworten')], row[headers.indexOf('Anteil gültig (%)')]
    ])).toEqual([['MULTI', '1', '0', '0'], ['ONLY_EMPTY', '2', '0', '']]);

    const bytes = await service.exportAnalysisResultsAsXlsx('job-1', 1);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet('Antwortwerte')!;
    const xlsxHeaders = sheet.getRow(1).values as string[];
    const xlsxEmptyRows = sheet.getRows(2, 4)!.filter(row => row.getCell(xlsxHeaders.indexOf('Wert ist leer')).value === 'ja');
    expect(xlsxEmptyRows.map(row => row.getCell(xlsxHeaders.indexOf('Anzahl Antworten')).value)).toEqual([1, 2]);
    expect(xlsxEmptyRows.map(row => row.getCell(xlsxHeaders.indexOf('Anzahl gültiger Antworten')).value)).toEqual([0, 0]);
  });

  it.each(['direct', 'chunked'])('preserves animal answer counts, scores and schema origin in %s results and exports', async storage => {
    const result = {
      variableCombos: [{
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'VAR',
        totalCount: 3,
        validCount: 3,
        emptyCount: 0,
        distinctValueCount: 2
      }],
      frequencies: {
        '1:VAR': [
          {
            variableId: 'VAR', value: 'Hai', count: 2, validOccurrenceCount: 2, percentage: 200 / 3, score: 1, code: 1, schemaOrder: 0, isFromSchema: true, schemaMatch: 'rule'
          },
          {
            variableId: 'VAR', value: 'Elefant', count: 1, validOccurrenceCount: 1, percentage: 100 / 3, score: 0, code: 0, schemaOrder: 1, isFromSchema: true, schemaMatch: 'fallback'
          },
          {
            variableId: 'VAR', value: 'Zebra', count: 0, validOccurrenceCount: 0, percentage: 0, score: 0, code: 0, schemaOrder: 2, isFromSchema: true, schemaMatch: 'rule', isSchemaOnly: true, isSchemaSupplemental: true
          }
        ]
      },
      total: 1
    };
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 1, variableComboChunks: 1, frequencyChunks: 1
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation((key: string) => {
      if (key.endsWith(':variable-combos:0')) return Promise.resolve(result.variableCombos);
      if (key.endsWith(':frequencies:0')) return Promise.resolve(Object.entries(result.frequencies));
      return Promise.resolve(storage === 'chunked' ? manifest : result);
    });

    const page = await service.getAnalysisResultsPage('job-1', 1);
    expect(page.rows?.map(row => row.value)).toEqual(['Hai', 'Elefant']);
    expect(page.rows?.find(row => row.value === 'Elefant')).toMatchObject({
      count: 1, validOccurrenceCount: 1, score: 0, code: 0, isFromSchema: true, schemaMatch: 'fallback'
    });
    expect(page.frequencies['1:VAR'].map(row => row.schemaMatch)).toEqual(['rule', 'fallback']);
    const withMissing = await service.getAnalysisResultsPage('job-1', 1, { includeSchemaCodes: true });
    expect(withMissing.rows?.find(row => row.value === 'Zebra')).toMatchObject({
      count: 0, score: 0, code: 0, isFromSchema: true, schemaMatch: 'rule'
    });
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    expect(csv).not.toContain('Zebra');
    expect(csv).toContain('Elefant');
    const [header, ...csvRows] = csv.split(/\r?\n/).map(line => line.split(';'));
    const elephant = csvRows.find(row => row[header.indexOf('Antwortwert/Kategorie oder Code')] === 'Elefant')!;
    expect(elephant[header.indexOf('Score')]).toBe('0');
    expect(elephant[header.indexOf('Code')]).toBe('0');
    expect(elephant[header.indexOf('Zuordnung aus Kodierschema')]).toBe('ja');
    expect(csvRows.map(row => row[header.indexOf('Art der Schema-Zuordnung')])).toEqual(['Schema-Regel', 'Restkategorie']);
    const buffer = await service.exportAnalysisResultsAsXlsx('job-1', 1, { includeSchemaCodes: true });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet('Antwortwerte');
    const headers = sheet!.getRow(1).values as string[];
    const zebra = sheet!.getRows(2, 3)!.find(row => row.getCell(headers.indexOf('Antwortwert/Kategorie oder Code')).value === 'Zebra')!;
    expect(zebra.getCell(headers.indexOf('Anzahl Antworten')).value).toBe(0);
    expect(zebra.getCell(headers.indexOf('Score')).value).toBe(0);
    expect(zebra.getCell(headers.indexOf('Zuordnung aus Kodierschema')).value).toBe('ja');
    expect(zebra.getCell(headers.indexOf('Code')).value).toBe(0);
    expect(sheet!.getRows(2, 3)!.map(row => row.getCell(headers.indexOf('Art der Schema-Zuordnung')).value))
      .toEqual(['Schema-Regel', 'Restkategorie', 'Schema-Regel']);
  });

  it.each([
    'getAnalysisResults',
    'getAnalysisResultsPage',
    'exportAnalysisResultsAsCsv',
    'exportAnalysisResultsAsXlsx'
  ] as const)('%s rejects expired cached results with a client error', async method => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockResolvedValue(null);
    await expect(service[method]('job-1', 1)).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    'getAnalysisResults',
    'getAnalysisResultsPage',
    'exportAnalysisResultsAsCsv',
    'exportAnalysisResultsAsXlsx'
  ] as const)('%s rejects completed jobs without results with a client error', async method => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: undefined
    }));
    await expect(service[method]('job-1', 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(cacheService.get).not.toHaveBeenCalled();
  });

  it.each(['waiting', 'prioritized', 'delayed'])('exposes %s jobs as waiting in list and detail', async state => {
    const job = createJob({ state });
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(job);
    jobQueueService.getVariableAnalysisJobs.mockResolvedValue([job]);
    await expect(service.getAnalysisJob(job.id, 1)).resolves.toMatchObject({ status: 'waiting' });
    await expect(service.getAnalysisJobs(1)).resolves.toEqual([expect.objectContaining({ status: 'waiting' })]);
  });

  it('creates jobs unless one is already active', async () => {
    jobQueueService.addVariableAnalysisJob.mockResolvedValueOnce({ id: 'job-1' })
      .mockRejectedValueOnce(new ConflictException());

    await expect(service.createAnalysisJob(1, 2, 'VAR')).resolves.toMatchObject(
      {
        id: 'job-1',
        workspace_id: 1,
        status: 'pending'
      }
    );
    expect(jobQueueService.addVariableAnalysisJob).toHaveBeenCalledWith(
      expect.objectContaining({
        cacheKey: expect.stringMatching(
          /^variable-analysis:1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        )
      })
    );
    expect(jobQueueService.addVariableAnalysisJob.mock.calls[0][0]).not.toHaveProperty('resultVersion');
    await expect(service.createAnalysisJob(1)).rejects.toBeInstanceOf(
      ConflictException
    );
  });

  it('loads jobs, results and validates workspace ownership', async () => {
    const cachedResult = {
      variableCombos: [],
      frequencies: {},
      total: 0
    };
    const job = createJob();
    cacheService.get
      .mockResolvedValueOnce(cachedResult)
      .mockResolvedValueOnce(null);
    jobQueueService.getVariableAnalysisJob
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(createJob({ data: { workspaceId: 2 } }))
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce(createJob({ state: 'active' }))
      .mockResolvedValueOnce(createJob());

    await expect(service.getAnalysisJob('job-1', 1)).resolves.toMatchObject({
      id: 'job-1',
      workspace_id: 1,
      status: 'completed'
    });
    await expect(service.getAnalysisJob('missing', 1)).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(service.getAnalysisJob('wrong', 1)).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(service.getAnalysisResults('job-1', 1)).resolves.toEqual(
      cachedResult
    );
    expect(cacheService.get).toHaveBeenCalledWith('variable-analysis:1:job-1');
    await expect(service.getAnalysisResults('active', 1)).rejects.toThrow(
      'is not completed'
    );
    await expect(service.getAnalysisResults('empty', 1)).rejects.toThrow(
      'has no cached results'
    );
  });

  it('rejects full result loading for chunked cached results', async () => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: {
          cacheKey: 'variable-analysis:1:job-1',
          workspaceId: 1,
          total: 1,
          storage: 'chunked',
          variableComboChunks: 1,
          frequencyChunks: 1,
          storedAt: '2026-05-26T00:00:00.000Z'
        }
      })
    );
    cacheService.get
      .mockResolvedValueOnce({
        storage: 'chunked',
        workspaceId: 1,
        total: 1,
        variableComboChunks: 1,
        frequencyChunks: 1,
        storedAt: '2026-05-26T00:00:00.000Z'
      });

    await expect(service.getAnalysisResults('job-1', 1)).rejects.toThrow(
      'stored in chunks'
    );
  });

  it.each(['variable-combos', 'frequencies'])('rejects partial pages and exports when a later %s block expires', async kind => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation(async (key: string) => {
      if (key.endsWith(`:${kind}:1`)) return null;
      if (key.endsWith(':variable-combos:0')) return [{ unitId: 1, unitName: 'U', variableId: 'v' }];
      if (key.endsWith(':variable-combos:1')) return [];
      if (key.endsWith(':frequencies:0')) return [['1:v', [{ value: 'A', count: 1 }]]];
      return {
        storage: 'chunked', workspaceId: 1, total: 1, variableComboChunks: 2, frequencyChunks: 2
      };
    });

    const expired = { response: expect.objectContaining({ code: 'VARIABLE_ANALYSIS_EXPIRED' }) };
    await expect(service.getAnalysisResultsPage('job-1', 1, {})).rejects.toMatchObject(expired);
    await expect(service.exportAnalysisResultsAsCsv('job-1', 1)).rejects.toMatchObject(expired);
  });

  it('returns one filtered page from chunked cached results', async () => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: {
          cacheKey: 'variable-analysis:1:job-1',
          workspaceId: 1,
          total: 3,
          storage: 'chunked',
          variableComboChunks: 1,
          frequencyChunks: 1,
          storedAt: '2026-05-26T00:00:00.000Z'
        }
      })
    );
    cacheService.get
      .mockResolvedValueOnce({
        storage: 'chunked',
        workspaceId: 1,
        total: 3,
        variableComboChunks: 1,
        frequencyChunks: 1,
        storedAt: '2026-05-26T00:00:00.000Z'
      })
      .mockResolvedValueOnce([
        {
          unitId: 1,
          unitName: 'UNIT_A',
          variableId: 'VAR_EMPTY',
          totalCount: 10,
          emptyCount: 2,
          emptyPercentage: 20,
          distinctValueCount: 2,
          statusCounts: []
        },
        {
          unitId: 2,
          unitName: 'UNIT_B',
          variableId: 'VAR_FULL',
          totalCount: 10,
          emptyCount: 0,
          emptyPercentage: 0,
          distinctValueCount: 1,
          statusCounts: []
        },
        {
          unitId: 3,
          unitName: 'OTHER',
          variableId: 'VAR_EMPTY_2',
          totalCount: 10,
          emptyCount: 1,
          emptyPercentage: 10,
          distinctValueCount: 2,
          statusCounts: []
        }
      ])
      .mockResolvedValueOnce([
        [
          '1:VAR_EMPTY',
          [
            {
              unitId: 1,
              unitName: 'UNIT_A',
              variableId: 'VAR_EMPTY',
              value: '',
              count: 2,
              percentage: 20
            }
          ]
        ],
        [
          '2:VAR_FULL',
          [
            {
              unitId: 2,
              unitName: 'UNIT_B',
              variableId: 'VAR_FULL',
              value: 'x',
              count: 10,
              percentage: 100
            }
          ]
        ],
        [
          '3:VAR_EMPTY_2',
          [
            {
              unitId: 3,
              unitName: 'OTHER',
              variableId: 'VAR_EMPTY_2',
              value: '',
              count: 1,
              percentage: 10
            }
          ]
        ]
      ]);

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        page: 1,
        pageSize: 1,
        search: 'UNIT',
        onlyEmpty: true
      })
    ).resolves.toMatchObject({
      variableCombos: [expect.objectContaining({ unitName: 'UNIT_A' })],
      frequencies: {
        '1:VAR_EMPTY': [expect.objectContaining({ value: '' })]
      },
      total: 1,
      rowTotal: 1,
      rows: [expect.objectContaining({ unitName: 'UNIT_A', value: '' })],
      unfilteredTotal: 3,
      page: 1,
      pageSize: 1,
      totalPages: 1
    });
  });

  it('sorts flattened result rows before paginating', async () => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        data: { workspaceId: 1 },
        returnvalue: {
          variableCombos: [
            {
              unitId: 1,
              unitName: 'UNIT',
              variableId: 'VAR',
              totalCount: 10,
              emptyCount: 0,
              emptyPercentage: 0,
              distinctValueCount: 2,
              statusCounts: []
            }
          ],
          frequencies: {
            '1:VAR': [
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'low',
                count: 2,
                percentage: 20
              },
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'high',
                count: 8,
                percentage: 80
              }
            ]
          },
          total: 1
        }
      })
    );

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        page: 1,
        pageSize: 1,
        sortBy: 'count',
        sortDirection: 'desc'
      })
    ).resolves.toMatchObject({
      rows: [expect.objectContaining({ value: 'high', count: 8 })],
      rowTotal: 2,
      totalPages: 2
    });
  });

  it('keeps missing sort values last when sorting rows descending', async () => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        data: { workspaceId: 1 },
        returnvalue: {
          variableCombos: [
            {
              unitId: 1,
              unitName: 'UNIT',
              variableId: 'VAR',
              totalCount: 3,
              emptyCount: 0,
              emptyPercentage: 0,
              distinctValueCount: 3,
              statusCounts: []
            }
          ],
          frequencies: {
            '1:VAR': [
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'missing',
                count: 1,
                percentage: 33.3
              },
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'alpha',
                label: 'Alpha',
                count: 1,
                percentage: 33.3
              },
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: 'beta',
                label: 'Beta',
                count: 1,
                percentage: 33.3
              }
            ]
          },
          total: 1
        }
      })
    );

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      sortBy: 'label',
      sortDirection: 'desc'
    });

    expect(page.rows?.map(row => row.value)).toEqual([
      'beta',
      'alpha',
      'missing'
    ]);
  });

  it.each(['direct', 'chunked'])('breaks ties consistently across %s pages, including missing scores', async storage => {
    const combo = {
      unitId: 1, unitName: 'U', variableId: 'v', distinctValueCount: 6, totalCount: 10, validCount: 5
    };
    const variableCombos = [combo];
    const row = {
      variableId: 'v', count: 1, percentage: 10, value: 'A2'
    };
    const frequencies = {
      '1:v': [
        { ...row, value: 'A10', score: null },
        { ...row, score: 2, position: 2 },
        { ...row, value: 'A1', score: 1 },
        { ...row, score: 2, position: 1 },
        {
          ...row, isSchemaOnly: true, count: 0, percentage: 0
        }
      ]
    };
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 1, variableComboChunks: 1, frequencyChunks: 1
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation(async (key: string) => {
      if (key.endsWith(':variable-combos:0')) return variableCombos;
      if (key.endsWith(':frequencies:0')) return Object.entries(frequencies);
      return storage === 'chunked' ? manifest : { variableCombos, frequencies, total: 1 };
    });

    const options = { sortBy: 'score', sortDirection: 'desc', pageSize: 2 };
    const first = await service.getAnalysisResultsPage('job-1', 1, options);
    const second = await service.getAnalysisResultsPage('job-1', 1, { ...options, page: 2 });
    const last = await service.getAnalysisResultsPage('job-1', 1, { ...options, page: 3 });

    expect(first.rows?.map(item => item.position)).toEqual([1, 2]);
    expect(first.rows?.[0]).toMatchObject({ hiddenValueCount: 2, percentageValid: 20 });
    expect(second.rows?.map(item => item.value)).toEqual(['A1', 'A2']);
    expect(second.rows?.[1].isSchemaOnly).toBe(true);
    expect(last.rows?.map(item => item.value)).toEqual(['A10']);
  });

  it('counts hidden variables and schema-only placeholders before filtering a direct result', async () => {
    const variableCombos = ['observed', 'supplement', 'absent'].map(variableId => ({
      unitId: 1, unitName: 'U', variableId
    }));
    const frequency = {
      variableId: 'supplement', value: 'A', count: 0, percentage: 0, isSchemaOnly: true, isSchemaSupplemental: true
    };
    const frequencies = {
      '1:observed': [{ value: 'a', count: 1 }, { value: 'b', count: 2 }],
      '1:supplement': [frequency, { ...frequency, value: 'B' }]
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockResolvedValue({ variableCombos, frequencies, total: 3 });

    const page = await service.getAnalysisResultsPage('job-1', 1, { search: 'observed' });
    expect(page).toMatchObject({
      total: 1, rowTotal: 2, unfilteredTotal: 3, unfilteredRowTotal: 4
    });
    const withSchema = await service.getAnalysisResultsPage('job-1', 1, {
      search: 'absent', includeSchemaCodes: true
    });
    expect(withSchema.unfilteredRowTotal).toBe(5);
    expect(withSchema.rows).toEqual([expect.objectContaining({ variableId: 'absent', isSchemaOnly: true })]);
  });

  it('sorts chunked rows before returning a bounded result page', async () => {
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 2,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT_A',
        variableId: 'VAR_A',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      },
      {
        unitId: 2,
        unitName: 'UNIT_B',
        variableId: 'VAR_B',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:VAR_A',
        [
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'middle',
            count: 5,
            percentage: 50
          },
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'low',
            count: 1,
            percentage: 10
          }
        ]
      ],
      [
        '2:VAR_B',
        [
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'high',
            count: 8,
            percentage: 80
          },
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'lowest',
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      page: 1,
      pageSize: 2,
      sortBy: 'count',
      sortDirection: 'desc'
    });

    expect(page.rows?.map(row => row.value)).toEqual(['high', 'middle']);
    expect(page.rowTotal).toBe(4);
    expect(page.totalPages).toBe(2);
    expect(Object.values(page.frequencies).flat()).toHaveLength(2);
  });

  it('caps the pageable chunked row window for deep sorted pages', async () => {
    Object.defineProperty(service, 'MAX_SORTED_PAGE_WINDOW_ROWS', {
      value: 2
    });
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 2,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT_A',
        variableId: 'VAR_A',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      },
      {
        unitId: 2,
        unitName: 'UNIT_B',
        variableId: 'VAR_B',
        totalCount: 10,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 2,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:VAR_A',
        [
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'middle',
            count: 5,
            percentage: 50
          },
          {
            unitId: 1,
            unitName: 'UNIT_A',
            variableId: 'VAR_A',
            value: 'low',
            count: 1,
            percentage: 10
          }
        ]
      ],
      [
        '2:VAR_B',
        [
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'high',
            count: 8,
            percentage: 80
          },
          {
            unitId: 2,
            unitName: 'UNIT_B',
            variableId: 'VAR_B',
            value: 'lowest',
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      page: 3,
      pageSize: 2,
      sortBy: 'count',
      sortDirection: 'desc'
    });

    expect(page.page).toBe(1);
    expect(page.maxPage).toBe(1);
    expect(page.rowTotal).toBe(4);
    expect(page.pageableRowTotal).toBe(2);
    expect(page.totalPages).toBe(1);
    expect(page.rows?.map(row => row.value)).toEqual(['high', 'middle']);
  });

  it.each([true, false])('shows the same filtered counts on screen and in CSV with includeSchemaCodes=%s', async includeSchemaCodes => {
    const combo = {
      unitId: 1, unitName: 'TARGET', variableId: 'v', distinctValueCount: 1, totalCount: 4
    };
    const counted = {
      variableId: 'v', value: 'A', count: 4, percentage: 100
    };
    const supplemental = {
      ...counted, value: 'B', count: 0, percentage: 0, isSchemaOnly: true, isSchemaSupplemental: true
    };
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    cacheService.get.mockImplementation(async (key: string) => {
      if (key.endsWith(':variable-combos:0')) return [{ ...combo, unitId: 2, unitName: 'OTHER' }];
      if (key.endsWith(':variable-combos:1')) return [combo];
      if (key.endsWith(':frequencies:0')) return [['2:v', [{ ...counted, value: 'C' }]]];
      if (key.endsWith(':frequencies:1')) return [['1:v', [counted, supplemental]]];
      return {
        storage: 'chunked', workspaceId: 1, total: 2, variableComboChunks: 2, frequencyChunks: 2
      };
    });

    const filter = { search: 'TARGET', includeSchemaCodes };
    const page = await service.getAnalysisResultsPage('job-1', 1, filter);
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1, filter);
    const [headers, ...rows] = csv.trim().split(/\r?\n/).map(line => line.split(';'));
    const visible = page.rows?.map(row => [row.value, String(row.count)]);
    expect(visible).toEqual(includeSchemaCodes ? [['A', '4'], ['B', '0']] : [['A', '4']]);
    expect(rows.map(row => [
      row[headers.indexOf('Antwortwert/Kategorie oder Code')], row[headers.indexOf('Anzahl Antworten')]
    ])).toEqual(visible);
  });

  it('applies schema code visibility to chunked cached result pages', async () => {
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 1,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'VAR',
        totalCount: 4,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 3,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:VAR',
        [
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'Z',
            count: 2,
            percentage: 50
          },
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'A',
            label: 'Alpha',
            schemaOrder: 0,
            count: 1,
            percentage: 25
          },
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'B',
            label: 'Beta',
            schemaOrder: 1,
            isSchemaOnly: true,
            isSchemaSupplemental: true,
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: manifest
      })
    );
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks)
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        page: 1,
        pageSize: 10
      })
    ).resolves.toMatchObject({
      frequencies: {
        '1:VAR': [
          { value: 'A' },
          { value: 'Z' }
        ]
      }
    });

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        page: 1,
        pageSize: 10,
        includeSchemaCodes: true
      })
    ).resolves.toMatchObject({
      frequencies: {
        '1:VAR': [
          { value: 'A' },
          { value: 'B', count: 0 },
          { value: 'Z' }
        ]
      }
    });
  });

  it('keeps chunked variables visible when default schema filtering leaves no frequency rows', async () => {
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 1,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'MISSING',
        totalCount: 0,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 0,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:MISSING',
        [
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'MISSING',
            value: 'Z',
            label: 'Zed',
            schemaOrder: 0,
            isSchemaOnly: true,
            isSchemaSupplemental: true,
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: manifest
      })
    );
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    const page = await service.getAnalysisResultsPage('job-1', 1, {
      page: 1,
      pageSize: 10
    });

    expect(page).toMatchObject({
      variableCombos: [expect.objectContaining({ variableId: 'MISSING' })],
      frequencies: {
        '1:MISSING': [
          expect.objectContaining({
            value: '',
            count: 0,
            percentage: 0,
            isSchemaOnly: true
          })
        ]
      },
      total: 1,
      rowTotal: 1,
      rows: [
        expect.objectContaining({
          unitName: 'UNIT',
          variableId: 'MISSING',
          value: '',
          count: 0,
          totalCount: 0
        })
      ]
    });
  });

  it('exports filtered chunked cached results as formula-safe CSV', async () => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: {
          cacheKey: 'variable-analysis:1:job-1',
          workspaceId: 1,
          total: 2,
          storage: 'chunked',
          variableComboChunks: 1,
          frequencyChunks: 1,
          storedAt: '2026-05-26T00:00:00.000Z'
        }
      })
    );
    cacheService.get
      .mockResolvedValueOnce({
        storage: 'chunked',
        workspaceId: 1,
        total: 2,
        variableComboChunks: 1,
        frequencyChunks: 1,
        storedAt: '2026-05-26T00:00:00.000Z'
      })
      .mockResolvedValueOnce([
        {
          unitId: 1,
          unitName: '=UNIT',
          variableId: '+VAR',
          totalCount: 10,
          emptyCount: 2,
          emptyPercentage: 20,
          distinctValueCount: 2,
          statusCounts: [
            { status: 3, count: 8, percentage: 80 },
            { status: 8, count: 2, percentage: 20 }
          ]
        },
        {
          unitId: 2,
          unitName: 'OTHER',
          variableId: 'VAR_FULL',
          totalCount: 5,
          emptyCount: 0,
          emptyPercentage: 0,
          distinctValueCount: 1,
          statusCounts: []
        }
      ])
      .mockResolvedValueOnce([
        [
          '1:+VAR',
          [
            {
              unitId: 1,
              unitName: '=UNIT',
              variableId: '+VAR',
              value: '@value',
              count: 8,
              percentage: 80,
              position: 2,
              pointBiserial: 0.42,
              codePbc: 0.5,
              categoryPbc: 0.25
            },
            {
              unitId: 1,
              unitName: '=UNIT',
              variableId: '+VAR',
              value: '',
              count: 2,
              percentage: 20
            }
          ]
        ],
        [
          '2:VAR_FULL',
          [
            {
              unitId: 2,
              unitName: 'OTHER',
              variableId: 'VAR_FULL',
              value: 'x',
              count: 5,
              percentage: 100
            }
          ]
        ]
      ]);

    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1, {
      search: '=UNIT',
      onlyEmpty: true
    });

    expect(csv).toContain('Unit-ID;Unit-Name;Variablen-ID');
    const [headerLine, ...rows] = csv.split(/\r?\n/);
    const headers = headerLine.split(';');
    expect(headers).not.toContain('Punktbiseriale Korrelation');
    expect(headers).not.toContain('Code-PBC');
    expect(headers).not.toContain('Kategorie-PBC');
    const values = rows.find(line => line.includes('@value'))!.split(';');
    expect(values).toHaveLength(headers.length);
    expect(values[headers.indexOf('Antwortposition')]).toBe('2');
    expect(csv).toContain(";'=UNIT;'+VAR;Antwortwerte;");
    expect(csv).toContain(";'@value;");
    expect(csv).toContain('VALUE_CHANGED: 8 (80%)');
    expect(csv).toContain('CODING_INCOMPLETE: 2 (20%)');
    expect(csv).not.toContain('OTHER');
  });

  it('exports variables without visible frequency rows as zero-count rows', async () => {
    const manifest = {
      storage: 'chunked',
      workspaceId: 1,
      total: 1,
      variableComboChunks: 1,
      frequencyChunks: 1,
      storedAt: '2026-05-26T00:00:00.000Z'
    };
    const variableCombos = [
      {
        unitId: 1,
        unitName: 'UNIT',
        variableId: 'MISSING',
        totalCount: 0,
        emptyCount: 0,
        emptyPercentage: 0,
        distinctValueCount: 0,
        statusCounts: []
      }
    ];
    const frequencyChunks = [
      [
        '1:MISSING',
        [
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'MISSING',
            value: 'Z',
            label: 'Zed',
            schemaOrder: 0,
            isSchemaOnly: true,
            isSchemaSupplemental: true,
            count: 0,
            percentage: 0
          }
        ]
      ]
    ];
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        returnvalue: manifest
      })
    );
    cacheService.get
      .mockResolvedValueOnce(manifest)
      .mockResolvedValueOnce(variableCombos)
      .mockResolvedValueOnce(frequencyChunks);

    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const dataLine = csv.split(/\r?\n/).find(line => line.includes('MISSING'));

    expect(dataLine).toBeDefined();
    expect(dataLine).toContain('1;UNIT;MISSING;');
    const headers = csv.split(/\r?\n/)[0].split(';');
    const row = dataLine!.split(';');
    const fields = ['Wert ist leer', 'Anzahl Antworten', 'Anzahl gültiger Antworten', 'Anteil gesamt (%)', 'Anteil gültig (%)', 'Antworten gesamt', 'Antworten gültig', 'Fehlend/ungültig'];
    expect(fields.map(header => row[headers.indexOf(header)])).toEqual(['ja', '0', '0', '0', '', '0', '0', '0']);
  });

  it('exports direct cached results as XLSX with typed numeric columns', async () => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(
      createJob({
        data: { workspaceId: 1 },
        returnvalue: {
          variableCombos: [
            {
              unitId: 1,
              unitName: 'UNIT',
              variableId: 'VAR',
              totalCount: 10,
              validCount: 10,
              invalidCount: 0,
              emptyCount: 0,
              emptyPercentage: 0,
              distinctValueCount: 1,
              statusCounts: [{ status: 5, count: 10, percentage: 100 }]
            }
          ],
          frequencies: {
            '1:VAR': [
              {
                unitId: 1,
                unitName: 'UNIT',
                variableId: 'VAR',
                value: '=kept-as-text',
                count: 10,
                validOccurrenceCount: 10,
                percentage: 100,
                percentageTotal: 100,
                percentageValid: 100,
                position: 2,
                pointBiserial: -0.2,
                codePbc: 0.3,
                categoryPbc: 0.4
              }
            ]
          },
          total: 1
        }
      })
    );

    const xlsx = await service.exportAnalysisResultsAsXlsx('job-1', 1);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const worksheet = workbook.getWorksheet('Antwortwerte');

    expect(worksheet).toBeDefined();
    expect(worksheet?.getRow(1).getCell(1).value).toBe('Unit-ID');
    expect(worksheet?.getRow(2).getCell(2).value).toBe('UNIT');
    const headers = worksheet!.getRow(1).values as string[];
    const cell = (header: string) => worksheet!.getRow(2).getCell(headers.indexOf(header));
    expect(cell('Antwortwert/Kategorie oder Code').value).toBe('=kept-as-text');
    expect(cell('Auswertung').value).toBe('Antwortwerte');
    expect(cell('Anzahl Antworten').value).toBe(10);
    expect(cell('Anzahl gültiger Antworten').value).toBe(10);
    expect(cell('Anteil gesamt (%)').value).toBe(100);
    expect(cell('Anteil gültig (%)').value).toBe(100);
    expect(cell('Antworten gesamt').value).toBe(10);
    expect(cell('Antworten gültig').value).toBe(10);
    expect(cell('Fehlend/ungültig').value).toBe(0);
    expect(headers).not.toContain('Punktbiseriale Korrelation');
    expect(headers).not.toContain('Code-PBC');
    expect(headers).not.toContain('Kategorie-PBC');
    expect(cell('Antwortposition').value).toBe(2);
    expect(worksheet?.getColumn(headers.indexOf('Anteil gesamt (%)')).numFmt).toBe('0.0');
    expect(worksheet?.getColumn(headers.indexOf('Anteil gültig (%)')).numFmt).toBe('0.0');
  });

  it('hides supplemental schema code rows by default and includes them on request', async () => {
    const result = {
      variableCombos: [
        {
          unitId: 1,
          unitName: 'UNIT',
          variableId: 'VAR',
          totalCount: 4,
          emptyCount: 0,
          emptyPercentage: 0,
          distinctValueCount: 3,
          statusCounts: []
        }
      ],
      frequencies: {
        '1:VAR': [
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'Z',
            count: 2,
            percentage: 50
          },
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'A',
            label: 'Alpha',
            schemaOrder: 0,
            count: 1,
            percentage: 25
          },
          {
            unitId: 1,
            unitName: 'UNIT',
            variableId: 'VAR',
            value: 'B',
            label: 'Beta',
            schemaOrder: 1,
            isSchemaOnly: true,
            isSchemaSupplemental: true,
            count: 0,
            percentage: 0
          }
        ]
      },
      total: 1
    };
    jobQueueService.getVariableAnalysisJob
      .mockResolvedValueOnce(createJob({
        data: { workspaceId: 1 },
        returnvalue: result
      }))
      .mockResolvedValueOnce(createJob({
        data: { workspaceId: 1 },
        returnvalue: result
      }));

    await expect(
      service.getAnalysisResultsPage('job-1', 1)
    ).resolves.toMatchObject({
      frequencies: {
        '1:VAR': [
          { value: 'A' },
          { value: 'Z' }
        ]
      }
    });

    await expect(
      service.getAnalysisResultsPage('job-1', 1, {
        includeSchemaCodes: true
      })
    ).resolves.toMatchObject({
      frequencies: {
        '1:VAR': [
          { value: 'A' },
          { value: 'B' },
          { value: 'Z' }
        ]
      }
    });
  });

  it('does not delete a foreign variable analysis job or its cached results', async () => {
    const job = createJob();
    job.data.workspaceId = 2;
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(job);

    await expect(service.deleteJob(1, 'job-1')).resolves.toBe(false);
    expect(jobQueueService.deleteVariableAnalysisJob).not.toHaveBeenCalled();
    expect(cacheService.delete).not.toHaveBeenCalled();
  });

  it('passes workspace ownership to variable analysis cancellation', async () => {
    jobQueueService.cancelVariableAnalysisJob.mockResolvedValue(false);

    await expect(service.cancelJob(1, 'job-1')).resolves.toBe(false);
    expect(jobQueueService.cancelVariableAnalysisJob).toHaveBeenCalledWith('job-1', 1);
  });

  it('lists, deletes and cancels jobs', async () => {
    jobQueueService.getVariableAnalysisJobs.mockResolvedValue([
      createJob({ id: 'newer', state: 'active' }),
      createJob({ id: 'older', state: 'completed' })
    ]);
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob());
    jobQueueService.deleteVariableAnalysisJob.mockResolvedValue(true);
    jobQueueService.cancelVariableAnalysisJob.mockResolvedValue(true);
    jobQueueService.deleteVariableAnalysisJobs.mockResolvedValue(undefined);

    const jobs = await service.getAnalysisJobs(1);
    expect(jobs).toHaveLength(2);
    expect(jobs[0].status).toBe('processing');
    await expect(service.deleteJob(1, 'job-1')).resolves.toBe(true);
    expect(jobQueueService.deleteVariableAnalysisJob).toHaveBeenCalledWith('job-1', 1);
    expect(cacheService.delete).toHaveBeenCalledWith(
      'variable-analysis:1:job-1'
    );
    await expect(service.cancelJob(1, 'job-1')).resolves.toBe(true);
    await expect(service.deleteAllJobs(1)).resolves.toBeUndefined();
  });
  it('persists analysis mode and coding run on creation and job listing', async () => {
    jobQueueService.getVariableAnalysisJobs.mockResolvedValue([]);
    jobQueueService.addVariableAnalysisJob.mockResolvedValue({ id: 'code-job' });
    const result = await service.createAnalysisJob(1, undefined, undefined, { analysisMode: 'codes', codingVersion: 'v3' });
    expect(result).toMatchObject({ analysisMode: 'codes', codingVersion: 'v3' });
    expect(jobQueueService.addVariableAnalysisJob).toHaveBeenCalledWith(expect.objectContaining({ analysisMode: 'codes', codingVersion: 'v3' }));
    jobQueueService.getVariableAnalysisJobs.mockResolvedValue([createJob({ data: { workspaceId: 1, analysisMode: 'codes', codingVersion: 'v3' } as never })]);
    expect(await service.getAnalysisJobs(1)).toEqual([expect.objectContaining({ analysisMode: 'codes', codingVersion: 'v3' })]);
  });

  it.each([{ analysisMode: 'other' }, { analysisMode: 'codes', codingVersion: 'v4' }])('rejects invalid analysis options before queuing a job', async options => {
    await expect(service.createAnalysisJob(1, undefined, undefined, options as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(jobQueueService.addVariableAnalysisJob).not.toHaveBeenCalled();
  });

  it.each([
    { resultVersion: VARIABLE_ANALYSIS_RESULT_VERSION, storage: 'inline' },
    { resultVersion: 12, storage: 'inline' },
    { resultVersion: 12, storage: 'chunked' },
    { resultVersion: 13, storage: 'inline' },
    { resultVersion: 13, storage: 'chunked' },
    { resultVersion: 14, storage: 'inline' },
    { resultVersion: 14, storage: 'chunked' },
    { resultVersion: 15, storage: 'inline' },
    { resultVersion: 15, storage: 'chunked' },
    { resultVersion: 16, storage: 'inline' },
    { resultVersion: 16, storage: 'chunked' }
  ])('opens and exports $storage code results from version $resultVersion', async ({ resultVersion, storage }) => {
    const result = {
      total: 1,
      variableCombos: [{
        unitId: 1, unitName: 'UNIT', variableId: 'VAR', analysisMode: 'codes', codingVersion: 'v2', totalCount: 2, validCount: 1, invalidCount: 1, emptyCount: 0
      }],
      frequencies: {
        '1:VAR': [{
          unitId: 1, unitName: 'UNIT', variableId: 'VAR', value: '0', label: 'Incorrect', score: 0, count: 1, validOccurrenceCount: 1, percentage: 50, percentageTotal: 50, percentageValid: 100
        }]
      }
    };
    const cacheKey = 'variable-analysis:1:job-1';
    const manifest = {
      storage: 'chunked', workspaceId: 1, total: 1, variableComboChunks: 1, frequencyChunks: 1
    };
    const returnvalue = storage === 'chunked' ? { ...manifest, cacheKey } : result;
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1, analysisMode: 'codes', codingVersion: 'v2' },
      returnvalue: { ...returnvalue, resultVersion }
    }));
    if (storage === 'chunked') {
      cacheService.get.mockImplementation(async (key: string) => {
        if (key === cacheKey) return manifest;
        if (key === `${cacheKey}:variable-combos:0`) return result.variableCombos;
        if (key === `${cacheKey}:frequencies:0`) return Object.entries(result.frequencies);
        return undefined;
      });
    } else {
      await expect(service.getAnalysisResults('job-1', 1)).resolves.toMatchObject(result);
    }
    const page = await service.getAnalysisResultsPage('job-1', 1);
    expect(page.rows?.[0]).toMatchObject({
      analysisMode: 'codes', codingVersion: 'v2', value: '0', score: 0, count: 1, invalidCount: 1
    });
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    expect(csv).toContain(';Codes;v2;');
    const [csvHeaders, csvRow] = csv.split(/\r?\n/).map(row => row.split(';'));
    expect(csvRow[csvHeaders.indexOf('Antwortwert/Kategorie oder Code')]).toBe('0');
    expect(csvRow[csvHeaders.indexOf('Score')]).toBe('0');
    expect(csvRow[csvHeaders.indexOf('Art der Schema-Zuordnung')]).toBe('');
    const workbook = new ExcelJS.Workbook();
    const bytes = await service.exportAnalysisResultsAsXlsx('job-1', 1);
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet('Antwortwerte')!;
    const headers = sheet.getRow(1).values as string[];
    expect(sheet.getRow(2).getCell(headers.indexOf('Score')).value).toBe(0);
    expect(sheet.getRow(2).getCell(headers.indexOf('Kodierlauf')).value).toBe('v2');
    expect(sheet.getRow(2).getCell(headers.indexOf('Art der Schema-Zuordnung')).value).toBe('');
  });
  it('keeps regular and intended-incomplete zero codes separate in CSV and XLSX', async () => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{
          unitId: 1,
          unitName: 'UNIT',
          variableId: 'VAR',
          analysisMode: 'codes',
          codingVersion: 'v1',
          totalCount: 3,
          validCount: 3,
          invalidCount: 0,
          emptyCount: 0,
          distinctValueCount: 2
        }],
        frequencies: {
          '1:VAR': [
            {
              variableId: 'VAR', value: '0', label: 'Richtig', score: 1, count: 1, validOccurrenceCount: 1, percentage: 100 / 3
            },
            {
              variableId: 'VAR', value: '0 (INTENDED_INCOMPLETE)', label: 'Unvollständig', score: 0, count: 2, validOccurrenceCount: 2, percentage: 200 / 3
            }
          ]
        }
      }
    }));
    const [headers, ...rows] = (await service.exportAnalysisResultsAsCsv('job-1', 1)).split(/\r?\n/).map(row => row.split(';'));
    const columns = ['Antwortwert/Kategorie oder Code', 'Label', 'Score', 'Anzahl Antworten', 'Anteil gültig (%)'];
    expect(rows.map(row => columns.map(header => row[headers.indexOf(header)]))).toEqual([
      ['0', 'Richtig', '1', '1', '33.3'], ['0 (INTENDED_INCOMPLETE)', 'Unvollständig', '0', '2', '66.7']
    ]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await service.exportAnalysisResultsAsXlsx('job-1', 1) as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet('Antwortwerte')!;
    const xlsxHeaders = sheet.getRow(1).values as string[];
    expect(sheet.getRows(2, 2)?.map(row => columns.map(header => row.getCell(xlsxHeaders.indexOf(header)).value))).toEqual([
      ['0', 'Richtig', 1, 1, 33.3], ['0 (INTENDED_INCOMPLETE)', 'Unvollständig', 0, 2, 66.7]
    ]);
  });

  it.each(['null', 'NULL', ' null '])('preserves the literal answer %s in CSV and XLSX', async value => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{
          unitId: 1, unitName: 'UNIT', variableId: 'VAR', totalCount: 2, validCount: 1, invalidCount: 1, emptyCount: 1
        }],
        frequencies: {
          '1:VAR': [
            {
              variableId: 'VAR', value, count: 1, validOccurrenceCount: 1, percentage: 50, percentageValid: 100
            },
            {
              variableId: 'VAR', value: '', count: 1, validOccurrenceCount: 0, percentage: 50, percentageValid: 0
            }
          ]
        }
      }
    }));
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [header, textRow, emptyRow] = csv.split(/\r?\n/).map(row => row.split(';'));
    expect(textRow[header.indexOf('Wert ist leer')]).toBe('nein');
    expect(textRow[header.indexOf('Anzahl gültiger Antworten')]).toBe('1');
    expect(emptyRow[header.indexOf('Wert ist leer')]).toBe('ja');

    const workbook = new ExcelJS.Workbook();
    const bytes = await service.exportAnalysisResultsAsXlsx('job-1', 1);
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const sheet = workbook.getWorksheet('Antwortwerte')!;
    const headers = sheet.getRow(1).values as string[];
    expect(sheet.getRow(2).getCell(headers.indexOf('Wert ist leer')).value).toBe('nein');
    expect(sheet.getRow(3).getCell(headers.indexOf('Wert ist leer')).value).toBe('ja');
  });

  it.each(['   ', '[ ]', '[false, false]'])('marks the raw empty representation %s as empty in CSV', async value => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{
          unitId: 1, unitName: 'UNIT', variableId: 'VAR', totalCount: 1, validCount: 0, invalidCount: 1, emptyCount: 1
        }],
        frequencies: {
          '1:VAR': [{
            variableId: 'VAR', value, count: 1, validOccurrenceCount: 0, percentage: 100
          }]
        }
      }
    }));
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [header, row] = csv.split(/\r?\n/);
    expect(row.split(';')[header.split(';').indexOf('Wert ist leer')]).toBe('ja');
  });
  it.each(['\u00a0', '[false, false]', ' \t'])('shares summary fallbacks between table and export for %j', async value => {
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: {
        total: 1,
        variableCombos: [{ unitId: 1, unitName: 'UNIT', variableId: 'VAR' }],
        frequencies: {
          '1:VAR': [
            {
              variableId: 'VAR', value, count: 2, percentage: 200 / 3
            },
            {
              variableId: 'VAR', value: 'null', count: 1, percentage: 100 / 3
            }
          ]
        }
      }
    }));
    const page = await service.getAnalysisResultsPage('job-1', 1);
    expect(page.rows?.find(row => row.value === value)).toMatchObject({
      totalCount: 3, emptyCount: 2, validCount: 1, invalidCount: 2, validOccurrenceCount: 0, percentageValid: 0
    });
    const csv = await service.exportAnalysisResultsAsCsv('job-1', 1);
    const [headers, ...rows] = csv.split(/\r?\n/).map(row => row.split(';'));
    const columns = ['Antworten gesamt', 'Antworten gültig', 'Fehlend/ungültig', 'Leere Rohwerte', 'Anzahl gültiger Antworten', 'Anteil gültig (%)'];
    expect(rows.map(row => columns.map(header => row[headers.indexOf(header)]))).toEqual([
      ['3', '1', '2', '2', '0', '0'], ['3', '1', '2', '2', '1', '100']
    ]);
  });
});
