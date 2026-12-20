// Stubbed read-only requests. The matching PostgreSQL integration test verifies the ID sets.
describe('technical test diagnostics', () => {
  const endpoint = '**/api/admin/workspace/5/test-results/';

  beforeEach(() => {
    const reason = {
      code: 'player_run_unclear',
      label: 'Zuordnung zum Durchlauf prüfen',
      count: 1,
      severity: 'info',
      evidence: 'Zeiten vergleichen',
      units: [{ id: 8, name: 'Beispielaufgabe' }]
    };
    const row = {
      code: 'Beispiel',
      login: 'Test',
      group: 'Gruppe',
      personId: 1,
      bookletId: 1,
      booklet: 'Heft A',
      hasResponses: false,
      maxSeverity: 'info',
      anomalies: [reason]
    };
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/workspace/5/settings/show-test-results-log-anomalies', { body: { value: '{"enabled":true}' } });
    cy.intercept('GET', '**/api/admin/workspace/5/results/export/jobs', { body: [] });
    cy.intercept('GET', `${endpoint}overview`, {
      body: {
        testPersons: 1,
        testGroups: 1,
        uniqueBooklets: 1002,
        uniqueUnits: 1,
        uniqueResponses: 1,
        responseStatusCounts: {},
        sessionBrowserCounts: {},
        sessionOsCounts: {},
        sessionScreenCounts: {}
      }
    });
    cy.intercept('GET', /\/api\/admin\/workspace\/5\/test-results\/\?/, { body: { total: 0, data: [] } });
    cy.intercept('GET', `${endpoint}log-anomaly-summary*`, {
      body: {
        totalBooklets: 1002,
        affectedBooklets: 0,
        reviewWithResponses: 0,
        warningBooklets: 0,
        criticalBooklets: 0,
        infoBooklets: 1002,
        totalAnomalyRules: 1002,
        totalAnomalyEvents: 1002,
        byCode: { booklet_logs_missing: 1, player_run_unclear: 1001 }
      }
    }).as('summary');
    cy.intercept('GET', `${endpoint}log-anomaly-details*`, request => {
      const offset = Number(request.query.offset);
      expect(request.query.filter).to.equal('player_run_unclear');
      expect(request.query.limit).to.equal('50');
      request.reply({
        total: 1001,
        withResponses: 1,
        data: Array.from({ length: Math.min(50, 1001 - offset) }, (_, index) => ({
          ...row,
          hasResponses: index + offset === 0,
          bookletId: index + offset + 1,
          anomalies: [{
            ...reason,
            units: [{ id: 8 + index + offset, name: 'Beispielaufgabe', reason: 'Abschluss vor der Lademeldung' }]
          }],
          code: `Beispiel ${index + offset + 1}`
        }))
      });
    }).as('details');
    cy.intercept('GET', '**/api/admin/workspace/5/booklets/1/logs', {
      body: {
        bookletId: 1,
        logs: [{
          id: 1, bookletid: 1, key: 'CONTROLLER', parameter: 'TERMINATED', ts: '1000'
        }],
        units: [],
        sessions: []
      }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/units/8/logs', {
      body: [{
        id: 2, unitid: 8, key: 'PLAYER', parameter: 'LOADING', ts: '2000'
      }]
    });
    cy.intercept('GET', '**/api/admin/workspace/5/booklets/1001/logs', {
      body: {
        bookletId: 1001, logs: [], units: [], sessions: []
      }
    }).as('booklet');
    cy.intercept('GET', '**/api/admin/workspace/5/units/1008/logs', { body: [] }).as('unit');
    cy.intercept('GET', `${endpoint}flat-responses/filter-options*`, {
      body: {
        codes: [], logins: [], groups: [], booklets: [], units: [], responses: [], responseStatuses: [], tags: []
      }
    });
    cy.intercept('POST', '**/api/admin/workspace/5/unit-notes/units/notes', { body: {} });
    cy.intercept('POST', `${endpoint}flat-responses/frequencies`, { body: {} });
    cy.intercept('GET', `${endpoint}flat-responses?*`, {
      body: {
        data: [{
          ...row,
          unitId: 8,
          responseId: 1,
          unit: 'Beispielaufgabe',
          response: 'A',
          responseValue: '',
          responseStatus: '',
          tags: [],
          logAnomalies: [reason]
        }],
        total: 1,
        page: 1,
        limit: 50
      }
    }).as('table');
    cy.viewport(1440, 900);
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/test-results'; });
    cy.get('.log-quality-header').click();
  });

  it('uses the same changed threshold for summary, table and details', () => {
    cy.intercept('GET', `${endpoint}log-anomaly-summary*`, request => {
      const count = request.query.focusLostThresholdMs === '300000' ? 2 : 1;
      request.reply({
        totalBooklets: 2,
        affectedBooklets: 0,
        reviewWithResponses: 0,
        warningBooklets: 0,
        criticalBooklets: 0,
        infoBooklets: count,
        totalAnomalyRules: count,
        totalAnomalyEvents: count,
        byCode: { focus_lost_long: count }
      });
    }).as('focusSummary');
    cy.intercept('GET', `${endpoint}log-anomaly-details*`, {
      body: { total: 1, withResponses: 1, data: [{
        bookletId: 1, booklet: 'Heft A', hasResponses: true, maxSeverity: 'info',
        anomalies: [{ code: 'focus_lost_long', label: 'Langer Fokusverlust', severity: 'info', evidence: '11 Minuten', count: 1 }]
      }] }
    }).as('focusDetails');
    cy.contains('button', 'Protokolle prüfen').click();
    cy.wait('@focusSummary').its('request.query.focusLostThresholdMs').should('equal', '300000');
    cy.contains('.log-context button', 'Langer Fokusverlust').should('contain', '2');
    cy.contains('button', 'Tabellenansicht').click({ scrollBehavior: 'center' });
    cy.wait('@table');
    cy.get('button[aria-label="Tabelleneinstellungen öffnen"]').click({ scrollBehavior: 'center' });
    cy.contains('label[for="filter-focus-loss-threshold"]', 'Langer Fokusverlust').should('exist');
    cy.get('#filter-focus-loss-threshold')
      .clear({ scrollBehavior: 'center' }).type('600000', { scrollBehavior: 'center' });
    cy.contains('mat-dialog-container button', 'Speichern').click();
    cy.wait('@focusSummary').its('request.query.focusLostThresholdMs').should('equal', '600000');
    cy.wait('@table').its('request.query.focusLostThresholdMs').should('equal', '600000');
    cy.get('.log-context summary').click({ scrollBehavior: 'center' });
    cy.contains('.log-context button', 'Langer Fokusverlust').should('contain', '1').click({ scrollBehavior: 'center' });
    cy.wait('@focusDetails').its('request.query.focusLostThresholdMs').should('equal', '600000');
    cy.get('.anomaly-row').should('have.length', 1);
  });

  it('opens the last booklet, explains the evidence and keeps actions usable at 320px', () => {
    cy.contains('button', 'Protokolle prüfen').click();
    cy.wait('@summary');
    cy.contains('1001 von 1002 Testheften mit Heftprotokoll').should('be.visible');
    cy.contains('.log-quality-card button', 'Zuordnung zum Durchlauf prüfen').click();
    cy.wait('@details').its('request.query.offset').should('equal', '0');
    cy.get('.anomaly-row').should('have.length', 50);
    cy.get('.log-links button').first().click();
    cy.contains('coding-box-log-dialog .log-key', 'CONTROLLER').should('be.visible');
    cy.get('coding-box-log-dialog button').click();
    cy.get('.anomaly-chips summary').first().click();
    cy.contains('.anomaly-chips p', 'Abschluss vor der Lademeldung').should('be.visible');
    cy.get('.anomaly-chips button').first().click();
    cy.contains('coding-box-unit-logs-dialog .log-key', 'PLAYER').should('be.visible');
    cy.get('coding-box-unit-logs-dialog button').click();
    cy.viewport(320, 740);
    cy.get('.anomaly-dialog-content').scrollTo('bottom');
    cy.get('mat-dialog-container button[aria-label="Letzte Seite"]').should('be.visible').click();
    cy.wait('@details').its('request.query.offset').should('equal', '1000');
    cy.contains('.anomaly-row', 'Beispiel 1001').should('be.visible');
    cy.get('.anomaly-dialog-content').then(content => {
      expect(content[0].scrollWidth).to.be.at.most(content[0].clientWidth);
    });
    cy.get('.log-links button').click();
    cy.wait('@booklet');
    cy.contains('.log-notice', 'Keine Logs für dieses Testheft').should('be.visible');
    cy.get('.log-links button').focus();
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.focused().should('have.class', 'anomaly-chip');
    cy.press(Cypress.Keyboard.Keys.SPACE);
    cy.get('.anomaly-chips details').should('have.attr', 'open');
    cy.contains('.anomaly-chips p', 'Zeiten vergleichen').should('be.visible');
    cy.contains('.anomaly-chips button', 'Beispielaufgabe').scrollIntoView().click({ scrollBehavior: 'center' });
    cy.wait('@unit');
    cy.contains('.log-notice', 'Keine Logs für diese Aufgabe').should('be.visible');
    cy.contains('button', 'In Tabelle anzeigen').click();
    cy.wait('@table').its('request.query.logAnomalies').should('equal', 'player_run_unclear');
    cy.get('.flat-filter-bar').should('not.be.visible');
    cy.get('.filter-toggle').click({ scrollBehavior: 'center' });
    cy.get('.flat-filter-bar').should('be.visible');
    cy.get('.filter-toggle').click({ scrollBehavior: 'center' });
    cy.get('.log-evidence summary').scrollIntoView().click({ scrollBehavior: 'center' });
    cy.contains('.log-evidence p', 'Zeiten vergleichen').should('be.visible');
    cy.get('td.mat-column-actions').invoke('outerWidth').should('be.lessThan', 90);
    cy.get('.compact-actions').click({ scrollBehavior: 'center' });
    cy.get('[role="menuitem"]').should('have.length', 5);
  });
});
