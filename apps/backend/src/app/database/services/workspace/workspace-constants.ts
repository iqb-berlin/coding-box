export const EXCLUSION_CACHE_PREFIX = 'workspace-exclusions-';
export const OVERVIEW_STATS_CACHE_PREFIX = 'workspace-overview-stats-';
export const FLAT_FREQUENCIES_CACHE_PREFIX = 'flat-frequencies-';
export const REPLAY_RESPONSE_CACHE_SUFFIX = ':v9';

export function replayResponseCacheVersionKey(workspaceId: number): string {
  return `replay-response-version:${workspaceId}`;
}
