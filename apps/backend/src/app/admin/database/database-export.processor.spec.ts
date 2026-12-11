import * as fs from 'fs';
import { DatabaseExportProcessor } from './database-export.processor';
import { DatabaseExportCancelledError } from './database-export-cancelled.error';

jest.mock('./database-export.service', () => ({ DatabaseExportService: class {} }));
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  existsSync: jest.fn().mockReturnValue(true),
  statSync: jest.fn().mockReturnValue({ size: 42 }),
  unlinkSync: jest.fn()
}));

describe('Database export audit outcomes', () => {
  function fixture(scope: 'workspace' | 'system' = 'workspace') {
    const exportService = { exportWorkspaceToSqliteFile: jest.fn(), exportToSqliteFile: jest.fn() };
    const journalService = { recordEvent: jest.fn().mockResolvedValue({}) };
    const job = {
      id: '123', data: { scope, workspaceId: 3, requestedByUserId: 7 }, progress: 0, updateProgress: jest.fn(), updateData: jest.fn()
    };
    const processor = new DatabaseExportProcessor(exportService as never, journalService as never);
    return {
      exportService, journalService, job, processor
    };
  }

  beforeEach(() => jest.clearAllMocks());

  it('publishes only increasing percentages and reports 100 after recording workspace completion', async () => {
    const f = fixture();
    f.exportService.exportWorkspaceToSqliteFile.mockImplementation(async (_path, _id, report) => {
      for (const progress of [1, 3, 1, 3, 42, 42, 99, 100]) await report(progress);
      expect(f.job.updateProgress).not.toHaveBeenCalledWith(100);
    });
    await f.processor.processWorkspaceJob(f.job as never);
    expect(f.job.updateProgress.mock.calls).toEqual([[0], [1], [3], [42], [99], [100]]);
    const calls = f.job.updateProgress.mock.invocationCallOrder;
    expect(calls[calls.length - 1]).toBeGreaterThan(f.journalService.recordEvent.mock.invocationCallOrder[0]);
  });

  it('reports the persons phase at an unchanged percentage without repeating Redis updates', async () => {
    const f = fixture();
    f.exportService.exportWorkspaceToSqliteFile.mockImplementation(async (_path, _id, report) => {
      await report(1, 'counting', 'counting');
      await report(3, 'counted');
      await report(3, 'copy', 'persons');
      await report(3, 'copy', 'persons');
      await report(3, 'done');
    });
    await f.processor.processWorkspaceJob(f.job as never);
    expect(f.job.updateProgress.mock.calls).toEqual([
      [0], [{ percentage: 1, phase: 'counting' }], [3], [{ percentage: 3, phase: 'persons' }], [3], [100]
    ]);
  });

  it('keeps the completed export and its single success event if the final progress update fails', async () => {
    const f = fixture();
    f.job.updateProgress.mockImplementation(async (progress: number) => {
      if (progress === 100) throw new Error('Redis unavailable');
    });

    const result = await f.processor.processWorkspaceJob(f.job as never);

    expect(f.job.updateProgress).toHaveBeenCalledWith(100);
    expect(f.job.updateData).toHaveBeenCalledWith(expect.objectContaining({ workspaceArtifactPaths: [result.filePath] }));
    expect(f.journalService.recordEvent.mock.calls.map(([event]) => event.eventType)).toEqual(['DATABASE_EXPORT_COMPLETED']);
    expect(fs.unlinkSync).not.toHaveBeenCalled();
  });

  it('records completion before returning a downloadable workspace export', async () => {
    const f = fixture();
    await expect(f.processor.processWorkspaceJob(f.job as never)).resolves.toMatchObject({ scope: 'workspace', workspaceId: 3 });
    expect(f.journalService.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 3,
      actorUserId: 7,
      actorType: 'job',
      jobId: '123',
      eventType: 'DATABASE_EXPORT_COMPLETED',
      result: 'success',
      details: { fileSize: 42 }
    }));
    expect(f.job.updateData).toHaveBeenCalledWith(expect.objectContaining({ workspaceArtifactPaths: [expect.stringContaining('workspace-3-database-export')] }));
    expect(fs.unlinkSync).not.toHaveBeenCalled();
  });

  it.each([new Error('export failed'), new DatabaseExportCancelledError()])('cleans up and records failure for %s', async error => {
    const f = fixture();
    f.exportService.exportWorkspaceToSqliteFile.mockRejectedValueOnce(error);
    await expect(f.processor.processWorkspaceJob(f.job as never)).rejects.toThrow(error);
    expect(fs.unlinkSync).toHaveBeenCalled();
    expect(f.journalService.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'DATABASE_EXPORT_FAILED', result: 'failure', details: { cancelled: error instanceof DatabaseExportCancelledError }
    }));
  });

  it('does not expose an export whose completion could not be audited', async () => {
    const f = fixture();
    f.journalService.recordEvent.mockRejectedValue(new Error('audit unavailable'));
    await expect(f.processor.processWorkspaceJob(f.job as never)).rejects.toThrow('audit unavailable');
    expect(fs.unlinkSync).toHaveBeenCalled();
  });

  it('does not misattribute a system export to a workspace', async () => {
    const f = fixture('system');
    await f.processor.processWorkspaceJob(f.job as never);
    expect(f.journalService.recordEvent).not.toHaveBeenCalled();
  });
});
