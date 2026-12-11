export const ACCOUNT_ACTIONS = ['UPDATE_PROFILE', 'UPDATE_PASSWORD', 'CONFIGURE_TOTP'] as const;
export type AccountAction = typeof ACCOUNT_ACTIONS[number];

export interface AccountActionResult {
  action: AccountAction;
  status: 'success' | 'cancelled';
}
