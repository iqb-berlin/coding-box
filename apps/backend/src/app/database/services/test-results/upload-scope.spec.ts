import type { Person, TcMergeUnit } from '../shared/types';
import { filterImportedPersons } from './upload-scope';

const unit: TcMergeUnit = {
  id: 'U1',
  alias: 'A1',
  laststate: [],
  chunks: [],
  logs: [],
  subforms: ['', 'extra'].map(id => ({
    id, responses: ['X', 'Y'].map(variable => ({ id: variable, value: 'answer', status: 'VALUE_CHANGED' as const }))
  }))
};
const person: Person = {
  workspace_id: 1,
  group: 'G',
  login: 'L',
  code: 'C',
  booklets: [
    {
      id: 'B1', logs: [], sessions: [], units: [unit]
    },
    {
      id: 'B2',
      logs: [],
      sessions: [],
      units: [{
        ...unit, id: 'U2', alias: '', subforms: []
      }]
    }
  ]
};

describe('response upload selection', () => {
  it.each(['group', 'booklet', 'unit', 'response'] as const)('rejects missing filters for %s', scope => {
    expect(filterImportedPersons([person], scope)).toEqual([]);
  });

  it('filters groups, booklets, unit IDs and aliases and omits empty parents', () => {
    const expected = [{ ...person, booklets: [person.booklets[0]] }];
    expect(filterImportedPersons([person], 'group', { groupName: ' G ' })).toEqual([person]);
    expect(filterImportedPersons([person], 'booklet', { bookletName: 'B1' })).toEqual(expected);
    for (const unitNameOrAlias of ['U1', 'A1']) {
      expect(filterImportedPersons([person], 'unit', { unitNameOrAlias })).toEqual(expected);
    }
    expect(filterImportedPersons([person], 'unit', { unitNameOrAlias: 'other' })).toEqual([]);
  });

  it.each([undefined, 'extra'])('limits answers to the selected subform %s without changing the source', subform => {
    const [result] = filterImportedPersons([person], 'response', { variableId: 'Y', subform });
    expect(result.booklets).toHaveLength(1);
    const forms = result.booklets[0].units[0].subforms;
    expect(forms.map(form => form.responses.map(response => response.id))).toEqual(subform ? [[], ['Y']] : [['Y'], []]);
    expect(unit.subforms.map(form => form.responses.length)).toEqual([2, 2]);
  });
});
