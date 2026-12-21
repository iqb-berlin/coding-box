import { CodingSchemeFactory } from '@iqb/responses';
import { VariableCodingData } from '@iqbspecs/coding-scheme';
import { AutocoderAdapterService } from './autocoder-adapter.service';
import type { AutocoderResponse } from './coding-process.types';

const statuses = [
  'UNSET', 'NOT_REACHED', 'DISPLAYED', 'VALUE_CHANGED', 'DERIVE_ERROR', 'CODING_COMPLETE',
  'NO_CODING', 'INVALID', 'CODING_INCOMPLETE', 'CODING_ERROR', 'PARTLY_DISPLAYED',
  'DERIVE_PENDING', 'INTENDED_INCOMPLETE', 'CODE_SELECTION_PENDING'
];
const values = [null, '', 0, 1, -1, 2.5, '0', '2.5', 'a', false, true, [1, 2], [null, 1], ['a', 'b']];
const sourceTypes = ['MANUAL', 'COPY_VALUE', 'CONCAT_CODE', 'SUM_CODE', 'SUM_SCORE', 'UNIQUE_VALUES', 'SOLVER'] as const;
const solverReference = (variable: string): string => `\${${variable}}`;
const solverExpressions = (a: string, b: string) => [
  `${solverReference(a)}+${solverReference(b)}`,
  `${solverReference(`${a}:0:0`)}+${solverReference(`${b}:INC:0`)}`,
  `${solverReference(a)} > 0 ? null : ${solverReference(b)}`,
  `${solverReference(a)} > 0 ? ${solverReference(b)} : null`,
  `${solverReference(a)} / ${solverReference(b)}`,
  `${solverReference(a)} == ${solverReference(b)} ? 1 : 0`,
  `round(${solverReference(a)}/${solverReference(b)},2)`,
  'null',
  'null + 0'
];
const codes: VariableCodingData['codes'] = [
  {
    id: 9, type: 'FULL_CREDIT', score: 9, ruleSets: [{ rules: [{ method: 'IS_NULL' }] }]
  },
  ...[0, 1].map(id => ({
    id,
    type: 'FULL_CREDIT' as const,
    score: id,
    ruleSets: [{ rules: [{ method: 'NUMERIC_MATCH' as const, parameters: [String(id)] }] }]
  })),
  {
    id: 3, type: 'RESIDUAL_AUTO', score: 3, ruleSets: []
  }
];
// The stored fixtures also exercise the legacy CODE_SELECTION_PENDING status and codes array.
const serializedInput = (value: unknown): AutocoderResponse[] => JSON.parse(JSON.stringify(value));

