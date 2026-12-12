import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { applyIgnoredBookletsToQuery } from './test-results.util';
import {
  normalizeExclusionBookletId, normalizeExclusionUnitId, normalizedUnitSql, ResolvedWorkspaceExclusions
} from '../workspace/workspace-exclusion-query.util';

export const navigationStatusLabels = {
  complete: 'Navigationsmeldung für alle berücksichtigten Aufgaben',
  incomplete: 'Navigationsmeldung fehlt',
  no_logs: 'Keine Logdaten für diese Auswertung'
} as const;

export function normalizeNavigationStatus(value: string): string {
  const lower = value.toLowerCase();
  if (lower === 'keine logdaten importiert') return 'no_logs';
  if (lower === 'vollständig') return 'complete';
  if (lower === 'unvollständig') return 'incomplete';
  return Object.entries(navigationStatusLabels).find(([key, label]) => key === lower || label.toLowerCase() === lower)?.[0] ?? '';
}

export function visitExclusionParameters(exclusions?: ResolvedWorkspaceExclusions) {
  const byBooklet = new Map<string, string[]>();
  exclusions?.testletIgnoredUnits.forEach(({ bookletId, unitId, unitAlias }) => {
    const key = normalizeExclusionBookletId(bookletId);
    const units = byBooklet.get(key) || [];
    units.push(normalizeExclusionUnitId(unitAlias || unitId));
    byBooklet.set(key, units);
  });
  return {
    ignoredVisitUnits: (exclusions?.globalIgnoredUnits || []).map(normalizeExclusionUnitId),
    ignoredVisitUnitsByBooklet: JSON.stringify(Object.fromEntries(byBooklet))
  };
}

export function hasBookletLogsSql(bookletId: string, visibleUnit: string): string {
  return `(EXISTS (SELECT 1 FROM bookletlog bl WHERE bl.bookletid = ${bookletId})
    OR EXISTS (SELECT 1 FROM session s WHERE s.bookletid = ${bookletId})
    OR EXISTS (SELECT 1 FROM unit u JOIN unitlog ul ON ul.unitid = u.id
      WHERE u.bookletid = ${bookletId} AND ${visibleUnit}))`;
}

// The imported alias column holds the original file ID. Navigation and testlet
// exclusions refer to the occurrence name inside this particular booklet.
export function visibleLogUnitSql(unit: string, bookletName: string, ignored = ':ignoredVisitUnits', byBooklet = ':ignoredVisitUnitsByBooklet'): string {
  const occurrence = normalizedUnitSql(`${unit}.name`);
  const original = `COALESCE(NULLIF(${normalizedUnitSql(`${unit}.alias`)}, ''), ${occurrence})`;
  return `NOT (${original} = ANY(CAST(${ignored} AS text[])))
    AND NOT (COALESCE(CAST(${byBooklet} AS jsonb) -> UPPER(${bookletName}), '[]'::jsonb) ? ${occurrence})`;
}

export function applyLogUnitExclusions<T extends ObjectLiteral>(query: SelectQueryBuilder<T>, exclusions: ResolvedWorkspaceExclusions): void {
  applyIgnoredBookletsToQuery(query, exclusions.ignoredBooklets);
  if (exclusions.globalIgnoredUnits.length || exclusions.testletIgnoredUnits.length) {
    query.andWhere(visibleLogUnitSql('unit', 'bookletinfo.name'), visitExclusionParameters(exclusions));
  }
}

export function missingNavigationSql(bookletId: string, visibleUnit: string): string {
  return `EXISTS (SELECT 1 FROM unit u WHERE u.bookletid = ${bookletId} AND NULLIF(u.name, '') IS NOT NULL
    AND ${visibleUnit} AND NOT EXISTS (SELECT 1 FROM bookletlog bl WHERE bl.bookletid = u.bookletid
      AND bl.key = 'CURRENT_UNIT_ID' AND bl.parameter = u.name))`;
}

export function bookletVisitStatus(bookletId: string, bookletName: string, ignored: string, byBooklet: string): string {
  const visible = visibleLogUnitSql('u', bookletName, ignored, byBooklet);
  return `(CASE WHEN NOT ${hasBookletLogsSql(bookletId, visible)} THEN 'no_logs'
    WHEN ${missingNavigationSql(bookletId, visible)} THEN 'incomplete'
    WHEN EXISTS (SELECT 1 FROM unit u WHERE u.bookletid = ${bookletId} AND NULLIF(u.name, '') IS NOT NULL
      AND ${visible}) THEN 'complete' END)`;
}
