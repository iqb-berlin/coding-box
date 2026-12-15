import { createHash } from 'node:crypto';
import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import type { ResponseEntity } from '../../entities/response.entity';

type Query = SelectQueryBuilder<ResponseEntity>;
type Count = { total: number; snapshot: string };
type StatusCount = { status: string | number; count: string; snapshot: string };

// Keep only statement fingerprints and counts in this backend process. A change to
// the SQL, bound values (including exclusions) or PostgreSQL snapshot forces a recount.
export class FlatResponseCounts {
  private readonly recent = new Map<string, Count>();

  private fingerprint(query: Query): string {
    return createHash('sha256').update(JSON.stringify(query.getQueryAndParameters())).digest('hex');
  }

  private remember(key: string, snapshot: string, total: number): void {
    if (!snapshot) return;
    this.recent.set(key, { snapshot, total });
    if (this.recent.size > 64) this.recent.delete(this.recent.keys().next().value as string);
  }

  async byStatus(query: Query): Promise<StatusCount[]> {
    const key = this.fingerprint(query.select('COUNT(response.id)', 'cnt'));
    const rows = await query.select('response.status', 'status')
      .addSelect('COUNT(response.id)', 'count')
      .addSelect('pg_current_snapshot()::text', 'snapshot')
      .groupBy('response.status')
      .getRawMany<StatusCount>();
    if (rows.length) this.remember(key, rows[0].snapshot, rows.reduce((sum, row) => sum + Number(row.count), 0));
    return rows;
  }

  private async recount(count: Query, key: string): Promise<number> {
    const row = await count.addSelect('pg_current_snapshot()::text', 'snapshot')
      .getRawOne<{ cnt: string; snapshot: string }>();
    const total = Number(row?.cnt || 0);
    if (row) this.remember(key, row.snapshot, total);
    return total;
  }

  // The deep-page reader has already opened a REPEATABLE READ transaction.
  // Its offset calculation and row selection see the snapshot checked here.
  async inRepeatableRead(manager: EntityManager, query: Query): Promise<number> {
    const count = query.select('COUNT(response.id)', 'cnt');
    const key = this.fingerprint(count);
    const previous = this.recent.get(key);
    if (previous) {
      const [row] = await manager.query('SELECT pg_current_snapshot()::text AS snapshot');
      if (row.snapshot === previous.snapshot) return previous.total;
    }
    return this.recount(count, key);
  }

  async firstPage(page: Query, query: Query): Promise<[number, Record<string, unknown>[]]> {
    const count = query.select('COUNT(response.id)', 'cnt');
    const key = this.fingerprint(count);
    const previous = this.recent.get(key);
    if (!previous) return Promise.all([this.recount(count, key), page.getRawMany()]);

    // Validate in the page statement itself, so a concurrent commit cannot slip
    // between checking the snapshot and reading the rows. Empty page one is exact.
    const rows = await page.addSelect('(SELECT pg_current_snapshot()::text = :countSnapshot)', 'sameSnapshot')
      .setParameter('countSnapshot', previous.snapshot)
      .getRawMany();
    if (!rows.length) return [0, []];
    return [rows[0].sameSnapshot === true ? previous.total : await this.recount(count, key), rows];
  }
}
