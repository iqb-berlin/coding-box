import type { VariableCoverageOverviewDto } from '../../../../../../../api-dto/coding/coding-coverage.dto';
import type { JobDefinition } from '../../entities/job-definition.entity';
import type { VariableBundle } from '../../entities/variable-bundle.entity';
import { CODING_INCOMPLETE_STATUS, INTENDED_INCOMPLETE_STATUS } from '../../utils/manual-coding-candidate.util';
import {
  getCoveredSourceKeysForManualDerivedVariables, isCoveredSourceVariable,
  summarizeCoveredSourceVariables, UnitVariableReference
} from '../../utils/manual-coding-scope.util';
import { getDefinitionVariables } from './coding-definition-variables.util';
import { getAggregationVariableKey } from './aggregation-metrics.util';

export interface VariableDefinitionReference {
  id: number;
  name?: string;
  status: string;
}

export interface VariableCaseCount extends UnitVariableReference {
  caseCount: number;
  unitNameAliases: string[];
}

export interface EffectiveVariableCaseCoverage {
  effectiveTotalCasesToCode: number;
  effectiveCasesInJobs: number;
}

export interface ManualCodingVariableLookups {
  validVariableSets: Map<string, Set<string>>;
  manualInstructionSets: Map<string, Set<string>>;
  derivedVariablesBySourceMap: Map<string, Set<string>>;
}

interface CoverageCandidate extends UnitVariableReference {
  statusV1: number | string | null;
}

export interface VariableCoverageRow extends CoverageCandidate {
  caseCount: string | number;
}

export function toUppercaseVariableSetMap(
  variableMap: Map<string, Set<string>>
): Map<string, Set<string>> {
  const normalized = new Map<string, Set<string>>();
  variableMap.forEach((variables: Set<string>, unitNameKey: string) => {
    normalized.set(unitNameKey.toUpperCase(), variables);
  });
  return normalized;
}

export function getCoverageVariableKey(
  unitName: string,
  variableId: string
): string {
  return `${unitName.toUpperCase()}:${variableId}`;
}

// Apply the same source exclusion to individual cases and grouped variable counts.
export function selectManualCoverage<T extends CoverageCandidate>(
  rows: T[], lookups: ManualCodingVariableLookups, count: (row: T) => string | number
) {
  const { validVariableSets, manualInstructionSets, derivedVariablesBySourceMap } = lookups;
  const valid = (row: T) => validVariableSets.get(row.unitName?.toUpperCase())?.has(row.variableId);
  const coveredSources = getCoveredSourceKeysForManualDerivedVariables(
    rows.filter(row => Number(row.statusV1) === CODING_INCOMPLETE_STATUS && valid(row)),
    derivedVariablesBySourceMap
  );
  const intended: T[] = [];
  const selected = rows.filter(row => {
    const status = Number(row.statusV1);
    if (status === CODING_INCOMPLETE_STATUS) return valid(row);
    if (status === INTENDED_INCOMPLETE_STATUS) {
      if (!valid(row) || !manualInstructionSets.get(row.unitName?.toUpperCase())?.has(row.variableId)) return false;
      intended.push(row);
    }
    // Assigned derive errors may lack a variable definition.
    return !isCoveredSourceVariable(row, coveredSources);
  });
  const excludedSourceSummary = summarizeCoveredSourceVariables(
    intended.map(row => ({ unitName: row.unitName, variableId: row.variableId, responseCount: count(row) })),
    coveredSources,
    derivedVariablesBySourceMap
  );
  return { selected, excludedSourceSummary };
}

function groupVariables(rows: VariableCoverageRow[]) {
  const variables = new Map<string, VariableCaseCount>();
  for (const { unitName, variableId, caseCount } of rows) {
    const key = getCoverageVariableKey(unitName, variableId);
    const existing = variables.get(key);
    if (existing) {
      existing.caseCount += Number(caseCount);
      if (!existing.unitNameAliases.includes(unitName)) existing.unitNameAliases.push(unitName);
    } else {
      variables.set(key, {
        unitName, variableId, caseCount: Number(caseCount), unitNameAliases: [unitName]
      });
    }
  }
  return variables;
}

