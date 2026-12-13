import type { DistributionVariableUsageByStatus } from '../coding/coding-job.service';
import { makeVariableKey, PlannedVariableUsageBatchRequest } from './job-definition-distribution';

interface ConflictContext {
  usageByRequestKey: Map<string | number, Map<string, DistributionVariableUsageByStatus>>;
  requestedUsageKey: string;
  availableUsageKey?: string | number;
  existingUsageRequests: PlannedVariableUsageBatchRequest[];
  requestedDeriveErrorVariableKeys: Set<string>;
  availableCasesByVariable: Map<string, number>;
  ignoreMissingValidationAvailabilityForVariableKeys?: Set<string>;
}

export function findVariableConflicts({
  usageByRequestKey,
  requestedUsageKey,
  availableUsageKey,
  existingUsageRequests,
  requestedDeriveErrorVariableKeys,
  availableCasesByVariable,
  ignoreMissingValidationAvailabilityForVariableKeys
}: ConflictContext): string[] {
  const reservedCasesByVariable = new Map<string, DistributionVariableUsageByStatus>();
  const requestedUsage = normalizeVariableUsageByKey(
    usageByRequestKey.get(requestedUsageKey) ||
      new Map<string, DistributionVariableUsageByStatus>()
  );
  const plannerAvailableUsage = availableUsageKey !== undefined ?
    normalizeVariableUsageByKey(
      usageByRequestKey.get(availableUsageKey) ||
        new Map<string, DistributionVariableUsageByStatus>()
    ) :
    requestedUsage;

  existingUsageRequests.forEach(usageRequest => {
    const usage = normalizeVariableUsageByKey(
      usageByRequestKey.get(usageRequest.key) ||
        new Map<string, DistributionVariableUsageByStatus>()
    );
    usage.forEach((usageCount, variableKey) => {
      addVariableUsageByStatus(reservedCasesByVariable, variableKey, usageCount);
    });
  });

  const unavailableVariables: string[] = [];

  requestedUsage.forEach((requestedUsageCount, variableKey) => {
    const includeDeriveError = requestedDeriveErrorVariableKeys.has(variableKey);
    const availableCases = availableCasesByVariable.get(variableKey);
    const requestedCases = getVariableUsageCountForConflict(
      requestedUsageCount,
      includeDeriveError
    );
    const reservedCases = getVariableUsageCountForConflict(
      reservedCasesByVariable.get(variableKey),
      includeDeriveError
    );
    const plannerAvailableCases = getVariableUsageCountForConflict(
      plannerAvailableUsage.get(variableKey),
      includeDeriveError
    );
    const remainingCases = plannerAvailableCases - reservedCases;

    const missingValidationAvailability =
      availableCases === undefined &&
      !ignoreMissingValidationAvailabilityForVariableKeys?.has(variableKey);

    if (missingValidationAvailability || remainingCases <= 0 || requestedCases > remainingCases) {
      unavailableVariables.push(variableKey.replace('::', ':'));
    }
  });

  return unavailableVariables;
}

export function getDeriveErrorVariableKeysFromUsageRequests(
  requests: Pick<
    PlannedVariableUsageBatchRequest,
  'selectedVariables' | 'selectedVariableBundles'
  >[]
): Set<string> {
  const keys = new Set<string>();

  requests.forEach(request => {
    (request.selectedVariables || []).forEach(variable => {
      if (variable.includeDeriveError === true) {
        keys.add(makeVariableKey(variable.unitName, variable.variableId));
      }
    });

    (request.selectedVariableBundles || []).forEach(bundle => {
      (bundle.variables || []).forEach(variable => {
        if (variable.includeDeriveError === true) {
          keys.add(makeVariableKey(variable.unitName, variable.variableId));
        }
      });
    });
  });

  return keys;
}

export function getAvailableCasesForConflict(
  variable: {
    availableCases: number;
    availableCasesWithDeriveError?: number;
  },
  includeDeriveError: boolean
): number {
  if (
    includeDeriveError &&
    typeof variable.availableCasesWithDeriveError === 'number' &&
    Number.isFinite(variable.availableCasesWithDeriveError)
  ) {
    return variable.availableCasesWithDeriveError;
  }

  return variable.availableCases;
}

function addVariableUsageByStatus(
  usageByVariable: Map<string, DistributionVariableUsageByStatus>,
  variableKey: string,
  usageToAdd: DistributionVariableUsageByStatus
): void {
  const currentUsage = usageByVariable.get(variableKey) || {
    regular: 0,
    deriveError: 0,
    total: 0
  };

  currentUsage.regular += usageToAdd.regular;
  currentUsage.deriveError += usageToAdd.deriveError;
  currentUsage.total += usageToAdd.total;
  usageByVariable.set(variableKey, currentUsage);
}

function normalizeVariableUsageByKey(
  usageByVariable: Map<string, DistributionVariableUsageByStatus>
): Map<string, DistributionVariableUsageByStatus> {
  const normalizedUsage = new Map<
    string,
    DistributionVariableUsageByStatus
  >();

  usageByVariable.forEach((usage, variableKey) => {
    const separatorIndex = variableKey.indexOf('::');
    const normalizedKey = separatorIndex < 0 ?
      variableKey :
      makeVariableKey(
        variableKey.slice(0, separatorIndex),
        variableKey.slice(separatorIndex + 2)
      );
    addVariableUsageByStatus(normalizedUsage, normalizedKey, usage);
  });

  return normalizedUsage;
}

function getVariableUsageCountForConflict(
  usage: DistributionVariableUsageByStatus | undefined,
  includeDeriveError: boolean
): number {
  if (!usage) {
    return 0;
  }

  return includeDeriveError ? usage.total : usage.regular;
}
