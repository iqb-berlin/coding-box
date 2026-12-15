import { Logger } from '@nestjs/common';
import { WorkspaceCodingVersionController } from './workspace-coding-version.controller';
import { CodingResetPreviewService } from '../../database/services/coding/coding-reset-preview.service';
import { CodingStatisticsService } from '../../database/services/coding';
import { JournalService } from '../../database/services/shared';
import { JobQueueService } from '../../job-queue/job-queue.service';

describe('WorkspaceCodingVersionController', () => {
  const previews = { listUnits: jest.fn() } as unknown as CodingResetPreviewService;
  it('deduplicates and sorts exact filter values for a read-only preview', async () => {
    const addResetCodingPreviewJob = jest.fn().mockResolvedValue({ id: 'preview' });
    const controller = new WorkspaceCodingVersionController({} as CodingStatisticsService, {} as JournalService, { addResetCodingPreviewJob } as unknown as JobQueueService, previews);
    await expect(controller.previewReset(7, {
      version: 'v1', unitFilters: ['DHB003', 'DHB003'], variableFilters: ['V2', 'V1']
    }, { user: { id: 'user-1' } } as never)).resolves.toEqual({ jobId: 'preview' });
    expect(addResetCodingPreviewJob).toHaveBeenCalledWith({
      workspaceId: 7, requestedByUserId: 'user-1', scope: { version: 'v1', unitFilters: ['DHB003'], variableFilters: ['V1', 'V2'] }
    });
  });

  it('uses the selected imported identifier verbatim in both preview and reset jobs', async () => {
    const queue = {
      addResetCodingPreviewJob: jest.fn().mockResolvedValue({ id: 'preview' }),
      addResetCodingVersionJob: jest.fn().mockResolvedValue({ id: 'reset' }),
      assertNoDependencyConflicts: jest.fn()
    };
    const controller = new WorkspaceCodingVersionController(
      {} as CodingStatisticsService,
      { recordEvent: jest.fn() } as unknown as JournalService,
      queue as unknown as JobQueueService,
      previews
    );
    const request = { user: { id: 'admin' } } as never;
    const selection = { version: 'v1' as const, unitFilters: ['MGV090 '], variableFilters: [] };
    await controller.previewReset(7, selection, request);
    await controller.resetCodingVersion(7, selection, request);

    expect(queue.addResetCodingPreviewJob.mock.calls[0][0].scope).toEqual(selection);
    expect(queue.addResetCodingVersionJob.mock.calls[0][0]).toMatchObject(selection);
  });

  it('does not disclose preview results from another workspace', async () => {
    const getWorkspaceJob = jest.fn().mockResolvedValue(null);
    const controller = new WorkspaceCodingVersionController({} as CodingStatisticsService, {} as JournalService, { getWorkspaceJob } as unknown as JobQueueService, previews);
    await expect(controller.getResetPreview(7, 'foreign')).resolves.toEqual({ status: 'not_found' });
    expect(getWorkspaceJob).toHaveBeenCalledWith(7, 'coding-reset-preview', 'foreign');
  });

  it('does not disclose the status of a reset job outside the requested workspace', async () => {
    const getWorkspaceJob = jest.fn().mockResolvedValue(null);
    const controller = new WorkspaceCodingVersionController(
      {} as CodingStatisticsService,
      {} as JournalService,
      { getWorkspaceJob } as unknown as JobQueueService,
      previews
    );

    await expect(controller.getResetJobStatus(7, '17')).resolves.toMatchObject({
      status: 'not_found'
    });
    expect(getWorkspaceJob).toHaveBeenCalledWith(7, 'reset-coding-version', '17');
  });

  it('returns the owned reset job status', async () => {
    const job = {
      getState: jest.fn().mockResolvedValue('completed'),
      progress: 100,
      updateProgress: jest.fn().mockReturnValue(100),
      returnvalue: { affectedResponseCount: 12 }
    };
    const controller = new WorkspaceCodingVersionController(
      {} as CodingStatisticsService,
      {} as JournalService,
      { getWorkspaceJob: jest.fn().mockResolvedValue(job) } as unknown as JobQueueService,
      previews
    );

    await expect(controller.getResetJobStatus(7, '17')).resolves.toMatchObject({
      status: 'completed', progress: 100, result: { affectedResponseCount: 12 }
    });
  });

  it('records the original reset once after a lost queue acknowledgement', async () => {
    const recordEvent = jest.fn();
    let accepted: { id: string; data: unknown } | null = null;
    const queue = {
      assertNoDependencyConflicts: jest.fn(),
      getResetCodingVersionJob: jest.fn(async () => accepted),
      addResetCodingVersionJob: jest.fn(async (data, options) => {
        accepted = { id: options.jobId, data };
        throw new Error('lost acknowledgement');
      })
    };
    const controller = new WorkspaceCodingVersionController(
      {} as CodingStatisticsService, { recordEvent } as never, queue as never, previews
    );
    const request = { requestId: 'retry', user: { id: '1' } } as never;
    const submit = () => controller.resetCodingVersion(7, { version: 'v1' }, request);
    const original = await submit();
    expect(await submit()).toEqual(original);
    expect(queue.addResetCodingVersionJob).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ jobId: original.jobId, result: 'started' }));
  });

  it('still returns the queued reset job when audit event recording fails', async () => {
    const loggerSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const jobQueueService = {
      assertNoDependencyConflicts: jest.fn().mockResolvedValue(undefined),
      addResetCodingVersionJob: jest.fn().mockResolvedValue({ id: 'reset-job-1' })
    } as unknown as JobQueueService;
    const journalService = {
      recordEvent: jest.fn().mockRejectedValue(new Error('journal unavailable'))
    } as unknown as JournalService;
    const controller = new WorkspaceCodingVersionController(
      {} as CodingStatisticsService,
      journalService,
      jobQueueService,
      previews
    );

    await expect(
      controller.resetCodingVersion(
        7,
        { version: 'v2', unitFilters: ['unit-a'] },
        { user: { id: 'user-1' } } as never
      )
    ).resolves.toEqual({
      jobId: 'reset-job-1',
      message: 'Reset coding version job enqueued for version v2'
    });

    expect(journalService.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 7,
        actorUserId: 'user-1',
        eventType: 'CODING_VERSION_RESET',
        jobId: 'reset-job-1'
      })
    );
    loggerSpy.mockRestore();
  });
});
