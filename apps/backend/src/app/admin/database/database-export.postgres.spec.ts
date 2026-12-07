import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DataSource } from 'typeorm';
import * as responseReader from './response-export-reader';
import { DatabaseExportProcessor } from './database-export.processor';
import { DatabaseExportService } from './database-export.service';

const describePostgres = process.env.POSTGRES_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('SQLite exports during concurrent PostgreSQL changes', () => {
  let source: DataSource;
  let directory: string;
  let workspaceId: number;
  let otherId: number;

  beforeAll(async () => {
    source = await new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT || 5432),
      username: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: process.env.POSTGRES_DB
    }).initialize();
  });
  afterAll(async () => source?.destroy());

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'snapshot-export-'));
    const [workspace, other] = await source.query("INSERT INTO workspace (name) VALUES ('Export'), ('Other') RETURNING id");
    workspaceId = workspace.id;
    otherId = other.id;
    await source.query(`INSERT INTO persons (workspace_id, "group", code, login)
      SELECT $1, 'g', 'code', 'person-' || i FROM generate_series(1, 2500) i`, [workspaceId]);
    await source.query(`INSERT INTO persons (workspace_id, "group", code, login)
      VALUES ($1, 'g', 'code', 'other-person')`, [otherId]);
    await source.query(`INSERT INTO variable_bundle (workspace_id, name, variables)
      VALUES ($1, 'original', '[]')`, [workspaceId]);
  });

  afterEach(async () => {
    await source.query('DELETE FROM workspace WHERE id IN ($1, $2)', [workspaceId, otherId]);
    await rm(directory, { recursive: true, force: true });
  });

  it('serializes duplicate deliveries and reuses the original file and timestamp', async () => {
    const service = new DatabaseExportService(source);
    const files: string[] = [];
    const journal = { recordEvent: jest.fn() };
    const processor = new DatabaseExportProcessor({
      exportWorkspaceToSqliteFile: (file: string) => {
        files.push(file);
        return service.exportWorkspaceToSqliteFile(file, workspaceId);
      }
    } as never, journal as never, source);
    const id = randomUUID();
    const deliver = (updateProgress = jest.fn()) => processor.processWorkspaceJob({
      id,
      data: { scope: 'workspace', workspaceId, requestedByUserId: 7 },
      updateProgress,
      updateData: jest.fn()
    } as never);
    try {
      const [first, second] = await Promise.all([deliver(), deliver()]);
      expect(second).toEqual(first);
      const unavailable = jest.fn().mockRejectedValue(new Error('Redis unavailable'));
      await expect(deliver(unavailable)).resolves.toEqual(first);
      expect(unavailable).toHaveBeenCalledWith(100);
      expect(files).toEqual([first.filePath]);
      expect(journal.recordEvent).toHaveBeenCalledTimes(1);
      await rm(first.filePath);
      await expect(deliver()).rejects.toThrow('nicht mehr verfügbar');
      expect(files).toHaveLength(1);
    } finally {
      await Promise.all(files.map(file => rm(file, { force: true })));
    }
  }, 30000);

  it('copies megabyte-sized booklet JSON in small person batches, including the final partial batch', async () => {
    await source.query(`UPDATE persons SET booklets = jsonb_build_object('payload', repeat('x', 1048576))
      WHERE id IN (SELECT id FROM persons WHERE workspace_id = $1 ORDER BY id LIMIT 35)`, [workspaceId]);
    const file = join(directory, 'large-booklets.sqlite');
    const batches: number[] = [];
    await new DatabaseExportService(source).exportWorkspaceToSqliteFile(file, workspaceId, (_progress, message) => {
      const match = /^Tabelle persons: (\d+)\//.exec(message);
      if (match) batches.push(Number(match[1]));
    });
    expect(batches[batches.length - 1]).toBe(2500);
    expect(batches.every((end, i) => end - (batches[i - 1] || 0) <= 16)).toBe(true);
    const sqlite = new DatabaseSync(file, { readOnly: true });
    try {
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM persons WHERE length(json_extract(booklets, '$.payload')) = 1048576")
        .get()).toEqual({ n: 35 });
    } finally {
      sqlite.close();
    }
  }, 60000);

  it('keeps large response exports ordered, scoped and on the original snapshot across readers', async () => {
    const [info] = await source.query('INSERT INTO bookletinfo (name) VALUES ($1) RETURNING id', [randomUUID()]);
    const file = join(directory, 'responses.sqlite');
    const reads = jest.spyOn(responseReader, 'readResponses');
    try {
      for (const id of [workspaceId, otherId]) {
        const [booklet] = await source.query(`INSERT INTO booklet (infoid, personid)
          SELECT $1, min(id) FROM persons WHERE workspace_id = $2 RETURNING id`, [info.id, id]);
        const [unit] = await source.query("INSERT INTO unit (bookletid, name) VALUES ($1, 'test') RETURNING id", [booklet.id]);
        await source.query(`INSERT INTO response (unitid, variableid, status, value)
          SELECT $1, 'v' || i, 3, 'original-' || i FROM generate_series(1, $2::int) i`,
        [unit.id, id === workspaceId ? 10003 : 3]);
      }
      const expected = await source.query(`SELECT r.id, r.value FROM response r JOIN unit u ON u.id=r.unitid
        JOIN booklet b ON b.id=u.bookletid JOIN persons p ON p.id=b.personid WHERE p.workspace_id=$1 ORDER BY r.id`, [workspaceId]);
      let changed = false;
      await new DatabaseExportService(source).exportWorkspaceToSqliteFile(file, workspaceId, async (_percent, message) => {
        if (changed || !message.startsWith('Tabelle response: ')) return;
        await source.query("UPDATE response SET value='new' WHERE id=$1", [expected[10002].id]);
        await source.query('DELETE FROM response WHERE id=$1', [expected[10001].id]);
        changed = true;
      });
      expect(reads.mock.calls[0]?.[0]).toHaveLength(4);
      expect(changed).toBe(true);
      const sqlite = new DatabaseSync(file, { readOnly: true });
      try {
        expect(sqlite.prepare('SELECT id, value FROM response ORDER BY rowid').all()).toEqual(expected);
      } finally {
        sqlite.close();
      }
    } finally {
      reads.mockRestore();
      await source.query('DELETE FROM booklet WHERE infoid=$1', [info.id]);
      await source.query('DELETE FROM bookletinfo WHERE id=$1', [info.id]);
    }
  }, 60000);

  it.each(['system', 'workspace'])('writes the original rows and later tables for %s', async scope => {
    const expected = await source.query('SELECT id, login FROM persons WHERE workspace_id = $1 ORDER BY id', [workspaceId]);
    const file = join(directory, 'snapshot.sqlite');
    let changed = false;
    const percentages: number[] = [];
    const changeSource = async (progress: number, message: string) => {
      percentages.push(progress);
      if (changed || !message.startsWith('Tabelle persons: ')) return;
      // Commit while some rows are buffered and others still need to be fetched.
      await source.transaction(async writer => {
        await writer.query('DELETE FROM persons WHERE id = $1', [expected[0].id]);
        await writer.query("UPDATE persons SET login = 'updated' WHERE id = $1", [expected[2499].id]);
        await writer.query(`INSERT INTO persons (workspace_id, "group", code, login)
          VALUES ($1, 'g', 'code', 'inserted')`, [workspaceId]);
        await writer.query("UPDATE variable_bundle SET name = 'updated' WHERE workspace_id = $1", [workspaceId]);
      });
      changed = true;
    };
    const service = new DatabaseExportService(source);
    if (scope === 'system') await service.exportToSqliteFile(file, changeSource);
    else await service.exportWorkspaceToSqliteFile(file, workspaceId, changeSource);

    expect(changed).toBe(true);
    expect(percentages).toEqual([...percentages].sort((a, b) => a - b));
    expect(percentages[percentages.length - 1]).toBe(100);
    const sqlite = new DatabaseSync(file, { readOnly: true });
    try {
      expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'database_export_outcome'").all()).toEqual([]);
      expect(sqlite.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
      expect(sqlite.prepare('SELECT id, login FROM persons WHERE workspace_id = ? ORDER BY id').all(workspaceId))
        .toEqual(expected);
      expect(sqlite.prepare('SELECT name FROM variable_bundle WHERE workspace_id = ?').all(workspaceId))
        .toEqual([{ name: 'original' }]);
      expect(sqlite.prepare('SELECT login FROM persons WHERE workspace_id = ?').all(otherId))
        .toEqual(scope === 'system' ? [{ login: 'other-person' }] : []);
    } finally {
      sqlite.close();
    }
  }, 60000);
});
