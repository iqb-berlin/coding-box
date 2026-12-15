import type { VariableAnalysisTableRowDto } from './variable-analysis-result.dto';

export const VARIABLE_ANALYSIS_SORT_FIELDS = [
  'unitName', 'variableId', 'value', 'label', 'score', 'count',
  'validOccurrenceCount', 'percentage', 'percentageTotal', 'percentageValid',
  'totalCount', 'validCount', 'emptyCount', 'emptyPercentage', 'statusSummary'
] as const satisfies readonly (keyof VariableAnalysisTableRowDto)[];

export type VariableAnalysisSortBy = typeof VARIABLE_ANALYSIS_SORT_FIELDS[number];
export type VariableAnalysisSortDirection = 'asc' | 'desc';

export interface VariableAnalysisSort {
  sortBy: VariableAnalysisSortBy;
  sortDirection: VariableAnalysisSortDirection;
}

export function normalizeVariableAnalysisSort(sortBy?: string, direction?: string): VariableAnalysisSort {
  return {
    sortBy: VARIABLE_ANALYSIS_SORT_FIELDS.find(field => field === sortBy) ?? 'unitName',
    sortDirection: direction === 'desc' ? 'desc' : 'asc'
  };
}

const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
type SortValue = string | number | null | undefined;

function compareValues(a: SortValue, b: SortValue, direction: VariableAnalysisSortDirection = 'asc'): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1;
  if (b === null || b === undefined) return -1;
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
  return direction === 'desc' ? -order : order;
}

function compareExactText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// The bounded server-side heap and local pagination must break ties in the same ascending order.
export function compareVariableAnalysisRows(
  a: VariableAnalysisTableRowDto,
  b: VariableAnalysisTableRowDto,
  { sortBy, sortDirection }: VariableAnalysisSort
): number {
  return compareValues(a[sortBy], b[sortBy], sortDirection) ||
    compareValues(a.unitName, b.unitName) ||
    compareValues(a.unitId, b.unitId) ||
    compareValues(a.variableId, b.variableId) ||
    compareValues(a.schemaOrder, b.schemaOrder) ||
    compareValues(a.value, b.value) ||
    compareValues(a.position, b.position) ||
    compareValues(a.label, b.label) ||
    // The German collator treats distinct values such as "A"/"a" and "01"/"1" as equal.
    compareExactText(a.unitName, b.unitName) ||
    compareExactText(a.variableId, b.variableId) ||
    compareExactText(a.value, b.value) ||
    compareExactText(a.label ?? '', b.label ?? '');
}
