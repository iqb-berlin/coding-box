describe('Shared appearance of system administration and workspace', () => {
  beforeEach(() => {
    cy.viewport(1366, 900);
    cy.mockKeycloakAuthentication();
    cy.stubWorkspace({ workspaceId: 5, isAdmin: true, accessLevel: 3 });
    cy.intercept('GET', '**/api/admin/users/full', { body: [{ id: 7, username: 'testkonto', isAdmin: false }] });
    cy.intercept('GET', '**/api/admin/users/7/workspaces', { body: [5] });
    cy.intercept('GET', '**/api/admin/workspace', {
      body: { data: [{ id: 5, name: 'E2E Workspace' }], total: 1, page: 1, limit: 20 }
    });
    cy.intercept('GET', '**/api/admin/testcenter/instances', { body: [] });
    cy.intercept('GET', '**/api/admin/content-pool/settings', { body: { enabled: false } });
    cy.intercept('GET', '**/api/admin/database/export/sqlite/available', { body: { available: false } });
    cy.intercept('GET', '**/api/admin/system-notifications', { body: [] });
    cy.visit('/');
    cy.wait('@authData');
  });

  function navigate(path: string) {
    cy.window().then(win => { win.location.hash = path; });
    cy.get('nav .active-link').should('have.attr', 'href').and('include', path);
    cy.document().then(doc => doc.fonts.ready);
  }

  it('shares the workspace layout with system administration and removes it on return home', () => {
    cy.get('.app--home').should('not.have.class', 'app--workspace');
    navigate('/admin/users');
    cy.get('.app--workspace coding-box-admin .navigation').should('be.visible');
    cy.intercept('GET', '**/api/workspace/5/settings/*', { body: { value: '{"enabled":false}' } });
    cy.intercept('GET', '**/api/admin/workspace/token-policy', { body: { scopes: {} } });
    cy.intercept('GET', '**/api/admin/workspace/5/journal*', { body: { data: [], total: 0 } });
    navigate('/workspace-admin/5/settings');
    cy.get('.app--workspace coding-box-ws-admin .navigation').should('be.visible');
    cy.get('.app-brand a').click();
    cy.get('.app--home').should('not.have.class', 'app--workspace');
  });

  it('keeps the selected system tab in the visible part of the navigation after resizing', () => {
    navigate('/admin/settings');
    for (const width of [390, 320, 1366]) {
      cy.viewport(width, 844);
      cy.get('nav .active-link').should(([active]) => {
        const tab = active.getBoundingClientRect();
        const viewport = active.closest('.mat-mdc-tab-link-container')!.getBoundingClientRect();
        expect(tab.left).to.be.at.least(viewport.left - 1);
        expect(tab.right).to.be.at.most(viewport.right + 1);
      });
    }
  });

  it('leaves room for the multiline Testcenter URL hint above the action', () => {
    navigate('/admin/settings');
    for (const width of [568, 430, 390, 375, 320]) {
      cy.viewport(width, 844);
      cy.get('coding-box-testcenter-settings form').should(([form]) => {
        const hint = form.querySelector('mat-hint')!.getBoundingClientRect();
        const save = form.querySelector('button[type=submit]')!.getBoundingClientRect();
        const card = form.closest('mat-card')!;
        const url = form.querySelector('input[name=baseUrl]')!.closest('mat-form-field')!;
        const label = url.querySelector('label')!.getBoundingClientRect();
        expect(card.scrollWidth).to.be.at.most(card.clientWidth + 1);
        expect(label.right).to.be.at.most(url.getBoundingClientRect().right);
        expect(hint.height).to.be.greaterThan(0);
        expect(hint.bottom <= save.top || hint.right <= save.left, 'hint clears save button').to.equal(true);
      });
    }
  });

  it('wraps notification options within the form on small screens', () => {
    navigate('/admin/notifications');
    for (const width of [390, 320]) {
      cy.viewport(width, 844);
      cy.get('.notifications-admin .options mat-checkbox').should(checkboxes => {
        expect(checkboxes).to.have.length(2);
        for (const checkbox of checkboxes.toArray()) {
          const options = checkbox.parentElement!.getBoundingClientRect();
          const label = checkbox.querySelector('label')!.getBoundingClientRect();
          expect(label.right).to.be.at.most(options.right + 1);
          expect(label.right).to.be.at.most(width);
        }
      });
    }
  });

  it('gives workspace search the available width and keeps its label readable', () => {
    navigate('/admin/workspaces');
    for (const width of [390, 320]) {
      cy.viewport(width, 844);
      cy.get('coding-box-workspaces-selection .search-field').should(([field]) => {
        expect(field.clientWidth).to.be.at.least(width - 48);
        const label = field.querySelector('label')!;
        expect(label.scrollWidth).to.be.at.most(label.clientWidth + 1);
      });
    }
  });

  it('uses the same cards across all six settings sections', () => {
    navigate('/admin/settings');
    cy.viewport(390, 844);
    cy.get('coding-box-sys-admin-settings mat-card').should('have.length', 6).each(card => {
      cy.wrap(card).should('have.css', 'border-top-left-radius', '10px');
      cy.wrap(card).find('mat-card-title').should('have.css', 'font-size', '18px');
    });
  });

  it('keeps the codebook search and actions inside the dialog on narrow and short screens', () => {
    cy.intercept('GET', '**/api/admin/workspace/5/coding/job-definitions', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/coding/missings-profiles', { body: [] });
    cy.intercept('GET', '**/api/admin/workspace/5/files/units-with-file-ids', {
      body: [{ id: 1, unitId: 'UNIT', fileName: 'UNIT.vocs', data: JSON.stringify({ variableCodings: [{ id: 'V' }] }) }]
    });
    navigate('/workspace-admin/5/coding/management');
    cy.contains('coding-box-coding-management button', 'Codebook').click();
    cy.get('ngx-codebook-export mat-row').should('contain.text', 'UNIT');
    for (const [width, height] of [[320, 568], [568, 320], [780, 844]]) {
      cy.viewport(width, height);
      cy.get('ngx-codebook-export mat-dialog-content').should(([content]) => {
        const dialog = content.closest('mat-dialog-container')!;
        const actions = dialog.querySelector('mat-dialog-actions')!.getBoundingClientRect();
        expect(content.scrollWidth).to.be.at.most(content.clientWidth + 1);
        expect(content.getBoundingClientRect().bottom).to.be.at.most(actions.top + 1);
        expect(actions.bottom).to.be.at.most(dialog.getBoundingClientRect().bottom + 1);
      });
    }
    cy.contains('ngx-codebook-export button', 'Abbrechen').click();
    cy.get('ngx-codebook-export').should('not.exist');
  });

  it('styles shared user and access dialogs outside the routed component tree', () => {
    navigate('/admin/users');
    cy.viewport(320, 568);
    cy.contains('mat-row', 'testkonto').find('mat-checkbox').click();
    for (const index of [0, 2]) {
      cy.get('coding-box-users-menu button').eq(index).click();
      cy.get('mat-dialog-container').should(([dialog]) => {
        const bounds = dialog.getBoundingClientRect();
        expect(bounds.top).to.be.at.least(0);
        expect(bounds.bottom).to.be.at.most(568);
      });
      cy.get('mat-dialog-container .mat-mdc-dialog-title').should('have.css', 'font-size', '18px');
      cy.get('mat-dialog-actions button').first().should('have.css', 'border-radius', '7px')
        .and('have.css', 'min-height', '40px');
      cy.get('mat-dialog-actions button').last().click();
      cy.get('mat-dialog-container').should('not.exist');
    }
  });
});
