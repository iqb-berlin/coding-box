import { EXCLUDED_STATUSES } from '../../utils/response-status-converter';
import type { VariableType } from './unit-variable-catalog';

function isValidValueForType(value: string, type: string): boolean {
  if (!value) {
    return true;
  }

  switch (type.toLowerCase()) {
    case 'string':
      return true;

    case 'no-value':
      return true;

    case 'integer':
      return /^-?\d+$/.test(value);

    case 'number':
      return !Number.isNaN(Number(value)) && Number.isFinite(Number(value));

    case 'boolean': {
      const lowerValue = value.toLowerCase();
      return ['true', 'false', '0', '1', 'yes', 'no'].includes(lowerValue);
    }

    case 'json':
      try {
        JSON.parse(value);
        return true;
      } catch (e) {
        return false;
      }

    default:
      return true;
  }
}

export function isMissingVariableValue(value: string, isMultiple: boolean): boolean {
  const trimmedValue = value.trim();
  if (!trimmedValue) {
    return true;
  }
  if (trimmedValue.toLowerCase() === 'null') {
    return true;
  }
  // Legacy imports can store missing non-multiple responses as JSON empty array.
  if (!isMultiple && trimmedValue === '[]') {
    return true;
  }
  return false;
}

export function variableTypeIssue(value: string, status: number, rule: VariableType) {
  const { type, multiple, nullable } = rule;
  if (isMissingVariableValue(value, multiple)) {
    if (nullable || EXCLUDED_STATUSES.includes(status)) return undefined;
    return { expectedType: type, errorReason: 'Variable has nullable=false but value is null or empty' };
  }

  if (!multiple) {
    return isValidValueForType(value, type) ? undefined : {
      expectedType: type, errorReason: `Value does not match expected type: ${type}`
    };
  }

  const expectedType = `${type} (array)`;
  let values: unknown;
  try {
    values = JSON.parse(value);
  } catch {
    return { expectedType, errorReason: 'Variable has multiple=true but value is not a valid JSON array' };
  }
  if (!Array.isArray(values)) {
    return { expectedType, errorReason: 'Variable has multiple=true but value is not an array' };
  }
  for (const element of values) {
    // Use the JSON representation for objects. A data property called "toString"
    // can otherwise make coercion throw and abort validation of unrelated rows.
    const text = typeof element === 'object' && element !== null ? JSON.stringify(element) : String(element);
    if (!isValidValueForType(text, type)) {
      return { expectedType, errorReason: `Array element "${text}" does not match expected type: ${type}` };
    }
  }
  return undefined;
}
