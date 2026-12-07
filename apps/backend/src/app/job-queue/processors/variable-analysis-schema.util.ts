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
  numericValues: Set<string>;
}

function numericKey(value: string): string | undefined {
  if (!value.trim()) return undefined;
  const number = CodingFactory.getValueAsNumber(value);
  return Number.isFinite(number) ? String(number) : undefined;
}

/** Preserve literal MATCH choices and unrelated raw spellings. */
export function multipleCategoryValue(value: string, schema?: LiteralSchemaValues): string {
  if (!schema?.numericValues.size || schema.values.has(value)) return value;
  const key = numericKey(value);
  return key !== undefined && schema.numericValues.has(key) ? key : value;
}

function addRuleValues(candidates: LiteralSchemaValues, rule: CodingRule, variable: AnalysisVariable): void {
  if (!variable.multiple && (rule.method === 'IS_TRUE' || rule.method === 'IS_FALSE')) {
    candidates.values.add(rule.method === 'IS_TRUE' ? 'true' : 'false');
  }
  if (rule.method !== 'MATCH' && rule.method !== 'NUMERIC_MATCH') return;
  const literals = rule.parameters?.flatMap(parameter => parameter.split(/\r?\n/)) ?? [];
  const numericVariable = variable.type === 'number' || variable.type === 'integer';
  for (const value of literals.filter(Boolean)) {
    if (!variable.multiple || rule.method === 'MATCH') {
      candidates.values.add(value);
      continue;
    }
    const key = numericKey(value);
    if (key === undefined) continue;
    if (numericVariable) candidates.numericValues.add(key);
    candidates.values.add(numericVariable ? key : value);
  }
}

function getLiteralSchemaValues(variable: AnalysisVariable): LiteralSchemaValues {
  const candidates: LiteralSchemaValues = { values: new Set(), numericValues: new Set() };
  if (variable.coding?.fragmenting) return candidates;
  for (const code of variable.coding?.codes ?? []) {
    if (isAutomaticFallback(code)) continue;
    for (const ruleSet of code.ruleSets ?? []) {
      if (variable.multiple && (ruleSet.valueArrayPos === 'SUM' || ruleSet.valueArrayPos === 'LENGTH')) continue;
      ruleSet.rules.forEach(rule => addRuleValues(candidates, rule, variable));
    }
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
    getLiteralSchemaValues(variable) : { values: new Set(), numericValues: new Set() };
}
