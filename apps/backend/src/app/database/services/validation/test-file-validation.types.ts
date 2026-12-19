import { FileValidationResultDto } from '../../../../../../../api-dto/files/file-validation-result.dto';
import { WorkspaceSettingsDto } from '../../../../../../../api-dto/workspaces/workspace-settings-dto';

export type ValidationData = FileValidationResultDto['validationResults'][number];
export type DataValidation = ValidationData['units'];
export type FileStatus = DataValidation['files'][number];

export type SchemaValidationResult = {
  schemaValid: boolean;
  errors: string[];
  warnings?: string[];
};

export type TestletDto = {
  id: string;
  bookletId?: string;
  label?: string;
  ignored?: boolean;
};

export type UnitRefs = {
  schemerRefs: string[];
  codingSchemeRefs: string[];
  definitionRefs: string[];
  playerRefs: string[];
  metadataRefs: string[];
  hasPlayer: boolean;
  hasGeoGebraVariable: boolean;
};

export interface ValidationContext {
  exclusions: WorkspaceSettingsDto;
  bookletMap: Map<string, { unitIds: string[]; testlets: TestletDto[] }>;
  unitMap: Map<string, UnitRefs>;
  resourceIds: Set<string>;
  resourceIdsArray: string[];
  xmlSchemaResults: Map<string, SchemaValidationResult>;
  codingSchemeResults: Map<string, SchemaValidationResult>;
}
