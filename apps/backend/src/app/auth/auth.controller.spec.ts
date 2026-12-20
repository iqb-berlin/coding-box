import { HttpStatus } from '@nestjs/common';
import { Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './service/auth.service';
import { OAuth2ClientCredentialsService } from './service/oauth2-client-credentials.service';
import { OidcAuthService } from './service/oidc-auth.service';
import { UsersService } from '../database/services/users';
import { JwtStrategy } from './jwt.strategy';
import { AuthFailureException } from './auth-failure.exception';

describe('AuthController', () => {
  let controller: AuthController;
  let oidcAuthService: jest.Mocked<Partial<OidcAuthService>>;
  let authService: jest.Mocked<Partial<AuthService>>;
  let response: Response;
  let redirect: jest.Mock;
  let json: jest.Mock;
  let status: jest.Mock;
  let originalOAuth2RedirectUrl: string | undefined;
  let originalNodeEnv: string | undefined;
  let originalHttpPort: string | undefined;
  let originalFrontendUrl: string | undefined;
  const browserChallenge = 'B'.repeat(43);
  const browserVerifier = 'V'.repeat(43);
  const issuer = 'https://oidc.example.test/realms/coding-box';

  const encodedState = (redirectUri: string): string => `state:${encodeURIComponent(redirectUri)}`;

  beforeEach(() => {
    originalOAuth2RedirectUrl = process.env.OAUTH2_REDIRECT_URL;
    originalNodeEnv = process.env.NODE_ENV;
    originalHttpPort = process.env.HTTP_PORT;
    originalFrontendUrl = process.env.FRONTEND_URL;
    process.env.OAUTH2_REDIRECT_URL = '//app.example.test/api/auth/callback';
    process.env.NODE_ENV = 'production';
    delete process.env.HTTP_PORT;
    delete process.env.FRONTEND_URL;

    oidcAuthService = {
      getIssuer: jest.fn().mockReturnValue(issuer),
      generatePkcePair: jest.fn().mockReturnValue({
        codeVerifier: 'code-verifier',
        codeChallenge: 'code-challenge'
      }),
      storePkceVerifier: jest.fn().mockResolvedValue(true),
      getAuthorizationUrl: jest.fn().mockReturnValue('https://oidc.example.test/auth'),
      consumePkceVerifier: jest.fn().mockResolvedValue({
        codeVerifier: 'code-verifier',
        browserChallenge
      }),
      storeTokenExchange: jest.fn().mockResolvedValue('exchange-code'),
      consumeTokenExchange: jest.fn().mockResolvedValue({
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: 'id-token',
        refresh_token: 'refresh-token'
      }),
      refreshToken: jest.fn().mockResolvedValue({
        access_token: 'fresh-access-token',
        token_type: 'Bearer',
        expires_in: 300,
        refresh_token: 'rotated-refresh-token'
      }),
      exchangeCodeForToken: jest.fn().mockResolvedValue({
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: 'id-token',
        refresh_token: 'refresh-token'
      }),
      getUserInfo: jest.fn().mockResolvedValue({
        sub: 'subject',
        preferred_username: 'tester',
        given_name: 'Test',
        family_name: 'User',
        email: 'tester@example.test',
        realm_access: { roles: [] }
      }),
      getProfileUrl: jest.fn((redirectUri?: string) => (
        redirectUri ?
          `https://oidc.example.test/account?referrer_uri=${encodeURIComponent(redirectUri)}` :
          'https://oidc.example.test/account'
      ))
    };

    authService = {
      storeOidcProviderUser: jest.fn().mockResolvedValue(undefined)
    };

    controller = new AuthController(
      {} as OAuth2ClientCredentialsService,
      oidcAuthService as unknown as OidcAuthService,
      authService as unknown as AuthService
    );

    redirect = jest.fn();
    json = jest.fn();
    status = jest.fn().mockReturnThis();
    response = { redirect, json, status } as unknown as Response;
  });

  afterEach(() => {
    if (originalOAuth2RedirectUrl === undefined) {
      delete process.env.OAUTH2_REDIRECT_URL;
    } else {
      process.env.OAUTH2_REDIRECT_URL = originalOAuth2RedirectUrl;
    }

    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }

    if (originalHttpPort === undefined) {
      delete process.env.HTTP_PORT;
    } else {
      process.env.HTTP_PORT = originalHttpPort;
    }

    if (originalFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = originalFrontendUrl;
    }
  });

  it('falls back to the application root when an error redirect points to another origin', async () => {
    await controller.callback('', encodedState('https://evil.example.test/phish'), response);

    expect(redirect).toHaveBeenCalledWith('/?error=authentication_failed');
  });

  it('returns to the application root without an exchange code when login discarded the www origin', async () => {
    await controller.login(response, 'https://www.app.example.test/', browserChallenge);
    const state = oidcAuthService.storePkceVerifier?.mock.calls[0][0];
    if (!state) throw new Error('Expected login to store a PKCE verifier');
    await controller.callback('auth-code', state, response);

    expect(redirect).toHaveBeenLastCalledWith('/?error=authentication_failed');
    expect(oidcAuthService.storeTokenExchange).not.toHaveBeenCalled();
  });

  it('uses the configured frontend origin when a callback has no return address', async () => {
    process.env.FRONTEND_URL = 'https://frontend.example.test';
    await controller.callback('', 'state', response);

    expect(redirect).toHaveBeenCalledWith('https://frontend.example.test/?error=authentication_failed');
  });

  it('preserves allowed same-origin error redirects', async () => {
    await controller.callback('', encodedState('https://app.example.test/workspace/1?tab=checks'), response);

    expect(redirect).toHaveBeenCalledWith('https://app.example.test/workspace/1?tab=checks&error=authentication_failed');
  });

  it('redirects successful callbacks only to same-origin URLs', async () => {
    await controller.callback('auth-code', encodedState('/workspace/1'), response);

    expect(redirect).toHaveBeenCalledWith(
      'https://app.example.test/workspace/1?auth_code=exchange-code'
    );
    expect(oidcAuthService.storeTokenExchange).toHaveBeenCalledWith(expect.objectContaining({
      access_token: 'access-token',
      refresh_token: 'refresh-token'
    }), browserChallenge);
    expect(json).not.toHaveBeenCalled();
  });

  it.each([
    ['success', undefined, 'success'],
    ['cancelled', 'UPDATE_PASSWORD', 'cancelled'],
    ['success', 'CONFIGURE_TOTP', undefined],
    ['error', 'UPDATE_PASSWORD', 'error'],
    ['unexpected', undefined, undefined],
    [undefined, undefined, undefined]
  ])('binds callback status %s and action %s to the initiating password change', async (statusValue, action, expected) => {
    await controller.login(response, '/workspace/1', browserChallenge, undefined, 'UPDATE_PASSWORD');
    expect(oidcAuthService.storePkceVerifier).toHaveBeenCalledWith(expect.any(String), 'code-verifier', browserChallenge, 'UPDATE_PASSWORD');
    oidcAuthService.consumePkceVerifier?.mockResolvedValue({ codeVerifier: 'code-verifier', browserChallenge, accountAction: 'UPDATE_PASSWORD' });
    await controller.callback('auth-code', encodedState('/workspace/1'), response, undefined, statusValue, action);
    const exchange = oidcAuthService.storeTokenExchange?.mock.calls[0][0];
    expect(exchange?.accountActionResult).toEqual(expected ? { action: 'UPDATE_PASSWORD', status: expected } : undefined);
  });

  it.each(['delete_credential:12af3456-a123-0123-4123-123456789abc', 'delete_credential:otp-id'] as const)(
    'binds %s to the initiating browser', async action => {
      await controller.login(response, '/workspace/1', browserChallenge, undefined, action);
      expect(oidcAuthService.storePkceVerifier).toHaveBeenCalledWith(expect.any(String), 'code-verifier', browserChallenge, action);
      oidcAuthService.consumePkceVerifier?.mockResolvedValue({ codeVerifier: 'code-verifier', browserChallenge, accountAction: action });
      await controller.callback('auth-code', encodedState('/workspace/1'), response, undefined, 'success', 'delete_credential');
      expect(oidcAuthService.storeTokenExchange?.mock.calls[0][0].accountActionResult).toEqual({ action, status: 'success' });
    }
  );

  it.each(['delete_credential:', 'delete_credential:../password', 'delete_credential:1&next=update', 'delete_credential:password-id'])(
    'rejects malformed credential actions (%s)', async action => {
      await controller.login(response, '/workspace/1', browserChallenge, undefined, action as never);
      expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
      expect(oidcAuthService.storePkceVerifier).not.toHaveBeenCalled();
    }
  );

  it('omits action feedback on a regular login even if a callback includes a status', async () => {
    await controller.callback('auth-code', encodedState('/workspace/1'), response, undefined, 'success', 'UPDATE_PASSWORD');
    expect(oidcAuthService.storeTokenExchange?.mock.calls[0][0].accountActionResult).toBeUndefined();
  });

  it('allows the local frontend origin as a login redirect in development', async () => {
    process.env.NODE_ENV = 'development';
    process.env.OAUTH2_REDIRECT_URL = '//localhost:3333/api/auth/callback';
    process.env.HTTP_PORT = '4200';
    const frontendRedirectUri = 'http://localhost:4200/#/workspace-admin/1/test-results';

    await controller.login(response, frontendRedirectUri, browserChallenge);

    expect(oidcAuthService.storePkceVerifier).toHaveBeenCalledWith(
      expect.stringContaining(encodeURIComponent(frontendRedirectUri)),
      'code-verifier',
      browserChallenge,
      undefined
    );

    await controller.callback('auth-code', encodedState(frontendRedirectUri), response);

    expect(redirect).toHaveBeenLastCalledWith(
      'http://localhost:4200/?auth_code=exchange-code#/workspace-admin/1/test-results'
    );
  });

  it('returns login configuration failures to the allowed frontend for actionable recovery', async () => {
    oidcAuthService.getAuthorizationUrl?.mockImplementation(() => { throw new AuthFailureException('configuration-error'); });
    await controller.login(response, '/workspace/1', browserChallenge, { requestId: 'login-request' } as never);
    expect(redirect).toHaveBeenCalledWith(
      'https://app.example.test/workspace/1?error=authentication_failed&auth_error=configuration-error&request_id=login-request'
    );
  });

  it('omits invalid request IDs from login failure redirects', async () => {
    oidcAuthService.getAuthorizationUrl?.mockImplementation(() => { throw new AuthFailureException('configuration-error'); });
    await controller.login(response, '/workspace/1', browserChallenge, { requestId: 'private\nrequest' } as never);
    expect(redirect).toHaveBeenCalledWith(
      'https://app.example.test/workspace/1?error=authentication_failed&auth_error=configuration-error'
    );
  });

  it('keeps the existing user id when a renamed OIDC user logs in through the callback and JWT guard', async () => {
    const existingUser = {
      id: 7, identity: 'subject', issuer, username: 'old-name', isAdmin: false, firstName: 'Ada', lastName: 'Lovelace'
    };
    const usersRepository = {
      findOne: jest.fn().mockImplementation(async ({ where }) => (
        where.some((condition: Record<string, unknown>) => Object.entries(condition)
          .every(([key, value]) => existingUser[key] === value)) ? existingUser : null
      )),
      update: jest.fn().mockImplementation(async (_criteria, fields) => Object.assign(existingUser, fields)),
      create: jest.fn().mockImplementation(data => ({ ...data, id: 8 })),
      save: jest.fn().mockImplementation(async data => data)
    };
    const usersService = new UsersService(usersRepository as never, {} as never);
    authService.storeOidcProviderUser?.mockImplementation(user => usersService.createOidcProviderUser(user));
    oidcAuthService.getUserInfo?.mockResolvedValue({ sub: 'subject', preferred_username: 'new-name' });

    await controller.callback('auth-code', encodedState('/workspace/1'), response);

    const jwtStrategy = new JwtStrategy({
      get: (key: string) => ({
        OIDC_ISSUER: issuer,
        OIDC_JWKS_URI: `${issuer}/protocol/openid-connect/certs`,
        OAUTH2_CLIENT_ID: 'coding-box'
      })[key]
    } as ConfigService, usersService);
    const requestUser = await jwtStrategy.validate({
      sub: 'subject', iss: issuer, preferred_username: 'new-name', azp: 'coding-box'
    });

    expect(authService.storeOidcProviderUser).toHaveBeenCalledWith(expect.objectContaining({ issuer }));
    expect(requestUser.id).toBe(7);
    expect(existingUser).toMatchObject({
      id: 7, issuer, username: 'new-name', firstName: 'Ada', lastName: 'Lovelace'
    });
    expect(usersRepository.save).not.toHaveBeenCalled();
  });

  it('does not return tokens for successful callbacks with a disallowed redirect URL', async () => {
    await controller.callback('auth-code', encodedState('https://evil.example.test/phish'), response);

    expect(redirect).toHaveBeenCalledWith('/?error=authentication_failed');
    expect(json).not.toHaveBeenCalled();
    expect(oidcAuthService.storeTokenExchange).not.toHaveBeenCalled();
  });

  it('exchanges a one-time login code for stored tokens', async () => {
    await expect(controller.exchangeLoginCode({
      code: 'exchange-code',
      browser_verifier: browserVerifier
    })).resolves.toEqual(
      expect.objectContaining({
        access_token: 'access-token',
        refresh_token: 'refresh-token'
      })
    );

    expect(oidcAuthService.consumeTokenExchange).toHaveBeenCalledWith('exchange-code', browserVerifier);
  });

  it.each(['provider-unavailable', 'configuration-error'] as const)('redirects callback failures with a fixed %s code', async code => {
    oidcAuthService.exchangeCodeForToken?.mockRejectedValue(new AuthFailureException(code));
    await controller.callback('private-auth-code', encodedState('/workspace/1'), response, { requestId: 'login-request' } as never);
    expect(redirect).toHaveBeenCalledWith(
      `https://app.example.test/workspace/1?error=authentication_failed&auth_error=${code}&request_id=login-request`
    );
    expect(oidcAuthService.storeTokenExchange).not.toHaveBeenCalled();
    expect(authService.storeOidcProviderUser).not.toHaveBeenCalled();
  });

  it('refreshes OIDC tokens through the backend refresh endpoint', async () => {
    await expect(controller.refreshToken({ refresh_token: 'refresh-token' })).resolves.toEqual({
      access_token: 'fresh-access-token',
      token_type: 'Bearer',
      expires_in: 300,
      refresh_token: 'rotated-refresh-token'
    });

    expect(oidcAuthService.refreshToken).toHaveBeenCalledWith('refresh-token', undefined);
  });

  it('rejects expired one-time login codes', async () => {
    oidcAuthService.consumeTokenExchange?.mockResolvedValue(null);

    await expect(controller.exchangeLoginCode({
      code: 'expired-code',
      browser_verifier: browserVerifier
    })).rejects.toThrow('Invalid or expired login code');
  });

  it('does not store disallowed login redirect URLs in the state parameter', async () => {
    await controller.login(response, 'https://evil.example.test/phish', browserChallenge);

    expect(oidcAuthService.storePkceVerifier).toHaveBeenCalledWith(
      expect.not.stringContaining('evil.example.test'),
      'code-verifier',
      browserChallenge,
      undefined
    );
    expect(oidcAuthService.getAuthorizationUrl).toHaveBeenCalledWith(
      expect.not.stringContaining('evil.example.test'),
      'https://app.example.test/api/auth/callback',
      'code-challenge',
      undefined
    );
    expect(redirect).toHaveBeenCalledWith('https://oidc.example.test/auth');
  });

  it('rejects unknown account actions before starting a login', async () => {
    await controller.login(response, '/workspace/1', browserChallenge, undefined, 'unknown' as never);
    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(oidcAuthService.storePkceVerifier).not.toHaveBeenCalled();
  });

  it('returns an error when login cannot store the PKCE verifier', async () => {
    oidcAuthService.storePkceVerifier?.mockResolvedValue(false);

    await controller.login(response, '/workspace/1', browserChallenge);

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(json).toHaveBeenCalledWith({ error: 'Failed to initiate login' });
  });

  it('requires a browser challenge before starting login', async () => {
    await controller.login(response, '/workspace/1');

    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(json).toHaveBeenCalledWith({ error: 'A valid browser challenge is required' });
    expect(oidcAuthService.storePkceVerifier).not.toHaveBeenCalled();
  });

  it('allows only same-origin profile return redirects', async () => {
    await controller.redirectToProfile(response, 'https://app.example.test/workspace/1');

    expect(oidcAuthService.getProfileUrl).toHaveBeenCalledWith('https://app.example.test/workspace/1');
    expect(redirect).toHaveBeenCalledWith(
      'https://oidc.example.test/account?referrer_uri=https%3A%2F%2Fapp.example.test%2Fworkspace%2F1'
    );
  });

  it('drops disallowed profile return redirects', async () => {
    await controller.redirectToProfile(response, 'https://evil.example.test/phish');

    expect(oidcAuthService.getProfileUrl).toHaveBeenCalledWith(undefined);
    expect(redirect).toHaveBeenCalledWith('https://oidc.example.test/account');
  });
});