describe('AutocoderAdapterService', () => {
  const adapter = new AutocoderAdapterService();

  describe.each(['SUM_SCORE', 'SUM_CODE', 'CONCAT_CODE'] as const)('%s partial credit', sourceType => {
    it.each([
      ['TAKE_DISPLAYED_AS_ZERO_IF_PARTIAL', 'DISPLAYED'],
      ['TAKE_EMPTY_AS_ZERO_IF_PARTIAL', 'INVALID'],
      ['TAKE_NOT_REACHED_AS_ZERO_IF_PARTIAL', 'NOT_REACHED']
    ] as const)('supports %s only when enabled', (option, status) => {
      const scheme: VariableCodingData[] = [
        { id: 'A', sourceType: 'BASE', codes: [] },
        { id: 'B', sourceType: 'BASE', codes: [] },
        {
          id: 'D',
          sourceType,
          deriveSources: ['A', 'B'],
          sourceParameters: { processing: [option] },
          codes: []
        }
      ];
      const input = [
        {
          id: 'A', value: 1, status: 'CODING_COMPLETE', code: 2, score: 3
        },
        { id: 'B', value: null, status }
      ];
      const expectedValue = { SUM_SCORE: 3, SUM_CODE: 2, CONCAT_CODE: '2_x' }[sourceType];
      const output = adapter.codeAutocoderResponses(serializedInput(input), scheme);
      expect(output.find(r => r.id === 'D')).toMatchObject({ value: expectedValue, status: 'NO_CODING' });
      expect(output).toEqual(CodingSchemeFactory.code(serializedInput(input), scheme));
      expect(output.find(r => r.id === 'B')).toEqual(input[1]);
      scheme[2].sourceParameters = { processing: [] };
      expect(adapter.codeAutocoderResponses(serializedInput(input), scheme).find(r => r.id === 'D')?.status).toBe('INVALID');
    });
  });

  it.each<['ANY' | 'ANY_OPEN', string[], number]>([
    ['ANY', ['A', 'B'], 1],
    ['ANY', ['A', 'C'], 0],
    ['ANY_OPEN', ['A', 'C'], 1],
    ['ANY_OPEN', ['C', 'B'], 1],
    ['ANY_OPEN', ['C', 'D'], 0]
  ])('applies the OR rules per member for %s on %j and propagates the score', (valueArrayPos, value, expected) => {
    const scheme: VariableCodingData[] = [
      {
        id: 'items',
        sourceType: 'BASE',
        codes: [
          {
            id: 1,
            type: 'FULL_CREDIT',
            score: 1,
            ruleSets: [{
              valueArrayPos,
              ruleOperatorAnd: false,
              rules: [
                { method: 'MATCH', parameters: ['A'] },
                { method: 'MATCH', parameters: ['B'] }
              ]
            }]
          },
          {
            id: 0, type: 'RESIDUAL_AUTO', score: 0, ruleSets: []
          }
        ]
      },
      {
        id: 'sum', sourceType: 'SUM_SCORE', deriveSources: ['items'], codes
      }
    ];
    const output = adapter.codeAutocoderResponses([{ id: 'items', value, status: 'VALUE_CHANGED' }], scheme);

    expect(output.find(r => r.id === 'items')).toMatchObject({
      status: 'CODING_COMPLETE', code: expected, score: expected
    });
    expect(output.find(r => r.id === 'sum')).toMatchObject({
      status: 'CODING_COMPLETE', value: expected, code: expected, score: expected
    });
  });

  it.each(sourceTypes)('matches @iqb/responses for %s with public IDs and subforms', sourceType => {
    let comparisons = 0;
    for (const status of statuses) {
      for (const value of values) {
        for (const aliases of [false, true]) {
          const firstId = aliases ? 'OUT_A' : 'A';
          const secondId = aliases ? 'OUT_B' : 'B';
          const expressions = sourceType === 'SOLVER' ? solverExpressions(firstId, secondId) : [''];
          for (const subform of [undefined, 'S']) {
            for (const expression of expressions) {
              const scheme: VariableCodingData[] = [
                {
                  id: 'A', alias: aliases ? 'OUT_A' : undefined, sourceType: 'BASE', codes
                },
                {
                  id: 'B', alias: aliases ? 'OUT_B' : undefined, sourceType: 'BASE', codes
                },
                {
                  id: 'D',
                  alias: aliases ? 'OUT_D' : undefined,
                  sourceType,
                  deriveSources: sourceType === 'COPY_VALUE' ? ['A'] : ['A', 'B'],
                  sourceParameters: {
                    processing: [],
                    solverExpression: expression
                  },
                  codes
                }
              ];
              const input = [
                {
                  id: firstId, status, value, subform, code: 0, score: 0, codes: [{ id: 0 }]
                },
                {
                  id: secondId, status: 'CODING_COMPLETE', value: 2, code: 2, score: 2, subform
                }
              ];
              const actual = adapter.codeAutocoderResponses(serializedInput(input), scheme);
              expect(actual).toEqual(CodingSchemeFactory.code(serializedInput(input), scheme));
              comparisons += 1;
            }
          }
        }
      }
    }
    expect(comparisons).toBe(sourceType === 'SOLVER' ? 7056 : 784);
  });

  it('preserves existing derived targets, pending states and structural no-value variables', () => {
    for (const status of statuses) {
      for (const expression of [`ceil(${solverReference('A')})`, `${solverReference('A')} > 0 ? null : ${solverReference('A')}`]) {
        const scheme: VariableCodingData[] = [
          { id: 'A', sourceType: 'BASE', codes },
          { id: 'N', sourceType: 'BASE_NO_VALUE', codes: [] },
          {
            id: 'D',
            sourceType: 'SOLVER',
            deriveSources: ['A'],
            sourceParameters: {
              processing: [], solverExpression: expression
            },
            codes
          }
        ];
        const input = [
          { id: 'A', value: 1e-15, status: 'VALUE_CHANGED' },
          { id: 'N', value: null, status: 'UNSET' },
          {
            id: 'D', value: 222, status, code: 7, score: 7
          }
        ];
        const actual = adapter.codeAutocoderResponses(serializedInput(input), scheme);
        expect(actual).toEqual(CodingSchemeFactory.code(serializedInput(input), scheme));
      }
    }
  });

  it.each([
    [`ceil(${solverReference('A')})`, '0.000000000000001', 0, 0],
    [`${solverReference('A')} == 0 ? 1 : 0`, '0.000000000000001', 1, 1],
    [`floor(${solverReference('A')})`, -1e-15, 0, 0],
    [`${solverReference('A')} > 0 ? null : ${solverReference('A')}`, 1, null, 9],
    ['min(null)', 1, null, undefined],
    ['max(null)', 1, null, undefined],
    ['1 / 0', 1, null, undefined],
    ['sqrt(-1)', 1, null, undefined],
    ['config({epsilon:0.1}).epsilon', 1, null, undefined],
    ['evaluate("config({epsilon:0.1}).epsilon")', 1, null, undefined],
    ['parser().evaluate("config({epsilon:0.1}).epsilon")', 1, null, undefined]
  ] as const)('codes SOLVER %s and its dependent sum through aliases in each subform', (
    solverExpression, value, expectedValue, expectedCode
  ) => {
    const scheme: VariableCodingData[] = [
      {
        id: 'source', alias: 'A', sourceType: 'BASE', codes: [{ id: 1, type: 'RESIDUAL_AUTO', score: 1 }]
      },
      {
        id: 'derived',
        alias: 'D',
        sourceType: 'SOLVER',
        deriveSources: ['source'],
        sourceParameters: { processing: [], solverExpression },
        codes
      },
      {
        id: 'sum', alias: 'S', sourceType: 'SUM_SCORE', deriveSources: ['derived', 'source'], codes
      }
    ];
    const input: AutocoderResponse[] = ['first', 'second'].map(subform => ({
      id: 'A', value, subform, status: 'VALUE_CHANGED'
    }));
    const actual = adapter.codeAutocoderResponses(input, scheme);
    expect(actual).toEqual(CodingSchemeFactory.code(input, scheme));
    for (const subform of ['first', 'second']) {
      const derived = actual.find(r => r.id === 'D' && r.subform === subform);
      const sum = actual.find(r => r.id === 'S' && r.subform === subform);
      if (expectedCode === undefined) {
        expect(derived).toEqual({
          id: 'D', subform, value: null, status: 'DERIVE_ERROR'
        });
        expect(sum).toEqual({
          id: 'S', subform, value: null, status: 'DERIVE_ERROR'
        });
      } else {
        expect(derived).toMatchObject({
          value: expectedValue, status: 'CODING_COMPLETE', code: expectedCode, score: expectedCode
        });
        expect(sum).toMatchObject({ value: expectedCode + 1, status: 'CODING_COMPLETE' });
      }
    }
  });
});
