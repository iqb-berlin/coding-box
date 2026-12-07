import { CodingFactory } from '@iqb/responses';
import type { CodeData, VariableCodingData } from '@iqbspecs/coding-scheme';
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
  const response = {
    id: coding.id,
    status: 'VALUE_CHANGED' as const,
    value: responseValue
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
  if (!code) {
    return undefined;
  }
  return {
    value: value ?? '',
    label: code.label || String(code.id),
    score: result.score,
    code: code.id,
    order: coding.codes.indexOf(code),
    isFromSchema: true,
    schemaMatch: fallback ? 'fallback' : 'rule'
  };
}

function getLiteralSchemaValues(coding: VariableCodingData | undefined, multiple: boolean): Set<string> {
  const candidates = new Set<string>();
  if (coding?.fragmenting) return candidates;
  coding?.codes?.forEach(code => {
    if (isAutomaticFallback(code)) return;
    code.ruleSets?.forEach(ruleSet => {
      if (multiple && (ruleSet.valueArrayPos === 'SUM' || ruleSet.valueArrayPos === 'LENGTH')) return;
      ruleSet.rules.forEach(rule => {
        if (rule.method === 'MATCH' || rule.method === 'NUMERIC_MATCH') {
          rule.parameters?.forEach(parameter => {
            parameter.split(/\r?\n/).filter(value => value !== '').forEach(value => candidates.add(value));
          });
        } else if (!multiple && (rule.method === 'IS_TRUE' || rule.method === 'IS_FALSE')) {
          candidates.add(rule.method === 'IS_TRUE' ? 'true' : 'false');
        }
      });
    });
  });
  return candidates;
}

/** Literal alternatives whose scalar values match the complete coding rule. */
export function getExplicitSchemaValues(variable: AnalysisVariable): SchemaValueDefinition[] {
  if (variable.multiple) return [];
  return [...getLiteralSchemaValues(variable.coding, false)].flatMap(value => {
    const definition = resolveSchemaValue(value, variable);
    if (!definition) return [];
    return [definition.schemaMatch === 'fallback' ? { ...definition, isObservedOnly: true } : definition];
  });
}

/** Values named in an element rule, without claiming the rule matches the response. */
export function getExplicitMultipleSchemaValues(variable: AnalysisVariable): Set<string> {
  // Boolean options identify positions, and do not have literal input values.
  return variable.multiple && ['string', 'integer', 'number'].includes(variable.type) ?
    getLiteralSchemaValues(variable.coding, true) : new Set();
}
