import { VariableDetailDto } from '../../models/unit-variable-details.dto';
import {
  getExplicitMultipleSchemaValues, getExplicitSchemaValues, multipleCategoryValue, resolveSchemaValue
} from './variable-analysis-schema.util';

const animals: VariableDetailDto = {
  id: 'ANIMALS',
  alias: 'animals',
  type: 'string',
  hasCodingScheme: true,
  coding: {
    id: 'ANIMALS',
    sourceType: 'BASE',
    processing: ['IGNORE_CASE', 'IGNORE_DISPENSABLE_SPACES'],
    codes: [
      {
        id: 7, label: 'Fisch', score: 1, ruleSets: [{ rules: [{ method: 'MATCH', parameters: ['Hai\nHay'] }] }]
      },
      {
        id: 9, label: 'Tier mit Z', score: 0, ruleSets: [{ rules: [{ method: 'MATCH_REGEX', parameters: ['^Z.*'] }] }]
      }
    ]
  }
};

describe('variable analysis schema values', () => {
  it('keeps raw spelling and uses processing rules without equating values with code ids', () => {
    expect(resolveSchemaValue('  hAI  ', animals)).toMatchObject({
      value: '  hAI  ', label: 'Fisch', score: 1, code: 7, isFromSchema: true, schemaMatch: 'rule'
    });
    expect(resolveSchemaValue('7', animals)).toBeUndefined();
    expect(getExplicitSchemaValues(animals).map(row => row.value)).toEqual(['Hai', 'Hay']);
  });

  it('accepts default array and fragment settings on scalar rules', () => {
    const variable: VariableDetailDto = {
      ...animals,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [{
          id: 1, score: 1, ruleSets: [{ valueArrayPos: 'ANY', rules: [{ method: 'MATCH', fragment: 0, parameters: ['Hai'] }] }]
        }]
      }
    };
    expect(getExplicitSchemaValues(variable).map(row => row.value)).toEqual(['Hai']);
  });

  it('annotates observed regex matches without enumerating the regex as an answer', () => {
    expect(resolveSchemaValue('Zebra', animals)).toMatchObject({ score: 0, code: 9, isFromSchema: true });
    expect(getExplicitSchemaValues(animals).map(row => row.value)).not.toContain('^Z.*');
  });

  it('respects conjunctions and the first matching code for literal alternatives', () => {
    const variable: VariableDetailDto = {
      ...animals,
      coding: {
        id: 'NUMBERS',
        sourceType: 'BASE',
        codes: [
          {
            id: 8,
            score: 1,
            ruleSets: [{
              ruleOperatorAnd: true,
              rules: [
                { method: 'NUMERIC_MATCH', parameters: ['1\n2\n3'] },
                { method: 'NUMERIC_MORE_THAN', parameters: ['1'] }
              ]
            }]
          },
          { id: 3, score: 0, ruleSets: [{ rules: [{ method: 'MATCH', parameters: ['2'] }] }] },
          { id: 0, score: 0, type: 'RESIDUAL_AUTO' }
        ]
      }
    };
    expect(getExplicitSchemaValues(variable)).toMatchObject([
      {
        value: '1', score: 0, schemaMatch: 'fallback', isObservedOnly: true
      },
      { value: '2', score: 1, schemaMatch: 'rule' },
      { value: '3', score: 1, schemaMatch: 'rule' }
    ]);
    expect(resolveSchemaValue('1', variable)).toMatchObject({ code: 0, schemaMatch: 'fallback' });
  });

  it('does not invent answers for ranges or manual instructions', () => {
    const variable: VariableDetailDto = {
      ...animals,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [
          { id: 1, score: 1, ruleSets: [{ rules: [{ method: 'NUMERIC_RANGE', parameters: ['1', '10'] }] }] },
          { id: 4, score: 0, manualInstruction: 'Andere Tiere' }
        ]
      }
    };
    expect(getExplicitSchemaValues(variable)).toEqual([]);
    expect(resolveSchemaValue('5', variable)).toMatchObject({ score: 1 });
    expect(resolveSchemaValue('Andere Tiere', variable)).toBeUndefined();
  });

  it('handles boolean alternatives as boolean values', () => {
    const variable: VariableDetailDto = {
      ...animals,
      type: 'boolean',
      coding: {
        id: 'BOOL',
        sourceType: 'BASE',
        codes: [
          { id: 5, score: 1, ruleSets: [{ rules: [{ method: 'IS_TRUE' }] }] },
          { id: 6, score: 0, ruleSets: [{ rules: [{ method: 'IS_FALSE' }] }] }
        ]
      }
    };
    expect(getExplicitSchemaValues(variable).map(row => [row.value, row.score])).toEqual([['true', 1], ['false', 0]]);
  });

  it('distinguishes null from an empty string when applying coding rules', () => {
    const variable: VariableDetailDto = {
      ...animals,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [
          {
            id: 1, label: 'NULL', score: 1, ruleSets: [{ rules: [{ method: 'IS_NULL' }] }]
          },
          {
            id: 2, label: 'Leer', score: 0, ruleSets: [{ rules: [{ method: 'IS_EMPTY' }] }]
          }
        ]
      }
    };
    expect(resolveSchemaValue(null, variable)).toMatchObject({ label: 'NULL', score: 1 });
    expect(resolveSchemaValue('', variable)).toMatchObject({ label: 'Leer', score: 0 });
  });

  it.each([0, 4])('resolves numeric intended-incomplete fallback code %i', id => {
    const variable: VariableDetailDto = {
      ...animals,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [
          { id: 'INTENDED_INCOMPLETE', label: 'Sonderfall', ruleSets: [{ rules: [{ method: 'MATCH', parameters: ['Sonderfall'] }] }] },
          {
            id, label: 'Unvollständig', score: 0, type: 'INTENDED_INCOMPLETE'
          }
        ]
      }
    };
    expect(resolveSchemaValue('Andere Antwort', variable)).toMatchObject({
      label: 'Unvollständig', score: 0, code: id, order: 1, isFromSchema: true, schemaMatch: 'fallback'
    });
    expect(resolveSchemaValue('Sonderfall', variable)).toMatchObject({
      label: 'Sonderfall', score: 0, code: 'INTENDED_INCOMPLETE', order: 0, isFromSchema: true, schemaMatch: 'rule'
    });
  });

  it.each([0, 4])('resolves numeric intended-incomplete code %i without a special string id', id => {
    expect(resolveSchemaValue('Andere Antwort', {
      ...animals,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [{
          id, label: 'Unvollständig', score: 0, type: 'INTENDED_INCOMPLETE'
        }]
      }
    })).toMatchObject({
      label: 'Unvollständig', score: 0, isFromSchema: true, schemaMatch: 'fallback'
    });
  });

  it('distinguishes an automatic residual from a rule with the same code and score', () => {
    const variable: VariableDetailDto = {
      ...animals,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [
          {
            id: 0, label: 'Alle anderen Antworten', score: 0, type: 'RESIDUAL_AUTO'
          },
          {
            id: 0, label: 'Konkrete Antwort', score: 0, ruleSets: [{ rules: [{ method: 'MATCH', parameters: ['Hai'] }] }]
          }
        ]
      }
    };
    expect(resolveSchemaValue('Hai', variable)).toMatchObject({
      label: 'Konkrete Antwort', code: 0, score: 0, order: 1, schemaMatch: 'rule'
    });
    expect(resolveSchemaValue('Frosch', variable)).toMatchObject({
      label: 'Alle anderen Antworten', code: 0, score: 0, order: 0, schemaMatch: 'fallback'
    });
    expect(getExplicitSchemaValues(variable).map(row => row.value)).toEqual(['Hai']);
  });

  it.each(['INVALID', 'INTENDED_INCOMPLETE'] as const)('preserves special code id %s alongside numeric code zero', id => {
    const variable: VariableDetailDto = {
      ...animals,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [
          {
            id: 0, label: 'Null', score: 1, ruleSets: [{ rules: [{ method: 'MATCH', parameters: ['0'] }] }]
          },
          { id, label: 'Sonderfall', ruleSets: [{ rules: [{ method: 'MATCH', parameters: ['Sonderfall'] }] }] }
        ]
      }
    };
    expect(resolveSchemaValue('Sonderfall', variable)).toMatchObject({
      label: 'Sonderfall', score: 0, code: id, order: 1, isFromSchema: true
    });
  });

  it('keeps whole-response coding separate from individual multiple-response categories', () => {
    expect(getExplicitSchemaValues({ ...animals, multiple: true })).toEqual([]);
    expect(resolveSchemaValue('Hai', { ...animals, multiple: true })).toBeUndefined();
  });

  it('finds literal alternatives for elements without interpreting array length, regexes or fallbacks as literal values', () => {
    const variable: VariableDetailDto = {
      ...animals,
      multiple: true,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [
          {
            id: 1,
            ruleSets: [{
              valueArrayPos: 'ANY',
              rules: [
                { method: 'MATCH', parameters: ['value_3\nvalue_4'] },
                { method: 'MATCH', parameters: ['value_2'] },
                { method: 'MATCH_REGEX', parameters: ['^value_'] }
              ]
            }, {
              valueArrayPos: 'LENGTH',
              rules: [{ method: 'NUMERIC_MATCH', parameters: ['2'] }]
            }]
          },
          {
            id: 0,
            type: 'RESIDUAL_AUTO',
            ruleSets: [{ rules: [{ method: 'MATCH', parameters: ['Rest'] }] }]
          }
        ]
      }
    };
    expect([...getExplicitMultipleSchemaValues(variable).values]).toEqual(['value_3', 'value_4', 'value_2']);
  });

  it.each(['integer', 'number', 'string'] as const)('preserves literal choices alongside numeric matches for %s', type => {
    const schema = getExplicitMultipleSchemaValues({
      type,
      multiple: true,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [{
          id: 1,
          ruleSets: [{
            rules: [
              { method: 'MATCH', parameters: ['01'] },
              { method: 'NUMERIC_MATCH', parameters: ['1,0', 'invalid', '0'] }
            ]
          }]
        }]
      }
    });
    expect([...schema.values]).toEqual(['01', type === 'string' ? '1,0' : '1', '0']);
    expect(multipleCategoryValue('01', schema)).toBe('01');
    expect(multipleCategoryValue('1.00', schema)).toBe(type === 'string' ? '1.00' : '1');
    expect(multipleCategoryValue('02', schema)).toBe('02');
    expect(multipleCategoryValue('', schema)).toBe('');
  });

  it('reserves text choices even when numeric rules come first', () => {
    const schema = getExplicitMultipleSchemaValues({
      type: 'number',
      multiple: true,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [{
          id: 1,
          ruleSets: [{
            rules: [
              { method: 'NUMERIC_MATCH', parameters: ['1', '1,00', '2'] },
              { method: 'MATCH', parameters: ['1', '2', '2.0'] }
            ]
          }]
        }]
      }
    });
    expect(multipleCategoryValue('1', schema)).toBe('1');
    expect(multipleCategoryValue('1.000', schema)).toBe('1,00');
    expect(multipleCategoryValue('2', schema)).toBe('2');
    expect(multipleCategoryValue('2.0', schema)).toBe('2.0');
    expect(multipleCategoryValue('2,00', schema)).toBe('2.00');
    expect(multipleCategoryValue('2.000', schema)).toBe('2.00');
    expect([...schema.observedOnly]).toEqual(['2.00']);
  });

  it.each(['IGNORE_ALL_SPACES', 'IGNORE_DISPENSABLE_SPACES'] as const)(
    'reserves normalized text choices with %s before selecting a numeric spelling', processing => {
      const schema = getExplicitMultipleSchemaValues({
        type: 'number',
        multiple: true,
        coding: {
          id: 'V',
          sourceType: 'BASE',
          processing: [processing],
          codes: [{
            id: 1,
            ruleSets: [{
              rules: [
                { method: 'NUMERIC_MATCH', parameters: ['12'] },
                { method: 'MATCH', parameters: [' 12 '] }
              ]
            }]
          }]
        }
      });
      expect(multipleCategoryValue('12', schema)).toBe(' 12 ');
      expect(multipleCategoryValue('  12', schema)).toBe(' 12 ');
      expect(multipleCategoryValue('1 2', schema)).toBe(processing === 'IGNORE_ALL_SPACES' ? ' 12 ' : '12.0');
      expect(multipleCategoryValue('12,00', schema)).toBe('12.0');
      expect([...schema.observedOnly]).toEqual(['12.0']);
    }
  );

  it('keeps exponent text separate from small and large numeric array elements', () => {
    const schema = getExplicitMultipleSchemaValues({
      type: 'number',
      multiple: true,
      coding: {
        id: 'V',
        sourceType: 'BASE',
        codes: [{
          id: 1,
          ruleSets: [{ rules: [{ method: 'NUMERIC_MATCH', parameters: ['0,0000001', '1000000000000000000000'] }] }]
        }]
      }
    });
    expect(multipleCategoryValue(1e-7, schema)).toBe('0,0000001');
    expect(multipleCategoryValue('0.00000010', schema)).toBe('0,0000001');
    expect(multipleCategoryValue('1e-7', schema)).toBe('1e-7');
    expect(multipleCategoryValue(1e21, schema)).toBe('1000000000000000000000');
    expect(multipleCategoryValue('1e+21', schema)).toBe('1e+21');
  });

  it('does not interpret serialized JSON or attachments as scalar answers', () => {
    expect(resolveSchemaValue('Hai', { ...animals, type: 'json' })).toBeUndefined();
    expect(resolveSchemaValue('Hai', { ...animals, type: 'attachment' })).toBeUndefined();
  });
});
