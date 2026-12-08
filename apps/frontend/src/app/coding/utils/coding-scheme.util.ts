import { findBaseNoValueShadow } from '../../../../../../api-dto/coding/base-no-value-shadow';
import { CodingScheme, VariableCoding } from '../../models/coding-interfaces';

export function findVariableCodingByPublicId(
  codingScheme: Pick<CodingScheme, 'variableCodings'> | null | undefined,
  variableId: string | null | undefined
): VariableCoding | undefined {
  const normalizedVariableId = String(variableId || '').trim();
  if (!normalizedVariableId) {
    return undefined;
  }

  const variableCodings = codingScheme?.variableCodings || [];

  const aliasMatch = variableCodings.find(variableCoding => (
    String(variableCoding.alias || '').trim() === normalizedVariableId
  ));
  if (aliasMatch?.sourceType === 'BASE_NO_VALUE') {
    const shadow = findBaseNoValueShadow(variableCodings, normalizedVariableId);
    if (shadow) return shadow.derived;
  }
  return aliasMatch || variableCodings.find(variableCoding => (
    String(variableCoding.id || '').trim() === normalizedVariableId
  ));
}
