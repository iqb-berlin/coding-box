import { getManualCodingScopeKey } from '../../utils/manual-coding-scope.util';
import { buildManualCodingScope } from './manual-coding-scope';

describe('Manual coding scope', () => {
  const units = (...ids: string[]) => new Map([['Unit', new Set(ids)]]);
  const metadata = {
    variables: units('x', 'X', 'derived', 'extra'),
    training: units('X'),
    derived: units('derived'),
    instructions: units('x', 'derived', 'X'),
    sources: new Map([[getManualCodingScopeKey('unit', 'x'), new Set(['derived'])]])
  };
  const row = (unitName: string, variableId: string, count: number) => ({ unitName, variableId, responseCount: String(count) });

  it('merges case aliases without mixing variable IDs, counting error-only variables only on request', () => {
    const rows = {
      incomplete: [row('Unit', 'x', 2), row('Unit', 'X', 1)],
      intended: [row('UNIT', 'x', 3), row('Unit', 'extra', 4)],
      errors: [row('unit', 'x', 4), row('unit', 'extra', 5), row('UNIT', 'extra', 2), row('Unit', 'missing', 7)]
    };
    expect(buildManualCodingScope(rows, metadata, { includeDeriveErrorOnly: false }).variables).toMatchObject([
      {
        variableId: 'x', responseCount: 5, deriveErrorResponseCount: 4, unitNameAliases: ['Unit', 'UNIT']
      },
      { variableId: 'X', responseCount: 1, coderTrainingRequired: true }
    ]);
    expect(buildManualCodingScope(rows, metadata, { trainingRequired: false, includeDeriveErrorOnly: true }).variables)
      .toMatchObject([
        {
          variableId: 'x', responseCount: 5, deriveErrorResponseCount: 0, unitNameAliases: ['Unit', 'UNIT', 'unit']
        },
        {
          variableId: 'extra', responseCount: 0, deriveErrorResponseCount: 7, unitNameAliases: ['unit', 'UNIT']
        }
      ]);
  });

  it('reports covered intended responses separately from derived responses', () => {
    const result = buildManualCodingScope({
      incomplete: [row('Unit', 'derived', 1)], intended: [row('UNIT', 'x', 3)], errors: [row('UNIT', 'x', 2)]
    }, metadata, { includeDeriveErrorOnly: true });
    expect(result.variables).toMatchObject([{ variableId: 'derived', responseCount: 1, isDerived: true }]);
    expect(result.excludedSourceSummary).toMatchObject({ coveredSourceVariableCount: 1, coveredSourceResponseCount: 3 });
  });
});
