import { replayVariableSources } from './replay-variable-sources';

describe('Replay variable sources', () => {
  const bases = [
    { id: 'a', alias: 'first' }, { id: 'b', alias: 'a' }, { id: 'state', type: 'no-value' }
  ];
  const codings = [
    { id: 'a', sourceType: 'BASE' }, { id: 'b', sourceType: 'BASE' },
    {
      id: 'part', alias: 'P', sourceType: 'COPY', deriveSources: ['first', 'state']
    },
    {
      id: 'total', alias: 'T', sourceType: 'SUM', deriveSources: ['b', 'P', 'a']
    }
  ];
  function assets(derivedVariables?: { id: string; basedOn: string[] }[], variableCodings: unknown[] = codings) {
    return {
      player: [],
      unitDef: [],
      highlightBaseVariables: bases,
      vocs: [{ file_id: 'scheme.vocs', data: JSON.stringify({ variableCodings }), derivedVariables }]
    };
  }

  it('uses technical IDs first, resolves aliases and retains first occurrence across nested mappings', () => {
    const resolve = replayVariableSources(assets([
      { id: 'P', basedOn: ['first', 'state', 'b'] }, { id: 'total', basedOn: ['P', 'a'] }
    ]))!;
    expect(resolve('T')).toEqual(['a', 'b']);
    expect(resolve('first')).toEqual(['a']);
    expect(resolve('a')).toEqual(['a']);
    expect(resolve('state')).toEqual([]);
  });

  it('prefers the public coding alias for selection and the technical ID inside basedOn', () => {
    const variables = [
      { id: '04', alias: '02', sourceType: 'BASE' },
      { id: '07', alias: '04', sourceType: 'BASE' },
      { id: 'total', sourceType: 'SUM_SCORE' }
    ];
    const resolve = replayVariableSources({
      ...assets([{ id: 'total', basedOn: ['04'] }], variables),
      highlightBaseVariables: [{ id: '04' }, { id: '07' }]
    })!;
    expect(resolve('04')).toEqual(['07']);
    expect(resolve('total')).toEqual(['04']);
  });

  it.each([true, false])('highlights all MMB102 inputs for public output 01 (with report: %s)', withReport => {
    const inputs = ['01a', '01b', '01c', '01d'];
    const placeholder = {
      id: 'M0_XX00_CMCa', alias: '01', sourceType: 'BASE_NO_VALUE', codes: []
    };
    const total = { id: '01', sourceType: 'SUM_SCORE', deriveSources: inputs };
    const resolve = replayVariableSources({
      ...assets(withReport ? [{ id: '01', basedOn: inputs }] : undefined, [
        ...inputs.map(id => ({ id, sourceType: 'BASE' })), placeholder, total
      ]),
      highlightBaseVariables: [...inputs.map(id => ({ id })), placeholder]
    })!;
    expect(resolve('01')).toEqual(inputs);
    expect(resolve(placeholder.id)).toEqual([]);
  });

  it('accepts reported chains independently of the internal scheme format', () => {
    const resolve = replayVariableSources(assets([
      { id: 'sum', basedOn: ['part', 'b'] }, { id: 'part', basedOn: ['first'] }
    ], []))!;
    expect(resolve('sum')).toEqual(['a', 'b']);
  });

  it('reconstructs complete saved VOCS chains when no report was transported', () => {
    expect(replayVariableSources(assets())!('T')).toEqual(['b', 'a']);
    expect(replayVariableSources({ ...assets(), highlightBaseVariables: undefined })).toBeUndefined();
  });

  it('distinguishes explicit empty, omitted and invalid mappings without partial results', () => {
    const resolve = replayVariableSources(assets([{ id: 'total', basedOn: [] }]))!;
    expect(resolve('T')).toEqual([]);
    expect(resolve('P')).toBeUndefined();
    expect(resolve()).toBeUndefined();
    for (const basedOn of [['a', 'unknown'], ['a', 'T'], ['a', 'P']]) {
      expect(replayVariableSources(assets([
        { id: 'total', basedOn }, { id: 'part', basedOn: ['T'] }
      ]))!('T')).toBeUndefined();
    }
  });

  it('rejects ambiguous aliases, duplicate mappings and obsolete sources', () => {
    const duplicate = { id: 'part', basedOn: ['a'] };
    expect(replayVariableSources(assets([duplicate, duplicate]))!('P')).toBeUndefined();
    expect(replayVariableSources(assets(undefined, [...codings,
      {
        id: 'other', alias: 'P', sourceType: 'COPY', deriveSources: ['a']
      }
    ]))!('T')).toBeUndefined();
    expect(replayVariableSources({ ...assets(), highlightBaseVariables: bases.slice(1) })!('T')).toBeUndefined();
  });

  it('handles long imported chains without recursive calls', () => {
    const chain = Array.from({ length: 12000 }, (_, i) => ({
      id: String(i), sourceType: 'COPY', deriveSources: [i ? String(i - 1) : 'a']
    }));
    expect(replayVariableSources(assets(undefined, chain))!('11999')).toEqual(['a']);
  });
});
