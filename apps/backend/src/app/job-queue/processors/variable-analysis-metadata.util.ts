import { VariableAnalysisOptions } from '../../../../../../api-dto/coding/variable-analysis-options';
import { VariableDetailDto } from '../../models/unit-variable-details.dto';
import {
  getExplicitMultipleSchemaValues, getExplicitSchemaValues, multipleCategoryValue, LiteralSchemaValues, SchemaValueDefinition
} from './variable-analysis-schema.util';
import { getAssignedCodeDefinitions } from './variable-analysis-code.util';

export interface VariableAnalysisCategoryDefinition extends SchemaValueDefinition {
  position?: number;
}

export interface VariableAnalysisMetadata {
  coding?: VariableDetailDto['coding'];
  type: VariableDetailDto['type'];
  multiple: boolean;
  multipleSchema?: LiteralSchemaValues;
  categoryDefinitions: VariableAnalysisCategoryDefinition[];
  valuesByPosition: VariableAnalysisCategoryDefinition[];
}

export function getVariableAnalysisMetadata(
  variable: VariableDetailDto,
  options: VariableAnalysisOptions = {}
): VariableAnalysisMetadata {
  if (options.analysisMode === 'codes') {
    return {
      type: variable.type,
      multiple: variable.multiple === true,
      categoryDefinitions: getAssignedCodeDefinitions(variable.codes || [], options.codingVersion),
      valuesByPosition: []
    };
  }

  const schemaValues = getExplicitSchemaValues(variable);
  const multipleSchema = getExplicitMultipleSchemaValues(variable);
  const categoryDefinitions: VariableAnalysisCategoryDefinition[] = schemaValues.filter(definition => !definition.isObservedOnly);
  const variableValues = variable.values || [];
  const valuePositionLabels = variable.valuePositionLabels || [];
  const booleanMultiple = variable.type === 'boolean' && variable.multiple === true;
  const positionCount = Math.max(variableValues.length, valuePositionLabels.length);
  const valuesByPosition: VariableAnalysisCategoryDefinition[] = Array.from({ length: positionCount }, (_, index) => {
    const valueInfo = variableValues[index];
    const position = booleanMultiple && String(valueInfo?.value ?? '').trim() === '' ? index + 1 : undefined;
    const value = position === undefined && valueInfo ?
      multipleCategoryValue(String(valueInfo.value), multipleSchema) : String(index + 1);
    return {
      value,
      label: valuePositionLabels[index] || valueInfo?.label || value,
      order: index,
      position
    };
  });

  const seenKeys = new Set<string | number>(categoryDefinitions.map(definition => definition.value));
  const appendCategory = (definition: VariableAnalysisCategoryDefinition) => {
    const key = definition.position ?? definition.value;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    const schemaMatch = definition.position === undefined && multipleSchema.values.has(definition.value) ?
      'explicit' : definition.schemaMatch;
    categoryDefinitions.push({ ...definition, schemaMatch, order: categoryDefinitions.length });
  };
  variableValues.forEach((valueInfo, index) => {
    const definition = valuesByPosition[index];
    appendCategory(definition.position === undefined ?
      { value: definition.value, label: valueInfo.label, order: index } : definition);
  });
  valuesByPosition.forEach(appendCategory);
  multipleSchema.values.forEach(value => appendCategory({
    value, order: categoryDefinitions.length, isObservedOnly: multipleSchema.observedOnly.has(value)
  }));
  // A declared metadata value can also appear with zero occurrences.
  schemaValues.filter(definition => definition.isObservedOnly).forEach(appendCategory);

  return {
    coding: variable.coding,
    multipleSchema,
    type: variable.type,
    multiple: variable.multiple === true,
    categoryDefinitions,
    valuesByPosition
  };
}

export function enrichSchemaValueDefinition(
  schemaValue: SchemaValueDefinition,
  definition: SchemaValueDefinition | undefined
): SchemaValueDefinition {
  return {
    ...schemaValue,
    label: definition?.label ?? schemaValue.label,
    score: definition?.score,
    code: definition?.code,
    order: definition?.order ?? schemaValue.order,
    isFromSchema: definition?.isFromSchema,
    schemaMatch: definition?.schemaMatch
  };
}

export function getFrequencySchemaMetadata(definition?: SchemaValueDefinition) {
  return {
    label: definition?.label,
    score: definition?.score,
    code: definition?.code,
    schemaOrder: definition?.order,
    isFromSchema: definition?.isFromSchema,
    schemaMatch: definition?.schemaMatch
  };
}
