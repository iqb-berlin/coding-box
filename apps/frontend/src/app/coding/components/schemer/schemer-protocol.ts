import { normalizeVariableInfoFormat, normalizeVariableInfoType } from '@iqb/responses/normalize/variable-info-spelling';
import type { SchemeVariable, SchemerVariableV4, VosReadyNotification } from './message-types.interface';

interface SchemerMetadata extends Record<string, unknown> {
  id?: unknown;
  '@id'?: unknown;
  specVersion?: unknown;
}

export function readSchemerMetadata(metadata: VosReadyNotification['metadata']): SchemerMetadata {
  try {
    const data: unknown = typeof metadata === 'string' ? JSON.parse(metadata) : metadata;
    return data && typeof data === 'object' && !Array.isArray(data) ? data as SchemerMetadata : {};
  } catch {
    return {};
  }
}

export function usesSchemerApi4(metadata: VosReadyNotification['metadata']): boolean {
  const { specVersion } = readSchemerMetadata(metadata);
  return typeof specVersion === 'string' && /^4\.\d+(?:\.\d+)?$/.test(specVersion);
}

const types: SchemerVariableV4['type'][] = [
  'STRING', 'INTEGER', 'NUMBER', 'BOOLEAN', 'ATTACHMENT', 'JSON', 'NO_VALUE', 'CODED'
];
const formats: NonNullable<SchemerVariableV4['format']>[] = [
  '', 'TEXT_SELECTION', 'IMAGE', 'CAPTURE_IMAGE', 'AUDIO', 'GGB_FILE', 'NON_NEGATIVE',
  'LATEX', 'MATH_ML', 'MATH_TABLE', 'MATH_TEXT_MIX', 'GGB_VARIABLE', 'CHEM_ELEMENT_SYMBOLS', 'CHEM_MOLECULE'
];
const identifier = /^[a-zA-Z0-9_-]+$/;

// VariableInfo 2.1 forbids additional properties (including legacy page and visualAnchor).
export function toSchemerVariable(input: SchemeVariable): SchemerVariableV4 | null {
  if (!input) return null;
  const {
    id, alias, format, multiple, nullable, valuesComplete, valuePositionLabels, values
  } = input;
  const normalizedType = normalizeVariableInfoType(input.type);
  const type = types.find(value => value === normalizedType);
  if (!type || typeof id !== 'string' || !identifier.test(id) || (alias && !identifier.test(alias))) return null;
  const result: SchemerVariableV4 = { id, type };
  if (alias) result.alias = alias;
  if (format !== undefined) {
    const normalized = normalizeVariableInfoFormat(format);
    const supported = formats.find(value => value === normalized);
    if (supported === undefined) return null;
    result.format = supported;
  }
  if (multiple !== undefined) result.multiple = multiple;
  if (nullable !== undefined) result.nullable = nullable;
  if (valuesComplete !== undefined) result.valuesComplete = valuesComplete;
  if (valuePositionLabels) result.valuePositionLabels = [...valuePositionLabels];
  if (values) {
    result.values = values.map(option => {
      if (typeof option === 'string') return { value: option };
      const { value, label } = option;
      return label === undefined ? { value } : { value, label };
    });
  }
  return result;
}

export function schemerChangeTime(timeStamp?: string): number {
  if (typeof timeStamp !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(timeStamp)) return NaN;
  // Date.parse rolls invalid days (e.g. 30 February) into the following month.
  const date = timeStamp.slice(0, 10);
  const midnight = Date.parse(date);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date ||
    Number(timeStamp.slice(11, 13)) > 23) return NaN;
  return Date.parse(timeStamp);
}
