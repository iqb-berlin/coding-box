import { BadRequestException } from '@nestjs/common';
import type { DistributionPlanCaseGroup, DistributionPlanItem, DistributionPlanRequest } from './coding-job.types';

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

export interface MarkedDistributionCase extends SelectedDistributionCase {
  isDoubleCoded: boolean;
}

export function markDoubleCodingCases(
  selected: SelectedDistributionCase[],
  settings: Pick<DistributionPlanRequest, 'doubleCodingAbsolute' | 'doubleCodingPercentage'>
): { markedCases: MarkedDistributionCase[]; doubleCodingCountsByItemKey: Map<string, number> } {
  const absolute = Number(settings.doubleCodingAbsolute || 0);
  const percentage = Number(settings.doubleCodingPercentage || 0);
  if (absolute > 0 && percentage > 0) {
    throw new BadRequestException('Use either doubleCodingAbsolute or doubleCodingPercentage, not both.');
  }

  const itemSizes = new Map<string, number>();
  for (const { item } of selected) {
    itemSizes.set(item.itemKey, (itemSizes.get(item.itemKey) ?? 0) + 1);
  }
  const doubleCodingCountsByItemKey = new Map<string, number>();
  for (const [key, size] of itemSizes) {
    let count = 0;
    if (absolute > 0) count = absolute;
    else if (percentage > 0) count = Math.ceil((percentage / 100) * size);
    doubleCodingCountsByItemKey.set(key, Math.min(size, count));
  }
  const remaining = new Map(doubleCodingCountsByItemKey);
  const markedCases = selected.map(entry => {
    const key = entry.item.itemKey;
    const count = remaining.get(key) ?? 0;
    if (count > 0) remaining.set(key, count - 1);
    return { ...entry, isDoubleCoded: count > 0 };
  });
  return { markedCases, doubleCodingCountsByItemKey };
}
