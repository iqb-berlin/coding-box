import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import Redis from 'ioredis';
import { BrowserSessionCipher } from './browser-session-cipher';
import { BrowserSessionService } from './browser-session.service';
import { RequestWithRequestId } from '../../http/request-id';
import { AuthFailureException } from '../auth-failure.exception';

const withRedis = process.env.BULLMQ_TEST_REDIS_HOST && process.env.BULLMQ_TEST_REDIS_PORT ? describe : describe.skip;

withRedis('Browser sessions across API replicas', () => {
  const tokens = {
    access_token: 'access-value', id_token: 'id-value', refresh_token: 'refresh-value', expires_in: 300, token_type: 'Bearer'
  };
  const clients = [0, 1].map(() => new Redis({
    host: process.env.BULLMQ_TEST_REDIS_HOST,
    port: Number(process.env.BULLMQ_TEST_REDIS_PORT),
    lazyConnect: true,
    maxRetriesPerRequest: 0
  }));
  const oidc = {
    getIssuer: () => 'issuer',
    getUserInfo: jest.fn(),
    refreshToken: jest.fn(),
    logoutWithRefreshToken: jest.fn()
  };
  const jwt = { verifySessionToken: jest.fn(), validate: jest.fn().mockResolvedValue({ id: 8 }) };
  const users = { sessionAccount: jest.fn() };
  const root = randomUUID();
  const cipher = new BrowserSessionCipher(root);
  const [first, second] = clients.map(redis => new BrowserSessionService(
    redis, oidc as never, jwt as never, users as never, new ConfigService({ JWT_SECRET: root })
  ));
  const cookie = jest.fn();
  const response = { cookie, clearCookie: jest.fn() } as unknown as Response;
  const makeRequest = (value = '', site = 'same-origin') => ({
    get: (name: string) => ({ 'Sec-Fetch-Site': site, 'X-Coding-Box-Browser': '1' })[name],
    headers: { cookie: value }
  } as unknown as RequestWithRequestId);
  let request: RequestWithRequestId;
  let revision: string;
  let sid: string;

  beforeAll(async () => { await Promise.all(clients.map(client => client.connect())); });
  afterAll(() => clients.forEach(client => client.disconnect()));

  beforeEach(async () => {
    jest.clearAllMocks();
    sid = randomUUID();
    const iat = Math.floor(Date.now() / 1000);
    users.sessionAccount.mockResolvedValue({ id: 8, username: 'name', sessionVersion: 0 });
    oidc.refreshToken.mockResolvedValue({ ...tokens, access_token: 'renewed', refresh_token: 'rotated' });
    jwt.verifySessionToken.mockImplementation(async token => ({
      sub: 'subject', iss: 'issuer', sid, iat: token === 'renewed' ? iat : iat - 295, exp: iat + 3600
    }));
    const result = await first.open(tokens, makeRequest(), response);
    expect(JSON.stringify(result)).not.toMatch(/access-value|id-value|refresh-value/);
    const [name, value, options] = cookie.mock.calls[0];
    expect(options).toMatchObject({
      httpOnly: true, secure: true, sameSite: 'lax', path: '/'
    });
    expect(name).toMatch(/^__Host-/);
    expect(JSON.stringify(result)).not.toContain(value);
    request = makeRequest(`${name}=${value}`);
    revision = result.revision;
  });

  afterEach(async () => {
    await first.logout(request, response, revision);
  });

  it('stores encrypted credentials and binds both envelopes to their intended session', async () => {
    const value = cookie.mock.calls[0][1];
    const key = cipher.lookup(value, revision);
    const stored = await clients[0].get(key);
    expect(stored).toBeTruthy();
    expect(stored).not.toMatch(/access-value|refresh-value|subject/);
    expect(cipher.decode(key, stored!)).toMatchObject({ access: 'access-value', refresh: 'refresh-value' });
    expect(() => cipher.decode('other-session', stored!)).toThrow(AuthFailureException);
    expect(() => cipher.lookup(value, 'other-login')).toThrow(AuthFailureException);
    expect(() => new BrowserSessionCipher(randomUUID()).lookup(value, revision)).toThrow(AuthFailureException);
  });

  it('rejects cross-origin calls and a public revision without its HttpOnly cookie', async () => {
    await expect(second.authenticate(makeRequest(request.headers.cookie, 'cross-site'), revision)).rejects.toThrow(ForbiddenException);
    await expect(second.authenticate(makeRequest(), revision)).rejects.toThrow(AuthFailureException);
    await expect(second.authenticate(request, revision)).resolves.toMatchObject({ userId: 8 });
  });

  it('serializes renewal across replicas and uses the rotated credential only on the server', async () => {
    const results = await Promise.all([first.resume(request, revision, false), second.resume(request, revision, false)]);
    expect(oidc.refreshToken).toHaveBeenCalledTimes(1);
    expect(results[0]).toEqual(results[1]);
    expect(JSON.stringify(results)).not.toMatch(/rotated|renewed/);
    await first.logout(request, response, revision);
    expect(oidc.logoutWithRefreshToken).toHaveBeenCalledWith('rotated');
    await expect(second.authenticate(request, revision)).rejects.toThrow(AuthFailureException);
  });

  it('keeps logout effective on provider failure and rejects late renewal', async () => {
    oidc.logoutWithRefreshToken.mockRejectedValueOnce(new Error('offline'));
    oidc.refreshToken.mockImplementationOnce(async () => {
      await expect(first.logout(request, response, revision)).resolves.toEqual({ providerLogout: false });
      return { ...tokens, access_token: 'renewed' };
    });
    await expect(second.resume(request, revision, false)).rejects.toThrow(AuthFailureException);
    await expect(first.authenticate(request, revision)).rejects.toThrow(AuthFailureException);
  });

  it('keeps the absolute session deadline through renewal and rejects expired cookies', async () => {
    const key = cipher.lookup(cookie.mock.calls[0][1], revision);
    const deadline = await clients[0].pexpiretime(key);
    expect(deadline - Date.now()).toBeGreaterThan(7 * 3600_000);
    expect(deadline - Date.now()).toBeLessThanOrEqual(8 * 3600_000 + 5000);
    await first.resume(request, revision, false);
    expect(await clients[1].pexpiretime(key)).toBe(deadline);
    await clients[0].pexpire(key, 0);
    await expect(second.resume(request, revision, false)).rejects.toThrow(AuthFailureException);
    await expect(first.authenticate(request, revision)).rejects.toThrow(AuthFailureException);
  });

  it('invalidates an idle session across tabs without terminating provider SSO', async () => {
    await first.expire(request, response, revision);
    expect(oidc.logoutWithRefreshToken).not.toHaveBeenCalled();
    await expect(second.authenticate(request, revision)).rejects.toThrow(AuthFailureException);
  });

  it('enforces user-wide administrative revocation', async () => {
    users.sessionAccount.mockResolvedValue({ id: 8, sessionVersion: 1 });
    await expect(second.authenticate(request, revision)).rejects.toThrow(AuthFailureException);
    expect(oidc.refreshToken).not.toHaveBeenCalled();
  });

  it('enforces revocation of a separate Keycloak session', async () => {
    await first.revokeProviderSession(sid);
    await expect(second.authenticate(request, revision)).rejects.toThrow(AuthFailureException);
  });
});
