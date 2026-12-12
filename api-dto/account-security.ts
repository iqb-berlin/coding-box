export interface AccountAuthenticator {
  id: string;
  name: string;
  removable: boolean;
}

export interface AccountSession {
  id: string;
  browser: string;
  os: string;
  lastAccess: number;
  current: boolean;
}

export interface AccountSecurity {
  authenticators: AccountAuthenticator[];
  sessions: AccountSession[];
}
