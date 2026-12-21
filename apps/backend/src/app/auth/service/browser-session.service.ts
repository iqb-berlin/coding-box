import {
  ForbiddenException, Injectable, ServiceUnavailableException
} from '@nestjs/common';
import { InjectRedis } from '@nestjs-modules/ioredis';
import Redis from 'ioredis';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Response } from 'express';
import { BROWSER_HEADER, BrowserSession } from '../../../../../../api-dto/browser-session';
import { UsersService } from '../../database/services/users';
import { ADMIN_VALIDITY_SECONDS, hasSystemAdmin } from '../../database/services/users/provider-account';
import { RequestWithRequestId } from '../../http/request-id';
import { AuthFailureException } from '../auth-failure.exception';
import { JwtStrategy } from '../jwt.strategy';
import { LoginExchange, OidcAuthService } from './oidc-auth.service';

interface SessionRecord extends BrowserSession {
  access: string;
  refresh?: string;
  providerSid?: string;
  userId: number;
  version: number;
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const invalid = () => new AuthFailureException('session-invalid');
const ttl = 8 * 60 * 60;
const cookieOptions = {
  secure: true, httpOnly: true, sameSite: 'lax' as const, path: '/'
};

// Different generations use different cookie names. A delayed response must not
// overwrite the cookie selected by a more recent login in another tab.
function cookieName(revision: string): string {
  if (typeof revision !== 'string' || !/^[\w-]{22}$/.test(revision)) throw invalid();
  return `__Host-coding-box-${revision}`;
}

export function assertBrowserRequest(request: RequestWithRequestId): void {
  // Angular always uses the same-origin API proxy. No CORS credential exception.
  const site = request.get('Sec-Fetch-Site');
  const origin = request.get('Origin');
  const trusted = [process.env.FRONTEND_URL,
    process.env.OAUTH2_REDIRECT_URL && `https:${process.env.OAUTH2_REDIRECT_URL}`].some(url => {
    try { return !!url && new URL(url).origin === origin; } catch { return false; }
  });
  if (request.get(BROWSER_HEADER) !== '1' || (site ? site !== 'same-origin' : !trusted)) {
    throw new ForbiddenException('Same-origin browser request required');
  }
}

function sessionKey(request: RequestWithRequestId, revision: string): string {
  const name = `${cookieName(revision)}=`;
  const value = request.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(name))?.slice(name.length);
  if (!value || !/^[\w-]{43}$/.test(value)) throw invalid();
  return `oidc:session:${digest(value)}`;
}

@Injectable()
export class BrowserSessionService {
  constructor(
    @InjectRedis() private readonly redis: Redis,
    private readonly oidc: OidcAuthService,
    private readonly jwt: JwtStrategy,
    private readonly users: UsersService
  ) {}

  private assertSameLogin(previous: SessionRecord, sub: string, issuer: string, sid?: string): void {
    if (previous.profile.sub !== sub || previous.profile.iss !== issuer ||
      (previous.providerSid && previous.providerSid !== sid)) throw invalid();
  }

  private async build(
    tokens: LoginExchange, request: RequestWithRequestId, previous?: SessionRecord
  ): Promise<SessionRecord> {
    const claims = await this.jwt.verifySessionToken(tokens.access_token, request);
    const {
      sub, iss, iat, exp, sid
    } = claims;
    if (!iss || !sub || !iat || !exp) throw invalid();
    if (previous) this.assertSameLogin(previous, sub, iss, sid);
    const principal = await this.jwt.validate(claims);
    const account = await this.users.sessionAccount(iss, sub);
    if (!account || principal.id !== account.id ||
      (previous && (previous.userId !== account.id || previous.version !== account.sessionVersion))) throw invalid();
    const roles = hasSystemAdmin(account) ? ['admin'] : [];
    return {
      access: tokens.access_token,
      refresh: tokens.refresh_token ?? previous?.refresh,
      providerSid: sid,
      userId: account.id,
      version: account.sessionVersion ?? 0,
      revision: previous?.revision ?? randomBytes(16).toString('base64url'),
      profile: {
        sub,
        iss,
        preferred_username: account.username,
        given_name: claims.given_name,
        family_name: claims.family_name,
        email: claims.email,
        iat,
        exp: Math.min(exp, iat + ADMIN_VALIDITY_SECONDS),
        realm_access: { roles }
      }
    };
  }

  async open(tokens: LoginExchange, request: RequestWithRequestId, response: Response): Promise<BrowserSession> {
    assertBrowserRequest(request);
    const session = await this.build(tokens, request);
    const secret = randomBytes(32).toString('base64url');
    const old = request.get('X-Previous-Login');
    if (old) await this.discard(old, request, response);
    await this.redis.set(`oidc:session:${digest(secret)}`, JSON.stringify(session), 'EX', ttl);
    response.cookie(cookieName(session.revision), secret, cookieOptions);
    return { revision: session.revision, profile: session.profile, accountActionResult: tokens.accountActionResult };
  }

