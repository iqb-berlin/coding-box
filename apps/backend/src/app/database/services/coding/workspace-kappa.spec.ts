import { calculateMeanKappa, summarizeWorkspaceKappa, WorkspaceKappaPairs } from './workspace-kappa';

describe('workspace kappa', () => {
  it('weights valid pairs and rounds the final mean only', () => {
    const values = [
      { kappa: 0.0004, validPairs: 1 }, { kappa: 0.5006, validPairs: 3 },
      { kappa: null, validPairs: 100 }, { kappa: NaN, validPairs: 100 }
    ];
    expect(calculateMeanKappa(values, true)).toBe(0.376);
    expect(calculateMeanKappa(values, false)).toBe(0.251);
    expect(calculateMeanKappa([], false)).toBeNull();
    expect(calculateMeanKappa([{ kappa: 0, validPairs: 0 }], true)).toBeNull();
    expect(calculateMeanKappa([{ kappa: 0, validPairs: 1 }], true)).toBe(0);
  });

  it.each([[true, 0.376], [false, 0.251]] as const)('uses raw values before rounding public pairs (weighted=%s)', (weighted, expected) => {
    const pairs = new WorkspaceKappaPairs([]);
    const coder = (coderId: number) => ({ coderId, coderName: String(coderId), code: 1 });
    pairs.add({ unitName: 'U', variableId: 'V', coderResults: [coder(1), coder(2), coder(3)] });
    const result = summarizeWorkspaceKappa(pairs, weighted, {
      calculateCohensKappa: inputs => inputs.map((pair, index) => ({
        ...pair,
        kappa: [0.0004, 0.5006, null][index],
        validPairs: [1, 3, 5][index],
        brennanPredigerKappa: null,
        agreement: 0,
        totalItems: 5,
        interpretation: ''
      })),
      roundKappaCalculationResult: raw => ({ ...raw, kappa: raw.kappa === null ? null : Math.round(raw.kappa) })
    });
    expect(result.coderPairs.map(pair => pair.kappa)).toEqual([0, 1, null]);
    expect(result.workspaceSummary.averageKappa).toBe(expected);
    expect(result.workspaceSummary.totalCoderPairs).toBe(3);
  });

  it('preserves code direction across pages and counts only selected pairs', () => {
    const pairs = new WorkspaceKappaPairs([1, 2]);
    const coder = (coderId: number, code: number) => ({ coderId, coderName: String(coderId), code });
    const row = { unitName: 'U', variableId: 'V', coderResults: [coder(2, 4), coder(3, 5), coder(1, 0)] };
    pairs.add(row);
    pairs.add({ ...row, coderResults: [coder(1, 9), coder(2, 8)] });
    pairs.add({ ...row, coderResults: [coder(1, 2), coder(3, 4)] });
    expect(row.coderResults).toHaveLength(3);
    expect(pairs.totalDoubleCodedResponses).toBe(2);
    expect(pairs.pairs.size).toBe(1);
    expect(pairs.pairs.get('1-2')?.codes).toEqual([{ code1: 0, code2: 4 }, { code1: 9, code2: 8 }]);
  });
});
