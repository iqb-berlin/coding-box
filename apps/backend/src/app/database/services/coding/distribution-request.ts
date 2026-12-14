import { BadRequestException } from '@nestjs/common';
import { getAggregationVariableKey } from './aggregation-metrics.util';
import { distributionHash } from './coding-job-distribution-planner';
import {
  isSafeKey, DistributionCoderInput, NormalizedDistributionCoder, DistributionPlanRequest,
  DistributionVariableUsageRequest, VariableReference, DistributionItem,
  DEFAULT_DISTRIBUTION_CODER_WEIGHT, MIN_DISTRIBUTION_CODER_CAPACITY_PERCENT,
  MAX_DISTRIBUTION_CODER_CAPACITY_PERCENT
} from './coding-job.types';

export function getDistributionSeed(
  workspaceId: number,
  request: Pick<DistributionPlanRequest, 'distributionSeed' | 'jobDefinitionId'>
): string {
  const { distributionSeed, jobDefinitionId } = request;
  if (distributionSeed !== undefined && distributionSeed !== null && distributionSeed !== '') {
    return String(distributionSeed);
  }
  if (jobDefinitionId !== undefined && jobDefinitionId !== null) {
    return `job-definition:${jobDefinitionId}`;
  }
  return `workspace:${workspaceId}:distributed-coding`;
}

function normalizeDistributionCoders(
  selectedCoders: DistributionCoderInput[],
  seed: string
): NormalizedDistributionCoder[] {
  if (!selectedCoders || selectedCoders.length === 0) {
    throw new BadRequestException('At least one coder must be selected.');
  }

  const seenCoderIds = new Set<number>();
  const nameCounts = new Map<string, number>();

  for (const coder of selectedCoders) {
    const coderId = Number(coder.id);
    if (!Number.isInteger(coderId) || coderId < 1) {
      throw new BadRequestException(
        'Selected coders must have positive integer IDs.'
      );
    }
    if (seenCoderIds.has(coderId)) {
      throw new BadRequestException(
        `Duplicate coder ID ${coderId} is not allowed.`
      );
    }
    seenCoderIds.add(coderId);
    nameCounts.set(coder.name, (nameCounts.get(coder.name) || 0) + 1);
  }

  return selectedCoders
    .map(coder => {
      let weight = DEFAULT_DISTRIBUTION_CODER_WEIGHT;

      if (coder.capacityPercent !== undefined) {
        const capacityPercent = Number(coder.capacityPercent);
        if (
          !Number.isFinite(capacityPercent) ||
          capacityPercent < MIN_DISTRIBUTION_CODER_CAPACITY_PERCENT ||
          capacityPercent > MAX_DISTRIBUTION_CODER_CAPACITY_PERCENT
        ) {
          throw new BadRequestException(
            `selectedCoders.capacityPercent must be between ${MIN_DISTRIBUTION_CODER_CAPACITY_PERCENT} and ${MAX_DISTRIBUTION_CODER_CAPACITY_PERCENT}.`
          );
        }
        weight = capacityPercent / 100;
      } else if (coder.weight !== undefined) {
        const explicitWeight = Number(coder.weight);
        if (!Number.isFinite(explicitWeight) || explicitWeight <= 0) {
          throw new BadRequestException(
            'selectedCoders.weight must be greater than 0.'
          );
        }
        weight = explicitWeight;
      }

      const displayKey =
        (nameCounts.get(coder.name) || 0) > 1 || !isSafeKey(coder.name) ?
          `${coder.name} (#${coder.id})` :
          coder.name;

      return {
        id: Number(coder.id),
        name: coder.name,
        username: coder.username,
        weight,
        displayKey,
        tieBreaker: distributionHash(
          `${seed}:coder:${coder.id}`
        )
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

export function deduplicateVariableReferences(
  variables: VariableReference[]
): VariableReference[] {
  const uniqueVariables = new Map<string, VariableReference>();

  variables.forEach(variable => {
    const key = getAggregationVariableKey(
      variable.unitName,
      variable.variableId
    );
    const existing = uniqueVariables.get(key);
    uniqueVariables.set(key, {
      ...variable,
      includeDeriveError:
        existing?.includeDeriveError === true ||
        variable.includeDeriveError === true ?
          true :
          undefined
    });
  });

  return Array.from(uniqueVariables.values());
}

export function distributionItems(request: DistributionVariableUsageRequest): DistributionItem[] {
  const mode = request.caseOrderingMode || 'continuous';
  const bundles = request.selectedVariableBundles || [];
  const nameCounts = new Map<string, number>();
  for (const bundle of bundles) {
    nameCounts.set(bundle.name, (nameCounts.get(bundle.name) || 0) + 1);
  }

  const items = bundles.map<DistributionItem>(bundle => ({
    type: 'bundle',
    item: bundle,
    itemKey: `bundle:${bundle.id}`,
    itemLabel: (nameCounts.get(bundle.name) || 0) > 1 ? `${bundle.name} (#${bundle.id})` : bundle.name,
    itemVariables: bundle.variables,
    itemCaseOrderingMode: bundle.caseOrderingMode || mode
  }));
  for (const variable of request.selectedVariables || []) {
    const key = `${variable.unitName}::${variable.variableId}`;
    items.push({
      type: 'variable',
      item: variable,
      itemKey: key,
      itemLabel: key,
      itemVariables: [variable],
      itemCaseOrderingMode: mode
    });
  }
  return items;
}

export function prepareDistribution(workspaceId: number, request: DistributionPlanRequest) {
  const seed = getDistributionSeed(workspaceId, request);
  const items = distributionItems(request);
  return {
    seed,
    items,
    coders: normalizeDistributionCoders(request.selectedCoders, seed),
    variables: deduplicateVariableReferences(items.flatMap(item => item.itemVariables)),
    request
  };
}
