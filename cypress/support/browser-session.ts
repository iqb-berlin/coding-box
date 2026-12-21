export const activeLogin = 'coding-box-active-login';
export function browserSession(sub: string, revision = 'session', claims: Record<string, unknown> = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    revision,
    profile: { sub, iss: 'https://issuer.example', iat, exp: iat + 3600, preferred_username: sub, realm_access: { roles: ['admin'] }, ...claims }
  };
}

export function stubSession(sub: string, claims: Record<string, unknown> = {}) {
  cy.intercept('POST', '**/api/auth/session', req => {
    expect(req.headers['x-coding-box-browser']).to.equal('1');
    req.reply(browserSession(sub, String(req.headers['x-previous-login']), claims));
  });
}

export function sessionHeaders(revision: string) {
  return { 'X-Coding-Box-Browser': '1', 'X-Coding-Box-Revision': revision, 'Sec-Fetch-Site': 'same-origin' };
}
