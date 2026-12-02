export interface OidcRoleClaims {
  realm_access?: { roles?: string[] };
  resource_access?: Record<string, { roles?: string[] }>;
}

const adminRoles = new Set(['admin', 'system-admin', 'sys-admin', 'administrator']);

export function hasOidcAdminRole(claims: OidcRoleClaims, clientId?: string): boolean {
  const roleLists = [claims.realm_access?.roles, clientId && claims.resource_access?.[clientId]?.roles];
  return roleLists.some(roles => Array.isArray(roles) &&
    roles.some(role => typeof role === 'string' && adminRoles.has(role.trim().toLowerCase())));
}
