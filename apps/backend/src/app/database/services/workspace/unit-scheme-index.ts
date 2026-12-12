import type { VariableCodingData } from '@iqbspecs/coding-scheme';
import type { CodeInfo, VariableDetailDto } from '../../../models/unit-variable-details.dto';
import { hasVisibleManualInstruction } from '../../../utils/manual-instruction.util';
import { extractVariableMetadata } from './scheme-variable-info';

type SchemeVariable = VariableCodingData & { type?: VariableDetailDto['type'] };
type XmlVariable = Parameters<typeof extractVariableMetadata>[0];
type XmlVariables = { Variable?: XmlVariable | XmlVariable[] };
type UnitXml = { BaseVariables?: XmlVariables; DerivedVariables?: XmlVariables };

function isDerivedSourceType(sourceType?: string): boolean {
  return !!sourceType && sourceType !== 'BASE' && sourceType !== 'BASE_NO_VALUE';
}

function indexCodes(variables: SchemeVariable[]) {
  const incomplete = new Set<string>();
  const manual = new Set<string>();
  const training = new Set<string>();
  const closed = new Set<string>();
  for (const { id, codes, processing } of variables) {
    if (!id) continue;
    if (Array.isArray(processing) && processing.includes('CODER_TRAINING_REQUIRED')) training.add(id);
    if (!Array.isArray(codes)) continue;
    if (codes.some(code => code.type === 'INTENDED_INCOMPLETE')) incomplete.add(id);
    if (codes.some(code => hasVisibleManualInstruction(code))) manual.add(id);
    if (incomplete.has(id) || codes.some(code => code.type === 'RESIDUAL_AUTO')) closed.add(id);
  }
  return {
    incomplete, manual, training, closed
  };
}

function displayCodes(variable?: SchemeVariable): CodeInfo[] | undefined {
  if (!Array.isArray(variable?.codes)) return undefined;
  const codes = variable.codes.filter(code => code.id !== undefined).map(code => ({
    id: code.id,
    label: code.label || String(code.id),
    score: code.score,
    manualInstruction: code.manualInstruction,
    type: code.type
  }));
  return codes.length ? codes : undefined;
}

export type SchemeView = 'cache' | 'details' | 'rules';
type SchemeDetail = Partial<Pick<VariableDetailDto, 'type' | 'codes' | 'processing' | 'coding'>>;

export function readUnitScheme(data: string, view: SchemeView) {
  const { variableCodings } = JSON.parse(data) as { variableCodings?: SchemeVariable[] };
  if (!Array.isArray(variableCodings)) return undefined;
  const sourceTypes = new Map<string, string>();
  const idToAlias = new Map<string, string>();
  const aliasToId = new Map<string, string>();
  const derivedSources: { derivedId: string; derivedAlias?: string; sourceIds: string[] }[] = [];
  // The cache only needs identifiers and flags. Avoid retaining complete coding rules there.
  const details = view === 'cache' ? undefined : new Map<string, SchemeDetail>();
  for (const variable of variableCodings) {
    const {
      id, alias, sourceType, deriveSources
    } = variable;
    if (!id) continue;
    details?.set(id, {
      type: variable.type,
      processing: Array.isArray(variable.processing) ? [...variable.processing] : undefined,
      codes: displayCodes(variable),
      ...(view === 'rules' && { coding: variable })
    });
    if (sourceType) sourceTypes.set(id, sourceType);
    if (alias) {
      idToAlias.set(id, alias);
      aliasToId.set(alias, id);
    }
    if (isDerivedSourceType(sourceType) && Array.isArray(deriveSources) && deriveSources.length) {
      derivedSources.push({
        derivedId: id,
        derivedAlias: alias,
        sourceIds: deriveSources.map(source => String(source || '').trim()).filter(Boolean)
      });
    }
  }
  return {
    sourceTypes, idToAlias, aliasToId, derivedSources, details, ...indexCodes(variableCodings)
  };
}

export type UnitScheme = ReturnType<typeof readUnitScheme>;

function resolveSchemeVariable(scheme: UnitScheme, xmlId: string | undefined, alias: string) {
  // IDs and aliases are separate namespaces. An explicit XML ID always wins.
  const id = xmlId || scheme?.aliasToId.get(alias) || alias;
  return { id, sourceType: scheme?.sourceTypes.get(id) };
}

