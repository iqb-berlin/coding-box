import { BadGatewayException, ForbiddenException, Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { isAxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import type { AccountSecurity, AccountSession } from '../../../../../../api-dto/account-security';
import { OidcAuthService } from './oidc-auth.service';

interface ProviderCredentials {
  type: string;
  removeable: boolean;
  userCredentialMetadatas: { credential: { id: string; userLabel?: string } }[];
}

interface ProviderDevice {
  os: string;
  sessions: { id: string; browser: string; lastAccess: number; current?: boolean }[];
}

@Injectable()
export class AccountSecurityService {
  constructor(private readonly http: HttpService, private readonly oidc: OidcAuthService) {}

  private async request<T>(authorization: string, method: 'GET' | 'DELETE', path: string): Promise<T> {
    const endpoint = this.oidc.getAccountApiEndpoint();
    try {
      const response = await firstValueFrom(this.http.request<T>({
        url: `${endpoint}/${path}`,
        method,
        headers: { Authorization: authorization, Accept: 'application/json' },
        timeout: 10000,
        maxRedirects: 0
      }));
      return response.data;
    } catch (error) {
      // A token can be valid for the Kodierbox but lack the account audience or roles.
      if (isAxiosError(error) && [401, 403].includes(error.response?.status ?? 0)) {
        throw new ForbiddenException('Account management is unavailable for this account');
      }
      throw new BadGatewayException('Account provider unavailable');
    }
  }

  private async sessions(authorization: string): Promise<AccountSession[]> {
    const devices = await this.request<ProviderDevice[]>(authorization, 'GET', 'sessions/devices');
    return devices.flatMap(device => device.sessions.map(session => ({
      id: session.id,
      os: device.os,
      browser: session.browser,
      lastAccess: session.lastAccess * 1000,
      current: session.current === true
    }))).sort((a, b) => Number(b.current) - Number(a.current) || b.lastAccess - a.lastAccess);
  }

  async list(authorization: string): Promise<AccountSecurity> {
    const [containers, sessions] = await Promise.all([
      this.request<ProviderCredentials[]>(authorization, 'GET', 'credentials'),
      this.sessions(authorization)
    ]);
    const authenticators = containers.filter(container => container.type === 'otp')
      .flatMap(container => container.userCredentialMetadatas.map(({ credential }) => ({
        id: credential.id, name: credential.userLabel || '', removable: container.removeable
      })));
    return { authenticators, sessions };
  }

  async endSession(authorization: string, id: string): Promise<boolean> {
    const sessions = await this.sessions(authorization);
    const target = sessions.find(session => session.id === id);
    if (!target) return false;
    if (target.current) {
      throw new ForbiddenException('Use logout to end the current session');
    }
    await this.request(authorization, 'DELETE', `sessions/${encodeURIComponent(id)}`);
    return true;
  }
}
