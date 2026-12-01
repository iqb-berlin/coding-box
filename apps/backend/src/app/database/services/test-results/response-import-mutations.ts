import type { CodingFreshnessService } from '../coding/coding-freshness.service';
import { ReplacedCoding } from '../coding/coding-freshness.types';
import { uniquePositiveIds } from '../coding/coding-freshness.util';

export interface TestResultsMutationSummary {
  addedUnitIds: number[];
  changedUnitIds: number[];
  replacedCoding?: ReplacedCoding[];
  skippedExistingUnitIds?: number[];
  addedResponseIds?: number[];
  addedResponseCount: number;
  changedResponseCount: number;
  savedResponseCount?: number;
  deletedResponseCount?: number;
  skippedExistingResponseCount?: number;
}

export type ResponseProcessingResult = {
  replacedCoding?: ReplacedCoding[];
  success: boolean;
  saved: number;
  skipped: number;
  deleted: number;
  addedResponseIds: number[];
};

export function createMutationSummary(): TestResultsMutationSummary {
  return {
    addedUnitIds: [],
    changedUnitIds: [],
    replacedCoding: [],
    skippedExistingUnitIds: [],
    addedResponseIds: [],
    addedResponseCount: 0,
    changedResponseCount: 0,
    savedResponseCount: 0,
    deletedResponseCount: 0,
    skippedExistingResponseCount: 0
  };
}

export function mergeMutationSummary(
  target: TestResultsMutationSummary,
  source?: Partial<TestResultsMutationSummary> | null
): void {
  if (!source) {
    return;
  }
  target.addedUnitIds.push(...(source.addedUnitIds || []));
  target.skippedExistingUnitIds?.push(...(source.skippedExistingUnitIds || []));
  target.changedUnitIds.push(...(source.changedUnitIds || []));
  target.replacedCoding?.push(...(source.replacedCoding || []));
  target.addedResponseIds?.push(...(source.addedResponseIds || []));
  target.addedResponseCount += source.addedResponseCount || 0;
  target.changedResponseCount += source.changedResponseCount || 0;
  target.savedResponseCount =
    (target.savedResponseCount || 0) + (source.savedResponseCount || 0);
  target.deletedResponseCount =
    (target.deletedResponseCount || 0) + (source.deletedResponseCount || 0);
  target.skippedExistingResponseCount =
    (target.skippedExistingResponseCount || 0) +
    (source.skippedExistingResponseCount || 0);
}

export function recordUnitResponseChanges(
  summary: TestResultsMutationSummary,
  unitId: number,
  isNewUnit: boolean,
  responseResult: ResponseProcessingResult,
  metadataReplaced: boolean
): void {
  summary.savedResponseCount = responseResult.saved;
  summary.deletedResponseCount = responseResult.deleted;
  summary.skippedExistingResponseCount = responseResult.skipped;
  if (isNewUnit) {
    summary.addedUnitIds.push(unitId);
    summary.addedResponseCount += responseResult.saved;
    return;
  }
  if (responseResult.deleted === 0) {
    summary.addedResponseIds?.push(...responseResult.addedResponseIds);
  }
  if (responseResult.deleted > 0 || metadataReplaced) {
    summary.changedUnitIds.push(unitId);
    summary.replacedCoding = responseResult.replacedCoding;
    summary.changedResponseCount += responseResult.saved + responseResult.deleted;
  }
}

export function responseImportMutatedTestResults(
  mutationSummary: Partial<TestResultsMutationSummary>
): boolean {
  return (mutationSummary.addedUnitIds?.length || 0) > 0 ||
    (mutationSummary.changedUnitIds?.length || 0) > 0 ||
    (mutationSummary.addedResponseIds?.length || 0) > 0 ||
    (mutationSummary.addedResponseCount || 0) > 0 ||
    (mutationSummary.changedResponseCount || 0) > 0 ||
    (mutationSummary.savedResponseCount || 0) > 0 ||
    (mutationSummary.deletedResponseCount || 0) > 0;
}

export async function updateImportCodingFreshness(
  service: CodingFreshnessService | undefined,
  workspaceId: number,
  summary: TestResultsMutationSummary
): Promise<void> {
  if (!service) return;
  const addedUnits = uniquePositiveIds(summary.addedUnitIds);
  const changedUnits = uniquePositiveIds(summary.changedUnitIds);
  const addedResponses = uniquePositiveIds(summary.addedResponseIds || []);
  if (!addedUnits.length && !changedUnits.length && !addedResponses.length) return;
  await service.markUnitsPendingAfterImport(workspaceId, addedUnits, summary.addedResponseCount);
  if (addedResponses.length) {
    await service.markResponsesPendingAfterImport(workspaceId, addedResponses);
  }
  await service.markUnitsStaleAfterResultChange(workspaceId, changedUnits, 'RESULT_UPDATED', summary.replacedCoding);
}
