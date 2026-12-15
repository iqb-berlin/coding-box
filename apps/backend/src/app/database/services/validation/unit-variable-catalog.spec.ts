import { buildUnitVariableCatalog } from './unit-variable-catalog';

describe('Unit variable catalog', () => {
  function file(variables: string) {
    return {
      filename: 'upload.xml',
      file_id: 'FILE_ID',
      data: `<Unit><Metadata><Id>Meta</Id></Metadata>
        <BaseVariables>${variables}</BaseVariables>
        <DerivedVariables><Variable id="D" alias="D_alias" type="integer"/></DerivedVariables></Unit>`
    };
  }

  it('resolves all unit names, skips derived/no-value types and keeps case-sensitive variable IDs', async () => {
    const catalog = await buildUnitVariableCatalog([file(`
      <Variable id="v" alias=" a " type="integer" multiple="true" nullable="false"/>
      <Variable id="V" type="no-value"/>`)], jest.fn());
    for (const key of ['META', 'FILE_ID', 'UPLOAD']) {
      const defs = catalog.get(key);
      expect(defs?.get('v')).toEqual({ type: 'integer', multiple: true, nullable: false });
      expect(defs?.get('a')).toEqual(defs?.get('v'));
      for (const id of ['D', 'D_alias', 'V']) expect(defs?.get(id)).toBeNull();
      expect(defs?.has('A')).toBe(false);
    }
  });

  it('never selects a conflicting type by file order, even after a repeated definition', async () => {
    const first = file('<Variable id="v" alias="other" type="integer"/>');
    const second = file('<Variable id="other" alias="v2" type="boolean"/>');
    for (const files of [[first, second, first], [second, first]]) {
      const catalog = await buildUnitVariableCatalog(files, jest.fn());
      expect(catalog.get('META')?.get('other')).toBeNull();
      expect(catalog.get('META')?.get('v')?.type).toBe('integer');
    }
  });

  it('keeps conflicts local to shared unit keys when files have different file IDs', async () => {
    const catalog = await buildUnitVariableCatalog([
      { ...file('<Variable id="V" type="integer"/>'), file_id: 'FIRST' },
      { ...file('<Variable id="V" type="string"/>'), file_id: 'SECOND' }
    ], jest.fn());
    expect(catalog.get('META')?.get('V')).toBeNull();
    expect(catalog.get('FIRST')?.get('V')?.type).toBe('integer');
    expect(catalog.get('SECOND')?.get('V')?.type).toBe('string');
  });

  it('reports an invalid file and continues with subsequent definitions', async () => {
    const report = jest.fn();
    const catalog = await buildUnitVariableCatalog([file('<bad>'), file('<Variable id="V" type="integer"/>')], report);
    expect(report).toHaveBeenCalledWith('upload.xml');
    expect(catalog.get('FILE_ID')?.get('V')?.type).toBe('integer');
  });
});
