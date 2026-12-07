import { VariableAnalysisOptions } from '../../../../../../../api-dto/coding/variable-analysis-options';
import { VariableFrequencyDto } from './variable-frequency.dto';

export const VARIABLE_ANALYSIS_RESULT_VERSION = 17;
export const VARIABLE_ANALYSIS_COMPATIBLE_CODE_RESULT_VERSIONS: readonly number[] = [12, 13, 14, 15, 16];

export interface VariableCombo extends VariableAnalysisOptions {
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
  statusCounts?: VariableStatusCountDto[];
}

export interface VariableStatusCountDto {
  status: number;
  count: number;
  percentage: number;
}

export class VariableAnalysisResultDto {
  variableCombos: VariableCombo[];
  frequencies: { [key: string]: VariableFrequencyDto[] };
  total: number;
}
