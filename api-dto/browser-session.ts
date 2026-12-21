import type { AccountActionResult } from './account-action';

export const SESSION_HEADER = 'X-Coding-Box-Revision';
export const BROWSER_HEADER = 'X-Coding-Box-Browser';

export interface BrowserSession {
  /** Public login generation for tab coordination. Never authenticates a request. */
  revision: string;
  profile: {
    sub: string;
    iss: string;
    preferred_username: string;
    given_name?: string;
    family_name?: string;
    email?: string;
    exp: number;
    iat: number;
    realm_access: { roles: string[] };
  };
  accountActionResult?: AccountActionResult;
}
