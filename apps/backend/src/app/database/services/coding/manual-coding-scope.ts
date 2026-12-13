import {
  getCoveredSourceKeysForManualDerivedVariables, isCoveredSourceVariable,
  ManualCodingExcludedSourceSummary, summarizeCoveredSourceVariables, UnitVariableReference
} from '../../utils/manual-coding-scope.util';
import { getAggregationVariableKey } from './aggregation-metrics.util';

export type ManualCodingVariableCaseCounts = {
  unitName: string;
  unitNameAliases?: string[];
  variableId: string;
  responseCount: number;
  deriveErrorResponseCount: number;
  isDerived: boolean;
  coderTrainingRequired: boolean;
};

export type ScopeCountRow = UnitVariableReference & { responseCount: string };

export interface ManualCodingScopeFromDb {
  variables: ManualCodingVariableCaseCounts[];
  excludedSourceSummary: ManualCodingExcludedSourceSummary;
}

type UnitVariables = Map<string, Set<string>>;

interface ScopeMetadata {
  variables: UnitVariables;
  derived: UnitVariables;
  training: UnitVariables;
  instructions: UnitVariables;
  sources: UnitVariables;
}

function byUnit(map: UnitVariables): UnitVariables {
  return new Map(Array.from(map, ([name, ids]) => [name.toUpperCase(), ids]));
}

function contains(map: UnitVariables, row: UnitVariableReference): boolean {
  return map.get(row.unitName?.toUpperCase())?.has(row.variableId) ?? false;
}

function instructedVariables(instructions: UnitVariables): UnitVariableReference[] {
  return Array.from(instructions).flatMap(([unitName, ids]) => (
    Array.from(ids, variableId => ({ unitName, variableId }))
  ));
}

/** Unit names match case-insensitively. Keep the original aliases for subsequent SQL queries. */
export function buildManualCodingScope(
  rows: { incomplete: ScopeCountRow[]; intended: ScopeCountRow[]; errors: ScopeCountRow[] },
  metadata: ScopeMetadata,
  options: { trainingRequired?: boolean; includeDeriveErrorOnly: boolean }
): ManualCodingScopeFromDb {
  const valid = byUnit(metadata.variables);
  const training = byUnit(metadata.training);
  const instructions = byUnit(metadata.instructions);
  const derived = byUnit(metadata.derived);
  const selected = (row: UnitVariableReference) => contains(valid, row) &&
    (options.trainingRequired === undefined || contains(training, row) === options.trainingRequired);

  const incomplete = rows.incomplete.filter(selected);
  const intended = rows.intended.filter(row => selected(row) && contains(instructions, row));
  const covered = getCoveredSourceKeysForManualDerivedVariables(incomplete, metadata.sources);
  // A derived variable can cover a source for errors even without a regular incomplete response.
  const coveredForErrors = options.includeDeriveErrorOnly ?
    getCoveredSourceKeysForManualDerivedVariables(instructedVariables(instructions).filter(selected), metadata.sources) :
    new Set<string>();

  const groups = new Map<string, Required<ManualCodingVariableCaseCounts>>();
  const groupFor = (row: ScopeCountRow) => {
    const { unitName, variableId } = row;
    const key = getAggregationVariableKey(unitName, variableId);
    let group = groups.get(key);
    if (!group) {
      group = {
        unitName,
        variableId,
        unitNameAliases: [],
        responseCount: 0,
        deriveErrorResponseCount: 0,
        isDerived: contains(derived, row),
        coderTrainingRequired: contains(training, row)
      };
      groups.set(key, group);
    }
    if (!group.unitNameAliases.includes(unitName)) group.unitNameAliases.push(unitName);
    return group;
  };

  for (const row of [...incomplete, ...intended.filter(candidate => !isCoveredSourceVariable(candidate, covered))]) {
    groupFor(row).responseCount += Number.parseInt(row.responseCount, 10);
  }

  for (const row of rows.errors) {
    if (!row.unitName || !row.variableId || !selected(row)) continue;
    const excluded = isCoveredSourceVariable(row, coveredForErrors);
    const existing = groups.get(getAggregationVariableKey(row.unitName, row.variableId));
    if (!existing && (excluded || !options.includeDeriveErrorOnly)) continue;
    const group = options.includeDeriveErrorOnly ? groupFor(row) : existing;
    if (group && !excluded) group.deriveErrorResponseCount += Number.parseInt(row.responseCount, 10) || 0;
  }
  return {
    variables: Array.from(groups.values()),
    excludedSourceSummary: summarizeCoveredSourceVariables(intended, covered, metadata.sources)
  };
}
