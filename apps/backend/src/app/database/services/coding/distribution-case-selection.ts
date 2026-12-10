import type { DistributionPlanCaseGroup, DistributionPlanItem } from './coding-job.types';

export interface SelectedDistributionCase {
  item: DistributionPlanItem;
  caseGroup: DistributionPlanCaseGroup;
}

/** Take one whole case per item per round. Each item retains its own selected groups. */
export function selectCasesWithGlobalCap(
  items: DistributionPlanItem[], maxCodingCases?: number
): SelectedDistributionCase[] {
  const limit = typeof maxCodingCases === 'number' && maxCodingCases > 0 ? maxCodingCases : Infinity;
  const queues = items.map(item => ({ item, nextIndex: 0 }));
  const selected: SelectedDistributionCase[] = [];
  const seen = new Set<string>();

  while (selected.length < limit) {
    const countBeforeRound = selected.length;
    for (const queue of queues) {
      const { item } = queue;
      while (queue.nextIndex < item.availableCases.length) {
        const caseGroup = item.availableCases[queue.nextIndex];
        queue.nextIndex += 1;
        const key = `${item.itemKey}\u0000${caseGroup.caseKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ item, caseGroup });
        item.selectedCases.push(caseGroup);
        break;
      }
      if (selected.length >= limit) break;
    }
    if (selected.length === countBeforeRound) break;
  }
  return selected;
}