  private async current(key: string, revision: string): Promise<SessionRecord> {
    const raw = await this.redis.get(key);
    if (!raw) throw invalid();
    const session: SessionRecord = JSON.parse(raw);
    if (session.revision !== revision || session.profile.iss !== this.oidc.getIssuer()) throw invalid();
    const account = await this.users.sessionAccount(session.profile.iss, session.profile.sub);
    if (!account || account.id !== session.userId || account.sessionVersion !== session.version ||
      (session.providerSid && await this.redis.exists(this.revocationKey(session.providerSid)))) {
      await this.redis.del(key);
      throw invalid();
    }
    return session;
  }

  async authenticate(request: RequestWithRequestId, revision: string): Promise<SessionRecord> {
    assertBrowserRequest(request);
    const key = sessionKey(request, revision);
    const session = await this.current(key, revision);
    if (session.profile.exp * 1000 <= Date.now()) throw invalid();
    return session;
  }

  private async publicSession(session: SessionRecord): Promise<BrowserSession> {
    const { iss, sub } = session.profile;
    const user = await this.users.sessionAccount(iss, sub);
    if (!user || user.id !== session.userId || user.sessionVersion !== session.version) throw invalid();
    const roles = hasSystemAdmin(user) ? ['admin'] : [];
    return { revision: session.revision, profile: { ...session.profile, realm_access: { roles } } };
  }

  async resume(request: RequestWithRequestId, revision: string, checkProvider: boolean): Promise<BrowserSession> {
    assertBrowserRequest(request);
    const key = sessionKey(request, revision);
    const current = await this.current(key, revision);
    const { exp, iat } = current.profile;
    const renew = exp - Math.min(30, (exp - iat) / 10) <= Date.now() / 1000;
    try {
      if (!renew && checkProvider) {
        const profile = await this.oidc.getUserInfo(current.access, request.requestId);
        if (profile.sub !== current.profile.sub) throw invalid();
      }
      const session = renew ? await this.renew(key, current, request) : current;
      return await this.publicSession(session);
    } catch (error) {
      if (error instanceof AuthFailureException && error.code === 'session-invalid') {
        await this.redis.eval('if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end',
          1,
          key,
          JSON.stringify(current));
      }
      throw error;
    }
  }

  private async renew(key: string, previous: SessionRecord, request: RequestWithRequestId): Promise<SessionRecord> {
    if (!previous.refresh) throw invalid();
    const lock = `${key}:renew`;
    const owner = randomBytes(16).toString('hex');
    // Serialize refresh-token rotation across tabs and API replicas.
    for (let attempt = 0; attempt < 160; attempt++) {
      if (await this.redis.set(lock, owner, 'PX', 20000, 'NX')) {
        try {
          const latest = await this.current(key, previous.revision);
          if (latest.access !== previous.access) return latest;
          const tokens = await this.oidc.refreshToken(previous.refresh, request.requestId);
          const next = await this.build(tokens, request, previous);
          const stored = await this.redis.eval(
            'if redis.call("GET", KEYS[1]) == ARGV[1] and redis.call("GET", KEYS[2]) == ARGV[2] then ' +
            'return redis.call("SET", KEYS[1], ARGV[3], "KEEPTTL") end',
            2,
            key,
            lock,
            JSON.stringify(previous),
            owner,
            JSON.stringify(next)
          );
          if (!stored) throw invalid();
          return next;
        } finally {
          await this.redis.eval('if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end', 1, lock, owner);
        }
      }
      await delay(100);
    }
    throw new ServiceUnavailableException();
  }

  private async discard(revision: string, request: RequestWithRequestId, response: Response): Promise<SessionRecord | null> {
    const name = cookieName(revision);
    response.clearCookie(name, cookieOptions);
    let key: string;
    try { key = sessionKey(request, revision); } catch { return null; }
    const raw = await this.redis.getdel(key);
    return raw ? JSON.parse(raw) : null;
  }

  async expire(request: RequestWithRequestId, response: Response, revision: string): Promise<void> {
    assertBrowserRequest(request);
    await this.discard(revision, request, response);
  }

  async logout(request: RequestWithRequestId, response: Response, revision: string): Promise<{ providerLogout: boolean }> {
    assertBrowserRequest(request);
    const session = await this.discard(revision, request, response);
    if (!session?.refresh) return { providerLogout: false };
    try {
      await this.oidc.logoutWithRefreshToken(session.refresh);
      return { providerLogout: true };
    } catch {
      return { providerLogout: false };
    }
  }

  private revocationKey(sid: string): string {
    return `oidc:revoked:${digest(sid)}`;
  }

  async revokeProviderSession(sid: string): Promise<void> {
    await this.redis.set(this.revocationKey(sid), '1', 'EX', ttl);
  }
}
