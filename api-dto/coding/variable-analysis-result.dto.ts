import { VariableAnalysisResultDto, VariableAnalysisTableRowDto } from './variable-analysis-base-result.dto';

export * from './variable-analysis-base-result.dto';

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
