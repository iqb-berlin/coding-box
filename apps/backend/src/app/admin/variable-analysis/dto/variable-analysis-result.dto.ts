import type {
  VariableCombo as SharedCombo, VariableAnalysisTableRowDto as SharedTableRow
} from '../../../../../../../api-dto/coding/variable-analysis-result.dto';

export { VariableAnalysisResultDto, VariableAnalysisResultPageDto } from '../../../../../../../api-dto/coding/variable-analysis-result.dto';
export type VariableCombo = SharedCombo<number>;
export type VariableAnalysisTableRowDto = SharedTableRow<number>;

export const VARIABLE_ANALYSIS_RESULT_VERSION = 17;
export const VARIABLE_ANALYSIS_COMPATIBLE_CODE_RESULT_VERSIONS: readonly number[] = [12, 13, 14, 15, 16];
