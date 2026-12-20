const infoCases = [
  {
    kind: 'booklet', id: 'BOOKLET_ZL', selector: 'coding-box-booklet-info-dialog',
    xmlTab: 'XML',
    tabs: [['Konfiguration (1)', 'CONFIG_ZL'], ['Testlets (1)', 'INSIDE'], ['Aufgaben (1)', 'OUTSIDE']],
    body: { metadata: { id: 'BOOKLET_ZL', label: 'Booklet metadata' }, rawXml: '<Booklet id="BOOKLET_ZL"/>', units: [{ id: 'INSIDE', position: 1 }, { id: 'OUTSIDE', position: 2 }], restrictions: [],
      config: { items: [{ key: 'CONFIG_ZL', value: 'enabled' }] },
      testlets: [{ id: 'TESTLET_ZL', units: [{ id: 'INSIDE', position: 1 }] }] }
  },
  {
    kind: 'unit', id: 'UNIT_ZL', selector: 'coding-box-unit-info-dialog',
    xmlTab: 'Roh-XML',
    tabs: [['Definition', 'PLAYER_ZL'], ['Variablen', 'DERIVED_ZL'], ['Abhängigkeiten', 'RESOURCE_ZL'], ['Kodierungsschema', 'SCHEME_ZL']],
    body: { metadata: { id: 'UNIT_ZL', label: 'Unit metadata' }, rawXml: '<Unit id="UNIT_ZL"/>', definition: { type: 'verona', player: 'PLAYER_ZL' },
      baseVariables: [{ id: 'BASE_ZL', type: 'string' }], derivedVariables: [{ id: 'DERIVED_ZL', type: 'integer' }],
      dependencies: [{ type: 'resource', for: 'PLAYER_ZL', content: 'RESOURCE_ZL' }],
      codingSchemeRef: { schemer: 'SCHEMER_ZL', content: 'SCHEME_ZL' } }
  }
];

