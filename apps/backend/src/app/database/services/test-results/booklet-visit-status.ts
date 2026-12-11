import {
  normalizeExclusionBookletId, normalizeExclusionUnitId, ResolvedWorkspaceExclusions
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
  exclusions?.testletIgnoredUnits.forEach(({ bookletId, unitId }) => {
    const key = normalizeExclusionBookletId(bookletId);
    const units = byBooklet.get(key) || [];
    units.push(normalizeExclusionUnitId(unitId));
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

// A visit refers to the booklet's navigation name, including when two occurrences
// share an original unit. Only units included in the current analysis count.
export function bookletVisitStatus(bookletId: string, bookletName: string, ignored: string, byBooklet: string): string {
  const normalized = "REGEXP_REPLACE(UPPER(u.name), '\\.XML$', '', 'i')";
  const visible = `NOT (${normalized} = ANY(CAST(${ignored} AS text[])))
    AND NOT (COALESCE(CAST(${byBooklet} AS jsonb) -> UPPER(${bookletName}), '[]'::jsonb) ? ${normalized})`;
  return `(CASE WHEN NOT ${hasBookletLogsSql(bookletId, visible)} THEN 'no_logs'
    ELSE (SELECT CASE WHEN COUNT(*) = 0 THEN NULL WHEN BOOL_AND(EXISTS (
      SELECT 1 FROM bookletlog bl WHERE bl.bookletid = u.bookletid
        AND bl.key = 'CURRENT_UNIT_ID' AND bl.parameter = u.name
    )) THEN 'complete' ELSE 'incomplete' END
    FROM unit u WHERE u.bookletid = ${bookletId} AND NULLIF(u.name, '') IS NOT NULL AND ${visible}) END)`;
}
