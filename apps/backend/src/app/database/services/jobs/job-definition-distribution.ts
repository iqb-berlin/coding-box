import { randomUUID } from 'crypto';
import type {
  JobDefinition,
  JobDefinitionVariable,
  JobDefinitionVariableBundle,
  CaseOrderingMode
} from '../../entities/job-definition.entity';
import type User from '../../entities/user.entity';
import { DEFAULT_CODER_CAPACITY_PERCENT, ResolvedCoderAssignments } from './job-definition-coders';

interface JobDefinitionForUsage {
  id?: number;
  assigned_variables?: JobDefinitionVariable[];
  assigned_variable_bundles?: JobDefinitionVariableBundle[];
  max_coding_cases?: number | null;
  case_ordering_mode?: CaseOrderingMode;
  distribution_seed?: string;
}

export type PlannedVariableUsageBatchRequest = {
  key: string | number;
  selectedVariables: JobDefinitionVariable[];
  selectedVariableBundles: JobDefinitionDistributionVariableBundle[];
  maxCodingCases?: number | null;
  caseOrderingMode?: CaseOrderingMode;
  jobDefinitionId?: number;
  excludeJobDefinitionId?: number;
  distributionSeed?: string;
};

type JobDefinitionDistributionVariableBundle = {
  id: number;
  name: string;
  caseOrderingMode?: CaseOrderingMode;
  variables: JobDefinitionVariable[];
};

export type DefinitionDistributionRequest = {
  selectedVariables: JobDefinitionVariable[];
  selectedVariableBundles: JobDefinitionDistributionVariableBundle[];
  selectedCoders: {
    id: number;
    name: string;
    username: string;
    capacityPercent: number;
  }[];
  doubleCodingAbsolute?: number;
  doubleCodingPercentage?: number;
  caseOrderingMode?: CaseOrderingMode;
  maxCodingCases?: number | null;
  jobDefinitionId: number;
  distributionSeed: string;
  showScore: boolean;
  allowComments: boolean;
  suppressGeneralInstructions: boolean;
  missingsProfileId: number;
};

export function makeVariableKey(unitName: string, variableId: string): string {
  return `${unitName.toUpperCase()}::${variableId}`;
}

export function buildDistributionVariableSelection(
  assignedVariables: JobDefinitionVariable[] = [],
  assignedVariableBundles: JobDefinitionVariableBundle[] = []
): {
  selectedVariables: JobDefinitionVariable[];
  selectedVariableBundles: JobDefinitionDistributionVariableBundle[];
} {
  const assignedVariableOptionsByKey = assignedVariables.reduce(
    (variablesByKey, variable) => {
      const key = makeVariableKey(variable.unitName, variable.variableId);
      const existing = variablesByKey.get(key);
      variablesByKey.set(key, {
        ...variable,
        ...(existing?.includeDeriveError === true || variable.includeDeriveError === true ?
          { includeDeriveError: true } :
          {})
      });
      return variablesByKey;
    },
    new Map<string, JobDefinitionVariable>()
  );
  const selectedVariableBundles = assignedVariableBundles.map(bundle => ({
    id: bundle.id,
    name: bundle.name,
    caseOrderingMode: bundle.caseOrderingMode,
    variables: (bundle.variables || []).map(variable => {
      const assignedVariable = assignedVariableOptionsByKey.get(
        makeVariableKey(variable.unitName, variable.variableId)
      );

      return {
        ...variable,
        ...(variable.includeDeriveError === true || assignedVariable?.includeDeriveError === true ?
          { includeDeriveError: true } :
          {})
      };
    })
  }));
  const bundleVariableKeys = new Set(
    selectedVariableBundles
      .flatMap(bundle => bundle.variables)
      .map(variable => makeVariableKey(variable.unitName, variable.variableId))
  );

  return {
    selectedVariables: Array.from(assignedVariableOptionsByKey.values()).filter(
      variable => !bundleVariableKeys.has(makeVariableKey(variable.unitName, variable.variableId))
    ),
    selectedVariableBundles
  };
}

export function createDistributionSeed(workspaceId: number): string {
  return `job-definition:${workspaceId}:${randomUUID()}`;
}

