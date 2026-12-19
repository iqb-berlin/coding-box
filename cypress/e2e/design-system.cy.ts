import { navigate, openAdministration } from '../support/administration';
import { checkAccessibility, compareView, sizes } from '../support/design-checks';

describe('Administration and workspace WCAG regression checks', () => {
  for (const { name, width, height } of sizes) {
    function visitAtSize() {
      cy.viewport(width, height);
      openAdministration();
    }

    it(`checks all six settings sections on ${name}`, () => {
      visitAtSize();
      navigate('/admin/settings');
      cy.get('coding-box-sys-admin-settings mat-card').should('have.length', 6);
      cy.get('coding-box-sys-admin-settings mat-card').first().should('be.visible');
      compareView(`settings-${name}`);
      cy.get('coding-box-testcenter-settings form').scrollIntoView().should('be.visible');
      compareView(`testcenter-${name}`);
      checkAccessibility();
    });

    it(`keeps the group selection readable on ${name}`, () => {
      visitAtSize();
      cy.intercept('GET', '**/api/admin/workspace/5/coding/groups/stats', {
        body: [{ groupName: 'Testgruppe', testPersonCount: 1, responsesToCode: 1 }]
      }).as('groups');
      cy.intercept('GET', '**/api/admin/workspace/5/coding/jobs', { body: [] }).as('jobs');
      const route = '/workspace-admin/5/coding/autocoding';
      cy.window().then(win => { win.location.hash = route; });
      cy.location('hash').should('eq', '#' + route);
      cy.wait(['@groups', '@jobs']);
      cy.get('coding-box-test-person-coding mat-select').first().should('be.visible');
      compareView(`autocoding-${name}`);
      checkAccessibility();
      cy.viewport(320, 568);
      cy.get('.group-selection-container label').first().should(([label]) => {
        expect(label.scrollWidth, 'group label').to.be.at.most(label.clientWidth + 1);
      });
      cy.get('.autocoder-hint-box h4 mat-icon').first().should(([icon]) => {
        expect(icon.scrollWidth, 'warning icon').to.be.at.most(icon.clientWidth + 1);
      });
    });

    it(`checks the user editor on ${name}`, () => {
      visitAtSize();
      navigate('/admin/users');
      cy.contains('mat-row', 'testkonto').find('mat-checkbox').click();
      cy.get('coding-box-users-menu button').first().click();
      cy.get('mat-dialog-container input').first().should('be.visible');
      compareView(`edit-user-${name}`);
      checkAccessibility();
      cy.get('mat-dialog-actions button').last().click();
      cy.get('mat-dialog-container').should('not.exist');
    });
  }
});
