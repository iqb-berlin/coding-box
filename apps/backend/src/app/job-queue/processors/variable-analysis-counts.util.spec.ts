import {
  calculateFrequencies, responseCounts, statusCount
} from './variable-analysis-counts.util';

describe('Variable analysis counts', () => {
  const variable = { unitId: 7, unitName: 'U', variableId: 'V' };
  const occurrence = {
    variableId: 'V', value: 'null:0', count: 3, validOccurrenceCount: 1, percentage: 0
  };

  it('uses response totals for empty, status and occurrence percentages and valid totals for valid occurrences', () => {
    const totals = responseCounts({
      ...variable, totalCount: '8', validCount: '4', distinctValueCount: '3', emptyCount: '2'
    });
    const result = calculateFrequencies({ ...variable, ...totals }, [occurrence]);
    expect(result).toMatchObject({
      invalidCount: 4,
      emptyPercentage: 25,
      frequencies: [{
        value: 'null:0', percentage: 37.5, percentageTotal: 37.5, percentageValid: 25
      }]
    });
    expect(statusCount({ ...variable, status: '3', count: '6' }, totals.totalCount))
      .toEqual({ status: 3, count: 6, percentage: 75 });
    expect(occurrence.percentage).toBe(0);
  });

  it('keeps schema-only frequencies when there are no observations or valid answers', () => {
    const result = calculateFrequencies(variable, [{
      ...occurrence, count: 0, validOccurrenceCount: 0, isSchemaOnly: true
    }]);
    expect(result).toMatchObject({
      invalidCount: 0,
      emptyPercentage: 0,
      frequencies: [{ isSchemaOnly: true, percentageTotal: 0, percentageValid: null }]
    });
  });

  it('formats status/code pairs only for codes and preserves a valid count of zero', () => {
    const result = calculateFrequencies(
      {
        ...variable, totalCount: 8, validCount: 2, analysisMode: 'codes'
      },
      [{ ...occurrence, validOccurrenceCount: 0 }]
    );
    expect(result.frequencies[0]).toMatchObject({ value: '0 (UNSET)', percentageTotal: 37.5, percentageValid: 0 });
  });
});
