import { ApiProperty } from '@nestjs/swagger';
import { AuthWorkspaceDto } from './workspaces/auth-workspace-dto';

export { AuthWorkspaceDto };

export class AuthDataDto {
  @ApiProperty()
  userId!: number;

  @ApiProperty()
  userName!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;

  @ApiProperty()
  isAdmin!: boolean;

  @ApiProperty({ type: [AuthWorkspaceDto] })
  workspaces!: AuthWorkspaceDto[];
}
