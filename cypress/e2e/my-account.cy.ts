describe('My account in a workspace', () => {
  const workspaceId = 12;
  const route = '/workspace-admin/12/coding/my-jobs?filter=open';
  const identity = 'account-user';
  const token = (firstName: string) => {
    const claims = {
      sub: identity, preferred_username: identity, given_name: firstName,
      exp: Math.floor(Date.now() / 1000) + 3600, realm_access: { roles: ['admin'] }
    };
    const payload = Cypress.Buffer.from(JSON.stringify(claims)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `header.${payload}.signature`;
  };

  function openAccount() {
    cy.get('coding-box-user-menu > button').click();
    cy.contains('[role="menuitem"]', 'Mein Konto').click();
    cy.get('mat-dialog-container').should('be.visible');
  }

  beforeEach(() => {
    cy.stubWorkspace({ workspaceId, identity });
    cy.intercept('POST', '**/api/auth/validate', { body: { sub: identity, given_name: 'Geändert' } });
    cy.visit(`/#${route}`, { onBeforeLoad(win) {
      win.localStorage.setItem('auth_token', token('Vorher'));
      win.localStorage.setItem('refresh_token', 'session');
    } });
    cy.get('coding-box-my-coding-jobs').should('be.visible');
    openAccount();
  });

  it('returns from a profile update to the same workspace and shows the updated profile', () => {
    cy.intercept('GET', '**/assets/i18n/de.json*', req => {
      req.continue(response => response.setDelay(750));
    });
    cy.intercept('GET', '**/api/auth/login?*', req => {
      const url = new URL(req.url);
      expect(url.searchParams.get('account_action')).to.equal('UPDATE_PROFILE');
      const redirect = new URL(url.searchParams.get('redirect_uri')!);
      expect(redirect.hash).to.equal(`#${route}`);
      redirect.searchParams.set('auth_code', 'account-exchange');
      req.redirect(redirect.href);
    });
    cy.intercept('POST', '**/api/auth/exchange', req => {
      expect(req.body.browser_verifier).to.have.length(43);
      req.reply({ access_token: token('Geändert'), refresh_token: 'updated-session', accountActionResult: { action: 'UPDATE_PROFILE', status: 'success' } });
    }).as('accountExchange');
    cy.contains('button', 'Profildaten ändern').click();
    cy.wait('@accountExchange');
    cy.get('mat-snack-bar-container').should('contain.text', 'Profildaten geändert.');
    cy.location('hash').should('equal', `#${route}`);
    cy.get('coding-box-my-coding-jobs').should('be.visible');
    openAccount();
    cy.get('mat-dialog-container dd').should('contain.text', 'Geändert');
  });

  it('shows login when the provider rejects the returning tab’s session', () => {
    cy.intercept('POST', '**/api/auth/validate', { statusCode: 401 }).as('sessionCheck');
    cy.intercept('POST', '**/api/auth/refresh', { statusCode: 401 });
    cy.window().then(win => win.dispatchEvent(new Event('focus')));
    cy.wait('@sessionCheck');
    cy.get('.login-button').should('be.visible');
    cy.get('coding-box-my-coding-jobs, mat-dialog-container').should('not.exist');
  });
});
