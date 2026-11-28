import { openFixturePage, workspaceRequest } from '../support/live-workspace';

describe('double-coded review with real decisions', () => {
  after(() => { cy.task('workflows:cleanup', null, { log: false }); });

  it('applies a decision for two disagreeing coders and persists the final response code', () => {
    openFixturePage('workflows:setup', 'coding/manual').then(workspaceId => {
      cy.task<number>('workflows:prepare-review-conflict').then(responseId => {
        cy.get('.manual-coding-tabs').contains('Durchführung').click();
        cy.contains('button', 'Doppelkodierungsreview').click();
        cy.get('coding-box-double-coded-review tr').filter(':has(.decision-select-field)').should('have.length', 1).as('conflict');
        cy.get('@conflict').find('.coder-code-value').should(codes => {
          expect(codes.toArray().map(code => code.textContent?.trim()).sort()).to.deep.equal(['0', '1']);
        });
        cy.intercept('PUT', `**/double-coded-review/${responseId}/draft`).as('draft');
        cy.get('@conflict').find('.decision-select-field mat-select').click();
        let finalCode: number;
        // Either coder can be preselected. Make a different, observable decision.
        cy.get('mat-option[aria-selected="false"] .decision-option-code:visible').first().then(option => {
          finalCode = Number(option.text().trim());
          expect(finalCode).to.be.oneOf([0, 1]);
          cy.wrap(option).click();
        });
        cy.wait('@draft').its('response.statusCode').should('eq', 200);
        cy.intercept('POST', '**/double-coded-review/apply-resolutions').as('apply');
        cy.contains('coding-box-double-coded-review button', 'Entscheidungen anwenden').should('be.enabled').click();
        cy.wait('@apply').then(({ request, response }) => {
          expect(request.body.decisions[0]).to.include({ responseId, code: finalCode, score: finalCode });
          expect(response?.body).to.include({ appliedCount: 1, failedCount: 0 });
        });
        cy.get('coding-box-double-coded-review .applied-code-value').should(value => { expect(value.text().trim()).to.equal(String(finalCode)); });
        workspaceRequest(workspaceId, 'coding/responses/CODING_COMPLETE?version=v2').then(({ body }) => {
          expect(body.data.find((row: { id: number }) => row.id === responseId))
            .to.include({ code_v2: finalCode, score_v2: finalCode });
        });
      });
    });
  });
});
