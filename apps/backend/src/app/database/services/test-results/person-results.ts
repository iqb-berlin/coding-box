import type { UnitTagDto } from '../../../../../../../api-dto/unit-tags/unit-tag.dto';
import type { PersonTestResult } from '../../../../../../../api-dto/test-results/person-test-result';
import type { BookletLog } from '../../entities/bookletLog.entity';
import type { Unit } from '../../entities/unit.entity';
import { statusNumberToString } from '../../utils/response-status-converter';
import { createExclusionMatcher, ResolvedWorkspaceExclusions } from '../workspace/workspace-exclusion-query.util';

function groupById<T>(rows: T[], idOf: (row: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const id = idOf(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

function unitResults(unit: Unit) {
  const unique = new Map((unit.responses ?? []).map(response => [response.id, response]));
  return Array.from(unique.values(), response => ({
    id: response.id,
    unitid: response.unitid,
    variableid: response.variableid,
    status: statusNumberToString(response.status) || 'UNSET',
    value: response.value || '',
    subform: response.subform || '',
    code: response.code_v1,
    score: response.score_v1,
    codedstatus: statusNumberToString(response.status_v1) || 'UNSET'
  }));
}

export function buildPersonResults(
  booklets: Omit<PersonTestResult, 'logs' | 'units'>[],
  units: Unit[],
  logs: BookletLog[],
  tags: UnitTagDto[],
  exclusions: ResolvedWorkspaceExclusions
): PersonTestResult[] {
  const excluded = createExclusionMatcher(exclusions);
  const unitsByBooklet = groupById(units, unit => unit.bookletid);
  const logsByBooklet = groupById(logs, log => log.bookletid);
  const tagsByUnit = groupById(tags, tag => tag.unitId);

  return booklets.map(booklet => ({
    ...booklet,
    logs: (logsByBooklet.get(booklet.id) ?? []).map(log => ({
      id: log.id,
      bookletid: log.bookletid,
      ts: String(log.ts ?? ''),
      key: log.key,
      parameter: log.parameter ?? ''
    })),
    units: (unitsByBooklet.get(booklet.id) ?? [])
      .filter(unit => !excluded(booklet.name, unit.name))
      .map(unit => ({
        id: unit.id,
        name: unit.name,
        alias: unit.alias,
        results: unitResults(unit),
        tags: tagsByUnit.get(unit.id) ?? []
      }))
  }));
}
