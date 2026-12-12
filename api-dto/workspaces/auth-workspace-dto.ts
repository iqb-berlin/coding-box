import { ApiProperty } from '@nestjs/swagger';
import { WorkspaceFullDto } from './workspace-full-dto';

export class AuthWorkspaceDto extends WorkspaceFullDto {
  @ApiProperty({ required: false })
  accessLevel?: number;

  @ApiProperty({ required: false })
  canCode?: boolean;
}
