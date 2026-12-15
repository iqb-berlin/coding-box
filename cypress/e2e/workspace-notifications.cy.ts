describe('System notifications in the workspace', () => {
  it('keeps the workspace usable when notices exceed the available height', () => {
    cy.viewport(568, 320);
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5 });
    cy.intercept('GET', '**/api/system-notifications/active', {
      body: [
        {
          id: 1,
          type: 'maintenance',
          severity: 'medium',
          title: 'Wartungsfenster',
          message: 'Bitte schließen Sie offene Kodierjobs vor der Wartung. '.repeat(12),
          dismissible: true,
          updatedAt: '2026-12-01T10:00:00Z'
        },
        {
          id: 2,
          type: 'outage',
          severity: 'critical',
          title: 'Export vorübergehend nicht verfügbar',
          message: 'Die Kodierung ist weiterhin möglich.',
          dismissible: false,
          updatedAt: '2026-12-01T11:00:00Z'
        }
      ]
    });

    cy.visit('/');
    cy.wait('@authData');
    cy.window().then(win => { win.location.hash = '/workspace-admin/5/export'; });
    cy.get('[data-cy="start-export"]').should('exist');
    cy.get('.app--workspace .notification-list').as('notices').should('be.visible');
    cy.get('.router-panel').invoke('height').should('be.greaterThan', 60);
    cy.get('.user-menu-trigger').focus();
    cy.press(Cypress.Keyboard.Keys.TAB);
    cy.get<HTMLElement>('@notices').should(list => {
      expect(list).to.be.focused;
      expect(list[0].scrollHeight).to.be.greaterThan(list[0].clientHeight);
    });
    cy.get('@notices').scrollTo('bottom');
    cy.get<HTMLElement>('@notices').should(list => {
      expect(list[0].scrollTop).to.be.greaterThan(0);
      expect(list[0].scrollWidth).to.equal(list[0].clientWidth);
    });
    cy.get('@notices').find('.severity-critical').should('be.visible');
    cy.get('@notices').scrollTo('top');
    cy.get('@notices').find('.severity-medium button').should('be.visible').click();
    cy.get('@notices').find('.severity-medium').should('not.exist');
    cy.get('@notices').find('.severity-critical').should('be.visible').find('button').should('not.exist');
  });
});
