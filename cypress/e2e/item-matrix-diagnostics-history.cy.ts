describe('saved item matrix diagnoses', () => {
  it('opens a saved diagnosis and downloads all cells after the job is gone', () => {
    cy.viewport(390, 600);
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    const archiveId = '11111111-1111-4111-8111-111111111111';
    const base = '**/api/admin/workspace/5/coding/export/item-matrix-diagnostics';
    cy.intercept('GET', base, { body: [{ archiveId, jobId: 'deleted-job',
      createdAt: 1000, total: 5480, version: 'v2', matrixValue: 'score', missingsProfileId: 4 }] }).as('archives');
    cy.intercept('GET', `${base}/${archiveId}`, { body: { total: 5480, sampleLimit: 20, groups: [] } }).as('diagnosis');
    cy.intercept('GET', `${base}/${archiveId}/download`, {
      headers: { 'content-type': 'text/csv' }, body: 'zeile;spalte;person_login\r\n2;5;login-1\r\n'
    }).as('cells');
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(window => { window.location.hash = '/workspace-admin/5/export'; });
    cy.get('[data-cy="toggle-saved-diagnostics"]').should('have.attr', 'aria-expanded', 'false');
    cy.get('[data-cy="start-export"]').then(button => {
      cy.get('[data-cy="toggle-saved-diagnostics"]').should(header => {
        expect(header[0].getBoundingClientRect().top).to.be.at.least(button[0].getBoundingClientRect().bottom);
      });
    });
    cy.get('[data-cy="toggle-saved-diagnostics"]').click();
    cy.wait('@archives');
    cy.get('coding-box-item-matrix-diagnostics-history tbody').should('contain.text', 'Score');
    cy.get('[data-cy="download-saved-diagnostics"]').scrollIntoView().should('be.visible');
    cy.get('coding-box-item-matrix-diagnostics-history table').should(table => {
      expect(table[0].getBoundingClientRect().right).to.be.at.most(390);
    });
    cy.get('[data-cy="open-saved-diagnostics"]').click();
    cy.wait('@diagnosis');
    cy.get('[data-cy="item-matrix-full-diagnostics-download"]').click();
    cy.wait('@cells');
    cy.readFile(`cypress/downloads/Itemdatensatz-Diagnose-${archiveId}.csv`).should('contain', '2;5;login-1');
  });
});
