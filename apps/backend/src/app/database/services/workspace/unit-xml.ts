import * as xml2js from 'xml2js';
import { UnitInfoDto } from '../../../../../../../api-dto/unit-info/unit-info.dto';
import { UnitMetadataDto } from '../../../../../../../api-dto/unit-info/unit-metadata.dto';
import { UnitDefinitionDto } from '../../../../../../../api-dto/unit-info/unit-definition.dto';
import { UnitVariableDto } from '../../../../../../../api-dto/unit-info/unit-variable.dto';
import { UnitVariableValueDto } from '../../../../../../../api-dto/unit-info/unit-variable-value.dto';
import { UnitCodingSchemeRefDto } from '../../../../../../../api-dto/unit-info/unit-coding-scheme-ref.dto';
import { UnitDependencyDto } from '../../../../../../../api-dto/unit-info/unit-dependency.dto';

// XML element interfaces for parsing
interface XmlAttributes {
  [key: string]: string;
}

interface XmlElement {
  $?: XmlAttributes;
  _?: string; // Element text content
}

interface MetadataElement extends XmlElement {
  Id?: string[];
  Label?: string[];
  Description?: string[];
  Transcript?: string[];
  Reference?: string[];
  Lastchange?: string[];
}

interface DependenciesElement extends XmlElement {
  File?: XmlElement[];
  file?: XmlElement[]; // Deprecated lowercase version
  Service?: XmlElement[];
}

interface ValueElement extends XmlElement {
  label?: string[];
  value?: string[];
}

interface ValuesElement extends XmlElement {
  Value?: ValueElement[];
}

interface ValuePositionLabelsElement extends XmlElement {
  ValuePositionLabel?: string[];
}

interface VariableElement extends XmlElement {
  // $ contains id, alias, type, format, multiple, nullable, page attributes
  Values?: ValuesElement[];
  ValuePositionLabels?: ValuePositionLabelsElement[];
}

interface VariablesElement extends XmlElement {
  Variable?: VariableElement[];
}

interface UnitElement extends XmlElement {
  Metadata?: MetadataElement[];
  Definition?: XmlElement[];
  DefinitionRef?: XmlElement[];
  CodingSchemeRef?: XmlElement[];
  Dependencies?: DependenciesElement[];
  BaseVariables?: VariablesElement[];
  DerivedVariables?: VariablesElement[];
}

/**
 * Validate unit XML structure
 * @param result Parsed XML result
 */
function validateUnitStructure(result: { Unit: UnitElement }): asserts result is {
  Unit: UnitElement & { Metadata: [MetadataElement & { Id: string[]; Label: string[] }, ...MetadataElement[]] }
} {
  if (!result || !result.Unit) {
    throw new Error('Invalid unit XML: Missing Unit element');
  }

  if (!result.Unit.Metadata || !result.Unit.Metadata.length) {
    throw new Error('Invalid unit XML: Missing Metadata element');
  }

  const metadataElement = result.Unit.Metadata[0];

  if (!metadataElement.Id || !Array.isArray(metadataElement.Id) || metadataElement.Id.length === 0) {
    throw new Error('Invalid unit XML: Missing required Id in Metadata');
  }

  if (!metadataElement.Label || !Array.isArray(metadataElement.Label) || metadataElement.Label.length === 0) {
    throw new Error('Invalid unit XML: Missing required Label in Metadata');
  }

  // Validate definition (required by schema)
  if (!result.Unit.Definition?.length && !result.Unit.DefinitionRef?.length) {
    throw new Error('Invalid unit XML: Missing Definition or DefinitionRef element');
  }
}

/**
 * Validate definition element
 * @param element Definition or DefinitionRef element
 * @param elementType Type of element ('Definition' or 'DefinitionRef')
 */
function validateDefinitionElement(element: XmlElement, elementType: string): asserts element is XmlElement & { $: XmlAttributes } {
  if (!element.$ || !element.$.player) {
    throw new Error(`Invalid unit XML: Missing required player attribute in ${elementType}`);
  }
}

/**
 * Validate coding scheme reference element
 * @param element CodingSchemeRef element
 */
function validateCodingSchemeElement(element: XmlElement): asserts element is XmlElement & { $: XmlAttributes } {
  // For legacy/external units we treat the schemer attribute as optional.
  // Only enforce that the element at least has an attributes object.
  if (!element.$) {
    throw new Error('Invalid unit XML: CodingSchemeRef element has no attributes');
  }
}

