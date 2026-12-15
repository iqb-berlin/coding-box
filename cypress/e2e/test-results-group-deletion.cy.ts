// Browser flow with a paginated API fixture; PostgreSQL expansion is covered in
// group-deletion.postgres.spec.ts using the production service and real queries.
describe('test-result group deletion over multiple pages', () => {
  it('clears page selections and submits the filter after previewing whole groups', () => {
    let rows = Array.from({ length: 130 }, (_, index) => ({
      id: index + 1,
      code: [0, 65].includes(index) ? 'needle' : `P${index + 1}`,
      login: 'login',
      group: index < 65 ? 'G1' : 'G2',
      uploaded_at: '2026-01-01T00:00:00Z'
    }));
    let previewRequest: { scope: string; searchText?: string; groups?: string[] };
    const preview = (request: typeof previewRequest) => {
      const searchText = request.searchText || '';
      const matches = rows.filter(row =>
        [row.code, row.group, row.login].some(value => value.includes(searchText)));
      const groups = request.scope === 'groups' ? request.groups || [] : [...new Set(matches.map(row => row.group))];
      const targets = request.scope === 'filteredPersons' ? matches : rows.filter(row => groups.includes(row.group));
      return {
        scope: request.scope, label: 'Berücksichtigte Mitglieder der Testgruppen mit Filtertreffern',
        persons: targets.length, groups: [...new Set(targets.map(row => row.group))],
        booklets: 0, units: 0, responses: 0, bookletNames: [], unitNames: [], warnings: []
      };
    };
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/5/results/export/jobs', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/overview', request => request.reply({ body: {
      testPersons: rows.length, testGroups: rows.length ? 2 : 0,
      uniqueBooklets: 0, uniqueUnits: 0, uniqueResponses: 0,
      responseStatusCounts: {}, sessionBrowserCounts: {}, sessionOsCounts: {}, sessionScreenCounts: {}
    } })).as('overview');
    cy.intercept('GET', /\/api\/admin\/workspace\/5\/test-results\/\?/, request => {
      const url = new URL(request.url);
      const page = Number(url.searchParams.get('page'));
      expect(page).to.be.at.least(1);
      const limit = Number(url.searchParams.get('limit'));
      const search = url.searchParams.get('searchText') || '';
      const matches = rows.filter(row => [row.code, row.group, row.login].some(value => value.includes(search)));
      request.reply({ data: matches.slice((page - 1) * limit, page * limit), total: matches.length });
    }).as('persons');
    cy.intercept('POST', '**/api/admin/workspace/5/test-results/delete-preview', request => {
      previewRequest = request.body;
      request.reply(preview(request.body));
    }).as('preview');
    cy.intercept('POST', '**/api/admin/workspace/5/test-results/delete-jobs', request => {
      expect(request.body).to.deep.equal(previewRequest);
      expect(request.body).to.deep.equal({ scope: 'filteredGroups', searchText: 'needle' });
      rows = [];
      request.reply({ id: 1028, status: 'pending', progress: 0 });
    }).as('delete');
    cy.intercept('GET', '**/api/admin/workspace/5/validation-tasks/1028', {
      body: { id: 1028, status: 'completed', progress: 100 }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/validation-tasks/1028/results', {
      body: { deletedTargetCount: 130 }
    });

    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/test-results'; });
    cy.wait('@overview');
    cy.wait('@persons').its('request.query.page').should('equal', '1');
    cy.get('.persons-table mat-row').should('have.length', 50);
    cy.get('.persons-table mat-checkbox').should('not.exist');
    cy.get('.delete-mode-toggle').click();
    cy.get('.preview-persons').should('be.disabled');
    cy.contains('mat-radio-button', 'Alle berücksichtigten Personen im Arbeitsbereich (130)').click();
    cy.get('.preview-actions').should('contain.text', 'Ausgeschlossene Personen bleiben erhalten');
    cy.intercept({ method: 'POST', url: '**/api/admin/workspace/5/test-results/delete-preview', times: 1 }, {
      statusCode: 500, body: { message: 'Internal server error' }
    }).as('failedPreview');
    cy.get('.preview-persons').click();
    cy.wait('@failedPreview');
    cy.get('.delete-progress-container').scrollIntoView().should('be.visible')
      .and('contain.text', 'Die Löschvorschau konnte nicht berechnet werden.');
    cy.contains('Backend nicht verfügbar').should('not.exist');
    cy.get('coding-box-test-results-delete-preview-dialog').should('not.exist');
    cy.contains('button', 'Neue Löschvorschau').click();
    cy.wait('@preview').its('request.body.scope').should('equal', 'filteredPersons');
    cy.contains('button', 'Löschung starten').should('be.disabled');
    cy.contains('coding-box-test-results-delete-preview-dialog button', 'Abbrechen').click();
    cy.get('@delete.all').should('have.length', 0);

    cy.contains('mat-radio-button', 'Auf dieser Seite markiert').click();
    cy.get('.persons-table mat-header-cell input[type=checkbox]').check({ force: true }).should('be.checked');
    cy.contains('mat-radio-button', 'Ganze Gruppen dieser Personen').click();
    cy.get('.preview-actions').should('contain.text', 'alle berücksichtigten Gruppenmitglieder')
      .and('contain.text', 'Ausgeschlossene Personen und Personen ohne Gruppe bleiben erhalten');
    cy.get('.preview-persons').click();
    cy.wait('@preview').its('request.body').should('deep.equal', { scope: 'groups', groups: ['G1'] });
    cy.get('coding-box-test-results-delete-preview-dialog').contains('.metric', 'Testpersonen').should('contain.text', '65');
    cy.contains('coding-box-test-results-delete-preview-dialog button', 'Abbrechen').click();
    cy.get('coding-box-test-results-delete-preview-dialog').should('not.exist');

    cy.get('.mat-mdc-paginator-navigation-next').click({ scrollBehavior: 'center' });
    cy.wait('@persons').its('request.query.page').should('equal', '2');
    cy.get('.persons-table mat-row').first().should('contain.text', 'P51');
    cy.get('.persons-table mat-header-cell input[type=checkbox]').should('not.be.checked');
    cy.get('.persons-table mat-cell input[type=checkbox]:checked').should('have.length', 0);
    cy.get('.search-input').type('G1');
    cy.wait('@persons').its('request.query').should('include', { page: '1', searchText: 'G1' });
    cy.get('.mat-mdc-paginator-navigation-next').click({ scrollBehavior: 'center' });
    cy.wait('@persons').its('request.query').should('include', { page: '2', searchText: 'G1' });
    cy.get('.persons-table mat-row').should('have.length', 15);
    cy.get('.search-input').should('have.value', 'G1');
    cy.get('.persons-table mat-header-cell input[type=checkbox]').check({ force: true });
    cy.get('.search-input').clear().type('needle');
    cy.wait('@persons').its('request.query').should('include', { page: '1', searchText: 'needle' });
    cy.get('.persons-table mat-row').should('have.length', 2);
    cy.get('.persons-table mat-header-cell input[type=checkbox]').should('not.be.checked');
    cy.get('.preview-persons').should('be.disabled');
    cy.get('.search-input').type('x{backspace}');
    cy.contains('mat-radio-button', 'Alle Treffer auf allen Seiten (2)').click();
    cy.get('.persons-table mat-row input[type=checkbox]').first().should('be.disabled').and('be.checked');
    cy.get('.preview-persons').click();
    cy.wait('@preview').its('request.body').should('deep.equal', { scope: 'filteredPersons', searchText: 'needle' });
    cy.get('coding-box-test-results-delete-preview-dialog').contains('.metric', 'Testpersonen').find('.metric-value').should('have.text', '2');
    cy.contains('coding-box-test-results-delete-preview-dialog button', 'Abbrechen').click();
    cy.contains('mat-radio-button', 'Ganze Gruppen dieser Personen').click();
    cy.get('.preview-persons').click();
    cy.wait('@preview');
    cy.get('coding-box-test-results-delete-preview-dialog').within(() => {
      cy.get('.warning-panel').should('contain.text', 'Trefferliste: 2').and('contain.text', 'Betroffene Personen insgesamt: 130');
      cy.contains('.metric', 'Testpersonen').should('contain.text', '130');
      cy.contains('.detail-label', 'Testgruppen (2)').should('be.visible');
      cy.contains('button', 'Löschung starten').should('be.disabled');
      cy.get('input[type=checkbox]').check({ force: true });
      cy.contains('button', 'Löschung starten').click();
    });
    cy.wait('@delete');
    cy.get('.delete-options').should('not.exist');
    cy.get('.persons-table mat-row').should('have.length', 0);
    cy.contains('Löschung abgeschlossen: 130 Datensätze verarbeitet.').should('be.visible');
  });
});
