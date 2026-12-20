// Every API request is intercepted. No real job or export is created.
describe('Manual coding – job definition scope', () => {
  const definition = {
    id: 99, name: 'Workspace 5 definition', status: 'approved', createdJobsCount: 0,
    assigned_coders: [], assigned_variables: [], assigned_variable_bundles: []
  };
  const path = '**/api/admin/workspace';
  const emptyKappa = {
    variables: [],
    workspaceSummary: {
      totalCodedResponses: 0, totalDoubleCodedResponses: 0, totalCoderPairs: 0,
      averageKappa: null, meanAgreement: null, variablesIncluded: 0,
      codersIncluded: 0, weightingMethod: 'weighted', calculationLevel: 'code'
    }
  };
  const selectTab = (name: string) => cy.contains('.manual-coding-tabs [role="tab"]', name).click();
  const action = (name: string) => cy.contains('#manual-execution .manual-tab-actions button', name);
  let unexpected: string[];

  beforeEach(() => {
    unexpected = [];
    cy.viewport(1400, 1000);
    cy.intercept('**/api/**', request => {
      unexpected.push(request.method + ' ' + request.url);
      request.reply({ statusCode: 501, body: {} });
    });
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5, isAdmin: true, accessLevel: 3 });
    for (const id of [5, 6]) {
      cy.intercept('GET', `**/api/workspace/${id}/settings/*`, { body: { value: '{"enabled":false}' } });
      cy.intercept('GET', `**/api/admin/users/access/${id}`, { body: [{ id: 2, accessLevel: 3 }] });
      cy.intercept('GET', `${path}/${id}/coding/aggregation-settings`, { body: { flags: [], threshold: 2 } }).as('settings' + id);
      cy.intercept('GET', `${path}/${id}/coding/reset-version/active`, { body: { hasActiveJob: false } });
      cy.intercept('GET', `${path}/${id}/coding/readiness?*`, { body: null });
      cy.intercept('GET', `${path}/${id}/missings-profiles/IQB-Standard`, { body: null });
      cy.intercept('GET', `${path}/${id}/coders`, { body: { data: [], total: 0 } });
      cy.intercept('GET', `${path}/${id}/coding/coder-trainings`, { body: [] });
      cy.intercept('GET', `${path}/${id}/coding/cohens-kappa?*`, { body: emptyKappa }).as('kappa' + id);
      cy.intercept('GET', `**/api/wsg-admin/workspace/${id}/coding-job?*`, { body: {
        data: [{ id: id * 10, workspace_id: id, creatorUserId: 2, name: 'Workspace ' + id + ' job',
          status: 'completed', assignedCoders: [], assignedVariables: [], totalUnits: 1, codedUnits: 1,
          openUnits: 0, progress: 100, created_at: '2026-10-27', updated_at: '2026-10-27' }],
        total: 1, page: 1, limit: 50
      } });
    }
    cy.intercept('GET', '**/api/workspace/5/settings/auto-refresh-manual-coding-jobs', { body: { value: '{"enabled":true}' } });
    cy.intercept('GET', path + '/5/coding/job-definitions', { body: [definition] }).as('definitions5');
    cy.intercept('GET', path + '/6/coding/job-definitions', { body: [{ ...definition, id: 109, name: 'Workspace 6 definition' }] }).as('definitions6');
    cy.intercept('GET', path + '/5/variable-bundle?*', { body: [] });
    cy.intercept('GET', path + '/5/coding/incomplete-variables?*', { body: [] });
    cy.intercept('GET', path + '/5/coding/incomplete-variables/code-availability*', { body: { checkedVariables: 0, warningCount: 0, warnings: [] } });
    cy.intercept('GET', path + '/5/coding/double-coded-review?*', { body: { data: [], total: 0, page: 1, limit: 1 } });
    for (const endpoint of ['progress-overview', 'variable-coverage-overview', 'case-coverage-overview',
      'cohens-kappa/workspace-summary?*', 'incomplete-variables/scope-summary*', 'applied-results-overview']) {
      cy.intercept('GET', path + '/5/coding/' + endpoint, { body: null });
    }
    cy.intercept('GET', path + '/5/coding/response-analysis?*', { body: {
      emptyResponses: { total: 0, totalUncoded: 0, items: [] },
      duplicateValues: { total: 0, totalResponses: 0, groups: [], isAggregationApplied: false },
      aggregationSummary: { duplicateGroups: 0, duplicateResponses: 0, collapsedCases: 0, rawCases: 0,
        effectiveCases: 0, threshold: 2, aggregationActive: false }, matchingFlags: []
    } });
  });

  afterEach(() => {
    cy.then(() => { expect(unexpected, 'unexpected API calls').to.deep.equal([]); });
  });

  function openPlanning(): void {
    cy.visit('/');
    cy.wait('@authData');
    cy.get('coding-box-home').should('be.visible');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/coding/manual'; });
    cy.wait('@settings5');
    selectTab('Planung');
  }

  function changeWorkspace(): void {
    openPlanning();
    cy.contains('#manual-planning table', definition.name).should('exist');
    selectTab('Durchführung');
    cy.contains('#manual-execution mat-row', 'Workspace 5 job').should('exist');
    cy.window().then(win => { win.location.hash = '/workspace-admin/6/coding/manual'; });
    cy.wait(['@settings6', '@definitions6']);
    cy.contains('#manual-execution mat-row', 'Workspace 6 job').should('exist');
  }

  it('uses the current workspace for reliability after a route parameter change', () => {
    changeWorkspace();
    action('Interrater-Reliabilität').click();
    cy.wait('@kappa6').then(({ request }) => {
      expect(request.query.jobDefinitionIds, 'workspace 6 Kappa query').to.equal('109');
    });
  });

  it('uses the current workspace for the selected export definition', () => {
    changeWorkspace();
    cy.intercept('GET', path + '/6/coders', { body: { data: [], total: 0 } }).as('exportCoders');
    cy.intercept('POST', path + '/6/coding/export/start', { statusCode: 503, body: {} }).as('exportStart');
    // The first click fetches the new workspace's coder list.
    action('Export').click();
    cy.wait('@exportCoders');
    action('Export').should('be.enabled').click();
    const dialog = 'coding-box-manual-coding-export-dialog';
    cy.get(dialog + ' mat-select').first().click();
    cy.get('mat-option').last().click();
    cy.get(dialog + ' mat-select').first().type('{esc}');
    cy.get(dialog + ' mat-dialog-actions button').last().click();
    cy.wait('@exportStart').then(({ request }) => {
      expect(request.body.jobDefinitionIds, 'workspace 6 export body').to.deep.equal([109]);
    });
  });

  it('distinguishes a failed definitions request from a successful empty result', () => {
    // All subsequent attempts return definition 99.
    cy.intercept({ method: 'GET', url: path + '/5/coding/job-definitions', times: 1 },
      { statusCode: 503, body: { message: 'Unavailable' } }).as('failedDefinitions');
    openPlanning();
    cy.wait('@failedDefinitions');
    selectTab('Durchführung');
    action('Interrater-Reliabilität').click();
    cy.wait('@definitions5');
    cy.wait('@kappa5').then(({ request }) => {
      expect(request.query.jobDefinitionIds, 'Kappa query after a transient failure').to.equal('99');
    });
  });
});
