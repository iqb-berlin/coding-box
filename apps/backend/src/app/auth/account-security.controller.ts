import {
  BadRequestException, Controller, Delete, Get, Header, Req, HttpCode, Param, UseGuards
} from '@nestjs/common';
import {
  ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags
} from '@nestjs/swagger';
import { BrowserSessionService } from './service/browser-session.service';
import { accountAuthorization, type BrowserRequest } from './browser-session.guard';
import { AccountSecurityService } from './service/account-security.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { isKeycloakId } from '../../../../../api-dto/account-action';
import type { AccountSecurity } from '../../../../../api-dto/account-security';

@ApiTags('Authentication')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('auth/account-security')
export class AccountSecurityController {
  constructor(private readonly security: AccountSecurityService, private readonly sessions: BrowserSessionService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "List the signed-in user's authenticators and sessions" })
  list(@Req() request: BrowserRequest): Promise<AccountSecurity> {
    return this.security.list(accountAuthorization(request));
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: "The user's other session has ended or already expired" })
  async endSession(@Req() request: BrowserRequest, @Param('id') id: string): Promise<void> {
    if (!isKeycloakId(id)) throw new BadRequestException('Invalid session ID');
    if (await this.security.endSession(accountAuthorization(request), id)) {
      await this.sessions.revokeProviderSession(id);
    }
  }
}
