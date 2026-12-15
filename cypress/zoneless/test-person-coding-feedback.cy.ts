describe('zoneless auto-coding job feedback when the list answers first', () => {
  let unexpectedRequests: string[];

  beforeEach(() => {
    cy.viewport(1280, 900);
    unexpectedRequests = [];
    cy.intercept('**/api/**', request => {
      unexpectedRequests.push(`${request.method} ${request.url}`);
      request.reply({ statusCode: 501, body: { message: 'Missing test fixture' } });
    });
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', {
      body: { value: '{"enabled":false}' }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/reset-version/active', {
      body: { hasActiveJob: false }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/readiness?*', { body: null });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/statistics', {
      body: { totalResponses: 1, statusCounts: { CODED: 1 } }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/groups/stats', {
      delay: 150,
      body: [{ groupName: '12', testPersonCount: 1, responsesToCode: 1 }]
    }).as('groups');
  });

  afterEach(() => {
    cy.window().should('not.have.property', 'Zone');
    cy.then(() => { expect(unexpectedRequests).to.deep.equal([]); });
  });

  it('deletes a completed job through the list action and refreshes the list', () => {
    const job = { jobId: 'finished-job', status: 'completed', progress: 100, autoCoderRun: 1 };
    let deleted = false;
    cy.intercept('GET', '**/api/admin/workspace/5/coding/jobs', request => {
      request.reply({ body: deleted ? [] : [job] });
    }).as('jobList');
    cy.intercept('DELETE', '**/api/admin/workspace/5/coding/job/finished-job', request => {
      deleted = true;
      request.reply({ body: { success: true, message: 'Job deleted' } });
    }).as('deleteJob');
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(window => { window.location.hash = '/workspace-admin/5/coding/management'; });
    cy.get('coding-box-coding-management .action-buttons-toolbar button').contains('Automatisch Kodieren').click();
    cy.wait('@jobList');
    cy.contains('tr', job.jobId).find('button[aria-label="Auftrag löschen"]').click();
    cy.wait('@deleteJob');
    cy.wait('@jobList');
    cy.contains('tr', job.jobId).should('not.exist');
  });

  it('ends tracking when a missing freshness job dialog closes', () => {
    const jobId = 'removed-freshness-job';
    const startButton = 'Auto-Coding 1 für 1 Aufgabenbearbeitung starten';
    cy.intercept('GET', '**/api/admin/workspace/5/coding/freshness', { body: {
      workspaceId: 5, currentRevision: 2,
      items: [{ version: 'v1', state: 'PENDING', unitCount: 1, affectedResponseCount: 1 }]
    } });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/applied-results-overview*', {
      body: { totalIncompleteResponses: 0, appliedResponses: 0, remainingResponses: 0 }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/freshness/scope*', { body: {
      workspaceId: 5, currentRevision: 2, unitCount: 1, personCount: 1, groupCount: 1,
      affectedResponseCount: 1, versions: ['v1'], states: ['PENDING'], unitIds: [1],
      personIds: [1], groupNames: ['delayed-group'], groups: []
    } });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/statistics/job*', { body: { jobId: '' } });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/statistics?*', { body: { totalResponses: 1, statusCounts: {} } });
    cy.intercept('POST', '**/api/admin/workspace/5/coding/freshness/code', {
      body: { jobId, unitCount: 1 }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/jobs', { body: [] });
    cy.intercept('GET', `**/api/admin/workspace/5/coding/job/${jobId}`, {
      statusCode: 404, body: { message: 'Job not found' }
    }).as('missingJob');

    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(window => { window.location.hash = '/workspace-admin/5/coding/management'; });
    cy.contains('button', 'Status aktualisieren').click();
    cy.contains('button', startButton).click();
    cy.wait('@missingJob');
    cy.get('mat-snack-bar-container').should('contain.text', jobId);
    cy.clock(Date.now(), ['setInterval', 'clearInterval']);
    cy.get('coding-box-test-person-coding-dialog .close-button').click();
    cy.get('coding-box-test-person-coding-dialog').should('not.exist');
    cy.contains('button', startButton).should('be.enabled');
    cy.tick(6000);
    cy.get('@missingJob.all').should('have.length', 1);
  });

  for (const outcome of ['completed', 'failed'] as const) {
    it(`automatically shows the ${outcome === 'completed' ? 'warning' : 'error'} from the earlier job list`, () => {
      const jobId = `list-first-${outcome}`;
      const feedback = outcome === 'completed' ?
        'Synthetic cache finalization warning' :
        'Synthetic auto-coding failure';
      const expectedMessage = outcome === 'completed' ?
        `Kodierungsauftrag abgeschlossen, aber mit Warnung: ${feedback}` :
        `Kodierungsauftrag fehlgeschlagen: ${feedback}`;
      const terminalJob = {
        jobId,
        status: outcome,
        progress: 100,
        groupNames: '12',
        autoCoderRun: 1,
        result: outcome === 'completed' ? {
          totalResponses: 1, statusCounts: { CODED: 1 }, warnings: [feedback]
        } : undefined,
        error: outcome === 'failed' ? feedback : undefined
      };
      let started = false;
      let terminalListEnabled = false;
      let terminalListRequested = false;
      let statusRequested = false;
      let statusResponded = false;
      cy.intercept('GET', '**/api/admin/workspace/5/coding/jobs', request => {
        if (terminalListEnabled && !terminalListRequested) {
          // Prove the ordering that previously lost the terminal feedback.
          expect(statusRequested).to.equal(true);
          expect(statusResponded).to.equal(false);
          terminalListRequested = true;
        }
        request.reply({
          delay: 150,
          body: terminalListEnabled ? [terminalJob] : started ? [{
            jobId, status: 'processing', progress: 20, groupNames: '12', autoCoderRun: 1
          }] : []
        });
      }).as('jobs');
      cy.intercept('POST', '**/api/admin/workspace/5/coding', request => {
        expect(request.body).to.deep.equal({ selection: { groupNames: ['12'] }, autoCoderRun: 1 });
        started = true;
        request.reply({
          delay: 150,
          body: { jobId, message: 'Synthetic auto-coding started', totalResponses: 0, statusCounts: {} }
        });
      }).as('startJob');
      cy.intercept('GET', `**/api/admin/workspace/5/coding/job/${jobId}`, request => {
        statusRequested = true;
        request.on('after:response', () => { statusResponded = true; });
        request.reply({ delay: 3500, body: terminalJob });
      }).as('jobStatus');

      cy.visit('/');
      cy.wait('@authData');
      cy.window().then(window => { window.location.hash = '/workspace-admin/5/coding/management'; });
      cy.get('coding-box-coding-management .action-buttons-toolbar button').contains('Automatisch Kodieren').click();
      cy.get('coding-box-test-person-coding-dialog coding-box-test-person-coding').as('dialog');
      cy.wait(['@jobs', '@groups']);
      // Network completion can precede Angular applying the groups to the view.
      cy.get('@dialog').contains('.group-selection-container button', 'Alle auswählen')
        .should('be.enabled');
      cy.get('@dialog').contains('.button-container button', 'Alle Testgruppen kodieren')
        .scrollIntoView().should('be.enabled').click({ scrollBehavior: false });
      cy.wait('@startJob');
      cy.wrap(null).should(() => { expect(statusRequested).to.equal(true); });
      cy.get('@dialog').find('.job-status-card')
        .should('contain.text', `Auftrags-ID: ${jobId}`)
        .and('contain.text', 'Der aktuelle Status wird geladen.');
      cy.then(() => { terminalListEnabled = true; });
      cy.get('@dialog').find('.jobs-actions button')
        .scrollIntoView().should('be.enabled').click({ scrollBehavior: false });
      cy.wait('@jobs');
      // Cypress waits for the automatic DOM update; no click follows the response.
      cy.get('mat-snack-bar-container').should('contain.text', expectedMessage);
      cy.then(() => { expect(statusResponded).to.equal(false); });
      cy.get('@dialog').find('.job-status-card').should('not.exist');
      cy.wait('@jobStatus');
      cy.get('mat-snack-bar-container').should('have.length', 1).and('contain.text', expectedMessage);
      cy.get('@dialog').find('.job-status-card').should('not.exist');
    });
  }
});
