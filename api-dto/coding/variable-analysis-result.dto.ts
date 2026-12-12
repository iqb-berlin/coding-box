import type { VariableAnalysisOptions } from './variable-analysis-options';
import type { VariableAnalysisSchemaMatch } from './variable-analysis-rules';

export interface VariableFrequencyDto {
  unitId?: number;
  unitName?: string;
  variableId: string;
  value: string;
  /** One-based Boolean position when the option has no declared value. */
  position?: number;
  /** Emptiness of the complete analysis value, before preview truncation. */
  isEmptyValue?: boolean;
  label?: string;
  score?: number;
  code?: number | string;
  schemaOrder?: number;
  isFromSchema?: boolean;
  schemaMatch?: VariableAnalysisSchemaMatch;
  isSchemaOnly?: boolean;
  isSchemaSupplemental?: boolean;
  count: number;
  validOccurrenceCount?: number;
  percentage: number;
  percentageTotal?: number;
  percentageValid?: number | null;
  pointBiserial?: number | null;
  codePbc?: number | null;
  categoryPbc?: number | null;
}

export interface VariableCombo<TStatus extends number | string = number | string> extends VariableAnalysisOptions {
  unitId: number;
  unitName: string;
  variableId: string;
  sourceVariableId?: string;
  variableAlias?: string;
  selectionSource?: string;
  sourceType?: string;
  isDerived?: boolean;
  hasCodingScheme?: boolean;
  totalCount?: number;
  validCount?: number;
  invalidCount?: number;
  emptyCount?: number;
  emptyPercentage?: number;
  distinctValueCount?: number;
  statusCounts?: VariableStatusCount<TStatus>[];
}

export interface VariableStatusCount<TStatus extends number | string = number | string> {
  status: TStatus;
  count: number;
  percentage: number;
}

export type VariableAnalysisTableRowDto<TStatus extends number | string = number | string> =
  VariableFrequencyDto & VariableCombo<TStatus> & {
    totalCount: number;
    emptyCount: number;
    emptyPercentage: number;
    distinctValueCount: number;
    hiddenValueCount: number;
    statusSummary: string;
  };

// API results use numeric statuses. Local previews also accept status names.
export class VariableAnalysisResultDto<TStatus extends number | string = number> {
  declare variableCombos: VariableCombo<TStatus>[];
  declare frequencies: Record<string, VariableFrequencyDto[]>;
  declare total: number;
}

export class VariableAnalysisResultPageDto<TStatus extends number | string = number> extends VariableAnalysisResultDto<TStatus> {
  declare unfilteredTotal: number;
  declare rows?: VariableAnalysisTableRowDto<TStatus>[];
  declare rowTotal?: number;
  declare pageableRowTotal?: number;
  declare unfilteredRowTotal?: number;
  declare maxPage?: number;
  declare page: number;
  declare pageSize: number;
  declare totalPages: number;
}
