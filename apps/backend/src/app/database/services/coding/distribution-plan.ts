import { BadRequestException } from '@nestjs/common';
import { DERIVE_ERROR_STATUS } from '../../utils/manual-coding-candidate.util';
import { buildAggregationGroups, getAggregationVariableKey } from './aggregation-metrics.util';
import { BundleAggregationExclusions } from './bundle-aggregation';
import { CodingJobDistributionPlanner } from './coding-job-distribution-planner';
import {
  isSafeKey, DistributionItem, DistributionPlan, DistributionPlanItem, DistributionVariableUsageByStatus,
  DistributionVariableUsageCaseStatus, DistributionVariableUsageContext, DistributionVariableUsageRequest,
  DistributableResponses, JobCreationWarning, SlimResponse, VariableReference
} from './coding-job.types';
import { buildDistributionCaseGroups } from './distribution-case-groups';
import { markDoubleCodingCases, selectCasesWithGlobalCap } from './distribution-case-selection';
import { projectDistributionPlan } from './distribution-plan-result';
import { distributionItems, getDistributionSeed, type prepareDistribution } from './distribution-request';
import { deduplicateSlimResponsesForManualCoding } from './slim-response-deduplication';

type DistributionInputs = Omit<DistributionVariableUsageContext, 'assignedResponseIdsByExcludedJobDefinitionId'>;

function responseMatchesVariableReference(
  response: SlimResponse,
  variable: VariableReference
): boolean {
  if (
    getAggregationVariableKey(response.unitName, response.variableid) !==
      getAggregationVariableKey(variable.unitName, variable.variableId)
  ) {
    return false;
  }

  return (
    response.statusV1 !== DERIVE_ERROR_STATUS ||
    variable.includeDeriveError === true
  );
}

function getResponseUsageStatus(
  response: SlimResponse
): DistributionVariableUsageCaseStatus {
  return response.statusV1 === DERIVE_ERROR_STATUS ? 'deriveError' : 'regular';
}

function getDistributableResponses(
  allItemResponses: SlimResponse[],
  context: DistributionInputs,
  bundleId?: number
): DistributableResponses {
  const { aggregationThreshold, matchingFlags, derivedVariableSets } = context;
  const { responses, assignedResponseIds } = deduplicateSlimResponsesForManualCoding(
    allItemResponses, context.assignedResponseIds
  );
  const filteredResponses: SlimResponse[] = [];
  const exclusions = bundleId !== undefined && aggregationThreshold !== null ? new BundleAggregationExclusions() : undefined;
  const caseStatusesByResponseId = new Map<number, DistributionVariableUsageCaseStatus>();
  let totalResponses = 0;

  const addUnassigned = (response: SlimResponse) => {
    if (assignedResponseIds.has(response.id)) return;
    filteredResponses.push(response);
    caseStatusesByResponseId.set(response.id, getResponseUsageStatus(response));
    totalResponses += 1;
  };

  if (aggregationThreshold === null) {
    responses.forEach(addUnassigned);
  } else {
    const groups = buildAggregationGroups(responses, matchingFlags, aggregationThreshold, derivedVariableSets);
    for (const group of groups) {
      if (group.responses.length < aggregationThreshold) {
        group.responses.forEach(addUnassigned);
        continue;
      }
      const alreadyAssigned = group.responses.some(response => assignedResponseIds.has(response.id));
      const first = alreadyAssigned ? undefined : group.responses.reduce((a, b) => (a.id < b.id ? a : b));
      exclusions?.recordGroup(group.responses, first, bundleId, assignedResponseIds);
      if (!first) continue;
      filteredResponses.push(first);
      const regular = group.responses.some(response => response.statusV1 !== DERIVE_ERROR_STATUS);
      caseStatusesByResponseId.set(first.id, regular ? 'regular' : 'deriveError');
      totalResponses += group.responses.length;
    }
  }

  return {
    filteredResponses: exclusions?.attach(filteredResponses, bundleId) ?? filteredResponses,
    uniqueCases: filteredResponses.length,
    totalResponses,
    caseStatusesByResponseId
  };
}

