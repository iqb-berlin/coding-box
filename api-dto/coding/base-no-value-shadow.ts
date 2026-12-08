interface ShadowCoding {
  id: string;
  alias?: string;
  sourceType?: string;
  deriveSources?: unknown;
  codes?: unknown;
}

function normalizeId(value: unknown): string {
  return String(value ?? '').toUpperCase();
}

function emptyList(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

/** MMB102 stores the derived result under the public alias of an inert structural variable. */
export function findBaseNoValueShadow<T extends ShadowCoding>(
  codings: readonly T[],
  publicId: string,
  owners = codings.filter(coding => normalizeId(coding.alias || coding.id) === normalizeId(publicId))
): { base: T; derived: T } | undefined {
  if (owners.length !== 2) return undefined;
  const id = publicId.toUpperCase();
  const base = owners.find(coding => coding.sourceType === 'BASE_NO_VALUE' &&
    normalizeId(coding.id) !== id && emptyList(coding.codes) && emptyList(coding.deriveSources));
  const derived = owners.find(coding => coding.sourceType && coding.sourceType !== 'BASE' &&
    coding.sourceType !== 'BASE_NO_VALUE' && normalizeId(coding.id) === id &&
    Array.isArray(coding.deriveSources) && coding.deriveSources.length > 0);
  if (!base || !derived) return undefined;

  const baseId = normalizeId(base.id);
  const usedAsSource = codings.some(coding => Array.isArray(coding.deriveSources) &&
    coding.deriveSources.some(source => normalizeId(source) === baseId));
  return usedAsSource ? undefined : { base, derived };
}
