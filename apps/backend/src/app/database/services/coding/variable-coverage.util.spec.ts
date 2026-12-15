import { JobDefinition } from '../../entities/job-definition.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import {
  CODING_INCOMPLETE_STATUS, DERIVE_ERROR_STATUS, INTENDED_INCOMPLETE_STATUS
} from '../../utils/manual-coding-candidate.util';
import { getManualCodingScopeKey } from '../../utils/manual-coding-scope.util';
import { getAggregationVariableKey } from './aggregation-metrics.util';
import { planVariableCoverage, selectManualCoverage, summarizeVariableCoverage } from './variable-coverage.util';

describe('Manual coverage', () => {
  const variable = { unitName: 'Unit', variableId: 'v' };
  const rows = [
    { ...variable, statusV1: String(CODING_INCOMPLETE_STATUS), caseCount: '2' },
    {
      ...variable, unitName: 'UNIT', statusV1: CODING_INCOMPLETE_STATUS, caseCount: 1
    },
    {
      ...variable, variableId: 'source', statusV1: INTENDED_INCOMPLETE_STATUS, caseCount: 4
    },
    {
      ...variable, variableId: 'unknown', statusV1: INTENDED_INCOMPLETE_STATUS, caseCount: 2
    }
  ];
  const lookups = {
    validVariableSets: new Map([['UNIT', new Set(['v', 'source'])]]),
    manualInstructionSets: new Map([['UNIT', new Set(['source'])]]),
    derivedVariablesBySourceMap: new Map([[getManualCodingScopeKey('Unit', 'source'), new Set(['v'])]])
  };

  it('uses the same exclusion for grouped counts and individual cases, retaining assigned derive errors', () => {
    const individual = rows.flatMap(row => Array.from({ length: Number(row.caseCount) }, () => row));
    const grouped = selectManualCoverage(rows, lookups, row => row.caseCount);
    const cases = selectManualCoverage([
      ...individual, {
        ...variable, variableId: 'error', statusV1: DERIVE_ERROR_STATUS, caseCount: 1
      }
    ], lookups, () => 1);
    expect(grouped.excludedSourceSummary).toEqual(cases.excludedSourceSummary);
    expect(grouped.excludedSourceSummary.coveredSourceResponseCount).toBe(4);
    expect(cases.selected.map(row => row.variableId)).toEqual(['v', 'v', 'v', 'error']);
  });

  it('counts bundled and direct assignments once and requires actual case overlap for a conflict', () => {
    const draft = Object.assign(new JobDefinition(), {
      id: 1,
      status: 'draft' as const,
      assigned_variables: [variable],
      assigned_variable_bundles: [{ id: 1, name: 'Group' }]
    });
    const approved = Object.assign(new JobDefinition(), {
      id: 2, status: 'approved' as const, assigned_variables: [variable]
    });
    const bundles = new Map([[1, Object.assign(new VariableBundle(), { variables: [variable] })]]);
    const conflicts = new Map([['UNIT:v', [{ id: 1, status: 'draft' }, { id: 2, status: 'approved' }]]]);
    const one = planVariableCoverage(rows, lookups, [draft], bundles);
    expect(one.covered).toEqual([{ ...variable, caseCount: 3, unitNameAliases: ['Unit', 'UNIT'] }]);
    expect(summarizeVariableCoverage(one, new Map(), conflicts).conflictedVariables).toBe(0);
    const both = planVariableCoverage(rows, lookups, [draft, approved], bundles);
    expect(summarizeVariableCoverage(both, new Map(), new Map()).conflictedVariables).toBe(0);
    const effective = new Map([[getAggregationVariableKey('Unit', 'v'), {
      effectiveTotalCasesToCode: 2, effectiveCasesInJobs: 1
    }]]);
    expect(summarizeVariableCoverage(both, effective, conflicts)).toMatchObject({
      statusTotalVariables: 3,
      totalVariables: 1,
      coveredVariables: 1,
      coveredByDraft: 1,
      coveredByApproved: 1,
      conflictedVariables: 1,
      partiallyAbgedeckteVariablen: 1,
      variableCaseCounts: [{ ...variable, caseCount: 3 }]
    });
  });
});
