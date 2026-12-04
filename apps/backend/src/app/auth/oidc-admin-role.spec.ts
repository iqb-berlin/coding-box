import { hasOidcAdminRole } from './oidc-admin-role';

describe('OIDC administrator roles', () => {
  it.each(['admin', 'System-Admin', ' SYS-ADMIN ', 'administrator'])('accepts %s from the realm or configured client', role => {
    expect(hasOidcAdminRole({ realm_access: { roles: [role] } }, 'box')).toBe(true);
    expect(hasOidcAdminRole({ resource_access: { box: { roles: [role] } } }, 'box')).toBe(true);
    expect(hasOidcAdminRole({ resource_access: { other: { roles: [role] } } }, 'box')).toBe(false);
  });
});
