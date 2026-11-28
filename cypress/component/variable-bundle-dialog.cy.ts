import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { GermanTranslationsTestingModule } from '../../apps/frontend/src/testing/german-translations';
import { AppService } from '../../apps/frontend/src/app/core/services/app.service';
import { CodingJobBackendService } from '../../apps/frontend/src/app/coding/services/coding-job-backend.service';
import { VariableBundleDialogComponent } from '../../apps/frontend/src/app/coding/components/variable-bundle-dialog/variable-bundle-dialog.component';

describe('variable bundle dialog', () => {
  it('filters and selects the intended variable with a slow floating label', () => {
    cy.mount(VariableBundleDialogComponent, {
      imports: [GermanTranslationsTestingModule],
      providers: [
        { provide: MatDialogRef, useValue: {} },
        { provide: AppService, useValue: {} },
        { provide: CodingJobBackendService, useValue: {} },
        { provide: MAT_DIALOG_DATA, useValue: { isEdit: false, preloadedIncompleteVariables: [
          { unitName: 'UNIT_A', variableId: 'VAR_1' }, { unitName: 'UNIT_A', variableId: 'VAR_2' }
        ] } }
      ]
    });
    cy.get('input[placeholder="Filter nach Variablen-ID"]').as('filter')
      .closest('mat-form-field').find('label').invoke('css', 'transition-duration', '800ms').click();
    cy.get('@filter').should('be.focused').type('VAR_2').should('have.value', 'VAR_2');
    cy.get('.variable-card').should('have.length', 1).and('contain.text', 'UNIT_A_VAR_2').click();
    cy.get('.selection-count').should('contain.text', '1 von 1');
  });
});
