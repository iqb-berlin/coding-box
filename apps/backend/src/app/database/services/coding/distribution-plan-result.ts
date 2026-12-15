import type { DistributionAllocation } from './coding-job-distribution-planner';
import {
  isSafeKey, type DistributionDoubleCodingInfo, type DistributionPlan, type DistributionSummary, type DistributionPlanItem,
  type NormalizedDistributionCoder, type SlimResponse
} from './coding-job.types';

type DistributionResult = Omit<DistributionPlan, 'matchingFlags' | 'warnings'>;

function buildEmptyDoubleCodingInfo(
  coders: NormalizedDistributionCoder[]
): DistributionDoubleCodingInfo {
  const doubleCodedCasesPerCoder: Record<string, number> = {};
  const doubleCodedCasesPerCoderId: Record<string, number> = {};

  coders.forEach(coder => {
    if (isSafeKey(coder.displayKey)) {
      doubleCodedCasesPerCoder[coder.displayKey] = 0;
    }
    doubleCodedCasesPerCoderId[String(coder.id)] = 0;
  });

  return {
    totalCases: 0,
    distinctCases: 0,
    codingTasksTotal: 0,
    doubleCodedCases: 0,
    singleCodedCasesAssigned: 0,
    doubleCodedCasesPerCoder,
    doubleCodedCasesPerCoderId
  };
}

export function projectDistributionPlan(
  items: DistributionPlanItem[], coders: NormalizedDistributionCoder[], allocation: DistributionAllocation
): DistributionResult {
  const result: DistributionResult = {
    distribution: {},
    distributionByCoderId: {},
    doubleCodingInfo: {},
    aggregationInfo: {},
    plannedCases: [],
    jobsToCreate: [],
    pairDistribution: Object.fromEntries(allocation.pairCounts),
    tasksPerCoder: Object.fromEntries(coders.map(coder => [coder.id, allocation.coderLoads.get(coder.id)?.tasks ?? 0])),
    coderWeights: Object.fromEntries(coders.map(coder => [coder.id, coder.weight]))
  };
  const jobsByItem = new Map<string, Map<number, SlimResponse[]>>();
  const codersById = new Map(coders.map(coder => [coder.id, coder]));
  for (const item of items) {
    const { itemKey, uniqueCases, totalResponses } = item;
    result.aggregationInfo[itemKey] = { uniqueCases, totalResponses };
    result.doubleCodingInfo[itemKey] = buildEmptyDoubleCodingInfo(coders);
    result.distribution[itemKey] = Object.fromEntries(coders.filter(coder => isSafeKey(coder.displayKey)).map(coder => [coder.displayKey, 0]));
    result.distributionByCoderId[itemKey] = Object.fromEntries(coders.map(coder => [coder.id, 0]));
  }

  for (const {
    item, caseGroup, assignedCoders, isDoubleCoded
  } of allocation.assignedCases) {
    const { itemKey } = item;
    const info = result.doubleCodingInfo[itemKey];
    const jobs = jobsByItem.get(itemKey) ?? new Map<number, SlimResponse[]>();
    jobsByItem.set(itemKey, jobs);
    const assignedCoderIds = assignedCoders.map(coder => coder.id);
    // Each selected group is one distinct case. Each response assigned to a coder is a task.
    info.distinctCases += 1;
    if (isDoubleCoded) info.doubleCodedCases += 1;
    else info.singleCodedCasesAssigned += 1;
    info.codingTasksTotal += caseGroup.responses.length * assignedCoders.length;
    info.totalCases = info.codingTasksTotal;
    for (const coder of assignedCoders) {
      result.distributionByCoderId[itemKey][coder.id] += 1;
      if (isDoubleCoded) info.doubleCodedCasesPerCoderId[coder.id] += 1;
      if (isSafeKey(coder.displayKey)) {
        result.distribution[itemKey][coder.displayKey] += 1;
        if (isDoubleCoded) info.doubleCodedCasesPerCoder[coder.displayKey] += 1;
      }
      const subset = jobs.get(coder.id) ?? [];
      subset.push(...caseGroup.responses);
      jobs.set(coder.id, subset);
    }
    for (const response of caseGroup.responses) {
      result.plannedCases.push({
        item, response, allocationCaseKey: caseGroup.caseKey, isDoubleCoded, assignedCoderIds
      });
    }
  }

  for (const item of items) {
    for (const [coderId, unitSubset] of jobsByItem.get(item.itemKey) ?? []) {
      const coder = codersById.get(coderId);
      if (coder && unitSubset.length) result.jobsToCreate.push({ item, coder, unitSubset });
    }
  }
  return result;
}

export function summarizeDistribution(plan: DistributionPlan): DistributionSummary {
  return {
    distribution: plan.distribution,
    distributionByCoderId: plan.distributionByCoderId,
    doubleCodingInfo: plan.doubleCodingInfo,
    aggregationInfo: plan.aggregationInfo,
    matchingFlags: plan.matchingFlags,
    warnings: plan.warnings,
    pairDistribution: plan.pairDistribution,
    tasksPerCoder: plan.tasksPerCoder,
    coderWeights: plan.coderWeights
  };
}
