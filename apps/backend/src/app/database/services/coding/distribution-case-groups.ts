import { distributionHash } from './coding-job-distribution-planner';
import type { SlimResponse, DistributionPlanCaseGroup, DistributionItem } from './coding-job.types';

function compareResponsesByMode(
  mode: 'continuous' | 'alternating',
  a: SlimResponse,
  b: SlimResponse
): number {
  if (mode === 'alternating') {
    if (a.personLogin !== b.personLogin) return a.personLogin.localeCompare(b.personLogin);
    if (a.personCode !== b.personCode) return a.personCode.localeCompare(b.personCode);
    if (a.personGroup !== b.personGroup) return a.personGroup.localeCompare(b.personGroup);
    if (a.bookletName !== b.bookletName) return a.bookletName.localeCompare(b.bookletName);
    if (a.unitName !== b.unitName) return a.unitName.localeCompare(b.unitName);
    if (a.variableid !== b.variableid) return a.variableid.localeCompare(b.variableid);
    return a.id - b.id;
  }

  if (a.variableid !== b.variableid) return a.variableid.localeCompare(b.variableid);
  if (a.unitName !== b.unitName) return a.unitName.localeCompare(b.unitName);
  if (a.personLogin !== b.personLogin) return a.personLogin.localeCompare(b.personLogin);
  if (a.personCode !== b.personCode) return a.personCode.localeCompare(b.personCode);
  if (a.personGroup !== b.personGroup) return a.personGroup.localeCompare(b.personGroup);
  if (a.bookletName !== b.bookletName) return a.bookletName.localeCompare(b.bookletName);
  return a.id - b.id;
}

function getResponseStratumKey(
  response: SlimResponse,
  mode: 'continuous' | 'alternating'
): string {
  if (mode === 'alternating') {
    return [
      response.personGroup,
      response.bookletName,
      response.unitName,
      response.variableid
    ].join('::');
  }

  return [
    response.unitName,
    response.variableid,
    response.bookletName,
    response.personGroup
  ].join('::');
}

function getResponseAllocationCaseKey(
  response: SlimResponse,
  itemType: 'bundle' | 'variable'
): string {
  if (itemType === 'bundle') {
    return [
      'bundle-case',
      response.personLogin,
      response.personCode,
      response.personGroup,
      response.bookletName
    ].join('\u0000');
  }

  return `response:${response.id}`;
}

function getCaseGroupStratumKey(
  caseGroup: DistributionPlanCaseGroup,
  mode: 'continuous' | 'alternating',
  itemType: 'bundle' | 'variable'
): string {
  if (itemType === 'variable') {
    return getResponseStratumKey(
      caseGroup.representativeResponse,
      mode
    );
  }

  const response = caseGroup.representativeResponse;
  if (mode === 'alternating') {
    return [
      response.personGroup,
      response.bookletName
    ].join('::');
  }

  return [
    response.bookletName,
    response.personGroup
  ].join('::');
}

function sortCaseGroupsForDistribution(
  caseGroups: DistributionPlanCaseGroup[],
  mode: 'continuous' | 'alternating',
  seed: string,
  itemKey: string,
  itemType: 'bundle' | 'variable'
): DistributionPlanCaseGroup[] {
  const groups = new Map<string, DistributionPlanCaseGroup[]>();

  for (const caseGroup of caseGroups) {
    const key = getCaseGroupStratumKey(caseGroup, mode, itemType);
    const group = groups.get(key) || [];
    group.push(caseGroup);
    groups.set(key, group);
  }

  const groupEntries = Array.from(groups.entries())
    .map(([key, group]) => ({
      key,
      group: group.sort((a, b) => compareResponsesByMode(
        mode,
        a.representativeResponse,
        b.representativeResponse
      ))
    }))
    .sort((a, b) => {
      const hashA = distributionHash(
        `${seed}:${itemKey}:stratum:${a.key}`
      );
      const hashB = distributionHash(
        `${seed}:${itemKey}:stratum:${b.key}`
      );
      return hashA - hashB || a.key.localeCompare(b.key);
    });

  const result: DistributionPlanCaseGroup[] = [];
  for (let round = 0; result.length < caseGroups.length; round += 1) {
    for (const entry of groupEntries) {
      const caseGroup = entry.group[round];
      if (caseGroup) result.push(caseGroup);
    }
  }

  return result;
}

export function buildDistributionCaseGroups(
  item: DistributionItem,
  allItemResponses: SlimResponse[],
  filteredResponses: SlimResponse[],
  assignedResponseIds: Set<number>,
  seed: string
): DistributionPlanCaseGroup[] {
  const { type: itemType, itemKey, itemCaseOrderingMode: mode } = item;
  const assignedBundleCaseKeys =
    itemType === 'bundle' ?
      new Set(
        allItemResponses
          .filter(response => assignedResponseIds.has(response.id))
          .map(response => getResponseAllocationCaseKey(response, itemType))
      ) :
      new Set<string>();
  const casesByKey = new Map<string, SlimResponse[]>();

  filteredResponses.forEach(response => {
    const caseKey = getResponseAllocationCaseKey(response, itemType);
    if (assignedBundleCaseKeys.has(caseKey)) {
      return;
    }

    const responses = casesByKey.get(caseKey) || [];
    responses.push(response);
    casesByKey.set(caseKey, responses);
  });

  const caseGroups = Array.from(casesByKey.entries()).map(
    ([caseKey, responses]) => {
      const sortedResponses = [...responses].sort((a, b) => compareResponsesByMode(mode, a, b));
      return {
        caseKey,
        responses: sortedResponses,
        representativeResponse: sortedResponses[0]
      };
    }
  );

  return sortCaseGroupsForDistribution(
    caseGroups,
    mode,
    seed,
    itemKey,
    itemType
  );
}

export function countDistributionCasesInResponses(
  item: DistributionItem,
  responses: SlimResponse[]
): number {
  return new Set(
    responses.map(response => getResponseAllocationCaseKey(
      response,
      item.type
    ))
  ).size;
}
