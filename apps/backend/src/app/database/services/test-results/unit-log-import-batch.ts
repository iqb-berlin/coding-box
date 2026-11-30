import { Repository } from 'typeorm';
import { Unit } from '../../entities/unit.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { TcMergeUnit } from '../shared';

/** One audited import transaction. Keep the first or last nonempty log set per unit, in input order. */
export class UnitLogImportBatch {
  private readonly units = new Map<string, Unit>();
  private readonly pending = new Map<number, TcMergeUnit['logs']>();

  private constructor(
    units: Unit[],
    private readonly existing: Set<number>,
    private readonly repository: Repository<UnitLog>
  ) {
    for (const unit of units) {
      this.units.set(JSON.stringify([unit.bookletid, unit.name, unit.alias]), unit);
    }
  }

  static async load(personIds: number[], units: Repository<Unit>, logs: Repository<UnitLog>) {
    const rows = await units.createQueryBuilder('u')
      .select(['u.id', 'u.bookletid', 'u.name', 'u.alias'])
      .innerJoin('u.booklet', 'b')
      .where('b.personid = ANY(:personIds)', { personIds })
      .getMany();
    const logged = await logs.createQueryBuilder('l').select('DISTINCT l.unitid', 'id')
      .where('l.unitid = ANY(:ids)', { ids: rows.map(row => row.id) }).getRawMany<{ id: number }>();
    return new UnitLogImportBatch(rows, new Set(logged.map(row => row.id)), logs);
  }

  resolve(bookletId: number, unit: TcMergeUnit) {
    return this.units.get(JSON.stringify([bookletId, unit.id, unit.alias])) ||
      this.units.get(JSON.stringify([bookletId, unit.id, unit.id]));
  }

  add(id: number, logs: TcMergeUnit['logs'], overwrite: boolean) {
    const count = logs?.length || 0;
    if (!overwrite && (this.existing.has(id) || this.pending.has(id))) {
      return { success: true, saved: 0, skipped: count };
    }
    if (count) this.pending.set(id, logs);
    return { success: true, saved: count, skipped: 0 };
  }

  async flush(): Promise<void> {
    const replaceIds = Array.from(this.pending.keys()).filter(id => this.existing.has(id));
    if (replaceIds.length) {
      await this.repository.createQueryBuilder().delete().where('unitid = ANY(:ids)', { ids: replaceIds }).execute();
    }
    let entries: Pick<UnitLog, 'unitid' | 'key' | 'parameter' | 'ts'>[] = [];
    const insert = () => this.repository.createQueryBuilder().insert().values(entries).updateEntity(false)
      .execute();
    for (const [unitid, logs] of this.pending) {
      for (const log of logs) {
        entries.push({
          unitid, key: log.key, parameter: log.parameter, ts: Number(log.ts)
        });
        if (entries.length === 1000) {
          await insert();
          entries = [];
        }
      }
    }
    if (entries.length) await insert();
  }
}
