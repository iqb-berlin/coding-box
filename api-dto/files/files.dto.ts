import type { DerivedVariable } from './replay-variables';
import { ApiProperty } from '@nestjs/swagger';

export class FilesDto {
  @ApiProperty()
    file_id!: string;

  @ApiProperty()
    data!: string;

  @ApiProperty()
    workspace_id?: number;

  @ApiProperty({ required: false, type: 'array', items: {
    type: 'object', properties: { id: { type: 'string' }, basedOn: { type: 'array', items: { type: 'string' } } }
  } })
  derivedVariables?: DerivedVariable[];
}
