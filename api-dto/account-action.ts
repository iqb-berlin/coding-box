export const ACCOUNT_ACTIONS = ['UPDATE_PROFILE', 'UPDATE_PASSWORD', 'CONFIGURE_TOTP'] as const;
export type AccountAction = typeof ACCOUNT_ACTIONS[number] | `delete_credential:${string}`;

// Keycloak uses UUID-shaped identifiers without guaranteeing an RFC version nibble.
export function isKeycloakId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

export function isAccountAction(value: unknown): value is AccountAction {
  if (typeof value !== 'string') return false;
  if (ACCOUNT_ACTIONS.some(action => action === value)) return true;
  const prefix = 'delete_credential:';
  if (!value.startsWith(prefix)) return false;
  const id = value.slice(prefix.length);
  return id === 'otp-id' || isKeycloakId(id);
}

export interface AccountActionResult {
  action: AccountAction;
  status: 'success' | 'cancelled' | 'error';
}
