import type { CacheService } from '../../../cache/cache.service';
import { EXCLUSION_CACHE_PREFIX } from './workspace-constants';

export function exclusionGenerationKey(workspaceId: number): string {
  return `${EXCLUSION_CACHE_PREFIX}${workspaceId}:generation`;
}

export async function invalidateWorkspaceExclusions(cache: CacheService, workspaceId: number): Promise<boolean> {
  const generation = await cache.incr(exclusionGenerationKey(workspaceId));
  const deleted = await cache.delete(`${EXCLUSION_CACHE_PREFIX}${workspaceId}`);
  return generation > 0 && deleted;
}
