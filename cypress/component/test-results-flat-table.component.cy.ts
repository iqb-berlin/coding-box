import { GermanTranslationsTestingModule } from '../../apps/frontend/src/testing/german-translations';
import { BehaviorSubject, of } from 'rxjs';
import { provideHttpClient } from '@angular/common/http';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';

import { SERVER_URL } from '../../apps/frontend/src/app/injection-tokens';
import { AppService } from '../../apps/frontend/src/app/core/services/app.service';
import { BackendService } from '../../apps/frontend/src/app/core/services/backend.service';
import { TestResultService } from '../../apps/frontend/src/app/shared/services/test-result/test-result.service';
import { TestResultsFlatTableComponent } from '../../apps/frontend/src/app/ws-admin/components/test-results/test-results-flat-table.component';
import { TestResultsFlatTableSettingsDialogComponent } from '../../apps/frontend/src/app/ws-admin/components/test-results/test-results-flat-table-settings-dialog.component';
import translations from '../../apps/frontend/src/assets/i18n/de.json';

class AppServiceMock {
  selectedWorkspaceId = 9;
  readonly selectedWorkspaceId$ = new BehaviorSubject(9);
}

describe('TestResultsFlatTableComponent', () => {
  it('saves fractional log thresholds as whole milliseconds', () => {
    cy.mount(TestResultsFlatTableSettingsDialogComponent, {
      imports: [GermanTranslationsTestingModule],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: {} },
        { provide: MatDialogRef, useValue: { close: cy.stub().as('saveSettings') } }
      ]
    });
    cy.contains('mat-form-field', 'Langer Fokusverlust').find('input').clear().type('12000.5');
    cy.contains('button', 'Speichern').click();
    cy.get('@saveSettings').should('have.been.calledOnceWith', Cypress.sinon.match({ focusLostThresholdMs: 12001 }));
  });

  it('requests flat responses via /test-results/flat-responses', () => {
    cy.window().then(win => {
      win.localStorage.setItem('id_token', 'ct-dummy-token');
    });

    cy.intercept(
      'GET',
      '**/admin/workspace/**/test-results/flat-responses*',
      req => {
        expect(req.url).to.contain(
          '/admin/workspace/9/test-results/flat-responses'
        );
        if (req.query.responseStatus === 'VALUE_CHANGED') req.alias = 'filteredResponses';
        if (req.query.longLoading === 'true') req.alias = 'longLoadingResponses';
        if (req.query.unitProgress === 'no_logs') req.alias = 'noLogResponses';
        const noLogs = req.query.unitProgress === 'no_logs';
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
                bookletUnitName: 'U1-second',
                hasImportedLogs: !noLogs,
                logAnomalies: noLogs ? [] : [{ code: 'controller_error', severity: 'critical', label: 'Controller-Fehler', evidence: 'CONTROLLER = ERROR', count: 2 }],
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
      fixture.componentRef.setInput('showWorkspaceLogAnomalies', true);
      fixture.autoDetectChanges();
    });

    cy.wait('@flatResponses', { timeout: 20000 });
    cy.contains('P001');
    cy.contains('VAR_1');
    cy.contains('U1-second');
    cy.contains('Original-ID U1');
    cy.contains('.log-status-chip', 'Testheft').should('contain.text', 'Regeln: 1');

    cy.contains('mat-label', 'Antwortstatus').click();
    cy.contains('mat-label', 'Antwortstatus')
      .parents('mat-form-field')
      .find('input')
      .type('VALUE_CHANGED');
    cy.wait('@filteredResponses', { timeout: 20000 });
    cy.contains('mat-label', 'Spezialfilter').parents('mat-form-field').find('mat-select').click();
    cy.contains('mat-option', 'Navigationsmeldung für alle berücksichtigten Aufgaben').scrollIntoView().should('be.visible');
    cy.contains('mat-option', 'Keine Logdaten für diese Auswertung').click();
    cy.get('body').type('{esc}');
    cy.wait('@noLogResponses');
    cy.contains('.log-status-chip', 'Keine Logdaten für diese Auswertung').should('not.have.class', 'clean');
    cy.get('.log-status-count').should('not.exist');

    cy.get('button[aria-label="Filter zurücksetzen"]').click();
    cy.contains('mat-label', 'Spezialfilter').parents('mat-form-field').find('mat-select').click();
    cy.contains('mat-option', 'Keine Logdaten für diese Auswertung').should('have.attr', 'aria-selected', 'false');
    const durationOption = (label: string) => cy.contains('mat-option', label);
    durationOption('Dauer unbestimmt').click();
    durationOption('Kurze protokollierte Laufzeit').should('have.attr', 'aria-disabled', 'true');
    durationOption('Protokollierte Laufzeit').should('have.attr', 'aria-disabled', 'true');
    durationOption('Dauer unbestimmt').click();
    durationOption('Kurze protokollierte Laufzeit').click();
    durationOption('Dauer unbestimmt').should('have.attr', 'aria-disabled', 'true');
    durationOption('Kurze protokollierte Laufzeit').click();
    durationOption('Protokollierte Laufzeit').click();
    durationOption('Dauer unbestimmt').should('have.attr', 'aria-disabled', 'true');
    durationOption('Protokollierte Laufzeit').click();
    cy.contains('mat-option', 'Lange Ressourcenladezeit').click();
    cy.get('body').type('{esc}');
    cy.wait('@longLoadingResponses').its('request.query').should('not.have.property', 'unitProgress');
  });
});
