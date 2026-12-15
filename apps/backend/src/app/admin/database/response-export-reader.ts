import { Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { withPostgresLockSession } from '../../database/services/shared/postgres-lock-session.util';
import { ExportRow } from './sqlite-table-writer';

const READER_COUNT = 4;
const logger = new Logger('ResponseExportReader');

// Lease separate connections so a busy application pool cannot deadlock the
// transaction holding the export snapshot. Release them as soon as this table ends.
export async function withResponseReaders(
  source: DataSource, owner: EntityManager, copy: (readers: EntityManager[]) => Promise<void>
): Promise<void> {
  // PostgreSQL forbids exporting a snapshot inside a savepoint. Check permission
  // before calling the function so a denial cannot abort the original transaction.
  const [{ allowed }] = await owner.query("SELECT has_function_privilege('pg_catalog.pg_export_snapshot()', 'EXECUTE') AS allowed");
  if (!allowed) {
    logger.warn('Snapshot export unavailable. Using the original response cursor.');
    await copy([owner]);
    return;
  }
  const [{ snapshot }] = await owner.query('SELECT pg_catalog.pg_export_snapshot() AS snapshot');
  // SET TRANSACTION SNAPSHOT requires a literal, not a bind parameter.
  if (typeof snapshot !== 'string' || !/^[0-9a-f]+-[0-9a-f]+-[0-9]+$/i.test(snapshot)) {
    throw new Error('Invalid PostgreSQL snapshot identifier');
  }

  let started = false;
  const acquire = async (readers: EntityManager[]): Promise<void> => {
    if (readers.length === READER_COUNT) {
      started = true;
      return copy(readers);
    }
    return withPostgresLockSession(source, runner => runner.manager.transaction('REPEATABLE READ', async reader => {
      await reader.query('SET TRANSACTION READ ONLY');
      await reader.query(`SET TRANSACTION SNAPSHOT '${snapshot}'`);
      await acquire([...readers, reader]);
    }));
  };

  try {
    await acquire([owner]);
  } catch (error) {
    // Only fall back before the first write. Never restart a partially copied table.
    if (started) throw error;
    logger.warn('Additional snapshot readers unavailable. Using the original response cursor.');
    await copy([owner]);
  }
}

export async function openResponseIdCursor(
  owner: EntityManager, query: string, parameters: number[]
): Promise<void> {
  // The cursor will be consumed completely. Plan for a full scan and sort only
  // the workspace's IDs, keeping large response values out of the sort.
  const [{ fraction }] = await owner.query("SELECT current_setting('cursor_tuple_fraction') AS fraction");
  await owner.query('SET LOCAL cursor_tuple_fraction = 1');
  await owner.query(`DECLARE export_rows_cursor NO SCROLL CURSOR FOR
    SELECT id FROM (${query}) export_rows ORDER BY id`, parameters);
  await owner.query("SELECT set_config('cursor_tuple_fraction', $1, true)", [fraction]);
}

export async function readResponses(readers: EntityManager[], keys: { id: number }[]): Promise<ExportRow[]> {
  if (!keys.length) return [];
  // IDs are primary keys selected by the workspace query in the shared snapshot.
  // Interleave them so adjacent large values do not all land on one connection.
  const groups: number[][] = readers.map(() => []);
  keys.forEach(({ id }, i) => groups[i % groups.length].push(id));
  const results = await Promise.allSettled(groups.map((ids, i) => (ids.length ?
    readers[i].query('SELECT * FROM public.response WHERE id = ANY($1::integer[])', [ids]) :
    Promise.resolve([]))));
  const byId = new Map<number, ExportRow>();
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
    for (const row of result.value) byId.set(row.id, row);
  }
  return keys.map(({ id }) => {
    const row = byId.get(id);
    if (!row) throw new Error('Incomplete response export in shared snapshot');
    return row;
  });
}
