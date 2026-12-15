import { createMock } from '@golevelup/ts-jest';
import { createCodingExportFixture } from '../coding/coding-export-test.factory';

describe('export estimates through the real facade', () => {
  it.each(['by-variable', 'by-variable-compact'] as const)('uses the selected manual variables for %s', async format => {
    const { service, query } = createCodingExportFixture(
      createMock(), createMock(), createMock(), createMock(), createMock(), createMock(), createMock(), createMock()
    );
    const combinations = jest.spyOn(query, 'getByVariableCombinations').mockResolvedValue([
      { unitName: 'UNIT', variableId: 'A' },
      { unitName: 'UNIT', variableId: 'B' }
    ]);
    const result = await service.estimateCodingResultsByVariableExport({
      workspaceId: 7, exportType: format, excludeAutoCoded: true, jobDefinitionIds: [5, 5], coderTrainingIds: [], coderIds: [3]
    });
    expect(combinations).toHaveBeenCalledWith(7, true, [5], [], [3]);
    expect(result).toMatchObject({ exportType: format, unitVariableCount: 2 });
    if (format === 'by-variable-compact') expect(result.worksheetLimit).toBeNull();
    else expect(result.worksheetLimit).toBeGreaterThan(0);
  });
});
