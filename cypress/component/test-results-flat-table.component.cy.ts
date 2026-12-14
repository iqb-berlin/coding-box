import { GermanTranslationsTestingModule } from '../../apps/frontend/src/testing/german-translations';
import { BehaviorSubject, of } from 'rxjs';
import { provideHttpClient } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';

import { SERVER_URL } from '../../apps/frontend/src/app/injection-tokens';
import { AppService } from '../../apps/frontend/src/app/core/services/app.service';
import { BackendService } from '../../apps/frontend/src/app/core/services/backend.service';
import { TestResultService } from '../../apps/frontend/src/app/shared/services/test-result/test-result.service';
import { TestResultsTablePreferences } from '../../apps/frontend/src/app/ws-admin/components/test-results/test-results-table-preferences.service';
import { TestResultsFlatTableComponent } from '../../apps/frontend/src/app/ws-admin/components/test-results/test-results-flat-table.component';
import translations from '../../apps/frontend/src/assets/i18n/de.json';

class AppServiceMock {
  selectedWorkspaceId = 9;
  readonly selectedWorkspaceId$ = new BehaviorSubject(9);
}

describe('TestResultsFlatTableComponent', () => {
  it('requests flat responses via /test-results/flat-responses', () => {
    cy.viewport(600, 800);
    cy.window().then(win => {
      win.localStorage.setItem('id_token', 'ct-dummy-token');
    });

    cy.intercept('GET', '**/admin/workspace/9/test-results/flat-responses/filter-options*', {
      body: {
        codes: [], logins: [], groups: [], booklets: [], units: [], responses: [], responseStatuses: [], tags: []
      }
    });
    let callIndex = 0;
    cy.intercept(
      'GET',
      /\/admin\/workspace\/9\/test-results\/flat-responses(?:\?|$)/,
      req => {
        callIndex += 1;
        expect(req.url).to.contain(
          '/admin/workspace/9/test-results/flat-responses'
        );
        if (callIndex >= 2) {
          expect(req.query.responseStatus).to.eq('VALUE_CHANGED');
        }
        req.reply({
          statusCode: 200,
          body: {
            data: [
              {
                responseId: 123,
                unitId: 456,
                personId: 789,
                code: 'P001',
                group: 'G1',
                login: 'user1',
                booklet: 'B1',
                unit: 'U1',
                response: 'VAR_1',
                responseStatus: 'VALUE_CHANGED',
                responseValue: '42',
                tags: ['tag-a']
              }
            ],
            total: 1,
            page: 1,
            limit: 50
          }
        });
      }
    ).as('flatResponses');

    cy.mount(TestResultsFlatTableComponent, {
      imports: [GermanTranslationsTestingModule],
      providers: [
        TestResultsTablePreferences,
        provideHttpClient(),
        TestResultService,
        { provide: SERVER_URL, useValue: '/api/' },
        { provide: AppService, useClass: AppServiceMock },
        { provide: BackendService, useValue: {} },
        {
          provide: MatSnackBar,
          useValue: {
            open: () => ({ dismiss: () => {} })
          }
        },
        {
          provide: MatDialog,
          useValue: {
            open: () => ({ afterClosed: () => of(undefined), close: () => {} })
          }
        }
      ]
    }).then(({ fixture }) => {
      const translate = fixture.debugElement.injector.get(TranslateService);
      translate.setTranslation('de', translations);
      translate.use('de');
      fixture.autoDetectChanges();
    });

    cy.wait('@flatResponses', { timeout: 20000 });
    cy.contains('P001');
    cy.contains('VAR_1');

    cy.get('#flat-filters').should('not.be.visible');
    cy.get('.filter-toggle').click().should('have.attr', 'aria-expanded', 'true');
    cy.get('#flat-filters').should('be.visible');
    cy.contains('mat-label', 'Antwortstatus').click();
    cy.contains('mat-label', 'Antwortstatus')
      .parents('mat-form-field')
      .find('input')
      .type('VALUE_CHANGED');
    cy.wait('@flatResponses', { timeout: 20000 });
  });
});
