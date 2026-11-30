import { Repository } from 'typeorm';
import Persons from '../../entities/persons.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { Person, TcMergeUnit } from '../shared';

export type MatchedLogPerson = { person: Person; personId: number | undefined };
type LogUnit = Pick<Unit, 'id' | 'bookletid' | 'name' | 'alias'>;

export async function matchLogPersons(persons: Person[], repository: Repository<Persons>): Promise<MatchedLogPerson[]> {
  if (!persons.length) return [];
  const existing = await repository.find({
    where: persons.map(({
      group, code, login, workspace_id
    }) => ({
      group, code, login, workspace_id
    })),
    select: {
      id: true, group: true, code: true, login: true, workspace_id: true
    }
  });
  const personKey = (p: Pick<Person, 'workspace_id' | 'group' | 'login' | 'code'>) => JSON.stringify([p.workspace_id, p.group, p.login, p.code]);
  const ids = new Map(existing.map(person => [personKey(person), person.id]));
  return persons.map(person => ({ person, personId: ids.get(personKey(person)) }));
}

/** One audited import transaction. Keep the first or last nonempty log set per unit, in input order. */
export class UnitLogImportBatch {
  private readonly units = new Map<string, LogUnit>();
  private readonly pending = new Map<number, TcMergeUnit['logs']>();

  private constructor(
    units: LogUnit[],
    private readonly existing: Set<number>,
    private readonly repository: Repository<UnitLog>
  ) {
    for (const unit of units) {
      this.units.set(JSON.stringify([unit.bookletid, unit.name, unit.alias]), unit);
    }
  }

  static async load(persons: MatchedLogPerson[], units: Repository<Unit>, logs: Repository<UnitLog>) {
    const targets = [];
    for (const { person, personId } of persons) {
      if (personId === undefined) continue;
      for (const booklet of person.booklets || []) {
        if (!booklet?.id) continue;
        for (const unit of booklet.units || []) {
          if (unit?.id && unit.logs?.length) {
            targets.push({
              personid: personId, booklet: booklet.id, name: unit.id, alias: unit.alias
            });
          }
        }
      }
    }
    if (!targets.length) return new UnitLogImportBatch([], new Set(), logs);

    // Lock the resolved units in a common order, even when they have no logs yet.
    const rows = await units.query<LogUnit[]>(`
      SELECT u.id, u.bookletid, u.name, u.alias
      FROM unit u
      WHERE u.id IN (
        SELECT matched.id
        FROM jsonb_to_recordset($1::jsonb) AS target(personid integer, booklet text, name text, alias text)
        JOIN bookletinfo bi ON bi.name = target.booklet
        JOIN booklet b ON b.infoid = bi.id AND b.personid = target.personid
        CROSS JOIN LATERAL (
          SELECT candidate.id FROM unit candidate
          WHERE candidate.bookletid = b.id AND candidate.name = target.name
            AND candidate.alias IN (target.alias, target.name)
          ORDER BY (candidate.alias = target.alias) DESC NULLS LAST, candidate.id
          LIMIT 1
        ) matched
      )
      ORDER BY u.id FOR NO KEY UPDATE OF u
    `, [JSON.stringify(targets)]);
    if (!rows.length) return new UnitLogImportBatch([], new Set(), logs);
    // A separate READ COMMITTED statement sees inserts committed while the lock was waiting.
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
