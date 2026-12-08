import type { VariableInfo } from '@iqbspecs/variable-info/variable-info.interface';
import type { VariableDetailDto, VariableValueInfo } from '../../../models/unit-variable-details.dto';

interface ParsedVariableElement {
  $?: {
    id?: string;
    alias?: string;
    type?: VariableInfo['type'];
    format?: VariableInfo['format'];
    page?: string;
    multiple?: string | boolean;
    nullable?: string | boolean;
    values?: string;
    valuesComplete?: string;
  };
  Values?: unknown;
  ValuePositionLabels?: unknown;
}

export function extractVariableMetadata(
  variable: ParsedVariableElement
): Pick<
  VariableDetailDto,
  | 'multiple'
  | 'nullable'
  | 'values'
  | 'valuesComplete'
  | 'valuePositionLabels'
> {
  return {
    multiple: parseOptionalBoolean(variable.$?.multiple),
    nullable: parseOptionalBoolean(variable.$?.nullable),
    values: extractVariableValues(variable.Values),
    valuesComplete: extractValuesComplete(variable.Values),
    valuePositionLabels: extractValuePositionLabels(
      variable.ValuePositionLabels
    )
  };
}

function extractVariableValues(
  valuesElement: unknown
): VariableValueInfo[] | undefined {
  const valuesRecord = asRecord(valuesElement);
  const valueItems = toArray(valuesRecord?.Value)
    .map(valueElement => {
      const valueRecord = asRecord(valueElement);
      const rawValue = readXmlText(valueRecord?.value);
      const label = readXmlText(valueRecord?.label) || rawValue;

      if (rawValue === undefined) {
        return undefined;
      }

      return {
        value: rawValue,
        label: label || rawValue
      };
    })
    .filter((value): value is VariableValueInfo => Boolean(value));

  return valueItems.length > 0 ? valueItems : undefined;
}

function extractValuesComplete(valuesElement: unknown): boolean | undefined {
  const valuesRecord = asRecord(valuesElement);
  const attributes = asRecord(valuesRecord?.$);
  const complete = attributes?.complete;

  return typeof complete === 'string' || typeof complete === 'boolean' ?
    parseOptionalBoolean(complete) :
    undefined;
}

function extractValuePositionLabels(
  labelsElement: unknown
): string[] | undefined {
  const labelsRecord = asRecord(labelsElement);
  const labels = toArray(labelsRecord?.ValuePositionLabel)
    .map(label => readXmlText(label))
    .filter((label): label is string => Boolean(label));

  return labels.length > 0 ? labels : undefined;
}

function parseOptionalBoolean(value?: string | boolean): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  return value === 'true' || value === '1';
}

function toArray(value: unknown): unknown[] {
  if (value === undefined || value === null) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ?
    value as Record<string, unknown> :
    undefined;
}

function readXmlText(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return readXmlText(value[0]);
  }

  const record = asRecord(value);
  if (record && record._ !== undefined) {
    return readXmlText(record._);
  }

  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value);
  }

  return undefined;
}

export function readSchemerVariable(variable: ParsedVariableElement): VariableInfo | undefined {
  const attributes = variable.$;
  if (!attributes?.id || !attributes.type) return undefined;
  const type = attributes.type;
  const metadata = extractVariableMetadata(variable);
  const values = metadata.values || attributes.values?.split('|').map(value => ({ value, label: value })) || [];
  return {
    id: attributes.id,
    alias: attributes.alias || attributes.id,
    type,
    format: attributes.format || '',
    page: attributes.page,
    multiple: metadata.multiple ?? false,
    nullable: metadata.nullable ?? true,
    values: values.map(({ value, label }) => ({
      value: readSchemerValue(value, type),
      label
    })),
    valuesComplete: metadata.valuesComplete ?? parseOptionalBoolean(attributes.valuesComplete) ?? false,
    valuePositionLabels: metadata.valuePositionLabels || []
  };
}

function readSchemerValue(value: string, type: string): string | number | boolean {
  if (type.toLowerCase() === 'boolean' && ['true', 'false', '0', '1'].includes(value)) {
    return value === 'true' || value === '1';
  }
  if (['integer', 'number'].includes(type.toLowerCase()) && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return value;
}
