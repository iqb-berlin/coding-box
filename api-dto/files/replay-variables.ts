export interface DerivedVariable {
  id: string;
  basedOn: string[];
}

export interface ReplayBaseVariable {
  id: string;
  alias?: string;
  type?: string;
}

export function isVariableId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

export function isDerivedVariables(value: unknown): value is DerivedVariable[] {
  return Array.isArray(value) && value.every(entry => (
    isVariableId(entry?.id) && Array.isArray(entry.basedOn) && entry.basedOn.every(isVariableId)
  ));
}
