import type {
  VariableAnalysisTableRowDto, VariableCombo, VariableFrequencyDto as VariableFrequency, VariableStatusCount
} from '../../../../../../../api-dto/coding/variable-analysis-result.dto';
import { variableAnalysisCounts, variableAnalysisRows, variableComboKey } from '../../../../../../../api-dto/coding/variable-analysis-rows';
import { isEmptyVariableAnalysisValue, isValidVariableAnalysisRawValue } from '../../../../../../../api-dto/coding/variable-analysis-rules';
import { getResponseStatusLabel, getResponseStatusMetadata } from '../../../shared/utils/response-status-metadata.util';
import { UiTranslator } from '../../../shared/utils/ui-translator';

export type { VariableCombo, VariableFrequency, VariableStatusCount };

export interface VariableComboSummary {
  totalCount: number;
  validCount: number;
  invalidCount: number;
  emptyCount: number;
  emptyPercentage: number;
  statusSummary: string;
}

export function variableStatusSummary(statusCounts: VariableStatusCount[], translate: UiTranslator): string {
  if (!statusCounts.length) {
    return translate('variable-analysis.no-status-data');
  }

  const visibleItems = statusCounts.map(item => {
    const status = getResponseStatusLabel(item.status);
    return `${status}: ${item.count} (${item.percentage.toFixed(1)}%)`;
  });
  return visibleItems.join(', ');
}

export function variableComboSummary(combo: VariableCombo, frequenciesByCombo: Record<string, VariableFrequency[]>, translate: UiTranslator): VariableComboSummary {
  const summary = withVariableComboSummary(combo, frequenciesByCombo);

  return {
    totalCount: summary.totalCount,
    validCount: summary.validCount,
    invalidCount: summary.invalidCount,
    emptyCount: summary.emptyCount,
    emptyPercentage: summary.emptyPercentage,
    statusSummary: variableStatusSummary(combo.statusCounts || [], translate)
  };
}

export function withVariableComboSummary(combo: VariableCombo, frequenciesByCombo: Record<string, VariableFrequency[]>): VariableCombo & Omit<VariableComboSummary, 'statusSummary'> {
  return {
    ...combo,
    ...variableAnalysisCounts(combo, frequenciesByCombo[variableComboKey(combo)] ?? []),
    statusCounts: combo.statusCounts ?? []
  };
}

export function createVariableAnalysisRows(
  combos: VariableCombo[],
  frequenciesByCombo: Record<string, VariableFrequency[]>,
  translate: UiTranslator
): VariableAnalysisTableRowDto[] {
  return combos.flatMap(combo => variableAnalysisRows(
    combo,
    frequenciesByCombo[variableComboKey(combo)] ?? [],
    variableStatusSummary(combo.statusCounts ?? [], translate)
  ));
}

interface LocalResponse {
  variableid: string;
  value: string;
  status: string | number;
}

export function summarizeVariableAnalysisResponses(responses: readonly LocalResponse[]): {
  responsesByVariable: Record<string, Record<string, number>>;
  validCountsByVariable: Map<string, Map<string, number>>;
  comboSummaries: Map<string, VariableCombo>;
} {
  const responsesByVariable: Record<string, Record<string, number>> = Object.create(null);
  const validCountsByVariable = new Map<string, Map<string, number>>();
  const comboSummaries = new Map<string, VariableCombo>();
  responses.forEach(response => {
    if (!responsesByVariable[response.variableid]) {
      responsesByVariable[response.variableid] = Object.create(null);
    }

    const value = response.value || '';
    if (!responsesByVariable[response.variableid][value]) {
      responsesByVariable[response.variableid][value] = 0;
    }

    responsesByVariable[response.variableid][value] += 1;

    const comboKey = variableComboKey({ unitId: 0, variableId: response.variableid });
    const summary = comboSummaries.get(comboKey) || {
      unitId: 0,
      unitName: 'Unknown',
      variableId: response.variableid,
      totalCount: 0,
      validCount: 0,
      emptyCount: 0,
      statusCounts: []
    };
    summary.totalCount = (summary.totalCount || 0) + 1;
    const isEmpty = isEmptyVariableAnalysisValue(value);
    const numericStatus = getResponseStatusMetadata(response.status)?.numeric ?? 0;
    const isValid = isValidVariableAnalysisRawValue(value, numericStatus);
    if (isEmpty) summary.emptyCount = (summary.emptyCount || 0) + 1;
    if (isValid) {
      summary.validCount = (summary.validCount || 0) + 1;
      const validCounts = validCountsByVariable.get(response.variableid) ?? new Map<string, number>();
      validCounts.set(value, (validCounts.get(value) ?? 0) + 1);
      validCountsByVariable.set(response.variableid, validCounts);
    }

    const status = response.status;
    const statusCounts = summary.statusCounts || [];
    const existingStatus = statusCounts.find(
      item => item.status === status
    );
    if (existingStatus) {
      existingStatus.count += 1;
    } else {
      statusCounts.push({ status, count: 1, percentage: 0 });
    }
    summary.statusCounts = statusCounts;
    comboSummaries.set(comboKey, summary);
  });
  return { responsesByVariable, validCountsByVariable, comboSummaries };
}

export function localVariableAnalysis(
  responses: readonly LocalResponse[],
  maxValues: number
): { combos: VariableCombo[]; frequencies: Record<string, VariableFrequency[]> } {
  const { responsesByVariable, validCountsByVariable, comboSummaries } = summarizeVariableAnalysisResponses(responses);
  const frequencies: Record<string, VariableFrequency[]> = {};
  const combos: VariableCombo[] = [];
  for (const [key, combo] of comboSummaries) {
    const entries = Object.entries(responsesByVariable[combo.variableId]);
    const validCounts = validCountsByVariable.get(combo.variableId);
    // Compute denominators from all responses before limiting the local preview.
    const counts = variableAnalysisCounts({ ...combo, distinctValueCount: entries.length }, []);
    const { totalCount, validCount } = counts;
    const statusCounts = (combo.statusCounts ?? [])
      .map(item => ({ ...item, percentage: (item.count / totalCount) * 100 }))
      .sort((a, b) => b.count - a.count);
    combos.push({ ...combo, ...counts, statusCounts });
    frequencies[key] = entries.sort((a, b) => b[1] - a[1]).slice(0, maxValues)
      .map(([value, count]) => {
        const validOccurrenceCount = validCounts?.get(value) ?? 0;
        const percentage = (count / totalCount) * 100;
        return {
          unitName: combo.unitName,
          variableId: combo.variableId,
          value,
          count,
          validOccurrenceCount,
          percentage,
          percentageTotal: percentage,
          percentageValid: validCount > 0 ? (validOccurrenceCount / validCount) * 100 : null
        };
      });
  }
  return { combos, frequencies };
}

export function formatMetric(row: VariableAnalysisTableRowDto): string {
  const value = row.pointBiserial ?? row.codePbc ?? row.categoryPbc;
  return value == null ? '-' : value.toFixed(3);
}

export function formatOptionalNumber(value: number | null | undefined): string {
  return value == null ? '-' : value.toString();
}

export function formatOptionalPercentage(value: number | null | undefined): string {
  return value == null ? '-' : `${value.toFixed(1)}%`;
}
