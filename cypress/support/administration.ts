export function openAdministration() {
  cy.mockKeycloakAuthentication();
  cy.stubWorkspace({ workspaceId: 5, isAdmin: true, accessLevel: 3 });
  cy.intercept('GET', '**/api/admin/users/full', { body: [{ id: 7, username: 'testkonto', isAdmin: false }] });
  cy.intercept('GET', '**/api/admin/users/7/workspaces', { body: [5] });
  cy.intercept('GET', '**/api/admin/workspace', {
    body: { data: [{ id: 5, name: 'E2E Workspace' }], total: 1, page: 1, limit: 20 }
  });
  cy.intercept('GET', '**/api/admin/testcenter/instances', { body: [] });
  cy.intercept('GET', '**/api/admin/content-pool/settings', { body: { enabled: false } });
  cy.intercept('GET', '**/api/admin/database/export/sqlite/available', { body: { available: false } });
  cy.intercept('GET', '**/api/admin/system-notifications', { body: [] });
  cy.visit('/');
  cy.wait('@authData');
}

export function navigate(path: string) {
  cy.window().then(win => { win.location.hash = path; });
  cy.get('nav .active-link').should('have.attr', 'href').and('include', path);
  cy.document().then(doc => doc.fonts.ready);
}
