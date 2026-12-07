import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DataSource } from 'typeorm';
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
