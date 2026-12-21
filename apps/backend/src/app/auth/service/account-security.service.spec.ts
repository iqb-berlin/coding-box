import { HttpService } from '@nestjs/axios';
import { ForbiddenException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { AccountSecurityService } from './account-security.service';
import { OidcAuthService } from './oidc-auth.service';

describe('AccountSecurityService', () => {
  const request = jest.fn();
  const service = new AccountSecurityService({ request } as unknown as HttpService, {
    getAccountApiEndpoint: () => 'http://keycloak:8080/realms/users/account'
  } as OidcAuthService);
  const authorization = 'Bearer user-token';
  const devices = [{
    os: 'Linux',
    sessions: [
      { id: 'other', browser: 'Firefox', lastAccess: 20 },
      {
        id: 'here', browser: 'Chrome', lastAccess: 10, current: true
      }
    ]
  }];
  const sessionsResponse = () => of({ data: devices });
  beforeEach(() => request.mockReset());

  it('only exposes OTP metadata and marks the current session independently of recency', async () => {
    request.mockReturnValueOnce(of({
      data: [
        { type: 'password', userCredentialMetadatas: [{ credential: { id: 'password' } }] },
        {
          type: 'otp',
          removeable: true,
          userCredentialMetadatas: [{
            credential: {
              id: 'device', userLabel: 'Telefon', credentialData: 'internal'
            }
          }]
        }
      ]
    })).mockImplementationOnce(sessionsResponse);
    const result = await service.list(authorization);
    expect(result.authenticators).toEqual([{ id: 'device', name: 'Telefon', removable: true }]);
    expect(result.sessions.map(session => [session.id, session.current, session.lastAccess])).toEqual([
      ['here', true, 10000], ['other', false, 20000]
    ]);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      headers: { Authorization: authorization, Accept: 'application/json' }, maxRedirects: 0
    }));
  });

  it('ends only a listed other session using the same bearer token', async () => {
    request.mockImplementationOnce(sessionsResponse).mockReturnValueOnce(of({}));
    await expect(service.endSession(authorization, 'other')).resolves.toBe(true);
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: 'DELETE',
      url: 'http://keycloak:8080/realms/users/account/sessions/other',
      headers: expect.objectContaining({ Authorization: authorization })
    }));
  });

  it('preserves the current session and ignores sessions outside the list', async () => {
    request.mockImplementation(sessionsResponse);
    await expect(service.endSession(authorization, 'here')).rejects.toThrow(ForbiddenException);
    await expect(service.endSession(authorization, 'absent')).resolves.toBe(false);
    expect(request.mock.calls.every(([config]) => config.method === 'GET')).toBe(true);
  });

  it('does not expire an application session when account management is unavailable', async () => {
    request.mockReturnValue(throwError(() => ({ isAxiosError: true, response: { status: 401 } })));
    await expect(service.list(authorization)).rejects.toThrow(ForbiddenException);
  });
});
