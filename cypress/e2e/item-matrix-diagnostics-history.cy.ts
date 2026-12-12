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
    const download = '[data-cy="download-saved-diagnostics"]';
    // The response can arrive while the panel still clips the bottom of the table.
    cy.get(download).should(button => {
      const panel = button.closest('mat-expansion-panel')[0];
      expect(button[0].getBoundingClientRect().bottom).to.be.at.most(panel.getBoundingClientRect().bottom);
    });
    cy.get(download).scrollIntoView();
    cy.get(download).should('be.visible');
    cy.get('coding-box-item-matrix-diagnostics-history table').should(table => {
      expect(table[0].getBoundingClientRect().right).to.be.at.most(390);
    });
    cy.get('[data-cy="open-saved-diagnostics"]').click();
    cy.wait('@diagnosis');
    cy.get('[data-cy="item-matrix-full-diagnostics-download"]').click();
    cy.wait('@cells');
    cy.readFile(`cypress/downloads/Itemdatensatz-Diagnose-${archiveId}.csv`).should('contain', '2;5;login-1');
  });

  it('keeps page two and completes a pending download across reopening and refreshing', () => {
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    const base = '**/api/admin/workspace/5/coding/export/item-matrix-diagnostics';
    const run = Date.now();
    const entries = Array.from({ length: 12 }, (_, index) => ({
      archiveId: `${run}-${index}`, jobId: String(index), createdAt: run - index * 1000,
      total: index + 1, version: 'v2', matrixValue: 'score', missingsProfileId: 4
    }));
    const { archiveId } = entries[10];
    const toggle = '[data-cy="toggle-saved-diagnostics"]';
    const downloads = '[data-cy="download-saved-diagnostics"]';
    let gateId = '';
    let started = false;
    cy.intercept('GET', base, { body: entries }).as('archives');
    cy.task<{ id: string; url: string }>('deferred:create', {
      headers: { 'content-type': 'text/csv' }, body: 'zeile;spalte\n2;5'
    }).then(gate => {
      gateId = gate.id;
      cy.intercept('GET', `${base}/${archiveId}/download`, request => {
        started = true;
        request.url = gate.url;
        request.continue();
      }).as('csv');
    });
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(window => { window.location.hash = '/workspace-admin/5/export'; });
    cy.get(toggle).click();
    cy.wait('@archives');
    cy.get('.mat-mdc-paginator-navigation-next').click();
    cy.get(downloads).should('have.length', 2).first().click();
    cy.wrap(null).should(() => { expect(started).to.equal(true); });
    cy.get(toggle).click();
    cy.get(toggle).click();
    cy.get(downloads).should('have.length', 2).first().should('be.visible');
    cy.get('@archives.all').should('have.length', 1);
    cy.get('[data-cy="load-saved-diagnostics"]').click();
    cy.wait('@archives');
    cy.get(downloads).should('have.length', 2);
    cy.then(() => cy.task('deferred:release', gateId));
    cy.wait('@csv');
    cy.readFile(`cypress/downloads/Itemdatensatz-Diagnose-${archiveId}.csv`).should('contain', '2;5');
  });
});
