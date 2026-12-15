import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { VARIABLE_ANALYSIS_RESULT_VERSION } from '../../../admin/variable-analysis/dto/variable-analysis-result.dto';
import { createAnalysisFixture, createJob } from './variable-analysis-test.factory';

describe('VariableAnalysisService jobs and cache', () => {
  it.each(['active', 'waiting', 'failed'])('rejects results of a %s job with a client error', async state => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({ state }));
    await expect(service.getAnalysisResults('job-1', 1)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getAnalysisResultsPage('job-1', 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(cacheService.get).not.toHaveBeenCalled();
  });

  it('serves the result when the job completes between loading the job and checking its state', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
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
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1, analysisMode, resultVersion: VARIABLE_ANALYSIS_RESULT_VERSION },
      returnvalue: { resultVersion }
    }));
    await expect(service[method]('job-1', 1)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'VARIABLE_ANALYSIS_OUTDATED' })
    });
    expect(cacheService.get).not.toHaveBeenCalled();
  });

  it.each([
    'getAnalysisResults',
    'getAnalysisResultsPage',
    'exportAnalysisResultsAsCsv',
    'exportAnalysisResultsAsXlsx'
  ] as const)('%s rejects expired cached results with a client error', async method => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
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
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(createJob({
      data: { workspaceId: 1 },
      returnvalue: undefined
    }));
    await expect(service[method]('job-1', 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(cacheService.get).not.toHaveBeenCalled();
  });

  it.each(['waiting', 'prioritized', 'delayed'])('exposes %s jobs as waiting in list and detail', async state => {
    const { jobQueueService, service } = createAnalysisFixture();
    const job = createJob({ state });
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(job);
    jobQueueService.getVariableAnalysisJobs.mockResolvedValue([job]);
    await expect(service.getAnalysisJob(job.id, 1)).resolves.toMatchObject({ status: 'waiting' });
    await expect(service.getAnalysisJobs(1)).resolves.toEqual([expect.objectContaining({ status: 'waiting' })]);
  });

  it('creates jobs unless one is already active', async () => {
    const { jobQueueService, service } = createAnalysisFixture();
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
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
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
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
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
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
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

  it('does not delete a foreign variable analysis job or its cached results', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
    const job = createJob();
    job.data.workspaceId = 2;
    jobQueueService.getVariableAnalysisJob.mockResolvedValue(job);

    await expect(service.deleteJob(1, 'job-1')).resolves.toBe(false);
    expect(jobQueueService.deleteVariableAnalysisJob).not.toHaveBeenCalled();
    expect(cacheService.delete).not.toHaveBeenCalled();
  });

  it('passes workspace ownership to variable analysis cancellation', async () => {
    const { jobQueueService, service } = createAnalysisFixture();
    jobQueueService.cancelVariableAnalysisJob.mockResolvedValue(false);

    await expect(service.cancelJob(1, 'job-1')).resolves.toBe(false);
    expect(jobQueueService.cancelVariableAnalysisJob).toHaveBeenCalledWith('job-1', 1);
  });

  it('lists, deletes and cancels jobs', async () => {
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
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
    const { jobQueueService, service } = createAnalysisFixture();
    jobQueueService.getVariableAnalysisJobs.mockResolvedValue([]);
    jobQueueService.addVariableAnalysisJob.mockResolvedValue({ id: 'code-job' });
    const result = await service.createAnalysisJob(1, undefined, undefined, { analysisMode: 'codes', codingVersion: 'v3' });
    expect(result).toMatchObject({ analysisMode: 'codes', codingVersion: 'v3' });
    expect(jobQueueService.addVariableAnalysisJob).toHaveBeenCalledWith(expect.objectContaining({ analysisMode: 'codes', codingVersion: 'v3' }));
    jobQueueService.getVariableAnalysisJobs.mockResolvedValue([createJob({ data: { workspaceId: 1, analysisMode: 'codes', codingVersion: 'v3' } as never })]);
    expect(await service.getAnalysisJobs(1)).toEqual([expect.objectContaining({ analysisMode: 'codes', codingVersion: 'v3' })]);
  });

  it.each([{ analysisMode: 'other' }, { analysisMode: 'codes', codingVersion: 'v4' }])('rejects invalid analysis options before queuing a job', async options => {
    const { jobQueueService, service } = createAnalysisFixture();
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
    const { jobQueueService, cacheService, service } = createAnalysisFixture();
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
});
