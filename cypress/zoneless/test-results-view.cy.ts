describe('zoneless test-results view', () => {
  afterEach(() => { cy.task('deferred:reset'); });

  it('keeps transfer options readable and returns focus to the trigger on a small screen', () => {
    cy.viewport(320, 844);
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/?*', { body: { data: [], total: 0 } });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/overview', {
      body: {
        testPersons: 0, testGroups: 0, uniqueBooklets: 0, uniqueUnits: 0, uniqueResponses: 0,
        responseStatusCounts: {}, sessionBrowserCounts: {}, sessionOsCounts: {}, sessionScreenCounts: {}
      }
    }).as('overview');
    cy.intercept('GET', '**/api/admin/workspace/5/results/export/jobs', { body: [] });
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(window => { window.location.hash = '/workspace-admin/5/test-results'; });
    cy.wait('@overview');

    for (const label of ['Import', 'Export']) {
      cy.contains('coding-box-test-results .action-bar button', label).as('trigger').focus().should('have.focus');
      cy.press(Cypress.Keyboard.Keys.SPACE);
      const dialog = `coding-box-test-results-${label.toLowerCase()}-dialog`;
      cy.get(`${dialog} button[mat-list-item]`).first().should('have.focus');
      cy.get(`${dialog} button[mat-list-item]`).each(button => {
        const bounds = button[0].getBoundingClientRect();
        const hint = button.find('[matListItemLine]')[0].getBoundingClientRect();
        expect(bounds.left).to.be.at.least(0);
        expect(bounds.right).to.be.at.most(320);
        expect(hint.bottom).to.be.at.most(bounds.bottom);
      });
      cy.get('body').type('{esc}');
      cy.get(dialog).should('not.exist');
      cy.get('@trigger').should('have.focus');
    }
  });

  for (const leaveView of [false, true]) {
    it(leaveView ? 'tracks an accepted response upload after leaving its starting view' :
      'uploads responses and refreshes the overview after processing', () => {
      let completionId: string;
      let resultDetailsId: string;
      let jobStage: 'reading' | 'processing' | 'completed' = 'reading';
      let uploaded = false;
      let completionRequested = false;
      let resultDetailsRequested = false;
      const before = {
        testPersons: 3,
        testGroups: 2,
        uniqueBooklets: 1,
        uniqueUnits: 4,
        uniqueResponses: 6
      };
      const after = { ...before, testPersons: 4, uniqueResponses: 7 };
      const delta = {
        testPersons: 1,
        testGroups: 0,
        uniqueBooklets: 0,
        uniqueUnits: 0,
        uniqueResponses: 1
      };

      cy.mockKeycloakAuthentication();
      cy.stubWorkspace({ workspaceId: 5 });
      cy.intercept('GET', '**/api/workspace/5/settings/*', {
        body: { value: '{"enabled":false}' }
      });
      cy.intercept('GET', '**/api/admin/workspace/5/test-results/?*', {
        body: { data: [], total: 0 }
      });
      cy.intercept('GET', '**/api/admin/workspace/5/test-results/overview',
        (request) => request.reply({
          body: {
            ...(uploaded ? after : before),
            responseStatusCounts: {},
            sessionBrowserCounts: {},
            sessionOsCounts: {},
            sessionScreenCounts: {}
          }
        })).as('overview');
      cy.intercept('GET', '**/api/admin/workspace/5/results/export/jobs', {
        body: []
      });
      cy.intercept('POST', '**/api/admin/workspace/5/upload/results/responses/init',
        (request) => {
          expect(request.body).to.include({ fileName: 'responses.json' });
          request.reply({ uploadId: 'upload-1', chunkSize: 1024, totalChunks: 1 });
        }).as('uploadInit');
      cy.intercept('PUT', '**/api/admin/workspace/5/upload/results/upload-1/chunk/0', {
        body: { chunkIndex: 0 }
      }).as('uploadChunk');
      cy.task<{ id: string; url: string }>('deferred:create', { body: [{ jobId: 'job-1' }] }).then(gate => {
        completionId = gate.id;
        cy.intercept('POST', '**/api/admin/workspace/5/upload/results/upload-1/complete', request => {
          expect(request.body).to.include({ overwriteMode: 'skip', scope: 'person' });
          completionRequested = true;
          request.url = gate.url;
          request.continue();
        }).as('uploadComplete');
        if (!leaveView) {
          cy.intercept({
            method: 'POST', url: '**/upload/results/upload-1/complete', times: 1
          }, { statusCode: 409, body: { message: 'Workspace busy' } }).as('completionConflict');
        }
      });
      const codingFreshness = { workspaceId: 5, currentRevision: 0, items: [] };
      cy.task<{ id: string; url: string }>('deferred:create', { body: codingFreshness }).then(gate => {
        resultDetailsId = gate.id;
        cy.intercept('GET', '**/api/admin/workspace/5/coding/freshness', request => {
          if (uploaded) {
            resultDetailsRequested = true;
            request.url = gate.url;
            request.continue();
          } else {
            request.reply({ body: codingFreshness });
          }
        });
      });
      cy.intercept('GET', '**/api/admin/workspace/5/upload/status/job-1', request => {
        request.reply({
          body: {
            id: 'job-1',
            status: jobStage === 'completed' ? 'completed' : 'active',
            progress: jobStage === 'completed' ? 100 : 42,
            phase: jobStage === 'reading' ? 'reading' : 'processing',
            result: jobStage === 'completed' ? {
              expected: delta,
              before,
              after,
              delta,
              responseStatusCounts: {},
              issues: [],
              importedResponses: true
            } : undefined
          }
        });
      }).as('uploadStatus');

      cy.visit('/', {
        onBeforeLoad(window) {
          // Reduced motion keeps upload ownership checks independent of animation
          // scheduling. Material reads this preference before its first dialog.
          const reducedMotion = window.matchMedia('(prefers-reduced-motion)');
          Object.defineProperty(reducedMotion, 'matches', { value: true });
          cy.stub(window, 'matchMedia').callThrough()
            .withArgs('(prefers-reduced-motion)').returns(reducedMotion);
        }
      });
      cy.wait('@authData');
      cy.window().then((window) => {
        window.location.hash = '/workspace-admin/5/test-results';
      });
      cy.wait('@overview');
      cy.contains('coding-box-test-results .overview-metric', 'Testpersonen')
        .find('.value').should('have.text', '3');
      if (!leaveView) cy.screenshot('test-results-overview-refactor', { capture: 'viewport' });
      cy.get('coding-box-test-results .action-bar')
        .contains('button', 'Import').click();
      cy.get('coding-box-test-results-import-dialog')
        .should('contain.text', 'Antworten hochladen')
        .and('contain.text', 'Logs hochladen');
      cy.get('coding-box-test-results-import-dialog')
        .contains('button', 'Antworten hochladen').click();
      cy.get('coding-box-test-results input[accept=".json,.zip,.csv"]')
        .first()
        .selectFile({
          contents: Cypress.Buffer.from('[]'),
          fileName: 'responses.json',
          mimeType: 'application/json'
        }, { force: true });
      cy.get('coding-box-test-results-upload-options-dialog')
        .should('contain.text', 'Upload Optionen (Responses)');
      cy.get('coding-box-test-results-upload-options-dialog')
        .contains('button', 'Upload starten').click();
      cy.wait(['@uploadInit', '@uploadChunk']);
      if (!leaveView) cy.wait('@completionConflict');
      cy.get('coding-box-test-results-import-progress-dialog').should('be.visible')
        .and('contain.text', 'Import wird vorbereitet')
        .and('not.contain.text', '100%')
        .should(() => { expect(completionRequested).to.equal(true); });
      if (leaveView) {
        cy.window().then(win => { win.location.hash = '/'; });
        cy.get('coding-box-test-results').should('not.exist');
        cy.get('coding-box-test-results-import-progress-dialog').should('be.visible');
      }
      cy.then(() => cy.task('deferred:release', completionId));
      cy.wait(['@uploadComplete', '@uploadStatus']);
      cy.get('@uploadInit.all').should('have.length', 1);
      cy.get('@uploadChunk.all').should('have.length', 1);
      cy.get('coding-box-test-results-import-progress-dialog')
        .should('contain.text', 'Datei wird eingelesen')
        .find('mat-progress-bar').should('have.attr', 'aria-valuenow', '42');

      cy.then(() => { jobStage = 'processing'; });
      cy.get('coding-box-test-results-import-progress-dialog')
        .should('contain.text', 'Daten werden verarbeitet')
        .and('not.contain.text', '100%')
        .find('mat-progress-bar').should('not.have.attr', 'aria-valuenow');
      cy.get('coding-box-test-results-upload-result-dialog').should('not.exist');

      cy.then(() => {
        jobStage = 'completed';
        uploaded = true;
      });
      cy.get('coding-box-test-results-import-progress-dialog')
        .should('be.visible')
        .and('contain.text', 'Ergebnis wird vorbereitet')
        .and('not.contain.text', '100%')
        .should(() => { expect(resultDetailsRequested).to.equal(true); });
      cy.get('coding-box-test-results-upload-result-dialog').should('not.exist');
      cy.then(() => cy.task('deferred:release', resultDetailsId));
      cy.get('coding-box-test-results-upload-result-dialog', { timeout: 10000 })
        .should('contain.text', 'Upload-Ergebnis');
      cy.get('coding-box-test-results-import-progress-dialog').should('not.exist');
      if (!leaveView) {
        cy.viewport(1366, 900);
        cy.get('coding-box-test-results-upload-result-dialog [mat-dialog-content]')
          .should('have.css', 'max-height', '720px');
        cy.contains('coding-box-test-results .overview-metric', 'Testpersonen')
          .find('.value').should('have.text', '4');
      }
      cy.window().should('not.have.property', 'Zone');
    });
  }
});
