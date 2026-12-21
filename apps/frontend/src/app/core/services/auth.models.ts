export type { BrowserSession as AuthExchangeResponse } from '../../../../../../api-dto/browser-session';

export interface UserProfile {
  id?: string;
  username?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
}

export interface DecodedToken {
  sub?: string;
  iss?: string;
  email?: string;
  preferred_username?: string;
  given_name?: string;
  family_name?: string;
  realm_access?: {
    roles: string[];
  };
  exp?: number;
  iat?: number;
}
