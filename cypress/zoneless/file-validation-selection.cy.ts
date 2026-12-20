describe('Zoneless TestTaker selection batches', () => {
  let unexpectedRequests: string[];

  beforeEach(() => {
    unexpectedRequests = [];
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
      body: { data: [], total: 0, page: 1, limit: 100, fileTypes: [] }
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
    cy.intercept('GET', '**/api/admin/workspace/5/validation-tasks/701/results', {
      delay: 150, body: { testTakersFound: true, validationResults: [], filteredTestTakers }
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

  it('only resubmits unfinished logins after a partial failure', () => {
    const batches: string[][] = [];
    cy.intercept('POST', '**/api/admin/workspace/5/persons/consider', request => {
      batches.push(request.body.logins);
      request.reply({ body: batches.length !== 2 });
    }).as('include');
    cy.get('coding-box-files-validation-dialog .select-all-row input').check();
    const button = 'coding-box-files-validation-dialog .exclude-button';
    cy.get(button).first().should('contain.text', '(1202)').and('be.enabled').click();
    cy.wait('@include');
    cy.wait('@include');
    cy.get(button).first().should('contain.text', '(702)').and('be.enabled').click();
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
      .should('be.checked').uncheck();
    cy.get('coding-box-files-validation-dialog .exclude-button').each(button => {
      cy.wrap(button).should('contain.text', '(0)').and('be.disabled');
    });
    cy.get('coding-box-files-validation-dialog .mode-group').contains('mat-checkbox', 'run-hot-return').find('input')
      .should('not.be.checked');
  });
});

export {};
