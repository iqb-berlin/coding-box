import type { VariableAnalysisTableRowDto, VariableCombo, VariableFrequencyDto } from './variable-analysis-result.dto';
import { isEmptyVariableAnalysisValue } from './variable-analysis-rules';

export function variableComboKey(combo: Pick<VariableCombo, 'unitId' | 'variableId'>): string {
  return `${combo.unitId}:${combo.variableId}`;
}

export function hiddenValueCount(combo: VariableCombo, rows: readonly VariableFrequencyDto[]): number {
  const observed = rows.reduce((count, row) => count + (row.isSchemaOnly ? 0 : 1), 0);
  return Math.max(0, (combo.distinctValueCount ?? rows.length) - observed);
}

function isEmpty(row: VariableFrequencyDto): boolean {
  return row.isEmptyValue ?? isEmptyVariableAnalysisValue(row.value);
}

function percentage(count: number, total: number): number {
  return total > 0 ? (count / total) * 100 : 0;
}

// A page may contain only part of a variable. Prefer totals from the complete analysis.
export function variableAnalysisCounts(combo: VariableCombo, rows: readonly VariableFrequencyDto[]) {
  const totalCount = combo.totalCount ?? rows.reduce((sum, row) => sum + row.count, 0);
  const emptyCount = combo.emptyCount ?? rows.reduce((sum, row) => sum + (isEmpty(row) ? row.count : 0), 0);
  const validCount = combo.validCount ?? Math.max(0, totalCount - emptyCount);
  return {
    totalCount,
    validCount,
    invalidCount: combo.invalidCount ?? Math.max(0, totalCount - validCount),
    emptyCount,
    emptyPercentage: combo.emptyPercentage ?? percentage(emptyCount, totalCount),
    distinctValueCount: combo.distinctValueCount ?? rows.length
  };
}

export function variableAnalysisRows<TStatus extends number | string>(
  combo: VariableCombo<TStatus>,
  rows: readonly VariableFrequencyDto[],
  statusSummary: string
): VariableAnalysisTableRowDto<TStatus>[] {
  const counts = variableAnalysisCounts(combo, rows);
  const hidden = hiddenValueCount(combo, rows);
  const visible: readonly VariableFrequencyDto[] = rows.length ? rows : [{
    variableId: combo.variableId, value: '', count: 0, percentage: 0, isSchemaOnly: true
  }];

  return visible.map(row => {
    const isEmptyValue = isEmpty(row);
    const validOccurrenceCount = row.validOccurrenceCount ?? (isEmptyValue ? 0 : row.count);
    const percentageTotal = row.percentageTotal ?? row.percentage ?? percentage(row.count, counts.totalCount);
    const percentageValid = row.percentageValid ??
      (counts.validCount > 0 ? percentage(validOccurrenceCount, counts.validCount) : null);

    return {
      ...row,
      unitId: combo.unitId,
      unitName: combo.unitName,
      variableId: combo.variableId,
      sourceVariableId: combo.sourceVariableId,
      variableAlias: combo.variableAlias,
      selectionSource: combo.selectionSource,
      sourceType: combo.sourceType,
      isDerived: combo.isDerived,
      hasCodingScheme: combo.hasCodingScheme,
      analysisMode: combo.analysisMode,
      codingVersion: combo.codingVersion,
      ...counts,
      isEmptyValue,
      validOccurrenceCount,
      percentage: percentageTotal,
      percentageTotal,
      percentageValid,
      hiddenValueCount: hidden,
      statusCounts: combo.statusCounts ?? [],
      statusSummary
    };
  });
}

export function matchesVariableCombo(
  combo: VariableCombo,
  filter: { search: string; onlyEmpty: boolean }
): boolean {
  if (filter.onlyEmpty && (combo.emptyCount ?? 0) <= 0) return false;
  return !filter.search ||
    combo.unitName.toLowerCase().includes(filter.search) ||
    combo.variableId.toLowerCase().includes(filter.search);
}

/** Keep the order of the first matching row on this page, once per variable. */
export function variableCombosForRows<T extends VariableCombo>(
  combos: readonly T[],
  rows: readonly VariableAnalysisTableRowDto[]
): T[] {
  const remaining = new Map(combos.map(combo => [variableComboKey(combo), combo]));
  const selected: T[] = [];
  for (const row of rows) {
    const key = variableComboKey(row);
    const combo = remaining.get(key);
    if (combo) {
      selected.push(combo);
      remaining.delete(key);
    }
  }
  return selected;
}
