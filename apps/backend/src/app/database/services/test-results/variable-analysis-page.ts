import type { VariableFrequencyDto } from '../../../../../../../api-dto/coding/variable-analysis-result.dto';
import { variableComboKey, variableCombosForRows } from '../../../../../../../api-dto/coding/variable-analysis-rows';
import { compareVariableAnalysisRows, VariableAnalysisSort } from '../../../../../../../api-dto/coding/variable-analysis-sort';
import type {
  VariableAnalysisResultPageDto, VariableAnalysisTableRowDto, VariableCombo
} from '../../../admin/variable-analysis/dto/variable-analysis-result.dto';

type Paging = VariableAnalysisSort & { page: number; pageSize: number };

function getFrequenciesForRows(
  rows: VariableAnalysisTableRowDto[]
): Record<string, VariableFrequencyDto[]> {
  const frequencies: Record<string, VariableFrequencyDto[]> = {};

  rows.forEach(row => {
    const comboKey = variableComboKey(row);
    // Explicitly copy only frequency fields. A new optional field must also be handled here.
    const frequency = {
      unitId: row.unitId,
      unitName: row.unitName,
      variableId: row.variableId,
      value: row.value,
      position: row.position,
      isEmptyValue: row.isEmptyValue,
      label: row.label,
      score: row.score,
      code: row.code,
      schemaOrder: row.schemaOrder,
      isFromSchema: row.isFromSchema,
      schemaMatch: row.schemaMatch,
      isSchemaOnly: row.isSchemaOnly,
      isSchemaSupplemental: row.isSchemaSupplemental,
      count: row.count,
      validOccurrenceCount: row.validOccurrenceCount,
      percentage: row.percentage,
      percentageTotal: row.percentageTotal,
      percentageValid: row.percentageValid,
      pointBiserial: row.pointBiserial,
      codePbc: row.codePbc,
      categoryPbc: row.categoryPbc
    } satisfies Record<keyof VariableFrequencyDto, unknown>;
    (frequencies[comboKey] ??= []).push(frequency);
  });

  return frequencies;
}

/**
 * Direct results can be sorted in memory. For streamed results, keep only the best
 * rows through the requested page, with the worst retained row at the heap root.
 */
export class VariableAnalysisPage {
  private readonly candidates: VariableAnalysisTableRowDto[] = [];
  private readonly maxPage?: number;
  private readonly limit: number;
  private rowTotal = 0;

  constructor(private readonly paging: Paging, windowRows?: number) {
    if (windowRows !== undefined) {
      this.maxPage = Math.max(1, Math.floor(windowRows / paging.pageSize));
    }
    this.limit = this.maxPage === undefined ? Infinity : Math.min(paging.page, this.maxPage) * paging.pageSize;
  }

  add(rows: VariableAnalysisTableRowDto[]): void {
    this.rowTotal += rows.length;
    for (const row of rows) {
      if (this.candidates.length < this.limit) {
        this.candidates.push(row);
        if (this.maxPage !== undefined) this.siftUpWorstRow();
      } else if (compareVariableAnalysisRows(row, this.candidates[0], this.paging) < 0) {
        this.candidates[0] = row;
        this.siftDownWorstRow();
      }
    }
  }

  finish(combos: VariableCombo[], unfilteredTotal: number, unfilteredRowTotal?: number): VariableAnalysisResultPageDto {
    const { pageSize, page: requestedPage } = this.paging;
    const { rowTotal, maxPage } = this;
    const pageableRowTotal = maxPage === undefined ? rowTotal : Math.min(rowTotal, maxPage * pageSize);
    const totalPages = Math.ceil(pageableRowTotal / pageSize);
    // Only the chunked API clamps out-of-range requests to the last available page.
    const page = maxPage === undefined ? requestedPage : Math.max(1, Math.min(requestedPage, totalPages));
    const rows = this.candidates
      .sort((a, b) => compareVariableAnalysisRows(a, b, this.paging))
      .slice((page - 1) * pageSize, page * pageSize);
    return {
      variableCombos: variableCombosForRows(combos, rows),
      frequencies: getFrequenciesForRows(rows),
      total: combos.length,
      unfilteredTotal,
      rows,
      rowTotal,
      pageableRowTotal,
      ...(maxPage === undefined ? { unfilteredRowTotal } : { maxPage }),
      page,
      pageSize,
      totalPages
    };
  }

  private siftUpWorstRow(): void {
    const rows = this.candidates;
    let currentIndex = rows.length - 1;

    while (currentIndex > 0) {
      const parentIndex = Math.floor((currentIndex - 1) / 2);
      if (!this.isWorseRow(rows[currentIndex], rows[parentIndex])) {
        return;
      }

      [rows[parentIndex], rows[currentIndex]] = [
        rows[currentIndex],
        rows[parentIndex]
      ];
      currentIndex = parentIndex;
    }
  }

  private siftDownWorstRow(): void {
    const rows = this.candidates;
    let currentIndex = 0;

    while (currentIndex < rows.length) {
      const leftIndex = currentIndex * 2 + 1;
      const rightIndex = leftIndex + 1;
      let worstIndex = currentIndex;

      if (
        leftIndex < rows.length &&
        this.isWorseRow(rows[leftIndex], rows[worstIndex])
      ) {
        worstIndex = leftIndex;
      }

      if (
        rightIndex < rows.length &&
        this.isWorseRow(rows[rightIndex], rows[worstIndex])
      ) {
        worstIndex = rightIndex;
      }

      if (worstIndex === currentIndex) {
        return;
      }

      [rows[currentIndex], rows[worstIndex]] = [
        rows[worstIndex],
        rows[currentIndex]
      ];
      currentIndex = worstIndex;
    }
  }

  private isWorseRow(
    a: VariableAnalysisTableRowDto,
    b: VariableAnalysisTableRowDto
  ): boolean {
    return compareVariableAnalysisRows(a, b, this.paging) > 0;
  }
}
