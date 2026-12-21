import { ExecutionContext } from '@nestjs/common';
import { BrowserSessionGuard, acceptBrowserSession, accountAuthorization } from './browser-session.guard';
import { SESSION_HEADER } from '../../../../../api-dto/browser-session';

describe('browser authentication transport', () => {
  function prepare(authorization?: string) {
    const request = {
      get: (name: string) => (name === SESSION_HEADER ? 'revision' : undefined),
      headers: { authorization }
    };
    const response = { setHeader: jest.fn() };
    const context = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response })
    } as unknown as ExecutionContext;
    const authenticate = jest.fn().mockResolvedValue({
      userId: 7, profile: { sub: 'subject', iss: 'issuer', preferred_username: 'name' }, access: 'internal-access'
    });
    const guard = new BrowserSessionGuard({ authenticate } as never);
    return {
      guard, context, request, response, authenticate
    };
  }

  it('uses the verified local ID and only exposes the access token to the account client', async () => {
    const {
      guard, context, request, response
    } = prepare();
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(acceptBrowserSession(context)).toBe(true);
    expect(request).toMatchObject({ user: { id: 7, identity: 'subject', issuer: 'issuer' } });
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(JSON.stringify(request)).not.toContain('internal-access');
    expect(accountAuthorization(request as never)).toBe('Bearer internal-access');
  });

  it.each(['Bearer workspace', 'Bearer invalid', ''])('never substitutes an account session for an explicit credential (%s)', async value => {
    const { guard, context, authenticate } = prepare(value);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authenticate).not.toHaveBeenCalled();
    expect(acceptBrowserSession(context)).toBe(false);
  });
});
