import type { CodingAnalysisService } from '../coding/coding-analysis.service';
import type { CodingFreshnessService } from '../coding/coding-freshness.service';
import type { WorkspaceTestResultsService } from './workspace-test-results.service';

export interface TestResultsMutationSummary {
  addedUnitIds: number[];
  changedUnitIds: number[];
  skippedExistingUnitIds?: number[];
  addedResponseIds?: number[];
  addedResponseCount: number;
  changedResponseCount: number;
  savedResponseCount?: number;
  deletedResponseCount?: number;
  skippedExistingResponseCount?: number;
}

export function createMutationSummary(): Required<TestResultsMutationSummary> {
  return {
    addedUnitIds: [],
    changedUnitIds: [],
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
  target: Required<TestResultsMutationSummary>,
  source?: Partial<TestResultsMutationSummary> | null
): void {
  if (!source) return;
  for (const key of ['addedUnitIds', 'changedUnitIds', 'skippedExistingUnitIds', 'addedResponseIds'] as const) {
    for (const id of source[key] ?? []) target[key].push(id);
  }
  for (const key of [
    'addedResponseCount', 'changedResponseCount', 'savedResponseCount', 'deletedResponseCount', 'skippedExistingResponseCount'
  ] as const) {
    target[key] += source[key] ?? 0;
  }
}

/** Skipping existing units is observable in the report but leaves coding results untouched. */
export function hasResponseChanges(summary: Partial<TestResultsMutationSummary>): boolean {
  return [
    summary.addedUnitIds?.length, summary.changedUnitIds?.length, summary.addedResponseIds?.length,
    summary.addedResponseCount, summary.changedResponseCount, summary.savedResponseCount, summary.deletedResponseCount
  ].some(count => (count ?? 0) > 0);
}

export async function invalidateResponseCaches(
  workspaceId: number,
  results: Pick<WorkspaceTestResultsService, 'invalidateCodingStatisticsCache' | 'invalidateCodingAvailabilityCache'>,
  analysis?: Pick<CodingAnalysisService, 'invalidateCache'>
): Promise<void> {
  await Promise.all([
    analysis?.invalidateCache(workspaceId),
    results.invalidateCodingStatisticsCache(workspaceId),
    results.invalidateCodingAvailabilityCache(workspaceId)
  ]);
}

export async function updateResponseFreshness(
  workspaceId: number,
  summary: TestResultsMutationSummary,
  freshness?: Pick<CodingFreshnessService, 'markUnitsPendingAfterImport' | 'markResponsesPendingAfterImport' | 'markUnitsStaleAfterResultChange'>
): Promise<void> {
  if (!freshness) return;
  await freshness.markUnitsPendingAfterImport(workspaceId, summary.addedUnitIds, summary.addedResponseCount);
  if (summary.addedResponseIds?.length) {
    await freshness.markResponsesPendingAfterImport(workspaceId, summary.addedResponseIds);
  }
  await freshness.markUnitsStaleAfterResultChange(workspaceId, summary.changedUnitIds, 'RESULT_UPDATED');
}
