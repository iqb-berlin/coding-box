import * as fs from 'fs';
import { DatabaseExportProcessor } from './database-export.processor';
import { DatabaseExportCancelledError } from './database-export-cancelled.error';

jest.mock('../../database/services/shared/postgres-lock-session.util', () => ({
  withPostgresLockSession: (database: { manager: unknown }, callback: (runner: unknown) => Promise<unknown>) => callback({ manager: database.manager, query: jest.fn() })
}));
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
    const manager = { query: jest.fn(async (sql: string) => (sql.startsWith('INSERT') ? [{ job_id: '123' }] : [])) };
    const database = { manager, transaction: (operation: (transaction: typeof manager) => Promise<void>) => operation(manager) };
    const processor = new DatabaseExportProcessor(exportService as never, journalService as never, database as never);
    return {
      exportService, journalService, job, processor, manager
    };
  }

  beforeEach(() => jest.clearAllMocks());

  it('publishes only increasing percentages and reports 100 after persisting the result', async () => {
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
    }), f.manager);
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
    }), f.manager);
  });

  it('does not expose an export whose completion could not be audited', async () => {
    const f = fixture();
    f.journalService.recordEvent.mockRejectedValue(new Error('audit unavailable'));
    await expect(f.processor.processWorkspaceJob(f.job as never)).rejects.toThrow('audit unavailable');
    expect(fs.unlinkSync).toHaveBeenCalled();
  });

  it.each(['DATABASE_EXPORT_FAILED', 'DATABASE_EXPORT_COMPLETED'])('blocks legacy workspace replays for %s', async eventType => {
    const f = fixture();
    f.manager.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ event_type: eventType }] as never);
    await expect(f.processor.processWorkspaceJob(f.job as never)).rejects.toThrow('bereits beendet');
    expect(f.exportService.exportWorkspaceToSqliteFile).not.toHaveBeenCalled();
    expect(f.journalService.recordEvent).not.toHaveBeenCalled();
  });

  it('requires an explicit new request for legacy system jobs without durable history', async () => {
    const f = fixture('system');
    const job = { ...f.job, data: { requestedByUserId: 7 } };
    await expect(f.processor.processWorkspaceJob(job as never)).rejects.toThrow('Systemexport');
    expect(f.exportService.exportToSqliteFile).not.toHaveBeenCalled();
  });

  it.each([
    { requested_by: 8 }, { workspace_id: 4 }, { created_at_ms: '1' },
    { file_name: '../outside.sqlite' }, { file_name: 'missing-restore-465.sqlite' }
  ])('never regenerates an unavailable or foreign result %j', async override => {
    const f = fixture();
    f.manager.query.mockResolvedValueOnce([{
      status: 'completed',
      workspace_id: 3,
      requested_by: 7,
      file_name: 'export.sqlite',
      file_size: '42',
      created_at_ms: String(Date.now()),
      ...override
    }] as never);
    await expect(f.processor.processWorkspaceJob(f.job as never)).rejects.toMatchObject({ name: 'UnrecoverableError' });
    expect(f.exportService.exportWorkspaceToSqliteFile).not.toHaveBeenCalled();
    expect(f.journalService.recordEvent).not.toHaveBeenCalled();
    expect(f.job.updateData).not.toHaveBeenCalled();
  });

  it('discards the file when cancellation wins during publication', async () => {
    const f = fixture();
    f.manager.query.mockResolvedValueOnce([]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([]).mockResolvedValueOnce([{ status: 'cancelled' }] as never)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ status: 'cancelled' }] as never);
    await expect(f.processor.processWorkspaceJob(f.job as never)).rejects.toThrow('cancelled');
    expect(fs.unlinkSync).toHaveBeenCalled();
    expect(f.journalService.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'DATABASE_EXPORT_FAILED', details: { cancelled: true }
    }), f.manager);
  });

  it('does not misattribute a system export to a workspace', async () => {
    const f = fixture('system');
    await f.processor.processWorkspaceJob(f.job as never);
    expect(f.journalService.recordEvent).not.toHaveBeenCalled();
  });
});
