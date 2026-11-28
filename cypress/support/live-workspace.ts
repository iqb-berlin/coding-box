type LocalWorkspace = { workspaceId: number; username: string; password: string; keycloakUrl: string };

export function openFixturePage(task: 'external:setup' | 'workflows:setup', page: 'test-results' | 'test-files' | 'coding/manual') {
  return cy.task<LocalWorkspace>(task, null, { log: false, timeout: 180_000 }).then(setup => {
    cy.intercept('GET', '**/api/auth-data*').as('fixtureAuth');
    cy.visit('/');
    cy.get('.login-button').click();
    cy.origin(setup.keycloakUrl, { args: { username: setup.username, password: setup.password } }, credentials => {
      cy.get('#username').type(credentials.username);
      cy.get('#password').type(credentials.password, { log: false });
      cy.get('#kc-login').click();
    });
    cy.wait('@fixtureAuth', { log: false }).its('response.statusCode').should('be.oneOf', [200, 304]);
    cy.get('coding-box-home').should('be.visible');
    cy.window().then(win => { win.location.hash = `/workspace-admin/${setup.workspaceId}/${page}`; });
    return cy.wrap(setup.workspaceId);
  });
}

export function workspaceRequest(workspaceId: number, suffix: string) {
  return cy.window({ log: false }).then(win => cy.request({
    url: `/api/admin/workspace/${workspaceId}/${suffix}`,
    headers: { authorization: `Bearer ${win.localStorage.getItem('auth_token')}` },
    log: false
  }));
}

export const exactText = (value: string) => new RegExp(`^\\s*${Cypress._.escapeRegExp(value)}\\s*$`);
