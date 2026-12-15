import type { CodingVersion } from '../../utils/effective-coding-status-expression.util';

export type CodingStatisticsVersion = CodingVersion;

export const CODING_STATISTICS_CACHE_KEY_PREFIX = 'coding-statistics:schema-v5';
export const LEGACY_CODING_STATISTICS_CACHE_KEY_PREFIXES = [
  'coding-statistics:schema-v4'
] as const;

export const CODING_STATISTICS_CACHE_VERSIONS: CodingStatisticsVersion[] = [
  'v1',
  'v2',
  'v3'
];

export function getCodingStatisticsCacheKey(
  workspaceId: number,
  version: CodingStatisticsVersion
): string {
  return `${CODING_STATISTICS_CACHE_KEY_PREFIX}:${workspaceId}:${version}`;
}

export function getCodingStatisticsMarkerKey(cacheKey: string): string {
  return `${cacheKey}:calculation`;
}

// Delete the result and revoke permission to publish any in-flight calculation in one Redis command.
export function getCodingStatisticsInvalidationKeys(
  workspaceId: number, version: CodingStatisticsVersion
): [string, ...string[]] {
  const key = getCodingStatisticsCacheKey(workspaceId, version);
  return [
    key,
    getCodingStatisticsMarkerKey(key),
    ...LEGACY_CODING_STATISTICS_CACHE_KEY_PREFIXES.map(prefix => `${prefix}:${workspaceId}:${version}`)
  ];
}
