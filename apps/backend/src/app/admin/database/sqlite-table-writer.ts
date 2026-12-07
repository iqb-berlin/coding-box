import sqlite3 from 'sqlite3';

export type ExportRow = Record<string, unknown>;
type WriteRows = (rows: ExportRow[]) => Promise<void>;

// Two batches can coexist. A single persons.booklets JSON value can already
// exceed a megabyte before parsing and binding it to SQLite.
export function exportFetchSize(table: string): number {
  return table === 'persons' ? 16 : 500;
}

export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function runSqlite(db: sqlite3.Database, sql: string, values: unknown[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, values, error => (error ? reject(error) : resolve()));
  });
}

function normalizeSqliteValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

function prepare(db: sqlite3.Database, sql: string): Promise<sqlite3.Statement> {
  return new Promise((resolve, reject) => {
    const statement = db.prepare(sql, error => (error ? reject(error) : resolve(statement)));
  });
}

function runStatement(statement: sqlite3.Statement, values: unknown[]): Promise<void> {
  return new Promise((resolve, reject) => {
    statement.run(values, error => (error ? reject(error) : resolve()));
  });
}

export async function withTableWriter(
  db: sqlite3.Database, table: string, columns: string[], copy: (write: WriteRows) => Promise<void>
): Promise<void> {
  const insert = `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES `;
  const tuple = `(${columns.map(() => '?').join(', ')})`;
  const sql = (size: number) => insert + Array(size).fill(tuple).join(', ');
  // Stay within 999 bind parameters. A divisor lets all complete fetches reuse one statement.
  const fetchSize = exportFetchSize(table);
  let batchSize = Math.min(fetchSize, Math.max(1, Math.floor(999 / columns.length)));
  while (fetchSize % batchSize !== 0) batchSize -= 1;
  const statement = await prepare(db, sql(batchSize));
  const write = async (rows: ExportRow[]) => {
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const end = Math.min(rows.length, offset + batchSize);
      const values: unknown[] = [];
      for (let i = offset; i < end; i += 1) {
        for (const column of columns) values.push(normalizeSqliteValue(rows[i][column]));
      }
      if (end - offset === batchSize) await runStatement(statement, values);
      else await runSqlite(db, sql(end - offset), values);
    }
  };

  try {
    await runSqlite(db, 'BEGIN TRANSACTION');
    try {
      await copy(write);
      await runSqlite(db, 'COMMIT');
    } catch (error) {
      await runSqlite(db, 'ROLLBACK');
      throw error;
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      statement.finalize(error => (error ? reject(error) : resolve()));
    });
  }
}
