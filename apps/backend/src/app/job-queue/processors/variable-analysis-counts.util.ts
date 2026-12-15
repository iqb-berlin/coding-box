import type { VariableCombo } from '../../admin/variable-analysis/dto/variable-analysis-result.dto';
import type { VariableFrequencyDto } from '../../../../../../api-dto/coding/variable-analysis-result.dto';
import { formatAssignedCodeKey } from './variable-analysis-code.util';

export interface SummaryRow {
  unitName: string;
  variableId: string;
  totalCount: number | string;
  validCount: number | string;
  emptyCount: number | string;
  distinctValueCount: number | string;
}

export interface StatusRow {
  unitName: string;
  variableId: string;
  status: number | string | null;
  count: number | string;
}

export function parseCount(value: unknown): number {
  const parsed = parseInt(String(value), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function percentage(count: number, total: number): number {
  return total > 0 ? (count / total) * 100 : 0;
}

export function responseCounts(row: SummaryRow) {
  const totalCount = parseCount(row.totalCount);
  const validCount = parseCount(row.validCount);
  return {
    totalCount,
    validCount,
    invalidCount: Math.max(0, totalCount - validCount),
    emptyCount: parseCount(row.emptyCount),
    distinctValueCount: parseCount(row.distinctValueCount)
  };
}

export function statusCount(row: StatusRow, total: number) {
  const count = parseCount(row.count);
  return { status: Number(row.status ?? 0), count, percentage: percentage(count, total) };
}

// Multiple responses can contribute several occurrences, but the denominator
// always counts responses. A percentage of zero valid responses is undefined.
export function calculateFrequencies(combo: VariableCombo, items: VariableFrequencyDto[]) {
  const { totalCount = 0, validCount = 0, emptyCount = 0 } = combo;
  return {
    invalidCount: Math.max(0, totalCount - validCount),
    emptyPercentage: percentage(emptyCount, totalCount),
    frequencies: items.map(item => {
      const validOccurrenceCount = item.validOccurrenceCount ?? item.count;
      const percentageTotal = percentage(item.count, totalCount);
      return {
        ...item,
        value: combo.analysisMode === 'codes' ? formatAssignedCodeKey(item.value) : item.value,
        validOccurrenceCount,
        percentage: percentageTotal,
        percentageTotal,
        percentageValid: validCount > 0 ? percentage(validOccurrenceCount, validCount) : null
      };
    })
  };
}
