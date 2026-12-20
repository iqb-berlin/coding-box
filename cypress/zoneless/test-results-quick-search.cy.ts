describe('zoneless test-results quick search', () => {
  beforeEach(() => {
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/workspace/5/settings/*', {
      body: { value: '{"enabled":false}' }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/?*', {
      body: { data: [], total: 0 }
    });
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/overview', {
      body: {
        testPersons: 0,
        testGroups: 0,
        uniqueBooklets: 0,
        uniqueUnits: 0,
        uniqueResponses: 0,
        responseStatusCounts: {},
        sessionBrowserCounts: {},
        sessionOsCounts: {},
        sessionScreenCounts: {}
      }
    }).as('overview');
    cy.intercept('GET', '**/api/admin/workspace/5/results/export/jobs', { body: [] });
  });

  afterEach(() => {
    cy.window().should('not.have.property', 'Zone');
  });

  function openResults(): void {
    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(window => { window.location.hash = '/workspace-admin/5/test-results'; });
    cy.wait('@overview');
  }

  function openSearch(): void {
    openResults();
    cy.get('coding-box-test-results .action-bar').contains('button', 'Schnellsuche').click();
    cy.get('coding-box-test-results-search input').type('P01');
    cy.get('coding-box-test-results-search mat-spinner').should('be.visible');
  }

  it('keeps the person search placeholder readable against its background', () => {
    function luminance(color: string): number {
      const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
      expect(rgb, `opaque RGB color: ${color}`).not.to.equal(null);
      const [r, g, b] = rgb!.slice(1).map(channel => Number(channel) / 255)
        .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    openResults();
    cy.get('coding-box-test-results .person-toolbar .search-input').scrollIntoView().should('be.visible').then(([input]) => {
      const placeholder = getComputedStyle(input, '::placeholder');
      const background = getComputedStyle(input.closest('.search-container')!).backgroundColor;
      expect(placeholder.opacity).to.equal('1');
      const [dark, light] = [luminance(placeholder.color), luminance(background)].sort((a, b) => a - b);
      expect((light + 0.05) / (dark + 0.05), 'placeholder contrast').to.be.at.least(4.5);
    });
  });

  it('renders a delayed response without another user interaction', () => {
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/quick-search?*', {
      delay: 700,
      body: {
        query: 'P01',
        limit: 8,
        persons: [{
          kind: 'person', id: 7, label: 'Person P01', personId: 7
        }],
        booklets: [],
        units: [],
        responses: [],
        totals: {
          person: 1, booklet: 0, unit: 0, response: 0
        }
      }
    }).as('search');

    openSearch();
    cy.wait('@search');

    cy.get('coding-box-test-results-search mat-spinner').should('not.exist');
    cy.get('coding-box-test-results-search .result-item').should('contain.text', 'Person P01');
    cy.get('coding-box-test-results-search .type-count').first().should('have.text', '1');
  });

  it('ends loading after a delayed failure', () => {
    cy.intercept('GET', '**/api/admin/workspace/5/test-results/quick-search?*', {
      delay: 700,
      statusCode: 503,
      body: { message: 'Search unavailable' }
    }).as('search');

    openSearch();
    cy.wait('@search');

    cy.get('coding-box-test-results-search mat-spinner').should('not.exist');
    cy.get('coding-box-test-results-search .result-item').should('not.exist');
    cy.get('coding-box-test-results-search').should('contain.text', 'Mindestens ein Suchbereich konnte nicht geladen werden.');
  });
});
