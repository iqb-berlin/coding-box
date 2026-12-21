import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BrowserSessionGuard } from './browser-session.guard';
import { BrowserSessionService } from './service/browser-session.service';
import { AuthService } from './service/auth.service';
import { OAuth2ClientCredentialsService } from './service/oauth2-client-credentials.service';
import { OidcAuthService } from './service/oidc-auth.service';
import { AccountSecurityController } from './account-security.controller';
import { AccountSecurityService } from './service/account-security.service';
import { AuthController } from './auth.controller';
import { DatabaseModule } from '../database/database.module';
import { UserModule } from '../user/user.module';
import { CacheClientModule } from '../cache/cache-client.module';
import { AuthRateLimitModule } from './auth-rate-limit.module';
import { JwtStrategy } from './jwt.strategy';
import { WorkspaceTokenStrategy } from './workspace-token.strategy';
import { JournalEntry } from '../database/entities/journal-entry.entity';
import { JournalService } from '../database/services/shared/journal.service';

@Module({
  imports: [
    PassportModule,
    DatabaseModule,
    HttpModule,
    UserModule,
    CacheClientModule,
    AuthRateLimitModule,
    TypeOrmModule.forFeature([JournalEntry]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get('JWT_SECRET')
      })
    })
  ],
  controllers: [AuthController, AccountSecurityController],
  providers: [
    BrowserSessionService, { provide: APP_GUARD, useClass: BrowserSessionGuard },
    AccountSecurityService, AuthService, OAuth2ClientCredentialsService, OidcAuthService, JwtStrategy, WorkspaceTokenStrategy, JournalService
  ],
  exports: [AuthService, OAuth2ClientCredentialsService, OidcAuthService, UserModule]
})
export class AuthModule { }
