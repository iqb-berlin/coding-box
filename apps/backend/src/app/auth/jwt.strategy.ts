import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { passportJwtSecret } from 'jwks-rsa';
import { UsersService } from '../database/services/users';
import { AuthFailureException } from './auth-failure.exception';
import { isHttpEndpoint, JwksEndpointFailure, logAuthProviderFailure } from './auth-provider-errors';
import { RequestWithRequestId } from '../http/request-id';

function createSecretProvider(issuer: string | undefined, jwksUri: string | undefined, clientId: string | undefined) {
  const logger = new Logger(JwtStrategy.name);
  const configured = isHttpEndpoint(issuer) && isHttpEndpoint(jwksUri) && !!clientId?.trim();
  const provider = configured ? passportJwtSecret({
    cache: true,
    rateLimit: true,
    jwksRequestsPerMinute: 5,
    jwksUri,
    fetcher: async uri => {
      const response = await fetch(uri, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
      if (!response.ok) throw new JwksEndpointFailure(response.status);
      return response.json();
    }
  }) : undefined;

  return (request: RequestWithRequestId, token: string, done: (error: Error | null, key?: string | Buffer) => void) => {
    const fail = (failure: AuthFailureException, providerStatus: number | null = null) => {
      logAuthProviderFailure(logger, 'oidc-jwks-failed', jwksUri || '', failure.code, providerStatus, request?.requestId);
      done(failure);
    };
    if (!provider) {
      fail(new AuthFailureException('configuration-error'));
      return;
    }
    provider(request, token, (error, key) => {
      if (error) {
        fail(error instanceof AuthFailureException ? error : new AuthFailureException('provider-unavailable'),
          error instanceof JwksEndpointFailure ? error.providerStatus : null);
        return;
      }
      // Unknown kid, invalid signature, issuer, audience, and expiry remain JWT failures.
      done(null, key);
    });
  };
}

export interface OidcJwtPayload {
  iat?: number;
  exp?: number;
  sid?: string;
  sub?: string;
  iss?: string;
  preferred_username?: string;
  given_name?: string;
  family_name?: string;
  email?: string;
  aud?: string | string[];
  azp?: string;
  realm_access?: { roles: string[] };
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly oAuth2ClientId?: string;
  private readonly issuer?: string;
  private readonly signingKey: ReturnType<typeof createSecretProvider>;
  private readonly verifier = new JwtService();

  constructor(
    configService: ConfigService,
    private readonly usersService: UsersService
  ) {
    const oidcIssuer = configService.get<string>('OIDC_ISSUER');
    const oidcJwksUri = configService.get<string>('OIDC_JWKS_URI');
    const oAuth2ClientId = configService.get<string>('OAUTH2_CLIENT_ID');

    const signingKey = createSecretProvider(oidcIssuer, oidcJwksUri, oAuth2ClientId);
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKeyProvider: signingKey,
      issuer: `${oidcIssuer}`,
      algorithms: ['RS256']
    });

    this.oAuth2ClientId = oAuth2ClientId;
    this.signingKey = signingKey;
    this.issuer = oidcIssuer;
  }

  async verifySessionToken(token: string, request: RequestWithRequestId): Promise<OidcJwtPayload> {
    const key = await new Promise<string | Buffer>((resolve, reject) => {
      this.signingKey(request, token, (error, value) => {
        if (error || !value) reject(error ?? new AuthFailureException('session-invalid'));
        else resolve(value);
      });
    });
    try {
      const payload = await this.verifier.verifyAsync<OidcJwtPayload>(token, {
        publicKey: key, issuer: this.issuer, algorithms: ['RS256']
      });
      if (!this.isTokenForConfiguredClient(payload) || !payload.exp || !payload.iat || !payload.sub) {
        throw new UnauthorizedException();
      }
      return payload;
    } catch {
      throw new AuthFailureException('session-invalid');
    }
  }

  async validate(payload: OidcJwtPayload) {
    if (!this.isTokenForConfiguredClient(payload)) {
      throw new UnauthorizedException('JWT client does not match configured OAuth2 client');
    }

    const identity = this.getIdentity(payload);
    const username = payload.preferred_username?.trim() || '';
    const { iat, exp } = payload;
    if (typeof iat !== 'number' || typeof exp !== 'number' || !Number.isSafeInteger(iat) ||
      !Number.isSafeInteger(exp) || iat > Math.floor(Date.now() / 1000) || exp <= iat) {
      throw new UnauthorizedException('Invalid token lifetime');
    }
    const isAdmin = Array.isArray(payload.realm_access?.roles) && payload.realm_access.roles.includes('admin');
    const userId = await this.usersService.createOidcProviderUser({
      identity,
      issuer: payload.iss || '',
      username,
      email: payload.email,
      firstName: payload.given_name,
      lastName: payload.family_name,
      isAdmin
    }, { issuedAt: iat, expiresAt: exp, admin: isAdmin });

    return {
      userId,
      id: userId,
      name: username,
      firstName: payload.given_name,
      lastName: payload.family_name,
      email: payload.email,
      isAdmin,
      sub: identity,
      identity,
      issuer: payload.iss
    };
  }

  private isTokenForConfiguredClient(payload: OidcJwtPayload): boolean {
    if (!this.oAuth2ClientId) {
      return false;
    }

    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud].filter(Boolean);
    return payload.azp === this.oAuth2ClientId || audiences.includes(this.oAuth2ClientId);
  }

  private getIdentity(payload: OidcJwtPayload): string {
    if (!payload.sub || payload.sub !== payload.sub.trim()) {
      throw new UnauthorizedException('JWT subject is missing');
    }

    return payload.sub.trim();
  }
}