function* xmlVariables(unit: UnitXml, scheme: UnitScheme, xmlIdToAlias?: Map<string, string>) {
  for (const section of ['BaseVariables', 'DerivedVariables'] as const) {
    const entries = unit[section]?.Variable;
    if (!entries) continue;
    const derived = section === 'DerivedVariables';
    for (const xml of Array.isArray(entries) ? entries : [entries]) {
      if (!derived && !xml.$) throw new Error('Missing attributes on base variable');
      const { alias, id: xmlId, type } = xml.$ ?? {};
      if (!alias) continue;
      // Derived XML IDs can serve as source references even without a value of their own.
      if (xmlId && (derived || type !== 'no-value')) xmlIdToAlias?.set(xmlId, alias);
      if (type === 'no-value') continue;
      const { id, sourceType } = resolveSchemeVariable(scheme, xmlId, alias);
      const visible = sourceType !== 'BASE_NO_VALUE' && !(derived && sourceType === 'BASE');
      yield {
        xml, alias, id, visible, derived: derived || isDerivedSourceType(sourceType)
      };
    }
  }
}

export function unitVariableAliases(unit: UnitXml, scheme: UnitScheme) {
  const variables = new Set<string>();
  const derivedAliases = new Set<string>();
  const xmlIdToAlias = new Map<string, string>();
  const aliasesWithIntendedIncomplete = new Set<string>();
  const aliasesWithTrainingRequired = new Set<string>();
  const aliasesWithManualInstructions = new Set<string>();
  function collectFlags(id: string, alias: string) {
    if (scheme?.incomplete.has(id)) aliasesWithIntendedIncomplete.add(alias);
    if (scheme?.training.has(id)) aliasesWithTrainingRequired.add(alias);
    if (scheme?.manual.has(id)) aliasesWithManualInstructions.add(alias);
  }

  for (const {
    id, alias, derived, visible
  } of xmlVariables(unit, scheme, xmlIdToAlias)) {
    collectFlags(id, alias);
    if (!visible) continue;
    variables.add(alias);
    if (derived) derivedAliases.add(alias);
  }
  scheme?.sourceTypes.forEach((sourceType, id) => {
    const alias = scheme.idToAlias.get(id) ?? id;
    if (!isDerivedSourceType(sourceType) || variables.has(alias)) return;
    variables.add(alias);
    derivedAliases.add(alias);
    collectFlags(id, alias);
  });
  return {
    variables,
    derivedAliases,
    xmlIdToAlias,
    aliasesWithIntendedIncomplete,
    aliasesWithTrainingRequired,
    aliasesWithManualInstructions
  };
}

export function unitVariableDetails(
  unit: UnitXml,
  scheme: UnitScheme,
  codingSchemeRef: string | undefined
): VariableDetailDto[] {
  const variables: VariableDetailDto[] = [];
  const seenIds = new Set<string>();
  const seenAliases = new Set<string>();

  function add(id: string, alias: string, isDerived: boolean, xml?: XmlVariable) {
    const detail = scheme?.details?.get(id);
    variables.push({
      id,
      alias,
      ...detail,
      type: xml ? xml.$?.type as VariableDetailDto['type'] : detail?.type || 'string',
      ...(xml && extractVariableMetadata(xml)),
      hasCodingScheme: codingSchemeRef !== undefined,
      codingSchemeRef,
      sourceType: scheme?.sourceTypes.get(id),
      isDerived,
      hasManualInstruction: scheme?.manual.has(id) ?? false,
      hasClosedCoding: scheme?.closed.has(id) ?? false,
      coderTrainingRequired: scheme?.training.has(id) ?? false
    });
    seenIds.add(id);
    seenAliases.add(alias);
  }

  for (const entry of xmlVariables(unit, scheme)) {
    if (entry.visible) add(entry.id, entry.alias, entry.derived, entry.xml);
  }
  scheme?.sourceTypes.forEach((sourceType, id) => {
    const alias = scheme.idToAlias.get(id) || id;
    if (isDerivedSourceType(sourceType) && !seenIds.has(id) && !seenAliases.has(alias)) add(id, alias, true);
  });
  return variables;
}
