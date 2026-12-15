import { CodingFactory } from '@iqb/responses';
import type { ResponseValueType } from '@iqbspecs/response/response.interface';
import type { CodeData, CodingRule, VariableCodingData } from '@iqbspecs/coding-scheme';
import type { VariableAnalysisSchemaMatch } from '../../../../../../api-dto/coding/variable-analysis-rules';
import { VariableDetailDto } from '../../models/unit-variable-details.dto';

export interface SchemaValueDefinition {
  value: string;
  label?: string;
  score?: number;
  code?: number | string;
  order: number;
  isFromSchema?: boolean;
  schemaMatch?: VariableAnalysisSchemaMatch;
  /** Includes this candidate only when it has at least one observation. */
  isObservedOnly?: boolean;
}

type AnalysisVariable = Pick<VariableDetailDto, 'coding' | 'type' | 'multiple'>;

function isAutomaticFallback(code: CodeData): boolean {
  return code.type === 'RESIDUAL_AUTO' || code.type === 'INTENDED_INCOMPLETE';
}

/** Retain the schema ID even when the engine stores a special code as numeric zero. */
export function resolveResponseSchemaCode(value: ResponseValueType, coding: VariableCodingData) {
  if (!coding.codes?.length) return undefined;
  const response = {
    id: coding.id,
    status: 'VALUE_CHANGED' as const,
    value
  };
  // The result's code and status alone can be identical for a rule and a fallback.
  // The coding engine uses the last automatic fallback if no rule matches.
  const fallbackCode = coding.codes.filter(isAutomaticFallback).pop();
  const ruleCodes = fallbackCode ? coding.codes.filter(code => !isAutomaticFallback(code)) : coding.codes;
  const ruleResult = CodingFactory.code(response, { ...coding, codes: ruleCodes });
  const fallback = ruleResult.status === 'CODING_INCOMPLETE' || ruleResult.status === 'NO_CODING' ?
    fallbackCode : undefined;
  const result = fallback ? CodingFactory.code(response, { ...coding, codes: [fallback] }) : ruleResult;
  if (!['CODING_COMPLETE', 'INVALID', 'INTENDED_INCOMPLETE'].includes(result.status)) {
    return undefined;
  }
  const codeId = ['INVALID', 'INTENDED_INCOMPLETE'].includes(result.status) ?
    result.status : result.code;
  const code = fallback ?? ruleCodes.find(entry => entry.id === codeId);
  return code ? { code, score: result.score, fallback: !!fallback } : undefined;
}

/** Resolve the complete raw answer using the same rule engine as autocoding. */
export function resolveSchemaValue(
  value: string | null,
  variable: AnalysisVariable
): SchemaValueDefinition | undefined {
  const { coding } = variable;
  // A whole-response code cannot be assigned to individual array categories.
  if (!coding?.codes?.length || variable.multiple || ['json', 'attachment'].includes(variable.type)) {
    return undefined;
  }
  const responseValue = variable.type === 'boolean' && value !== null && ['true', 'false'].includes(value) ?
    value === 'true' : value;
  const resolved = resolveResponseSchemaCode(responseValue, coding);
  if (!resolved) return undefined;
  const { code, score, fallback } = resolved;
  return {
    value: value ?? '',
    label: code.label || String(code.id),
    score,
    code: code.id,
    order: coding.codes.indexOf(code),
    isFromSchema: true,
    schemaMatch: fallback ? 'fallback' : 'rule'
  };
}

export interface LiteralSchemaValues {
  values: Set<string>;
  numericValues: Map<number, string>;
  observedOnly: Set<string>;
  textValues: Map<string, string>;
  processing?: VariableCodingData['processing'];
}

function numericKey(value: string | number): number | undefined {
  if (typeof value === 'string' && !value.trim()) return undefined;
  const number = CodingFactory.getValueAsNumber(value);
  return number !== null && Number.isFinite(number) ? number : undefined;
}

// Use the coding engine's whitespace processing for both declared and observed spellings.
function textKey(value: string, schema: LiteralSchemaValues): string {
  return CodingFactory.getValueAsString(value, schema.processing) ?? value;
}