describe('Zoneless information dialogs from the results table', () => {
  let unexpectedRequests: string[];
  let responseGateReleases: Array<() => void>;

  beforeEach(() => {
    unexpectedRequests = [];
    responseGateReleases = [];
    cy.intercept('**/api/**', request => {
      unexpectedRequests.push(`${request.method} ${request.url}`);
      request.reply({ statusCode: 501, body: { message: 'Missing fixture' } });
    });
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/?*', { body: { data: [], total: 0 } });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/overview', {
      body: { testPersons: 1, testGroups: 1, uniqueBooklets: 1, uniqueUnits: 1, uniqueResponses: 1 }
    }).as('overview');
    cy.intercept('GET', '**/api/admin/workspace/5/results/export/jobs', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/flat-responses?*', {
      body: { data: [{ bookletId: 1, responseId: 1, unitId: 10, personId: 20, code: 'C', group: 'G', login: 'synthetic',
        booklet: 'BOOKLET_ZL', unit: 'UNIT_ZL', response: 'v', responseStatus: 'VALUE_CHANGED', responseValue: 'synthetic', tags: [] }], total: 1 }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/flat-responses/filter-options*', {
      body: { codes: [], groups: [], logins: [], booklets: [], units: [], responses: [], responseStatuses: [], tags: [],
        processingDurations: [], unitProgresses: [], sessionBrowsers: [], sessionOs: [], sessionScreens: [], sessionIds: [] }
    });
    cy.intercept('POST', '**/api/admin/workspace/5/test-results/flat-responses/frequencies', { body: {} });
    cy.intercept('POST', '**/api/admin/workspace/5/unit-notes/units/notes', { body: {} });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/20', {
      body: [{ id: 1, name: 'BOOKLET_ZL', units: [{ id: 10, name: 'UNIT_ZL' }] }]
    });
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/test-results'; });
    cy.wait('@overview');
    cy.contains('button', 'Tabellenansicht').click();
    cy.get('coding-box-test-results-flat-table').should('contain.text', 'BOOKLET_ZL');
  });

  afterEach(() => {
    responseGateReleases.splice(0).forEach(release => release());
    cy.window().should('not.have.property', 'Zone');
    cy.then(() => { expect(unexpectedRequests).to.deep.equal([]); });
  });

  it('shows undated events and explains the elapsed booklet span in the results table', () => {
    cy.intercept('GET', '**/api/admin/workspace/5/units/10/booklet-logs', {
      body: { navigationStatus: 'complete', logs: [
        { key: 'CONTROLLER', parameter: 'RUNNING', ts: '1797057669479' },
        { key: 'CONNECTION', parameter: 'LOST', ts: '0' },
        { key: 'CONTROLLER', parameter: 'TERMINATED', ts: '1797057852479' }
      ] }
    });
    cy.get('button[aria-label="Logs des Testhefts anzeigen"]').click();
    cy.get('coding-box-log-dialog').within(() => {
      cy.contains('Navigationsmeldung für alle berücksichtigten Aufgaben').should('be.visible');
      cy.contains('Zeitspanne im Heft').should('be.visible');
      cy.contains('03:03').should('be.visible');
      cy.contains('Pausen und Unterbrechungen').should('be.visible');
      cy.contains('.log-item', 'LOST').contains('Zeitpunkt unbekannt').should('be.visible');
    });
  });

  it('keeps both filter actions together at wide and narrow widths', () => {
    for (const width of [2400, 390]) {
      cy.viewport(width, 1000);
      if (width === 390) {
        cy.get('.flat-filter-bar').should('not.be.visible');
        cy.get('.filter-toggle').click({ scrollBehavior: 'center' });
      }
      cy.get('.flat-filter-actions').scrollIntoView();
      cy.get('.flat-filter-actions button').should('be.visible').should($buttons => {
        const [settings, reset] = Array.from($buttons, button => button.getBoundingClientRect());
        expect(reset.top).to.be.closeTo(settings.top, 1);
        expect(reset.left - settings.right).to.be.closeTo(4, 1);
      });
    }
  });

  it('renders independently delayed frequencies and note indicators after the rows', () => {
    let releaseFrequencies: () => void;
    let releaseNotes: () => void;
    const frequencyGate = new Cypress.Promise<void>(resolve => { releaseFrequencies = resolve; });
    const notesGate = new Cypress.Promise<void>(resolve => { releaseNotes = resolve; });
    cy.intercept('POST', '**/api/admin/workspace/5/test-results/flat-responses/frequencies', request =>
      frequencyGate.then(() => {
        request.reply({ body: { 'UNIT_ZL:v': {
          total: 10, values: [{ value: 'synthetic', count: 2, p: 0.2 }]
        } } });
      })
    ).as('frequencies');
    cy.intercept('POST', '**/api/admin/workspace/5/unit-notes/units/notes', request =>
      notesGate.then(() => {
        request.reply({ body: { 10: [{ id: 1, unitId: 10, note: 'Synthetic note' }] } });
      })
    ).as('notes');
    cy.contains('button', 'Ergebnisbrowser').click();
    cy.get('coding-box-test-results-flat-table').should('not.exist');
    cy.contains('button', 'Tabellenansicht').click();
    cy.get('coding-box-test-results-flat-table td.mat-column-unit').should('contain.text', 'UNIT_ZL');
    cy.get('td.mat-column-frequencies').should($cell => {
      expect($cell.text().trim()).to.equal('');
    });
    cy.get('td.mat-column-actions').should('not.contain.text', 'circle');

    cy.then(() => { releaseFrequencies(); });
    cy.wait('@frequencies');
    cy.get('td.mat-column-frequencies').should('contain.text', 'p=.200 (n=2)');
    cy.get('td.mat-column-actions').should('not.contain.text', 'circle');

    cy.then(() => { releaseNotes(); });
    cy.wait('@notes');
    cy.get('td.mat-column-actions').should('contain.text', 'circle');
  });

  it('keeps note markers on the current page when previous-page notes arrive late', () => {
    let releaseOldNotes!: () => void;
    const oldNotesGate = new Cypress.Promise<void>(resolve => { releaseOldNotes = resolve; });
    responseGateReleases.push(releaseOldNotes);
    let oldRequests = 0;
    let oldReplies = 0;
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/flat-responses?*', request => {
      const unitId = Number(request.query.page) === 2 ? 11 : 10;
      request.reply({ body: {
        data: [{ bookletId: 1, responseId: unitId, unitId, personId: 20, code: 'C', group: 'G', login: 'synthetic',
          booklet: 'BOOKLET_ZL', unit: `UNIT_${unitId}`, response: 'v', responseStatus: 'VALUE_CHANGED', responseValue: 'synthetic', tags: [] }],
        total: 101
      } });
    }).as('flatPage');
    cy.intercept('POST', '**/api/admin/workspace/5/unit-notes/units/notes', async request => {
      if (request.body.unitIds.includes(10)) {
        oldRequests += 1;
        await oldNotesGate;
        request.reply({ body: {} });
        oldReplies += 1;
      } else {
        request.alias = 'currentNotes';
        request.reply({ body: { 11: [{ id: 11, unitId: 11, note: 'Current page note' }] } });
      }
    });

    cy.contains('button', 'Ergebnisbrowser').click();
    cy.get('coding-box-test-results-flat-table').should('not.exist');
    cy.contains('button', 'Tabellenansicht').click();
    cy.wait('@flatPage');
    cy.get('coding-box-test-results-flat-table').as('table');
    cy.get('@table').find('td.mat-column-unit').should('contain.text', 'UNIT_10');
    cy.wrap(null).should(() => { expect(oldRequests).to.be.greaterThan(0); });
    cy.get('@table').find('.mat-mdc-paginator-navigation-next').click();
    cy.wait('@flatPage');
    cy.wait('@currentNotes');
    cy.get('@table').find('td.mat-column-unit').should('contain.text', 'UNIT_11');
    cy.get('@table').find('td.mat-column-actions').should('contain.text', 'circle');

    cy.then(() => releaseOldNotes());
    cy.wrap(null).should(() => { expect(oldReplies).to.equal(oldRequests); });
    cy.get('@table').find('td.mat-column-unit').should('contain.text', 'UNIT_11');
    cy.get('@table').find('td.mat-column-actions').should('contain.text', 'circle');
  });

  for (const info of infoCases) {
    it(`retries ${info.kind} loading and updates its real XML viewer`, () => {
      let attempts = 0;
      cy.intercept('GET', `**/api/admin/workspace/5/${info.kind}/${info.id}/info`, request => {
        request.reply(++attempts === 1 ?
          { delay: 300, statusCode: 500, body: { message: 'Synthetic failure' } } :
          { delay: 300, body: info.body });
      }).as('info');
      cy.get('coding-box-test-results-flat-table').contains('button', info.id).click();
      cy.wait('@info').its('response.statusCode').should('equal', 500);
      cy.get(info.selector).should('not.exist');
      cy.intercept('GET', '**/api/health/ready', { body: { status: 'ok' } }).as('ready');
      cy.get('coding-box-error-message-display .backend-outage').should('have.length', 1).and('be.visible');
      cy.get('mat-snack-bar-container, .other-error').should('not.exist');
      cy.get('.backend-outage button').click();
      cy.wait('@ready');
      cy.get('.backend-outage').should('not.exist');
      cy.get('coding-box-test-results-flat-table').contains('button', info.id).click();
      cy.wait('@info').its('response.statusCode').should('equal', 200);
      cy.get(info.selector).should('contain.text', info.id);
      cy.get(info.selector).contains('[role="tab"]', 'Metadaten').click();
      cy.get(info.selector).find('.mat-mdc-tab-body-active').should('contain.text', info.body.metadata.label);
      for (const [label, content] of info.tabs) {
        cy.get(info.selector).contains('[role="tab"]', label).click();
        cy.get(info.selector).find('.mat-mdc-tab-body-active').should('contain.text', content);
      }
      cy.get(info.selector).contains('[role="tab"]', info.xmlTab).click();
      cy.get(info.selector).find('coding-box-xml-viewer').contains('button', 'wrap_text').click();
      cy.get(info.selector).find('.xml-code').should('have.class', 'wrap');
      let copySucceeds = false;
      cy.document().then(doc => {
        cy.stub(doc, 'execCommand').callsFake(command => {
          expect(command).to.equal('copy');
          expect((doc.activeElement as HTMLTextAreaElement).value).to.equal(info.body.rawXml);
          return copySucceeds;
        });
      });
      cy.get(info.selector).find('coding-box-xml-viewer').contains('button', 'content_copy').click();
      cy.get(info.selector).find('coding-box-xml-viewer').contains('button', 'content_copy').should('be.visible');
      cy.then(() => { copySucceeds = true; });
      cy.get(info.selector).find('coding-box-xml-viewer').contains('button', 'content_copy').click();
      cy.get(info.selector).find('coding-box-xml-viewer').contains('button', 'done').should('be.visible');
      cy.get(info.selector).find('coding-box-xml-viewer').contains('button', 'content_copy').should('be.visible');
      cy.get(info.selector).contains('button', 'Schließen').click();
      cy.get(info.selector).should('not.exist');
    });
  }
});

export {};
