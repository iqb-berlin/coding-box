import type { DerivedVariable } from '../../../../../../api-dto/files/replay-variables';

export interface FileIo {
  derivedVariables?: DerivedVariable[];
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
  path?: string;
  destination?: string;
  filename?: string;
}
