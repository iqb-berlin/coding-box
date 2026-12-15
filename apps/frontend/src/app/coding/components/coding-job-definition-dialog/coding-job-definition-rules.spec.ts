import { CodingJob } from '../../models/coding-job.model';
import { CodingJobDefinitionRules } from './coding-job-definition-rules';

describe('CodingJobDefinitionRules bundle comparison', () => {
  const rules = new CodingJobDefinitionRules();
  const date = new Date('2026-01-02T00:00:00.000Z');
  const summary = { name: 'Group', variables: [{ unitName: 'U', variableId: 'V' }] };
  const saved = {
    ...summary, id: 8, createdAt: date, updatedAt: date
  };
  const job: CodingJob = {
    id: 1,
    workspace_id: 1,
    name: 'Job',
    created_at: date,
    updated_at: date,
    assignedCoders: [],
    status: 'pending'
  };

  it('distinguishes an assignment without an ID from a saved bundle of the same name', () => {
    expect(rules.hasRefreshRelevantDefinitionChanges(
      { ...job, assignedVariableBundles: [summary] }, { assignedVariableBundles: [saved] }
    )).toBe(true);
  });

  it('recognizes saved bundle IDs regardless of assignment order and wire name', () => {
    const other = { ...saved, id: 9 };
    expect(rules.hasRefreshRelevantDefinitionChanges(
      { ...job, variableBundles: [other, saved] }, { assignedVariableBundles: [saved, other] }
    )).toBe(false);
  });
});

describe('Coding job selection validation', () => {
  const rules = new CodingJobDefinitionRules();

  it('takes all distribution settings and explicit display choices from the same form value', () => {
    const data = rules.buildBulkCreationData({
      durationSeconds: 30,
      doubleCodingAbsolute: 0,
      doubleCodingPercentage: 25,
      maxCodingCases: 20,
      caseOrderingMode: 'alternating',
      showScore: false,
      allowComments: false,
      suppressGeneralInstructions: true
    }, {
      selectedCoders: [], selectedVariables: [], selectedVariableBundles: [], distributionSeed: 'seed'
    });
    expect(data).toMatchObject({
      distributionSeed: 'seed',
      doubleCodingAbsolute: 0,
      doubleCodingPercentage: 25,
      caseOrderingMode: 'alternating',
      maxCodingCases: 20,
      displayOptions: { showScore: false, allowComments: false, suppressGeneralInstructions: true }
    });
  });

  it.each([
    [false, false, true, 'coder-required'],
    [true, false, true, 'variable-or-bundle-required'],
    [true, true, true, 'derive-error-required'],
    [true, true, false, null]
  ] as const)('reports the first issue for coders=%s, assignments=%s, pending opt-in=%s',
    (hasCoders, hasVariablesOrBundles, requiresDeriveErrorSelection, expected) => {
      expect(rules.selectionError({ hasCoders, hasVariablesOrBundles, requiresDeriveErrorSelection })).toBe(expected);
    });
});