function readMetadata(element: MetadataElement & { Id: string[]; Label: string[] }): UnitMetadataDto {
  const lastChange = element.$?.lastChange || element.Lastchange?.[0];
  return {
    id: element.Id[0] || '',
    label: element.Label[0] || '',
    description: element.Description?.[0],
    transcript: element.Transcript?.[0],
    reference: element.Reference?.[0],
    ...(lastChange ? { lastChange: new Date(lastChange) } : {})
  };
}

function readDefinition(unit: UnitElement): UnitDefinitionDto {
  const type = unit.Definition?.length ? 'Definition' : 'DefinitionRef';
  const element = unit[type]?.[0];
  if (element === undefined) throw new Error('Invalid unit XML: Missing Definition or DefinitionRef element');
  validateDefinitionElement(element, type);
  const { player, editor, lastChange } = element.$;
  return {
    type,
    player,
    editor,
    content: element._ || '',
    ...(lastChange ? { lastChange: new Date(lastChange) } : {})
  };
}

function readScheme(element: XmlElement): UnitCodingSchemeRefDto {
  validateCodingSchemeElement(element);
  const { schemer, schemeType, lastChange } = element.$;
  return {
    content: element._ || '',
    schemer,
    schemeType,
    ...(lastChange ? { lastChange: new Date(lastChange) } : {})
  };
}

function readDependencies(element?: DependenciesElement): UnitDependencyDto[] {
  // Preserve the legacy order, including lower-case file entries.
  const entries = (type: UnitDependencyDto['type'], items: XmlElement[] = []) => items.map(item => ({
    type,
    content: item._ || '',
    for: (item.$?.for || 'player') as UnitDependencyDto['for']
  }));
  return [
    ...entries('File', element?.File),
    ...entries('File', element?.file),
    ...entries('Service', element?.Service)
  ];
}

function readValues(values: ValueElement[]): UnitVariableValueDto[] {
  return values.flatMap(entry => (Array.isArray(entry.label) && Array.isArray(entry.value) ?
    [{ label: entry.label[0] || '', value: entry.value[0] || '' }] : []));
}

function readVariables(container?: VariablesElement): UnitVariableDto[] {
  const variables: UnitVariableDto[] = [];
  for (const element of container?.Variable ?? []) {
    const attrs = element.$;
    if (!attrs?.id || !attrs.type) continue;
    const variable: UnitVariableDto = {
      id: attrs.id,
      alias: attrs.alias,
      type: attrs.type as UnitVariableDto['type'],
      format: attrs.format,
      multiple: attrs.multiple === 'true',
      nullable: attrs.nullable === 'true',
      page: attrs.page
    };
    const values = element.Values?.[0];
    if (values !== undefined) {
      variable.valuesComplete = values.$ && values.$.complete === 'true';
      if (values.Value) variable.values = readValues(values.Value);
    }
    const labels = element.ValuePositionLabels?.[0]?.ValuePositionLabel;
    if (labels) variable.valuePositionLabels = labels;
    variables.push(variable);
  }
  return variables;
}

export async function parseUnitXml(rawXml: string): Promise<UnitInfoDto> {
  if (!rawXml || typeof rawXml !== 'string') throw new Error('Invalid unit XML: XML data is empty or not a string');
  try {
    const parser = new xml2js.Parser({
      explicitArray: true, mergeAttrs: false, attrkey: '$', charkey: '_'
    });
    const parsed: { Unit: UnitElement } = await parser.parseStringPromise(rawXml);
    validateUnitStructure(parsed);
    const { Unit: unit } = parsed;
    const response: UnitInfoDto = {
      metadata: readMetadata(unit.Metadata[0]),
      definition: readDefinition(unit),
      rawXml
    };
    if (unit.CodingSchemeRef?.length) response.codingSchemeRef = readScheme(unit.CodingSchemeRef[0]);
    const dependencies = readDependencies(unit.Dependencies?.[0]);
    const baseVariables = readVariables(unit.BaseVariables?.[0]);
    const derivedVariables = readVariables(unit.DerivedVariables?.[0]);
    if (dependencies.length) response.dependencies = dependencies;
    if (baseVariables.length) response.baseVariables = baseVariables;
    if (derivedVariables.length) response.derivedVariables = derivedVariables;
    return response;
  } catch (error) {
    throw new Error(`Failed to parse unit XML: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}
