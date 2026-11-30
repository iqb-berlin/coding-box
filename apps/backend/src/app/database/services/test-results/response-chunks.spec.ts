import type { Chunk } from '../shared';
import { chunkMemberships, extractResponseGroups, selectResponseFromUnit } from './response-chunks';

describe('response chunk parsing', () => {
  const chunk: Chunk = {
    id: 'page', subForm: 'page', responseType: 'state', ts: 0, content: JSON.stringify([{ id: 'x', subform: 'page' }])
  };

  it('reports the invalid entry and groups valid neighbors by subform', () => {
    const first = { id: 'x', subform: 'L' };
    const last = { id: 'x', subform: 'R' };
    const mixed = { ...chunk, content: JSON.stringify([first, null, last]) };
    const report = jest.fn();
    const groups = extractResponseGroups([mixed], report);
    expect(groups.map(group => [group.id, group.responses])).toEqual([['L', [first]], ['R', [last]]]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(mixed, expect.objectContaining({ message: expect.stringContaining('Eintrag 2') }));
  });

  it('retains only explicit archive labels for historical matching in a response-scoped import', () => {
    const raw = { ...chunk, subForm: 'wrapper', content: JSON.stringify([{ id: 'x', subform: 'R' }]) };
    const select = (input: Chunk, form: string) => selectResponseFromUnit({
      id: 'U', alias: 'U', chunks: [], logs: [], laststate: [], subforms: extractResponseGroups([input], jest.fn(), true)
    }, 'x', form).subforms;
    expect(select(raw, 'R')).toMatchObject([{ id: 'R', sourceChunkKey: 'page', legacySubform: null }]);
    expect(select({ ...raw, subForm: 'R' }, 'R')).toMatchObject([{ legacySubform: null }]);
    expect(select({ ...raw, codingBoxLegacySubform: 'wrapper' }, 'wrapper')).toMatchObject([{ legacySubform: 'wrapper' }]);
  });

  it('keeps a confirmed zero timestamp and omits an old CSV fallback with the same label', () => {
    const memberships = (input: Chunk, fromCsv: boolean) => chunkMemberships([input], new Set(), jest.fn(), fromCsv);
    expect(memberships(chunk, true)).toEqual([]);
    expect(memberships(chunk, false)).toMatchObject([{ id: 'page', ts: 0, subform: 'page' }]);
    expect(memberships({ ...chunk, codingBoxLegacySubform: null }, true)).toMatchObject([{ id: 'page', ts: 0, subform: 'page' }]);
    expect(memberships({ ...chunk, ts: 10 }, true)).toMatchObject([{ id: 'page', ts: 10 }]);
  });
});
