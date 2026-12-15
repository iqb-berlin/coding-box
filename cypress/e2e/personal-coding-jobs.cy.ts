describe('Personal coding jobs across workspaces', () => {
  it('uses the signed-in memberships and loads one request per page with stable totals', () => {
    const workspaces = Array.from({ length: 30 }, (_, index) => ({
      id: index + 1, name: `Bereich ${index + 1}`, accessLevel: 1, canCode: true
    }));
    const jobs = Array.from({ length: 51 }, (_, index) => ({
      id: index + 1,
      workspace_id: index < 50 ? 1 : 30,
      name: `Kodierjob ${index + 1}`,
      status: 'pending',
      assignedCoders: [2],
      codedUnits: 0,
      totalUnits: 2,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    }));
    cy.mockKeycloakAuthentication('e2e-user', []);
    cy.stubWorkspace({ workspaceId: 1, isAdmin: false, accessLevel: 1 });
    cy.intercept('GET', '**/api/auth-data*', {
      body: { userId: 2, userName: 'e2e-user', isAdmin: false, workspaces }
    });
    cy.intercept('GET', '**/api/admin/users/access/*', { body: [] }).as('access');
    cy.intercept('GET', '**/api/wsg-admin/workspace/*/coding-job*', { body: { data: [], total: 0 } }).as('single');
    cy.intercept('GET', '**/api/wsg-admin/coding-jobs/mine*', request => {
      const params = new URL(request.url).searchParams;
      const page = Number(params.get('page'));
      const limit = Number(params.get('limit'));
      expect(params.get('workspaceIds')).to.equal(workspaces.map(ws => ws.id).join(','));
      expect(limit).to.equal(50);
      request.reply({
        page,
        limit,
        data: jobs.slice((page - 1) * limit, page * limit),
        total: jobs.length,
        summary: { codedUnits: 0, totalUnits: 102, completedJobs: 0, incompleteJobs: 51 }
      });
    }).as('personal');

    cy.visit('/');
    cy.wait('@personal').its('request.query.page').should('equal', '1');
    cy.get('.coding-jobs-table mat-row').should('have.length', 50);
    cy.contains('.stats-row', '0 von 102').should('be.visible');
    cy.get('.mat-mdc-paginator-navigation-next').click();
    cy.wait('@personal').its('request.query.page').should('equal', '2');
    cy.get('.coding-jobs-table mat-row').should('have.length', 1).and('contain.text', 'Kodierjob 51');
    cy.contains('.stats-row', '0 von 102').should('exist');
    cy.get('@personal.all').should('have.length', 2);
    cy.get('@access.all').should('have.length', 0);
    cy.get('@single.all').should('have.length', 0);
  });
});
