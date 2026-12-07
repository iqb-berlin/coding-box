import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import Workspace from '../../database/entities/workspace.entity';
import { JournalEntry } from '../../database/entities/journal-entry.entity';
import { JournalService } from '../../database/services/shared/journal.service';
import { WorkspaceTestResultsExportController } from '../workspace/workspace-test-results-export.controller';
import { isExportPublished, markRemovedExport } from './database-export-outcome';
import { DatabaseExportCancelledError } from './database-export-cancelled.error';
import { DatabaseExportService } from './database-export.service';
import { DatabaseExportProcessor } from './database-export.processor';

// Opt in with POSTGRES_INTEGRATION_TESTS=true, POSTGRES_* for a migrated test DB
// and BULLMQ_REDIS_SERVER pointing to redis-server. Never snapshot shared Redis.
const integration = process.env.POSTGRES_INTEGRATION_TESTS === 'true' && process.env.BULLMQ_REDIS_SERVER ?
  describe : describe.skip;

integration('database export after restoring a Redis snapshot', () => {
  let database: DataSource;
  let workspaceId: number;

  beforeAll(async () => {
    database = await new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT || 5432),
      username: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: process.env.POSTGRES_DB,
      entities: [Workspace, JournalEntry]
    }).initialize();
    const [workspace] = await database.query("INSERT INTO workspace (name) VALUES ('Restore test') RETURNING id");
    workspaceId = workspace.id;
  });

  afterAll(async () => {
    await database.query('DELETE FROM workspace WHERE id = $1', [workspaceId]);
    await database.destroy();
  });

  it.each(['completed', 'failed', 'legacy failure', 'cancelled', 'removed', 'system', 'pending', 'removed after completion'])('handles a %s export exactly once', async outcome => {
    const directory = await mkdtemp('/tmp/export-restore-');
    const id = randomUUID();
    const waiting = outcome === 'removed' || outcome === 'pending';
    const files: string[] = [];
    const connection = { path: join(directory, 'redis.sock'), maxRetriesPerRequest: null };
    const journal = new JournalService(database.getRepository(JournalEntry));

    async function run(restoring: boolean) {
      const server = spawn(process.env.BULLMQ_REDIS_SERVER!, [
        '--dir', directory, '--port', '0', '--unixsocket', connection.path, '--save', '', '--appendonly', 'no'
      ]);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.once('exit', code => reject(new Error(`Redis exited before startup (${code})`)));
        server.stdout.on('data', chunk => {
          if (/ready to accept connections/i.test(String(chunk))) resolve();
        });
      });
      const client = new Redis({ ...connection, lazyConnect: true });
      const queue = new Queue('database-export', { connection });
      const writeExport = async (file: string) => {
        files.push(file);
        // SAVE captures active + lock. The subsequent terminal state exists only
        // in PostgreSQL when the second server loads this same dump.rdb.
        if (!restoring) await client.save();
        if (outcome === 'failed' || outcome === 'legacy failure') throw new Error('Interrupted export');
        if (outcome === 'cancelled') throw new DatabaseExportCancelledError();
        const exporter = new DatabaseExportService(database);
        if (outcome === 'system') await exporter.exportToSqliteFile(file);
        else await exporter.exportWorkspaceToSqliteFile(file, workspaceId);
      };
      const processor = new DatabaseExportProcessor({
        exportWorkspaceToSqliteFile: writeExport, exportToSqliteFile: writeExport
      } as never, journal, database);
      const worker = new Worker('database-export', job => processor.processWorkspaceJob(job), {
        connection, autorun: false, lockDuration: 500, stalledInterval: 100
      });
      try {
        await client.connect();
        if (!restoring) {
          const queued = await queue.add('database-export', {
            requestedByUserId: 7,
            scope: outcome === 'system' ? 'system' : 'workspace',
            workspaceId: outcome === 'system' ? undefined : workspaceId
          }, { jobId: id });
          if (waiting) {
            await client.save();
            if (outcome === 'removed') {
              await markRemovedExport(database.manager, queued);
              await queued.remove();
            }
            return undefined;
          }
        } else if (outcome === 'removed after completion') {
          // Redis already holds the result, so the worker will never see this delivery.
          const job = await queue.getJob(id);
          expect(await job?.getState()).toBe('completed');
          const queues = { isDatabaseExportPublished: isExportPublished.bind(null, database.manager) };
          const controller = new WorkspaceTestResultsExportController(
            {} as never, queues as never, {} as never, journal, queue, {} as never
          );
          const request = { user: { id: 7 } } as never;
          await expect(controller.availableWorkspaceDatabaseExport(workspaceId, request)).resolves.not.toHaveProperty('readyJobId');
          await expect(controller.getWorkspaceDatabaseExportJobStatus(workspaceId, id)).rejects.toMatchObject({ status: 404 });
          await expect(controller.downloadWorkspaceDatabaseExport(workspaceId, id, request, {} as never)).rejects.toMatchObject({ status: 404 });
          await expect(controller.prepareDatabaseDownload(workspaceId, id, request, {} as never)).rejects.toMatchObject({ status: 404 });
          return undefined;
        } else {
          expect(await (await queue.getJob(id))?.getState()).toBe(waiting ? 'waiting' : 'active');
        }
        const finished = new Promise<void>((resolve, reject) => {
          worker.once('error', reject);
          worker.once('completed', () => resolve());
          worker.once('failed', () => resolve());
        });
        const processing = worker.run();
        const timeout = AbortSignal.timeout(12000);
        await Promise.race([finished, once(timeout, 'abort').then(() => {
          throw new Error('Timed out waiting for the restored queue');
        })]);
        await worker.close();
        await processing;
        const job = await queue.getJob(id);
        expect(await job?.getState()).toBe(['failed', 'legacy failure', 'cancelled', 'removed'].includes(outcome) ? 'failed' : 'completed');
        if (restoring && ['cancelled', 'removed'].includes(outcome)) expect(job?.data.isCancelled).toBe(true);
        if (restoring && outcome === 'legacy failure') expect(job?.failedReason).toContain('bereits beendet');
        if (outcome === 'removed after completion') {
          expect(await isExportPublished(database.manager, id, job!.returnvalue)).toBe(true);
          await client.save();
          await markRemovedExport(database.manager, job!);
          await job!.remove();
          return undefined;
        }
        return job?.returnvalue ?? undefined;
      } finally {
        await worker.close(true);
        await queue.close();
        client.disconnect();
        const stopped = once(server, 'exit');
        server.kill();
        await stopped;
      }
    }

    try {
      const original = await run(false);
      if (outcome === 'legacy failure') {
        // Reproduce #465 before the migration, with only the workspace journal surviving.
        await database.query('DELETE FROM database_export_outcome WHERE job_id = $1', [id]);
      }
      const restored = await run(true);
      expect(files).toHaveLength(outcome === 'removed' ? 0 : 1);
      if (outcome === 'pending') expect(restored?.filePath).toBe(files[0]);
      else expect(restored).toEqual(original);
      const entries = await database.query('SELECT id FROM journal_entries WHERE job_id = $1', [id]);
      expect(entries).toHaveLength(['system', 'removed'].includes(outcome) ? 0 : 1);
    } finally {
      await database.query('DELETE FROM database_export_outcome WHERE job_id = $1', [id]);
      await Promise.all(files.map(file => rm(file, { force: true })));
      await rm(directory, { recursive: true, force: true });
    }
  }, 20000);
});
