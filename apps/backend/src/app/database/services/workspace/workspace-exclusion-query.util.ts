import { SelectQueryBuilder, ObjectLiteral } from 'typeorm';

export type ResolvedWorkspaceExclusions = {
  globalIgnoredUnits: string[];
  ignoredBooklets: string[];
  testletIgnoredUnits: { bookletId: string; unitId: string; unitAlias?: string }[];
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

// PostgreSQL's default BTRIM only strips spaces. Use the same characters as String.trim().
const trimCharacters = String.raw`\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF`;

export const normalizedUnitSql = (expression: string): string => (
  `REGEXP_REPLACE(UPPER(BTRIM(${expression}, U&'${trimCharacters}')), '\\.XML$', '', 'i')`
);

export function isExcludedByResolvedExclusions(
  exclusions: ResolvedWorkspaceExclusions,
  bookletName: string | null | undefined,
  unit: string | { name: string; alias?: string | null } | null | undefined
): boolean {
  const occurrence = typeof unit === 'object' ? unit : null;
  const normalizedUnit = normalizeExclusionUnitId(typeof unit === 'string' ? unit : occurrence?.name);
  const globalUnit = normalizeExclusionUnitId(occurrence?.alias) || normalizedUnit;
  const normalizedBooklet = normalizeExclusionBookletId(bookletName);

  if (
    globalUnit &&
    exclusions.globalIgnoredUnits.map(normalizeExclusionUnitId)
      .includes(globalUnit)
  ) {
    return true;
  }

  if (
    normalizedBooklet &&
    exclusions.ignoredBooklets.map(normalizeExclusionBookletId)
      .includes(normalizedBooklet)
  ) {
    return true;
  }

  if (normalizedBooklet && normalizedUnit) {
    return exclusions.testletIgnoredUnits.some(t => (
      normalizeExclusionBookletId(t.bookletId) === normalizedBooklet &&
      normalizeExclusionUnitId((occurrence && t.unitAlias) || t.unitId) === normalizedUnit
    ));
  }

  return false;
}

export function applyResolvedExclusionsToQuery<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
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
