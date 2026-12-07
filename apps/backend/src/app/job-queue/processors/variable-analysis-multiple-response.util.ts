import { createHash } from 'node:crypto';
import type { ResponseValueSingleType } from '@iqbspecs/response/response.interface';
import { isEmptyVariableAnalysisValue } from '../../../../../../api-dto/coding/variable-analysis-rules';
import type { VariableAnalysisMetadata } from './variable-analysis-metadata.util';
import { multipleCategoryValue, resolveResponseSchemaCode, SchemaValueDefinition } from './variable-analysis-schema.util';

// A numeric key identifies the one-based Boolean position without a declared value.
export type MultipleResponseCategoryKey = string | number;

export type ParsedMultipleCategory = Pick<SchemaValueDefinition, 'value' | 'label' | 'schemaMatch'> & {
  position?: number;
  schemaOrder?: number;
};

interface ParsedMultipleResponse {
  value: unknown;
  categories: ParsedMultipleCategory[];
}

export interface MultipleResponseCode {
  code: number | string;
  score: number;
  schemaMatch?: 'rule' | 'fallback';
}

export type MultipleResponseCodes = Map<MultipleResponseCategoryKey, MultipleResponseCode | null>;
export type MultipleResponseCodeCache = Map<VariableAnalysisMetadata, Map<string, MultipleResponseCode | null>>;

export function formatMultipleResponseValue(value: string, previewLength: number): string {
  if (value.length <= previewLength) return value;
  const hash = createHash('sha256').update(value).digest('hex');
  return `${value.slice(0, previewLength)}... [truncated ${value.length} chars, sha256:${hash}]`;
}

function getCategoryDefinition(value: string, metadata: VariableAnalysisMetadata): SchemaValueDefinition | undefined {
  return metadata.categoryDefinitions.find(definition => definition.position === undefined && definition.value === value);
}

function valueToCategory(value: unknown, metadata: VariableAnalysisMetadata, previewLength: number): ParsedMultipleCategory[] {
  if (value === null || value === undefined) return [];
  const raw = typeof value === 'number' || typeof value === 'string' ? value : JSON.stringify(value);
  const normalizedValue = multipleCategoryValue(raw, metadata.multipleSchema);
  // Parsed strings are literal categories, even when their text looks like an empty list.
  if (typeof value === 'string' ? value.trim() === '' : isEmptyVariableAnalysisValue(normalizedValue)) return [];
  const definition = getCategoryDefinition(normalizedValue, metadata);
  return [{
    value: formatMultipleResponseValue(normalizedValue, previewLength),
    label: definition?.label,
    schemaMatch: definition?.schemaMatch,
    schemaOrder: definition?.order
  }];
}

function positionToCategory(index: number, metadata: VariableAnalysisMetadata, previewLength: number): ParsedMultipleCategory {
  const positionValue = metadata.valuesByPosition[index];
  const value = positionValue?.value || String(index + 1);
  const implicitPosition = !positionValue && metadata.type === 'boolean';
  const position = implicitPosition ? index + 1 : positionValue?.position;
  const definition = position === undefined ? getCategoryDefinition(value, metadata) : undefined;
  return {
    value: formatMultipleResponseValue(value, previewLength),
    position,
    label: positionValue?.label || definition?.label,
    schemaMatch: positionValue?.schemaMatch ?? definition?.schemaMatch,
    schemaOrder: positionValue?.order ?? definition?.order
  };
}

export function parseMultipleResponse(
  rawValue: string | null,
  metadata: VariableAnalysisMetadata,
  previewLength: number
): ParsedMultipleResponse {
  const trimmedValue = (rawValue ?? '').trim();
  if (isEmptyVariableAnalysisValue(trimmedValue)) return { value: null, categories: [] };
  let value: unknown;
  try {
    value = JSON.parse(trimmedValue);
  } catch {
    // Decimal commas and leading plus signs are valid numeric rule inputs outside JSON.
    value = metadata.multipleSchema?.numericValues.size ? rawValue : trimmedValue;
  }
  if (!Array.isArray(value)) {
    // Scalar numbers are stored as text. Keep the spelling used by the coding engine.
    // The text "null" is a response category, whereas null inside an array is missing.
    const category = typeof value === 'number' ? rawValue : value ?? trimmedValue;
    return { value, categories: valueToCategory(category, metadata, previewLength) };
  }
  const categories = value.every(item => typeof item === 'boolean') ?
    value.flatMap((item, index) => (item === true ? [positionToCategory(index, metadata, previewLength)] : [])) :
    value.flatMap(item => valueToCategory(item, metadata, previewLength));
  return { value, categories };
}

function isResponseValue(value: unknown): value is ResponseValueSingleType {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number';
}

export function resolveMultipleResponseCode(
  rawValue: string | null,
  parsedValue: unknown,
  metadata: VariableAnalysisMetadata,
  batchCache: MultipleResponseCodeCache
): MultipleResponseCode | null {
  const { coding, type } = metadata;
  if (rawValue === null || !coding?.codes?.length || type === 'json' || type === 'attachment') return null;
  let cachedCodes = batchCache.get(metadata);
  if (!cachedCodes) {
    cachedCodes = new Map();
    batchCache.set(metadata, cachedCodes);
  }
  const cachedCode = cachedCodes.get(rawValue);
  if (cachedCode !== undefined) return cachedCode;
  if (Array.isArray(parsedValue) && !parsedValue.every(isResponseValue)) return null;
  const value = Array.isArray(parsedValue) || (type === 'boolean' && typeof parsedValue === 'boolean') ?
    parsedValue : rawValue;
  const resolved = resolveResponseSchemaCode(value, coding);
  const resolvedCode: MultipleResponseCode | null = typeof resolved?.score === 'number' ? {
    code: resolved.code.id,
    score: resolved.score,
    schemaMatch: resolved.fallback ? 'fallback' : 'rule'
  } : null;
  cachedCodes.set(rawValue, resolvedCode);
  return resolvedCode;
}

/** A missing or different coding in any contributing response makes the row ambiguous. */
export function recordMultipleResponseCode(
  codes: MultipleResponseCodes,
  category: MultipleResponseCategoryKey,
  coding: MultipleResponseCode | null
): void {
  const previous = codes.get(category);
  if (previous === undefined) {
    codes.set(category, coding);
  } else if (previous && (!coding || previous.code !== coding.code || previous.score !== coding.score)) {
    codes.set(category, null);
  } else if (previous?.schemaMatch && previous.schemaMatch !== coding?.schemaMatch) {
    // Keep the agreed code and score without changing a cached result shared by other categories.
    codes.set(category, { code: previous.code, score: previous.score });
  }
}

export function getMultipleResponseCodeMetadata(
  code: MultipleResponseCode | null | undefined,
  categoryMatch?: SchemaValueDefinition['schemaMatch']
) {
  // An explicit choice describes the category even when whole answers are coded differently.
  return code ?
    { ...code, isFromSchema: true, schemaMatch: categoryMatch ?? code.schemaMatch } :
    { schemaMatch: categoryMatch };
}
