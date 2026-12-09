import { EntityManager } from 'typeorm';
import { ExportRow } from './sqlite-table-writer';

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

export async function readResponses(manager: EntityManager, keys: { id: number }[]): Promise<ExportRow[]> {
  if (!keys.length) return [];
  // Fetch only this batch on the cursor's transaction. ANY does not preserve ID order.
  const ids = keys.map(key => key.id);
  const rows: (ExportRow & { id: number })[] = await manager.query(
    'SELECT * FROM public.response WHERE id = ANY($1::integer[])', [ids]
  );
  const byId = new Map(rows.map(row => [row.id, row]));
  return ids.map(id => {
    const row = byId.get(id);
    if (!row) throw new Error('Incomplete response export in snapshot');
    return row;
  });
}
