const workspaceId = 5;
const directLink = `/#/test-person-coding/${workspaceId}`;
const codingRoot = `/workspace-admin/${workspaceId}/coding`;

describe('Autocoding access through the direct link', () => {
  beforeEach(() => {
    cy.mockKeycloakAuthentication('e2e-user', []);
    cy.intercept('GET', '**/api/admin/workspace/*/coding/groups/stats', {
      body: [{ groupName: 'Testgruppe', testPersonCount: 1, responsesToCode: 1 }]
    }).as('autocodingGroups');
    cy.intercept('GET', '**/api/admin/workspace/*/coding/jobs', {
      body: [{ jobId: 'failed-job', status: 'failed', progress: 5, autoCoderRun: 1 }]
    }).as('autocodingJobs');
    cy.intercept('POST', '**/api/admin/workspace/*/coding', {
      statusCode: 201,
      body: { jobId: 'new-job', totalResponses: 0, statusCounts: {} }
    }).as('startAutocoding');
  });

  for (const role of [
    { level: 1, destination: 'my-jobs' },
    { level: 2, destination: 'statistics' }
  ]) {
    it(`redirects access level ${role.level} without loading the autocoding controls`, () => {
      cy.stubWorkspace({ workspaceId, isAdmin: false, accessLevel: role.level });
      cy.visit(directLink);
      cy.wait('@authData');
      cy.location('hash').should('eq', `#${codingRoot}/${role.destination}`);
      cy.get('coding-box-test-person-coding').should('not.exist');
      cy.get('@autocodingGroups.all').should('have.length', 0);
      cy.get('@autocodingJobs.all').should('have.length', 0);
      cy.get('@startAutocoding.all').should('have.length', 0);
    });
  }

  for (const role of [
    { name: 'study manager', isAdmin: false, accessLevel: 3 },
    { name: 'system administrator without a workspace role', isAdmin: true }
  ]) {
    it(`offers start and restart in the linked workspace for a ${role.name}`, () => {
      cy.stubWorkspace({ workspaceId, isAdmin: role.isAdmin, accessLevel: role.accessLevel });
      cy.visit(directLink);
      cy.wait('@authData');
      cy.location('hash').should('eq', `#${codingRoot}/autocoding`);
      cy.wait('@autocodingGroups').its('request.url').should('include', `/workspace/${workspaceId}/coding/groups/stats`);
      cy.wait('@autocodingJobs').its('request.url').should('include', `/workspace/${workspaceId}/coding/jobs`);
      cy.get('coding-box-test-person-coding').within(() => {
        cy.contains('button', 'Alle Testgruppen kodieren').should('be.enabled');
        cy.contains('tr', 'failed-job').find('button[aria-label="Auftrag neu starten"]').should('be.enabled');
      });
    });
  }

  it('uses the newly linked workspace when an administrator opens a second direct link', () => {
    cy.stubWorkspace({ workspaceId, isAdmin: true });
    cy.intercept('GET', '**/api/admin/users/access/6', { body: [] });
    cy.intercept('GET', '**/api/wsg-admin/workspace/6/coding-job*', {
      body: { data: [], total: 0, page: 1, limit: 1 }
    });
    cy.intercept('GET', '**/api/workspace/6/settings/auth-session-idle-timeout-minutes', { body: 30 });
    cy.intercept('GET', '**/api/admin/workspace/6/coding/groups/stats', {
      body: [{ groupName: 'Andere Testgruppe', testPersonCount: 1, responsesToCode: 1 }]
    }).as('otherWorkspaceGroups');
    cy.intercept('GET', '**/api/admin/workspace/6/coding/job/new-job', {
      body: { status: 'processing', progress: 10 }
    });

    cy.visit(directLink);
    cy.wait('@authData');
    cy.wait('@autocodingGroups');
    cy.window().then(window => { window.location.hash = '/test-person-coding/6'; });
    cy.location('hash').should('eq', '#/workspace-admin/6/coding/autocoding');
    cy.wait('@otherWorkspaceGroups');
    cy.contains('button', 'Alle auswählen').should('be.enabled');
    cy.contains('button', 'Alle Testgruppen kodieren').click();
    cy.wait('@startAutocoding').its('request').should(request => {
      expect(request.url).to.include('/workspace/6/coding');
      expect(request.body).to.deep.equal({ selection: { groupNames: ['Andere Testgruppe'] }, autoCoderRun: 1 });
    });
  });
});
