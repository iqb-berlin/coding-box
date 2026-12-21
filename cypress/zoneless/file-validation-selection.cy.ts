describe('Zoneless TestTaker selection batches', () => {
  let unexpectedRequests: string[];
  let included: Set<string>;

  beforeEach(() => {
    unexpectedRequests = [];
    included = new Set();
    cy.intercept('**/api/**', request => {
      unexpectedRequests.push(`${request.method} ${request.url}`);
      request.reply({ statusCode: 501 });
    });
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/5/settings', {
      body: { ignoredUnits: [], ignoredBooklets: [], ignoredTestlets: [] }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/content-pool/config', {
      body: { enabled: false, baseUrl: '', hasApplicationToken: false }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/files?*', {
      body: {
        data: [], total: 0, page: 1, limit: 100, fileTypes: []
      }
    }).as('files');
    cy.intercept('POST', '**/api/admin/workspace/5/validation-tasks?type=testFiles', {
      body: { id: 701, status: 'completed', progress: 100 }
    });
    const filteredTestTakers = Array.from({ length: 1201 }, (_, index) => ({
      testTaker: 'TESTTAKERS', login: `login-${index}`, mode: 'run-hot-return', consider: false
    }));
    filteredTestTakers.push({
      testTaker: 'TESTTAKERS', login: 'other-login', mode: 'other-mode', consider: false
    });
    const complete = { complete: true, missing: [], files: [] };
    const validationResults = [{
      testTaker: 'TESTTAKERS',
      testTakerSchemaValid: true,
      booklets: { ...complete, files: [{ filename: 'BOOK', exists: true }] },
      units: complete,
      schemes: complete,
      schemer: complete,
      definitions: complete,
      player: complete,
      metadata: complete
    }];
    cy.intercept('GET', '**/api/admin/workspace/5/validation-tasks/701/results', request => {
      const current = filteredTestTakers.map(row => ({ ...row, consider: included.has(row.login) }));
      request.reply({ delay: 150, body: { testTakersFound: true, validationResults, filteredTestTakers: current } });
    }).as('validation');
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/test-files'; });
    cy.wait('@files');
    cy.get('coding-box-test-files').contains('button', 'Validieren').click();
    cy.wait('@validation');
    cy.get('coding-box-files-validation-dialog').contains('mat-expansion-panel-header', 'TestTaker zum Filtern').click();
  });

  afterEach(() => {
    cy.window().should('not.have.property', 'Zone');
    cy.then(() => { expect(unexpectedRequests).to.deep.equal([]); });
  });

  it('finishes every batch before revalidating an ignored booklet', () => {
    const batches: number[] = [];
    let release!: () => void;
    const pending = new Cypress.Promise<void>(resolve => { release = resolve; });
    cy.intercept('PUT', '**/api/admin/workspace/5/settings', { body: true }).as('settings');
    cy.intercept('POST', '**/api/admin/workspace/5/persons/consider', async request => {
      const logins: string[] = request.body.logins;
      batches.push(logins.length);
      if (batches.length === 2) await pending;
      logins.forEach(login => included.add(login));
      request.reply({ body: true });
    });
    cy.intercept('POST', '**/api/admin/workspace/5/validation-tasks?type=testFiles', request => {
      expect(included.size).to.equal(1202);
      request.reply({ body: { id: 701, status: 'completed', progress: 100 } });
    });

    const dialog = 'coding-box-files-validation-dialog';
    cy.get(`${dialog} .files-header`).first().click();
    cy.get(`${dialog} .select-all-row input`).check();
    cy.get(`${dialog} .exclude-button`).first().should('contain.text', '(1202)').and('be.enabled')
      .click();
    cy.wrap(batches).should('deep.equal', [500, 500]);
    cy.get(`${dialog} button[aria-label="Testheft ignorieren"]`).click();
    cy.wait('@settings');
    cy.get(`${dialog} .validation-refresh-panel`).scrollIntoView().should('be.visible');
    cy.then(() => release());
    cy.wait('@validation');
    cy.wrap(batches).should('deep.equal', [500, 500, 202]);
    cy.get(`${dialog} .select-all-row .count-badge`).should('have.text', '0 / 1202');
    cy.get(`${dialog} .exclude-button`).first().should('contain.text', '(0)').and('be.disabled');
  });

  it('only resubmits unfinished logins after a partial failure', () => {
    const batches: string[][] = [];
    cy.intercept('POST', '**/api/admin/workspace/5/persons/consider', request => {
      batches.push(request.body.logins);
      request.reply({ body: batches.length !== 2 });
    }).as('include');
    cy.get('coding-box-files-validation-dialog .select-all-row input').check();
    const button = 'coding-box-files-validation-dialog .exclude-button';
    cy.get(button).first().should('contain.text', '(1202)').and('be.enabled')
      .click();
    cy.wait('@include');
    cy.wait('@include');
    cy.get(button).first().should('contain.text', '(702)').and('be.enabled')
      .click();
    cy.wait('@include');
    cy.wait('@include');
    cy.get(button).first().should('contain.text', '(0)').and('be.disabled');
    cy.then(() => {
      expect(batches.map(batch => batch.length)).to.deep.equal([500, 500, 500, 202]);
      expect(batches[2]).to.deep.equal(batches[1]);
      expect(new Set([...batches[0], ...batches[2], ...batches[3]]).size).to.equal(1202);
    });
  });

  it('renders the final count after selecting all timer batches', () => {
    cy.get('coding-box-files-validation-dialog .select-all-row input').check();
    cy.get('coding-box-files-validation-dialog .exclude-button').each(button => {
      cy.wrap(button).should('contain.text', '(1202)').and('not.be.disabled');
    });
    cy.get('coding-box-files-validation-dialog .select-all-row input').should('be.checked');
  });

  it('renders the final mode count and clears every later batch', () => {
    cy.get('coding-box-files-validation-dialog .mode-group').contains('mat-checkbox', 'run-hot-return').find('input').check();
    cy.get('coding-box-files-validation-dialog .exclude-button').each(button => {
      cy.wrap(button).should('contain.text', '(1201)').and('not.be.disabled');
    });
    cy.get('coding-box-files-validation-dialog .mode-group').contains('mat-checkbox', 'run-hot-return').find('input')
      .should('be.checked')
      .uncheck();
    cy.get('coding-box-files-validation-dialog .exclude-button').each(button => {
      cy.wrap(button).should('contain.text', '(0)').and('be.disabled');
    });
    cy.get('coding-box-files-validation-dialog .mode-group').contains('mat-checkbox', 'run-hot-return').find('input')
      .should('not.be.checked');
  });
});

export {};
