import {
  normalizeExclusionBookletId, normalizeExclusionUnitId, ResolvedWorkspaceExclusions
} from '../workspace/workspace-exclusion-query.util';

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

// A visit refers to the booklet's navigation name, including when two occurrences
// share an original unit. Only units included in the current analysis count.
export function bookletVisitStatus(bookletId: string, bookletName: string, ignored: string, byBooklet: string): string {
  const normalized = "REGEXP_REPLACE(UPPER(u.name), '\\.XML$', '', 'i')";
  return `(SELECT CASE WHEN BOOL_AND(EXISTS (
    SELECT 1 FROM bookletlog bl WHERE bl.bookletid = u.bookletid
      AND bl.key = 'CURRENT_UNIT_ID' AND bl.parameter = u.name
  )) THEN 'complete' ELSE 'incomplete' END
  FROM unit u WHERE u.bookletid = ${bookletId} AND NULLIF(u.name, '') IS NOT NULL
    AND NOT (${normalized} = ANY(CAST(${ignored} AS text[])))
    AND NOT (COALESCE(CAST(${byBooklet} AS jsonb) -> UPPER(${bookletName}), '[]'::jsonb) ? ${normalized}))`;
}
