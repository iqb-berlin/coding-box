describe('Antwortwerte aus dem Kodierschema', () => {
  it('shows schema information for scalar and multiple answers and toggles missing alternatives', () => {
    cy.viewport(1400, 900);
    const frequencies = [
      { unitId: 1, variableId: 'ANIMALS', value: 'Hai', score: 1, code: 1, count: 2, percentage: 50, isFromSchema: true, schemaMatch: 'rule' },
      { unitId: 1, variableId: 'ANIMALS', value: 'Elefant', score: 0, code: 0, count: 1, percentage: 25, isFromSchema: true, schemaMatch: 'fallback' },
      { unitId: 1, variableId: 'ANIMALS', value: `${' '.repeat(500)}... [truncated 1000 chars, md5:test]`, isEmptyValue: true, count: 1, percentage: 25 },
      { unitId: 1, variableId: 'ANIMALS', value: 'Zebra', score: 0, code: 0, count: 0, percentage: 0, isFromSchema: true, schemaMatch: 'rule', isSchemaOnly: true }
    ];
    const choices = [
      { unitId: 1, variableId: 'CHOICES', value: 'value_3', code: 1, score: 1, count: 2, percentage: 50, schemaMatch: 'explicit' },
      { unitId: 1, variableId: 'CHOICES', value: 'value_2', count: 2, percentage: 50, schemaMatch: 'explicit' }
    ];
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/?*', { body: { data: [], total: 0 } });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/overview', {
      body: { testPersons: 1, testGroups: 1, uniqueBooklets: 1, uniqueUnits: 1, uniqueResponses: 4 }
    }).as('overview');
    cy.intercept('GET', '**/api/admin/workspace/5/results/export/jobs', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/variable-analysis/jobs', { body: [{
      id: 'job-1', type: 'variable-analysis', status: 'completed',
      created_at: '2026-10-29T12:00:00Z', updated_at: '2026-10-29T12:00:00Z'
    }] });
    cy.intercept('GET', '**/api/admin/workspace/5/variable-analysis/jobs/job-1/results/page?*', request => {
      request.reply({ body: {
        variableCombos: [
          { unitId: 1, unitName: 'Tiere', variableId: 'ANIMALS', totalCount: 4, validCount: 3, emptyCount: 1, distinctValueCount: 3 },
          { unitId: 1, unitName: 'Tiere', variableId: 'CHOICES', totalCount: 4, validCount: 4, emptyCount: 0, distinctValueCount: 2 }
        ],
        frequencies: {
          '1:ANIMALS': frequencies.filter(row => request.query.includeSchemaCodes === 'true' || row.count > 0),
          '1:CHOICES': choices
        },
        total: 2, unfilteredTotal: 2, page: 1, pageSize: 50, totalPages: 1
      } });
    }).as('answers');
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(window => { window.location.hash = '/workspace-admin/5/test-results'; });
    cy.wait('@overview');
    cy.contains('button', 'Antwortwertanalyse').click();
    cy.wait('@answers');

    cy.contains('tr', 'Hai').as('shark');
    cy.get('@shark').find('.schema-chip').should('have.text', 'Schema-Regel');
    cy.get('@shark').find('.mat-column-code').should('contain.text', '1');
    cy.get('@shark').find('.mat-column-score').should('contain.text', '1');
    cy.get('@shark').find('.mat-column-count').should('contain.text', '2');
    cy.contains('tr', 'Elefant').find('.mat-column-score').should('contain.text', '0');
    cy.contains('tr', 'Elefant').find('.schema-chip').should('have.text', 'Restkategorie');
    cy.contains('tr', 'value_3').as('unambiguous');
    cy.get('@unambiguous').find('.schema-chip').should('have.text', 'Explizit im Schema');
    cy.get('@unambiguous').find('.mat-column-code').should('contain.text', '1');
    cy.get('@unambiguous').find('.mat-column-score').should('contain.text', '1');
    cy.contains('tr', 'value_2').as('ambiguous');
    cy.get('@ambiguous').find('.schema-chip').should('have.text', 'Explizit im Schema');
    cy.get('@ambiguous').find('.mat-column-code').should('contain.text', '-');
    cy.get('@ambiguous').find('.mat-column-score').should('contain.text', '-');
    cy.get('.analysis-table td.mat-column-value .empty-value').should('have.length', 1).and('have.text', '[Leer]');
    cy.contains('.analysis-table tbody tr', '[Leer]').find('.mat-column-validOccurrenceCount').should('have.text', '0');
    cy.contains('tr', 'Zebra').should('not.exist');
    cy.contains('mat-slide-toggle', 'Nicht beobachtete Antwortwerte aus dem Kodierschema anzeigen').click();
    cy.wait('@answers').its('request.query.includeSchemaCodes').should('equal', 'true');
    cy.contains('tr', 'Zebra').as('zebra');
    cy.get('@zebra').find('.mat-column-code').should('contain.text', '0');
    cy.get('@zebra').find('.mat-column-count').should('contain.text', '0');
    cy.get('@zebra').find('.schema-chip').should('have.text', 'Schema-Regel');
    cy.contains('button', 'Erklärung anzeigen').click();
    cy.get('.info-block').should('contain.text', 'Kodierschema ordnet Antworten')
      .and('contain.text', 'Score 0 kann gültig sein');
    cy.contains('mat-slide-toggle', 'Nicht beobachtete Antwortwerte aus dem Kodierschema anzeigen').click();
    cy.contains('tr', 'Zebra').should('not.exist');
    cy.wait('@answers').its('request.query').should('not.have.property', 'includeSchemaCodes');
    cy.get('@shark').find('.mat-column-count').should('contain.text', '2');
    cy.window().should('not.have.property', 'Zone');
  });
});
