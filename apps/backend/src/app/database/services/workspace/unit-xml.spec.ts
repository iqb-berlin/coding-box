import { parseUnitXml } from './unit-xml';

describe('Unit XML mapping', () => {
  const variable = `<Variable id="V1" type="integer" alias="alias" multiple="true" nullable="false">
    <Values complete="true"><Value><label>Zero</label><value>0</value></Value><Value><label>No value</label></Value></Values>
    <ValuePositionLabels><ValuePositionLabel>First</ValuePositionLabel></ValuePositionLabels>
  </Variable><Variable type="integer"/>`;

  it('maps base and derived variables by the same rules and keeps legacy dependencies', async () => {
    const xml = `<Unit>
      <Metadata><Id>U</Id><Label>Unit</Label><Lastchange>2023-02-01</Lastchange></Metadata>
      <DefinitionRef player="P" lastChange="2023-02-02">definition</DefinitionRef>
      <CodingSchemeRef schemeType="json">scheme</CodingSchemeRef>
      <Dependencies><file for="editor">old</file><File for="player">new</File><Service for="coder">remote</Service></Dependencies>
      <BaseVariables>${variable}</BaseVariables><DerivedVariables>${variable}</DerivedVariables>
    </Unit>`;
    const result = await parseUnitXml(xml);
    expect(result).toMatchObject({
      rawXml: xml,
      metadata: { id: 'U', lastChange: new Date('2023-02-01') },
      definition: {
        type: 'DefinitionRef', player: 'P', content: 'definition', lastChange: new Date('2023-02-02')
      },
      codingSchemeRef: { schemeType: 'json', content: 'scheme' },
      dependencies: [
        { type: 'File', for: 'player', content: 'new' },
        { type: 'File', for: 'editor', content: 'old' },
        { type: 'Service', for: 'coder', content: 'remote' }
      ],
      baseVariables: [{
        id: 'V1',
        alias: 'alias',
        multiple: true,
        nullable: false,
        valuesComplete: true,
        values: [{ label: 'Zero', value: '0' }],
        valuePositionLabels: ['First']
      }]
    });
    expect(result.derivedVariables).toEqual(result.baseVariables);
  });

  it('omits empty optional sections and prefers an inline definition', async () => {
    const result = await parseUnitXml(`<Unit>
      <Metadata><Id>U</Id><Label>L</Label></Metadata>
      <Definition player="inline"/><DefinitionRef player="external"/>
      <BaseVariables/><Dependencies/>
    </Unit>`);
    expect(result.definition.type).toBe('Definition');
    expect(result).not.toHaveProperty('dependencies');
    expect(result).not.toHaveProperty('baseVariables');
    expect(result).not.toHaveProperty('derivedVariables');
  });
});
