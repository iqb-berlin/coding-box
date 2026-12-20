import * as cheerio from 'cheerio';
import type { EntityManager } from 'typeorm';
import FileUpload from '../../entities/file_upload.entity';
import type { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import {
  normalizeExclusionBookletId, normalizeExclusionUnitId, ResolvedWorkspaceExclusions
} from '../workspace/workspace-exclusion-query.util';

// Only log events use occurrence IDs for testlets and original IDs for global
// exclusions. Never mutate the shared (cached) answer and coding exclusions.
export async function resolveLogExclusions(
  workspaceId: number,
  service: WorkspaceExclusionService,
  manager: EntityManager,
  exclusions?: ResolvedWorkspaceExclusions
): Promise<ResolvedWorkspaceExclusions> {
  const resolved = exclusions ?? await service.resolveExclusionsForQueries(workspaceId);
  if (!resolved.testletIgnoredUnits.length) return resolved;

  const settings = await service.getExclusions(workspaceId, manager);
  const ignored = new Map<string, Set<string>>();
  for (const { bookletId, testletId } of settings.ignoredTestlets || []) {
    const key = normalizeExclusionBookletId(bookletId);
    const ids = ignored.get(key) ?? new Set<string>();
    ids.add(normalizeExclusionBookletId(testletId));
    ignored.set(key, ids);
  }
  const files = await manager.getRepository(FileUpload).find({
    where: { workspace_id: workspaceId, file_type: 'Booklet' },
    select: { file_id: true, data: true }
  });
  const testletIgnoredUnits: ResolvedWorkspaceExclusions['testletIgnoredUnits'] = [];
  for (const file of files) {
    const bookletId = normalizeExclusionBookletId(file.file_id);
    const ids = ignored.get(bookletId);
    if (!ids) continue;
    const $ = cheerio.load(file.data, { xmlMode: true });
    $('Unit, unit').each((_, element) => {
      const unit = $(element);
      const excluded = unit.parents('Testlet, testlet').toArray()
        .some(parent => ids.has(normalizeExclusionBookletId($(parent).attr('id'))));
      const unitId = normalizeExclusionUnitId(unit.attr('alias')) || normalizeExclusionUnitId(unit.attr('id'));
      if (excluded && unitId) testletIgnoredUnits.push({ bookletId, unitId });
    });
  }
  return { ...resolved, testletIgnoredUnits };
}

export function isExcludedLogUnit(
  exclusions: ResolvedWorkspaceExclusions, booklet: string | undefined, unit: { name: string; alias?: string | null }
): boolean {
  const name = normalizeExclusionUnitId(unit.name);
  const original = normalizeExclusionUnitId(unit.alias) || name;
  const bookletId = normalizeExclusionBookletId(booklet);
  return exclusions.globalIgnoredUnits.some(id => normalizeExclusionUnitId(id) === original) ||
    exclusions.testletIgnoredUnits.some(item => (
      normalizeExclusionBookletId(item.bookletId) === bookletId && normalizeExclusionUnitId(item.unitId) === name
    ));
}
