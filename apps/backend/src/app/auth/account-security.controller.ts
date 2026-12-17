import {
  BadRequestException, Controller, Delete, Get, Header, Headers, HttpCode, Param, UseGuards
} from '@nestjs/common';
import {
  ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags
} from '@nestjs/swagger';
import { AccountSecurityService } from './service/account-security.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { isKeycloakId } from '../../../../../api-dto/account-action';
import type { AccountSecurity } from '../../../../../api-dto/account-security';

@ApiTags('Authentication')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('auth/account-security')
export class AccountSecurityController {
  constructor(private readonly security: AccountSecurityService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "List the signed-in user's authenticators and sessions" })
  list(@Headers('authorization') authorization: string): Promise<AccountSecurity> {
    return this.security.list(authorization);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: "The user's other session has ended or already expired" })
  endSession(@Headers('authorization') authorization: string, @Param('id') id: string): Promise<void> {
    if (!isKeycloakId(id)) throw new BadRequestException('Invalid session ID');
    return this.security.endSession(authorization, id);
  }
}
