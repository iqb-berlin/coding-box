import { BROWSER_HEADER, SESSION_HEADER } from '../../../../../../api-dto/browser-session';
import type { DecodedToken } from './auth.models';

export const ACTIVE_LOGIN = 'coding-box-active-login';

export function browserSessionHeaders(revision: string): Record<string, string> {
  return { [BROWSER_HEADER]: '1', [SESSION_HEADER]: revision };
}

export function recoveryOwner(user?: DecodedToken): string | undefined {
  return user?.iss && user.sub ? JSON.stringify([user.iss, user.sub]) : user?.sub;
}
