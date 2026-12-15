import { variableAnalysisRows, variableCombosForRows, matchesVariableCombo } from './variable-analysis-rows';
import { compareVariableAnalysisRows, normalizeVariableAnalysisSort } from './variable-analysis-sort';
import { isValidVariableAnalysisRawValue } from './variable-analysis-rules';

const combo = { unitId: 7, unitName: 'Unit 2', variableId: 'v1' };
const value = {
  variableId: 'v1', count: 2, value: 'yes', percentage: 20
};

describe('shared variable analysis', () => {
  it('keeps global counts on a partial page and ignores schema-only rows in the observed count', () => {
    const rows = variableAnalysisRows({
      ...combo, totalCount: 10, emptyCount: 2, distinctValueCount: 4
    }, [value, { ...value, count: 0, isSchemaOnly: true }], '');
    expect(rows[0]).toMatchObject({
      validCount: 8, emptyPercentage: 20, percentageValid: 25, hiddenValueCount: 3
    });
  });

  it('shows a placeholder without dividing by zero', () => {
    expect(variableAnalysisRows(combo, [], 'none')).toEqual([expect.objectContaining({
      percentageValid: null, percentageTotal: 0, isEmptyValue: true, isSchemaOnly: true
    })]);
  });

  it('orders ties consistently across pages and puts missing scores last in both directions', () => {
    const rows = variableAnalysisRows(combo, [
      { ...value, value: '10', score: 2 }, { ...value, value: '1' },
      { ...value, value: '2', score: 2 }, { ...value, value: '3', score: 1 }
    ], '');
    const sorted = (direction: string) => [...rows].sort(
      (a, b) => compareVariableAnalysisRows(a, b, normalizeVariableAnalysisSort('score', direction))
    ).map(row => row.value);
    expect(sorted('desc')).toEqual(['2', '10', '3', '1']);
    expect(sorted('asc')).toEqual(['3', '2', '10', '1']);
    expect(normalizeVariableAnalysisSort('unknown')).toEqual({ sortBy: 'unitName', sortDirection: 'asc' });
  });

  it.each([
    ['value', 'A', 'a'],
    ['value', '01', '1'],
    ['value', 'a', 'ä'],
    ['variableId', 'V1', 'v1'],
    ['label', 'Yes', 'yes'],
    ['unitName', 'UNIT', 'Unit']
  ])('breaks collation ties for %s (%s, %s) independently of input order', (field, first, second) => {
    const [row] = variableAnalysisRows(combo, [value], '');
    const a = { ...row, [field]: first };
    const b = { ...row, [field]: second };
    const sort = normalizeVariableAnalysisSort('count', 'desc');
    expect(compareVariableAnalysisRows(a, b, sort)).toBeLessThan(0);
    expect(compareVariableAnalysisRows(b, a, sort)).toBeGreaterThan(0);
    expect(compareVariableAnalysisRows(a, a, sort)).toBe(0);
  });

  it('keeps one combo in first occurrence order and filters empty values', () => {
    const other = { ...combo, unitId: 9, emptyCount: 1 };
    const rows = [other, other, combo].flatMap(item => variableAnalysisRows(item, [value], ''));
    expect(variableCombosForRows([combo, other], rows)).toEqual([other, combo]);
    expect([combo, other].filter(item => matchesVariableCombo(item, { search: 'unit', onlyEmpty: true }))).toEqual([other]);
    expect(isValidVariableAnalysisRawValue('[false, false]', 5)).toBe(false);
    expect(isValidVariableAnalysisRawValue('x', 7)).toBe(false);
    expect(isValidVariableAnalysisRawValue('x', 5)).toBe(true);
  });
});
