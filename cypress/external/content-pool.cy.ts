import { exactText, openFixturePage, workspaceRequest } from '../support/live-workspace';

type Reference = { acpId: string; filename: string; sha256: string };
type WorkspaceFile = { id: number; filename: string };

it('imports a real Content Pool package and verifies the downloaded reference file', () => {
  openFixturePage('external:setup', 'test-files').then(workspaceId => {
    cy.task<Reference>('external:reference', null, { log: false }).then(ref => {
      const files = `files?searchText=${encodeURIComponent(ref.filename)}`;
      workspaceRequest(workspaceId, files).then(({ body }) => {
        expect(body.data.filter((file: WorkspaceFile) => file.filename === ref.filename)).to.be.empty;
      });
      cy.reload();
      cy.contains('button', 'ACP aus Content Pool').click();
      cy.intercept('POST', '**/content-pool/acps').as('acps');
      cy.contains('button', 'ACPs laden').click();
      cy.wait('@acps').then(({ response }) => {
        const packageRow = response?.body.acps.find((acp: { id: string }) => String(acp.id) === ref.acpId);
        expect(packageRow, 'configured reference ACP').to.exist;
        cy.get('coding-box-content-pool-import-dialog mat-select').click();
        cy.contains('mat-option', exactText(packageRow.name || packageRow.packageId || packageRow.id)).click();
      });
      cy.intercept('POST', '**/content-pool/import-acp/start').as('start');
      cy.contains('button', 'ACP importieren').click();
      cy.wait('@start').its('request.body.acpId').should('eq', ref.acpId);
      cy.get('coding-box-content-pool-import-dialog', { timeout: 120_000 }).should('not.exist');
      workspaceRequest(workspaceId, files).then(({ body }) => {
        const matches = body.data.filter((file: WorkspaceFile) => file.filename === ref.filename);
        expect(matches).to.have.length(1);
        workspaceRequest(workspaceId, `files/${matches[0].id}/download`).then(async ({ body: download }) => {
          expect(download.filename).to.equal(ref.filename);
          const bytes = Uint8Array.from(Cypress.Buffer.from(download.base64Data, 'base64'));
          const digest = await crypto.subtle.digest('SHA-256', bytes);
          expect(Cypress.Buffer.from(digest).toString('hex')).to.equal(ref.sha256);
        });
      });
    });
  });
});
