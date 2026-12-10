import type { DistributionPlanCaseGroup, DistributionPlanItem, SlimResponse } from './coding-job.types';
import { markDoubleCodingCases, selectCasesWithGlobalCap } from './distribution-case-selection';

function caseGroup(caseKey: string, ids: number[]): DistributionPlanCaseGroup {
  const responses: SlimResponse[] = ids.map(id => ({
    id,
    variableid: 'V',
    value: null,
    unitName: 'U',
    unitAlias: null,
    bookletName: 'B',
    personLogin: caseKey,
    personCode: caseKey,
    personGroup: 'G'
  }));
  return { caseKey, responses, representativeResponse: responses[0] };
}

function planItem(itemKey: string, availableCases: DistributionPlanCaseGroup[]): DistributionPlanItem {
  const variable = { unitName: 'U', variableId: itemKey };
  return {
    type: 'variable',
    item: variable,
    itemKey,
    itemLabel: itemKey,
    itemVariables: [variable],
    itemCaseOrderingMode: 'continuous',
    uniqueCases: availableCases.length,
    totalResponses: availableCases.reduce((sum, group) => sum + group.responses.length, 0),
    availableCases,
    caseStatusesByResponseId: new Map(),
    selectedCases: []
  };
}

describe('distribution case selection', () => {
  it('takes whole case groups in round-robin order up to the shared cap', () => {
    const a1 = caseGroup('1', [1, 2]);
    const a2 = caseGroup('2', [3]);
    const b1 = caseGroup('1', [4]);
    const a = planItem('A', [a1, a1, a2]);
    const b = planItem('B', [b1, caseGroup('2', [5])]);

    expect(selectCasesWithGlobalCap([a, b], 3)).toEqual([
      { item: a, caseGroup: a1 }, { item: b, caseGroup: b1 }, { item: a, caseGroup: a2 }
    ]);
    expect(a.selectedCases).toEqual([a1, a2]);
    expect(b.selectedCases).toEqual([b1]);
  });
});

describe('double coding selection', () => {
  it.each([
    [{ doubleCodingAbsolute: 1 }, [true, true, false, false, false, false]],
    [{ doubleCodingPercentage: 50 }, [true, true, true, true, false, false]]
  ] as const)('marks cases separately for each item with %j', (settings, expected) => {
    const groups = [caseGroup('1', [1]), caseGroup('2', [2]), caseGroup('3', [3])];
    const selected = selectCasesWithGlobalCap([planItem('A', groups), planItem('B', groups)]);
    expect(markDoubleCodingCases(selected, settings).markedCases.map(entry => entry.isDoubleCoded)).toEqual(expected);
  });

  it('rejects simultaneous positive settings even when there are no selected cases', () => {
    expect(() => markDoubleCodingCases([], { doubleCodingAbsolute: 1, doubleCodingPercentage: 50 }))
      .toThrow('Use either doubleCodingAbsolute or doubleCodingPercentage, not both.');
  });
});
