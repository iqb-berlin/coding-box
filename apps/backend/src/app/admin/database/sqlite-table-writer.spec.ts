import sqlite3 from 'sqlite3';
import { promisify } from 'node:util';
import { exportFetchSize, runSqlite, withTableWriter } from './sqlite-table-writer';

describe('SQLite export writer', () => {
  let db: sqlite3.Database;
  const fetchSize = exportFetchSize('items');

  beforeEach(() => {
    db = new sqlite3.Database(':memory:');
  });

  afterEach(async () => promisify(db.close.bind(db))());

  function read(sql: string): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      db.all(sql, (error, rows) => (error ? reject(error) : resolve(rows)));
    });
  }

  it('preserves values and order across repeated bindings and a partial final batch', async () => {
    await runSqlite(db, 'CREATE TABLE "a""b" (id INTEGER, flag INTEGER, stamp TEXT, "select" TEXT, extra TEXT)');
    const rows = Array.from({ length: 2 * fetchSize + 3 }, (_, id) => ({
      id,
      flag: id % 2 === 0,
      stamp: new Date(id),
      select: id % 3 ? 'ä中🙂' : null,
      extra: { id, values: [true, null] }
    }));
    await withTableWriter(db, 'a"b', Object.keys(rows[0]), async write => {
      for (let i = 0; i < rows.length; i += fetchSize) await write(rows.slice(i, i + fetchSize));
    });
    expect(await read('SELECT * FROM "a""b" ORDER BY rowid')).toEqual(rows.map(row => ({
      ...row,
      flag: Number(row.flag),
      stamp: row.stamp.toISOString(),
      extra: JSON.stringify(row.extra)
    })));
  });

  it('rolls back earlier batches when a later insert fails and releases the statement', async () => {
    await runSqlite(db, 'CREATE TABLE items (id INTEGER NOT NULL)');
    await expect(withTableWriter(db, 'items', ['id'], async write => {
      await write(Array.from({ length: fetchSize }, (_, id) => ({ id })));
      await write([{ id: null }]);
    })).rejects.toThrow('NOT NULL');
    expect(await read('SELECT * FROM items')).toEqual([]);
    await runSqlite(db, 'DROP TABLE items');
  });
});
