describe('Kodierbox App E2E', () => {
  beforeEach(() => {
    cy.intercept('GET', '**/realms/coding-box/protocol/openid-connect/auth*', request => {
      const url = new URL(request.url);
      const redirectUri = url.searchParams.get('redirect_uri') || '';
      const state = url.searchParams.get('state') || '';
      request.redirect(`${redirectUri}#error=login_required&state=${state}`, 302);
    });
    cy.intercept('GET', '**/api/admin/logo/settings', { statusCode: 404, body: {} });
    cy.intercept('GET', '**/api/system-notifications/active', { body: [] });
    cy.intercept('GET', '**/api/legal-notice', {
      body: { html: '<p>Datenschutz dieser Instanz</p>', isDefault: false, imprintUrl: 'https://example.org/impressum' }
    });
    cy.visit('/');
    cy.get('coding-box-home').should('be.visible');
  });

  it('should display the landing page structure', () => {
    cy.window().should('not.have.property', 'Zone');
    cy.get('coding-box-home').should('exist');
    cy.get('.app').should('have.class', 'app--home');
    cy.get('coding-box-app-info').should('exist').and('be.visible');
    cy.get('coding-box-user-workspaces-area').should('exist').and('be.visible');
  });

  it('offers the operator imprint and instance privacy text before login', () => {
    cy.get('footer nav a').should('have.text', 'Impressum').and('have.attr', 'href', 'https://example.org/impressum');
    cy.contains('footer button', 'Datenschutz').click();
    cy.contains('mat-dialog-content', 'Datenschutz dieser Instanz').should('be.visible');
    cy.contains('mat-dialog-actions button', 'Schließen').click();
    cy.get('mat-dialog-content').should('not.exist');
  });

  it('should display login button when not authenticated', () => {
    cy.get('.login-button').should('exist').and('be.visible');
    cy.contains('h2', 'Willkommen in der IQB-Kodierbox').should('be.visible');
    cy.contains('.login-description', 'Kodieraufträge verwalten und Ergebnisse auswerten').should('be.visible');
    cy.get('.app-header img').should('have.css', 'filter', 'brightness(0) invert(1)');
    cy.get('.reauthentication-hint').should('not.exist');
  });

  it('fits the signed-out start page in small portrait and landscape viewports', () => {
    cy.get('.login-button').should('be.visible');

    for (const [width, height] of [[320, 500], [667, 375]]) {
      cy.viewport(width, height);
      cy.get('.app-main').should($main => {
        const main = $main[0];
        expect(main.scrollHeight, `start page height at ${width}×${height}`).to.equal(main.clientHeight);
        expect(main.scrollWidth, `start page width at ${width}×${height}`).to.equal(main.clientWidth);
      });
      cy.document().its('documentElement.scrollHeight').should('eq', height);
    }
  });

  it('keeps sign-in reachable above the footer even when the welcome text wraps', () => {
    for (const width of [568, 320]) {
      cy.viewport(width, 320);
      cy.get('.login-button').scrollIntoView();
      cy.get('.login-button').should($button => {
        const footer = $button[0].ownerDocument.querySelector('footer')!;
        expect($button[0].getBoundingClientRect().bottom).to.be.at.most(footer.getBoundingClientRect().top);
      });
    }
    cy.intercept('GET', '**/api/auth/login*', { headers: { 'content-type': 'text/html' }, body: '<p>Login</p>' }).as('login');
    cy.get('.login-button').click();
    cy.wait('@login');
  });

  it('should redirect to home or login when accessing protected route without auth', () => {
    cy.window().then(win => { win.location.hash = '/coding'; });
    cy.location('hash').should('include', '/home');
    cy.location('hash').should('include', 'auth=login-required');
    cy.location('hash').should('include', 'returnUrl=%2Fcoding');
    cy.get('coding-box-my-coding-jobs').should('not.exist');
    cy.get('.login-button').should('be.visible').and('contain.text', 'Anmelden');
    cy.get('.reauthentication-hint').should('not.exist');
    cy.intercept('GET', '**/api/auth/login?*', {
      headers: { 'content-type': 'text/html' }, body: '<p>OIDC test login</p>'
    }).as('login');
    cy.get('.login-button').click();
    cy.wait('@login').then(({ request }) => {
      const redirect = new URL(request.url).searchParams.get('redirect_uri');
      expect(new URL(redirect || '').hash).to.equal('#/coding');
    });
  });
});

describe('Profile menu', () => {
  it('focuses the first action and supports arrow keys and Escape', () => {
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.visit('/');
    cy.wait('@authData');
    cy.get('.user-menu-trigger').focus();
    cy.focused().type('{enter}');
    cy.get('[role="menuitem"]').first().should('have.focus');
    cy.focused().type('{downarrow}');
    cy.contains('[role="menuitem"]', 'Abmelden').should('have.focus');
    cy.focused().type('{esc}');
    cy.get('.user-menu-trigger').should('have.focus');
  });
});

describe('Workspace selection in short landscape windows', () => {
  for (const withNotice of [false, true]) {
    it(`opens the only search result ${withNotice ? 'with' : 'without'} a system notice`, () => {
      cy.viewport(640, withNotice ? 360 : 300);
      cy.mockKeycloakAuthentication();
      cy.stubWorkspace({ workspaceId: 13 });
      cy.intercept('GET', '**/api/auth-data*', {
        body: {
          userId: 2, userName: 'e2e-user', isAdmin: true,
          workspaces: [
            ...Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: `Bereich ${i + 1}` })),
            { id: 13, name: 'VERA Deutsch' }
          ]
        }
      });
      if (withNotice) {
        cy.intercept('GET', '**/api/system-notifications/active', {
          body: [{ id: 1, title: 'Wartung', message: 'Die Kodierbox wird morgen aktualisiert.', severity: 'medium' }]
        });
      }

      cy.visit('/');
      if (withNotice) cy.contains('.system-notification', 'Wartung').should('be.visible');
      cy.get('footer').should($footer => {
        expect($footer[0].getBoundingClientRect().bottom).to.be.at.most($footer[0].ownerDocument.documentElement.clientHeight);
      });
      cy.get('input[type="search"]').type('vera');
      cy.get('.workspace-list a').should('have.length', 1).and('contain.text', 'VERA Deutsch').click();
      cy.location('hash').should('include', '/workspace-admin/13/');
    });
  }
});