export function planVariableCoverage(
  rows: VariableCoverageRow[], lookups: ManualCodingVariableLookups,
  definitions: JobDefinition[], bundles: Map<number, VariableBundle>
) {
  const { selected, excludedSourceSummary } = selectManualCoverage(rows, lookups, row => row.caseCount);
  const variables = groupVariables(selected);
  const byStatus = { draft: new Set<string>(), pending_review: new Set<string>(), approved: new Set<string>() };
  const definitionCounts = new Map<string, number>();
  for (const definition of definitions) {
    // The same variable can be assigned directly and through a bundle in one definition.
    const keys = new Set(getDefinitionVariables(definition, bundles).map(
      variable => getCoverageVariableKey(variable.unitName, variable.variableId)
    ));
    for (const key of keys) {
      if (!variables.has(key)) continue;
      byStatus[definition.status].add(key);
      definitionCounts.set(key, (definitionCounts.get(key) ?? 0) + 1);
    }
  }
  const covered = [...variables].filter(([key]) => definitionCounts.has(key)).map(([, item]) => item);
  const statusTotalVariables = new Set(rows.map(row => getCoverageVariableKey(row.unitName, row.variableId))).size;
  return {
    variables, covered, byStatus, definitionCounts, statusTotalVariables, excludedSourceSummary
  };
}

export function summarizeVariableCoverage(
  plan: ReturnType<typeof planVariableCoverage>,
  effective: Map<string, EffectiveVariableCaseCoverage>,
  conflicts: Map<string, VariableDefinitionReference[]>
): VariableCoverageOverviewDto {
  const {
    variables, covered, byStatus, definitionCounts, statusTotalVariables, excludedSourceSummary
  } = plan;
  const conflicted: VariableCoverageOverviewDto['coverageByStatus']['conflicted'] = [];
  for (const [variableKey, count] of definitionCounts) {
    const conflictingDefinitions = conflicts.get(variableKey);
    if (count > 1 && conflictingDefinitions && conflictingDefinitions.length > 1) {
      conflicted.push({ variableKey, conflictingDefinitions });
    }
  }
  let full = 0;
  let partial = 0;
  for (const variable of covered) {
    const cases = effective.get(getAggregationVariableKey(variable.unitName, variable.variableId));
    if (!cases || cases.effectiveCasesInJobs <= 0) continue;
    if (cases.effectiveTotalCasesToCode > 0 && cases.effectiveCasesInJobs >= cases.effectiveTotalCasesToCode) {
      full += 1;
    } else {
      partial += 1;
    }
  }
  return {
    totalVariables: variables.size,
    coveredVariables: covered.length,
    coveredByDraft: byStatus.draft.size,
    coveredByPendingReview: byStatus.pending_review.size,
    coveredByApproved: byStatus.approved.size,
    conflictedVariables: conflicted.length,
    missingVariables: variables.size - covered.length,
    partiallyAbgedeckteVariablen: partial,
    fullyAbgedeckteVariablen: full,
    coveragePercentage: variables.size ? (covered.length / variables.size) * 100 : 0,
    variableCaseCounts: Array.from(variables.values(), ({ unitName, variableId, caseCount }) => (
      { unitName, variableId, caseCount }
    )),
    coverageByStatus: {
      draft: [...byStatus.draft],
      pending_review: [...byStatus.pending_review],
      approved: [...byStatus.approved],
      conflicted
    },
    statusTotalVariables,
    coveredSourceVariableCount: excludedSourceSummary.coveredSourceVariableCount,
    coveredSourceResponseCount: excludedSourceSummary.coveredSourceResponseCount
  };
}