/** Preserve literal MATCH choices and unrelated raw spellings. */
export function multipleCategoryValue(value: string | number, schema?: LiteralSchemaValues): string {
  const raw = String(value);
  if (!schema?.numericValues.size || schema.values.has(raw)) return raw;
  const key = numericKey(value);
  const numeric = key === undefined ? undefined : schema.numericValues.get(key);
  if (numeric === undefined) return raw;
  return schema.textValues.get(textKey(raw, schema)) ?? numeric;
}

interface LiteralChoice {
  value: string;
  numeric?: number;
}

function getRuleChoices(rule: CodingRule, variable: AnalysisVariable): LiteralChoice[] {
  if (!variable.multiple && (rule.method === 'IS_TRUE' || rule.method === 'IS_FALSE')) {
    return [{ value: rule.method === 'IS_TRUE' ? 'true' : 'false' }];
  }
  if (rule.method !== 'MATCH' && rule.method !== 'NUMERIC_MATCH') return [];
  const literals = rule.parameters?.flatMap(parameter => parameter.split(/\r?\n/)).filter(Boolean) ?? [];
  if (!variable.multiple || rule.method === 'MATCH') return literals.map(value => ({ value }));
  const numericVariable = variable.type === 'number' || variable.type === 'integer';
  return literals.flatMap(value => {
    const key = numericKey(value);
    return key === undefined ? [] : [{ value, numeric: numericVariable ? key : undefined }];
  });
}

function emptyLiteralValues(): LiteralSchemaValues {
  return {
    values: new Set(), numericValues: new Map(), observedOnly: new Set(), textValues: new Map()
  };
}

function getLiteralSchemaValues(variable: AnalysisVariable): LiteralSchemaValues {
  const candidates = emptyLiteralValues();
  if (variable.coding?.fragmenting) return candidates;
  const choices = (variable.coding?.codes ?? [])
    .filter(code => !isAutomaticFallback(code))
    .flatMap(code => code.ruleSets ?? [])
    .filter(ruleSet => !variable.multiple || (ruleSet.valueArrayPos !== 'SUM' && ruleSet.valueArrayPos !== 'LENGTH'))
    .flatMap(ruleSet => ruleSet.rules)
    .flatMap(rule => getRuleChoices(rule, variable));

  // Reserve all text choices before selecting a spelling, regardless of rule order.
  candidates.processing = variable.coding?.processing;
  const {
    numericValues, values, observedOnly, textValues
  } = candidates;
  for (const { value, numeric } of choices) {
    if (numeric !== undefined) continue;
    const key = textKey(value, candidates);
    if (!textValues.has(key)) textValues.set(key, value);
  }
  const reserved = (value: string) => textValues.has(textKey(value, candidates));
  for (const { value, numeric } of choices) {
    if (numeric === undefined || numericValues.has(numeric)) continue;
    // Scientific notation is a valid JS number but not a numeric rule literal.
    const decimal = String(numeric);
    if (!decimal.includes('e') && !reserved(decimal)) numericValues.set(numeric, decimal);
    else if (!reserved(value)) numericValues.set(numeric, value);
  }
  for (const { value, numeric } of choices) {
    if (numeric === undefined) {
      values.add(value);
      continue;
    }
    let category = numericValues.get(numeric);
    if (category === undefined) {
      // Every declared spelling is also a text choice. Keep other numeric forms
      // together without adding an undeclared zero-count alternative.
      category = value.replace(/\s/g, '').replace(',', '.');
      if (!category.includes('.')) category += '.0';
      while (reserved(category)) category += '0';
      numericValues.set(numeric, category);
      observedOnly.add(category);
    }
    values.add(category);
  }
  return candidates;
}

/** Literal alternatives whose scalar values match the complete coding rule. */
export function getExplicitSchemaValues(variable: AnalysisVariable): SchemaValueDefinition[] {
  if (variable.multiple) return [];
  return [...getLiteralSchemaValues(variable).values].flatMap(value => {
    const definition = resolveSchemaValue(value, variable);
    if (!definition) return [];
    return [definition.schemaMatch === 'fallback' ? { ...definition, isObservedOnly: true } : definition];
  });
}

/** Values named in an element rule, without claiming the rule matches the response. */
export function getExplicitMultipleSchemaValues(variable: AnalysisVariable): LiteralSchemaValues {
  // Boolean options identify positions, and do not have literal input values.
  return variable.multiple && ['string', 'integer', 'number'].includes(variable.type) ?
    getLiteralSchemaValues(variable) : emptyLiteralValues();
}
