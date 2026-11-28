import { exactText, openFixturePage, workspaceRequest } from '../support/live-workspace';

type Reference = { label: string; username: string; password: string; workspace: string; group: string;
  unit: string; variable: string; value: string };

it('imports an external Testcenter group and displays its reference response', () => {
  openFixturePage('external:setup', 'test-results').then(workspaceId => {
    cy.task<Reference>('external:reference', null, { log: false }).then(ref => {
      const filter = new URLSearchParams({ group: ref.group, unit: ref.unit, response: ref.variable, responseValue: ref.value });
      workspaceRequest(workspaceId, `test-results/flat-responses?${filter}`).its('body.total').should('eq', 0);
      cy.get('coding-box-test-results .action-bar').contains('button', 'Import').click();
      cy.contains('mat-list-item', 'Testcenter-Import').click();
      cy.get('input[formControlName="name"]').type(ref.username, { log: false, parseSpecialCharSequences: false });
      cy.get('input[formControlName="pw"]').type(ref.password, { log: false, parseSpecialCharSequences: false });
      cy.get('mat-select[formControlName="testCenter"]').click();
      cy.contains('mat-option', exactText(ref.label)).click();
      cy.get('.auth-form button[type="submit"]').click();
      cy.get('mat-select[formControlName="workspace"] .mat-mdc-select-arrow-wrapper')
        .scrollIntoView().should('be.visible').click({ scrollBehavior: false });
      cy.contains('mat-option', exactText(ref.workspace)).click();
      cy.get('mat-checkbox[formControlName="responses"]').click();
      cy.get('.import-form button[type="submit"]').click();
      cy.contains('td.mat-column-groupName', exactText(ref.group)).closest('tr').find('mat-checkbox').click();
      cy.get('coding-box-test-center-import mat-dialog-actions button[mat-raised-button]').click();
      cy.get('coding-box-test-center-import', { timeout: 120_000 }).should('not.exist');
      cy.reload();
      cy.contains('button', 'Tabellenansicht').click();
      cy.get('coding-box-test-results-flat-table').within(() => {
        cy.contains('mat-form-field', 'Antwortwert').as('valueFilter');
        cy.get('@valueFilter').find('label').click();
        cy.get('@valueFilter').find('input').should('be.focused').type(ref.value, { parseSpecialCharSequences: false });
        cy.get('tr').should(rows => {
          const match = Array.from(rows).some(row => [
            ['group', ref.group], ['unit', ref.unit], ['response', ref.variable], ['responseValue', ref.value]
          ].every(([column, expected]) => row.querySelector(`td.mat-column-${column}`)?.textContent?.trim() === expected));
          expect(match, 'imported group, unit, variable and value in the same row').to.equal(true);
        });
      });
    });
  });
});
