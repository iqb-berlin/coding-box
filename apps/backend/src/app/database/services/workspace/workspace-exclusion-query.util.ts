import type { WhereExpressionBuilder } from 'typeorm';

export type ResolvedWorkspaceExclusions = {
  globalIgnoredUnits: string[];
  ignoredBooklets: string[];
  testletIgnoredUnits: { bookletId: string; unitId: string }[];
};

export type ExclusionQueryOptions = {
  unitAlias?: string | null;
  bookletInfoAlias?: string | null;
  unitNameExpression?: string | null;
  bookletNameExpression?: string | null;
  parameterPrefix?: string;
};

export const normalizeExclusionUnitId = (
  value: string | null | undefined
): string => String(value || '').trim().toUpperCase().replace(/\.XML$/i, '');

export const normalizeExclusionBookletId = (
  value: string | null | undefined
): string => String(value || '').trim().toUpperCase();

export const normalizedUnitSql = (expression: string): string => (
  `REGEXP_REPLACE(UPPER(${expression}), '\\.XML$', '', 'i')`
);

/** Index the normalized exclusions once when filtering a full result set. */
export function createExclusionMatcher(exclusions: ResolvedWorkspaceExclusions) {
  const units = new Set(exclusions.globalIgnoredUnits.map(normalizeExclusionUnitId));
  const booklets = new Set(exclusions.ignoredBooklets.map(normalizeExclusionBookletId));
  const byBooklet = new Map<string, Set<string>>();
  for (const { bookletId, unitId } of exclusions.testletIgnoredUnits) {
    const key = normalizeExclusionBookletId(bookletId);
    const ignored = byBooklet.get(key) ?? new Set<string>();
    ignored.add(normalizeExclusionUnitId(unitId));
    byBooklet.set(key, ignored);
  }

  return (bookletName?: string | null, unitName?: string | null): boolean => {
    const unit = normalizeExclusionUnitId(unitName);
    const booklet = normalizeExclusionBookletId(bookletName);
    return Boolean((unit && units.has(unit)) || (booklet && booklets.has(booklet)) ||
      (booklet && unit && byBooklet.get(booklet)?.has(unit)));
  };
}

export function isExcludedByResolvedExclusions(
  exclusions: ResolvedWorkspaceExclusions,
  bookletName: string | null | undefined,
  unitName: string | null | undefined
): boolean {
  // One-off checks can short-circuit without allocating a complete index.
  const unit = normalizeExclusionUnitId(unitName);
  const booklet = normalizeExclusionBookletId(bookletName);
  if (unit && exclusions.globalIgnoredUnits.some(id => normalizeExclusionUnitId(id) === unit)) return true;
  if (booklet && exclusions.ignoredBooklets.some(id => normalizeExclusionBookletId(id) === booklet)) return true;
  return !!booklet && !!unit && exclusions.testletIgnoredUnits.some(entry => (
    normalizeExclusionBookletId(entry.bookletId) === booklet && normalizeExclusionUnitId(entry.unitId) === unit
  ));
}

export function applyResolvedExclusionsToQuery(
  qb: Pick<WhereExpressionBuilder, 'andWhere'>,
  exclusions: ResolvedWorkspaceExclusions,
  options: ExclusionQueryOptions = {}
): void {
  let unitExpression: string | null | undefined;
  if (options.unitNameExpression !== undefined) {
    unitExpression = options.unitNameExpression;
  } else {
    unitExpression = options.unitAlias === null ?
      null :
      `${options.unitAlias || 'unit'}.name`;
  }

  let bookletExpression: string | null | undefined;
  if (options.bookletNameExpression !== undefined) {
    bookletExpression = options.bookletNameExpression;
  } else {
    bookletExpression = options.bookletInfoAlias === null ?
      null :
      `${options.bookletInfoAlias || 'bookletinfo'}.name`;
  }
  const prefix = options.parameterPrefix || 'workspaceExclusion';

  if (unitExpression && exclusions.globalIgnoredUnits.length > 0) {
    qb.andWhere(
      `${normalizedUnitSql(unitExpression)} NOT IN (:...${prefix}IgnoredUnits)`,
      {
        [`${prefix}IgnoredUnits`]: exclusions.globalIgnoredUnits
          .map(normalizeExclusionUnitId)
      }
    );
  }

  if (bookletExpression && exclusions.ignoredBooklets.length > 0) {
    qb.andWhere(
      `UPPER(${bookletExpression}) NOT IN (:...${prefix}IgnoredBooklets)`,
      {
        [`${prefix}IgnoredBooklets`]: exclusions.ignoredBooklets
          .map(normalizeExclusionBookletId)
      }
    );
  }

  if (
    unitExpression &&
    bookletExpression &&
    exclusions.testletIgnoredUnits.length > 0
  ) {
    const condition = exclusions.testletIgnoredUnits
      .map((_, i: number) => (
        `(UPPER(${bookletExpression}) = :${prefix}Booklet${i} AND ${normalizedUnitSql(unitExpression)} = :${prefix}Unit${i})`
      ))
      .join(' OR ');
    const params: Record<string, string> = {};
    exclusions.testletIgnoredUnits.forEach((t, i: number) => {
      params[`${prefix}Booklet${i}`] = normalizeExclusionBookletId(t.bookletId);
      params[`${prefix}Unit${i}`] = normalizeExclusionUnitId(t.unitId);
    });
    qb.andWhere(`NOT (${condition})`, params);
  }
}