function availabilityWarnings(variables: VariableReference[], context: DistributionInputs): JobCreationWarning[] {
  const warnings: JobCreationWarning[] = [];
  if (!context.assignedResponseIds.size) return warnings;

  for (const variable of variables) {
    const responses = context.allResponses.filter(response => responseMatchesVariableReference(response, variable));
    const totalCases = getDistributableResponses(responses, { ...context, assignedResponseIds: new Set() }).uniqueCases;
    const availableCases = getDistributableResponses(responses, context).uniqueCases;
    if (availableCases >= totalCases) continue;

    warnings.push({
      unitName: variable.unitName,
      variableId: variable.variableId,
      message: `Variable: nur noch ${availableCases} von ${totalCases} Fällen verfügbar`,
      casesInJobs: totalCases - availableCases,
      availableCases
    });
  }
  return warnings;
}

function selectDistributionCases(
  items: DistributionItem[], seed: string, context: DistributionInputs, maxCodingCases?: number | null
) {
  const planItems: DistributionPlanItem[] = [];
  for (const item of items) {
    if (!isSafeKey(item.itemKey)) continue;
    const responses = context.allResponses.filter(response => (
      item.itemVariables.some(variable => responseMatchesVariableReference(response, variable))
    ));
    const { filteredResponses, totalResponses, caseStatusesByResponseId } = getDistributableResponses(
      responses, context, item.type === 'bundle' ? item.item.id : undefined
    );
    const availableCases = buildDistributionCaseGroups(
      item, responses, filteredResponses, context.assignedResponseIds, seed
    );
    planItems.push({
      ...item,
      uniqueCases: availableCases.length,
      totalResponses,
      availableCases,
      caseStatusesByResponseId,
      selectedCases: []
    });
  }

  const selectedCases = selectCasesWithGlobalCap(planItems, maxCodingCases ?? undefined);
  return { planItems, selectedCases };
}

export function calculateDistributionPlan(
  prepared: ReturnType<typeof prepareDistribution>,
  context: DistributionInputs
): DistributionPlan {
  const {
    request, items, variables, seed, coders
  } = prepared;
  const { planItems, selectedCases } = selectDistributionCases(items, seed, context, request.maxCodingCases);
  const { markedCases, doubleCodingCountsByItemKey } = markDoubleCodingCases(selectedCases, request);
  if (coders.length < 2 && markedCases.some(entry => entry.isDoubleCoded)) {
    throw new BadRequestException('Double coding requires at least 2 selected coders.');
  }

  const allocation = new CodingJobDistributionPlanner().assignCoders(coders, markedCases, doubleCodingCountsByItemKey, seed);
  return {
    ...projectDistributionPlan(planItems, coders, allocation),
    matchingFlags: context.matchingFlags,
    warnings: availabilityWarnings(variables, context)
  };
}

export function calculateDistributionUsage(
  workspaceId: number,
  request: DistributionVariableUsageRequest,
  context: DistributionVariableUsageContext
): Map<string, DistributionVariableUsageByStatus> {
  const excludedId = Number(request.excludeJobDefinitionId);
  const assignedResponseIds = context.assignedResponseIdsByExcludedJobDefinitionId.get(excludedId) ?? context.assignedResponseIds;
  const { selectedCases } = selectDistributionCases(
    distributionItems(request), getDistributionSeed(workspaceId, request), { ...context, assignedResponseIds }, request.maxCodingCases
  );
  const usageByVariable = new Map<string, DistributionVariableUsageByStatus>();
  for (const { item, caseGroup } of selectedCases) {
    for (const response of caseGroup.responses) {
      const variable = item.itemVariables.find(candidate => responseMatchesVariableReference(response, candidate));
      const key = variable ? `${variable.unitName}::${variable.variableId}` : `${response.unitName}::${response.variableid}`;
      const status = item.caseStatusesByResponseId.get(response.id) ?? getResponseUsageStatus(response);
      const usage = usageByVariable.get(key) || { regular: 0, deriveError: 0, total: 0 };
      usage[status] += 1;
      usage.total += 1;
      usageByVariable.set(key, usage);
    }
  }
  return usageByVariable;
}
