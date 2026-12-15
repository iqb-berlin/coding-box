import {
  normalizedUnitSql, normalizeExclusionBookletId, normalizeExclusionUnitId, ResolvedWorkspaceExclusions
} from '../workspace/workspace-exclusion-query.util';
import type { LogAnomalySqlFragment } from './workspace-test-results.types';

// Match String.trim() in the detail view, independent of the database locale.
// PostgreSQL's one-argument btrim only strips ordinary spaces.
const whitespace = ' \\0009\\000a\\000b\\000c\\000d\\00a0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200a\\2028\\2029\\202f\\205f\\3000\\feff';

function unitAliasSql(column: string): string {
  return `NULLIF(BTRIM(${column}, U&'${whitespace}'), '')`;
}

export function unitVisibilitySql(
  unitNameExpression: string,
  exclusions: ResolvedWorkspaceExclusions | undefined,
  parameterPrefix: string,
  bookletNameExpression = 'bookletinfo.name'
): LogAnomalySqlFragment {
  const conditions: string[] = [];
  const params: Record<string, string | string[]> = {};
  const normalizedUnitExpression =
    normalizedUnitSql(unitNameExpression);

  if (exclusions?.globalIgnoredUnits.length) {
    conditions.push(
      `${normalizedUnitExpression} NOT IN (:...${parameterPrefix}IgnoredUnits)`
    );
    params[`${parameterPrefix}IgnoredUnits`] =
      exclusions.globalIgnoredUnits.map(normalizeExclusionUnitId);
  }

  if (exclusions?.testletIgnoredUnits.length) {
    const testletCondition = exclusions.testletIgnoredUnits
      .map((_, index) => (
        `(UPPER(${bookletNameExpression}) = :${parameterPrefix}Booklet${index} ` +
        `AND ${normalizedUnitExpression} = :${parameterPrefix}Unit${index})`
      ))
      .join(' OR ');
    conditions.push(`NOT (${testletCondition})`);
    exclusions.testletIgnoredUnits.forEach((ignoredUnit, index) => {
      params[`${parameterPrefix}Booklet${index}`] =
        normalizeExclusionBookletId(ignoredUnit.bookletId);
      params[`${parameterPrefix}Unit${index}`] =
        normalizeExclusionUnitId(ignoredUnit.unitId);
    });
  }

  return {
    sql: conditions.length > 0 ? conditions.join(' AND ') : 'TRUE',
    params
  };
}

export function missingUnitVisitsSql(
  exclusions: ResolvedWorkspaceExclusions | undefined, prefix: string
): LogAnomalySqlFragment {
  const visible = unitVisibilitySql('u3.name', exclusions, prefix);
  return {
    sql: `EXISTS (
      SELECT 1 FROM unit u3
      WHERE u3.bookletid = "bookletEntity"."id"
        AND ${unitAliasSql('u3.alias')} IS NOT NULL
        AND ${visible.sql}
        AND NOT EXISTS (
          SELECT 1 FROM bookletlog bl
          WHERE bl.bookletid = "bookletEntity"."id"
            AND bl.key = 'CURRENT_UNIT_ID'
            AND ${unitAliasSql('bl.parameter')} = ${unitAliasSql('u3.alias')}
        )
    )`,
    params: visible.params
  };
}

// A booklet without any visible alias cannot prove completion. It also has
// no missing visit to report as an anomaly.
export function unitProgressSql(exclusions: ResolvedWorkspaceExclusions): LogAnomalySqlFragment {
  const visible = unitVisibilitySql('u2.name', exclusions, 'progressVisible');
  const missing = missingUnitVisitsSql(exclusions, 'progressMissing');
  return {
    sql: `CASE WHEN EXISTS (
      SELECT 1 FROM unit u2
      WHERE u2.bookletid = "bookletEntity"."id"
        AND ${unitAliasSql('u2.alias')} IS NOT NULL
        AND ${visible.sql}
    ) AND NOT ${missing.sql} THEN 'complete' ELSE 'incomplete' END`,
    params: { ...visible.params, ...missing.params }
  };
}
