import { existsSync } from 'node:fs';
import {
  mkdir, mkdtemp, rm, utimes, writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { DatabaseExportCleanupService } from './database-export-cleanup.service';
import { WORKSPACE_SQLITE_RETENTION_MS } from './database-export-retention';

describe('SQLite worker cleanup', () => {
  let root: string;
  let cleanup: DatabaseExportCleanupService;

  afterEach(async () => {
    await cleanup.onModuleDestroy();
    jest.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it('removes expired workspace files at startup and on the timer while preserving active exports', async () => {
    root = await mkdtemp(join(tmpdir(), 'sqlite-worker-'));
    const directory = join(root, 'temp');
    const old = new Date(Date.now() - WORKSPACE_SQLITE_RETENTION_MS - 10000);
    const getWorkspaceJob = jest.fn(async (_workspaceId: number, _queue: string, id: string) => (
      id === 'active' ? { finishedOn: null } : { finishedOn: old.getTime() }
    ));
    cleanup = new DatabaseExportCleanupService({ getWorkspaceJob } as unknown as JobQueueService);
    const interval = jest.spyOn(global, 'setInterval');
    const clear = jest.spyOn(global, 'clearInterval');
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    const oldFile = async (id: string) => {
      const file = join(directory, `workspace-7-database-export-${id}-123.sqlite`);
      await writeFile(file, id);
      await utimes(file, old, old);
      return file;
    };

    await mkdir(directory);
    const expired = await oldFile('expired');
    const active = await oldFile('active');
    await cleanup.onModuleInit();
    expect(existsSync(expired)).toBe(false);

    const next = await oldFile('next');
    const [tick, delay] = interval.mock.calls[0];
    expect(delay).toBe(5 * 60 * 1000);
    await tick();
    expect(existsSync(next)).toBe(false);
    expect(existsSync(active)).toBe(true);

    await cleanup.onModuleDestroy();
    expect(clear).toHaveBeenCalledWith(interval.mock.results[0].value);
  });
});