export function getDefinitionDistributionSeed(
  jobDefinition: Pick<JobDefinition, 'id' | 'workspace_id' | 'distribution_seed'>
): string {
  if (jobDefinition.distribution_seed) {
    return jobDefinition.distribution_seed;
  }

  if (jobDefinition.id !== undefined && jobDefinition.id !== null) {
    return `job-definition:${jobDefinition.id}`;
  }

  return createDistributionSeed(jobDefinition.workspace_id);
}

export function buildPlannedVariableUsageBatchRequest(
  key: string | number,
  definition: JobDefinitionForUsage
): PlannedVariableUsageBatchRequest {
  const variableSelection = buildDistributionVariableSelection(
    definition.assigned_variables || [],
    definition.assigned_variable_bundles || []
  );

  return {
    key,
    selectedVariables: variableSelection.selectedVariables,
    selectedVariableBundles: variableSelection.selectedVariableBundles,
    caseOrderingMode: definition.case_ordering_mode,
    maxCodingCases: definition.max_coding_cases,
    jobDefinitionId: definition.id,
    distributionSeed: definition.distribution_seed
  };
}

export function mergeSavedBundleVariableOptions(
  fullVariables: JobDefinitionVariable[] = [],
  savedVariables: JobDefinitionVariable[] = []
): JobDefinitionVariable[] {
  const savedVariablesByKey = new Map(
    savedVariables.map(variable => [
      makeVariableKey(variable.unitName, variable.variableId),
      variable
    ])
  );

  return fullVariables.map(variable => {
    const savedVariable = savedVariablesByKey.get(
      makeVariableKey(variable.unitName, variable.variableId)
    );

    return {
      ...variable,
      ...(variable.includeDeriveError === true || savedVariable?.includeDeriveError === true ?
        { includeDeriveError: true } :
        {})
    };
  });
}

export function toOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  const numberValue = Number(value);
  return Number.isNaN(numberValue) ? undefined : numberValue;
}

export function buildDistributionRequest(
  jobDefinition: JobDefinition,
  coderAssignments: ResolvedCoderAssignments,
  assignedUsers: Pick<User, 'id' | 'username'>[],
  missingsProfileId: number
): DefinitionDistributionRequest {
  const variableSelection = buildDistributionVariableSelection(
    jobDefinition.assigned_variables || [],
    jobDefinition.assigned_variable_bundles || []
  );
  const assignedCoderIds = coderAssignments.assignedCoders;
  const capacityByCoderId = new Map(
    coderAssignments.assignedCoderConfigs.map(config => [config.coderId, config.capacityPercent])
  );
  const assignedUsersById = new Map(assignedUsers.map(user => [user.id, user]));
  const selectedCoders = assignedCoderIds.map(coderId => {
    const username = assignedUsersById.get(coderId)?.username || `Coder ${coderId}`;
    return {
      id: coderId,
      name: username,
      username,
      capacityPercent: capacityByCoderId.get(coderId) ?? DEFAULT_CODER_CAPACITY_PERCENT
    };
  });

  return {
    selectedVariables: variableSelection.selectedVariables,
    selectedVariableBundles: variableSelection.selectedVariableBundles,
    selectedCoders,
    doubleCodingAbsolute: jobDefinition.double_coding_absolute,
    doubleCodingPercentage: toOptionalNumber(jobDefinition.double_coding_percentage),
    caseOrderingMode: jobDefinition.case_ordering_mode,
    maxCodingCases: jobDefinition.max_coding_cases,
    jobDefinitionId: jobDefinition.id,
    distributionSeed: getDefinitionDistributionSeed(jobDefinition),
    showScore: jobDefinition.show_score,
    allowComments: jobDefinition.allow_comments,
    suppressGeneralInstructions: jobDefinition.suppress_general_instructions,
    missingsProfileId
  };
}

/** Once jobs exist, their assignments already account for the reserved cases. */
export function definitionsForPlanning(
  definitions: JobDefinition[],
  createdCounts: ReadonlyMap<number, number>,
  excludeJobDefinitionId?: number
): JobDefinition[] {
  return definitions.filter(definition => definition.id !== undefined &&
    definition.id !== excludeJobDefinitionId &&
    (createdCounts.get(definition.id) ?? 0) === 0);
}

export function buildDefinitionUsageRequest(definition: JobDefinition): PlannedVariableUsageBatchRequest {
  return buildPlannedVariableUsageBatchRequest(definition.id, {
    ...definition,
    distribution_seed: getDefinitionDistributionSeed(definition)
  });
}
