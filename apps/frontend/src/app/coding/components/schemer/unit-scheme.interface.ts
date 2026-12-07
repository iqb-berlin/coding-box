import { VariableInfo } from '@iqbspecs/variable-info/variable-info.interface';
import type { DerivedVariable } from '../../../../../../../api-dto/files/replay-variables';

export interface UnitScheme {
  scheme: string;
  schemeType: string;
  derivedVariables?: DerivedVariable[];
  reportedSchemeType?: string;
  variables?: VariableInfo[];
}
