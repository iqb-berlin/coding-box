import type { VariableAnalysisResultDto } from '../admin/variable-analysis/dto/variable-analysis-result.dto';
import { getFrequencyChunkKey, getVariableComboChunkKey } from './variable-analysis-cache-keys';
import { VariableAnalysisResultStore } from './variable-analysis-result-store';

describe('VariableAnalysisResultStore', () => {
  const key = 'result';
  const variableCombos = Array.from({ length: 101 }, (_, index) => ({
    unitId: 1, unitName: 'unit', variableId: String(index)
  }));
  const result: VariableAnalysisResultDto = {
    total: variableCombos.length,
    variableCombos,
    frequencies: Object.fromEntries(variableCombos.map(({ variableId }) => [variableId, [{
      variableId, value: 'A', count: 1, percentage: 100
    }]]))
  };

  function setup(failOn?: string) {
    const data = new Map<string, unknown>();
    const store = new VariableAnalysisResultStore({
      get: async <T>(target: string) => (data.get(target) as T | undefined) ?? null,
      set: async (target, value) => {
        if (target === failOn) return false;
        data.set(target, value);
        return true;
      },
      delete: async target => data.delete(target)
    });
    return { data, store };
  }

  it('publishes the manifest last, reads both chunks in order and removes all keys', async () => {
    const { store, data } = setup();
    await store.write(key, 1, result);
    expect([...data.keys()].pop()).toBe(key);
    const manifest = await store.read(key);
    if (!manifest || !('storage' in manifest)) throw new Error('Missing chunk manifest');
    expect(manifest).toMatchObject({ variableComboChunks: 2, frequencyChunks: 2 });
    const combos: VariableAnalysisResultDto['variableCombos'] = [];
    const frequencies: VariableAnalysisResultDto['frequencies'] = {};
    expect(await store.visitCombos(key, manifest, row => combos.push(row))).toBe(true);
    expect(await store.visitFrequencies(key, manifest, ([id, rows]) => { frequencies[id] = rows; })).toBe(true);
    expect(combos).toEqual(result.variableCombos);
    expect(frequencies).toEqual(result.frequencies);
    await store.delete(key);
    expect(data.size).toBe(0);
  });

  it.each([getVariableComboChunkKey(key, 1), getFrequencyChunkKey(key, 1), key])(
    'removes unpublished chunks when writing %s fails', async failed => {
      const { store, data } = setup(failed);
      expect(await store.write(key, 1, result)).toBeNull();
      expect(data.size).toBe(0);
    }
  );

  it('supports direct results and rejects invalid chunk counts', async () => {
    const { data, store } = setup();
    data.set(key, result);
    expect(await store.read(key)).toEqual(result);
    data.set(key, {
      storage: 'chunked', total: 1, variableComboChunks: -1, frequencyChunks: 1
    });
    expect(await store.read(key)).toBeNull();
  });
});
