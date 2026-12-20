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
import { TestResultsTablePreferences } from '../../apps/frontend/src/app/ws-admin/components/test-results/test-results-table-preferences.service';
import translations from '../../apps/frontend/src/assets/i18n/de.json';

class AppServiceMock {
  selectedWorkspaceId = 9;
  readonly selectedWorkspaceId$ = new BehaviorSubject(9);
}

function openFilters() {
  cy.get('.filter-toggle').should('have.attr', 'aria-expanded', 'false');
  cy.get('.filter-toggle').click().should('have.attr', 'aria-expanded', 'true');
  cy.get('#flat-filters').should('be.visible');
}

describe('Log thresholds and coverage', () => {
  it('saves fractional log thresholds as whole milliseconds', () => {
    cy.mount(TestResultsFlatTableSettingsDialogComponent, {
      imports: [GermanTranslationsTestingModule],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: {} },
        { provide: MatDialogRef, useValue: { close: cy.stub().as('saveSettings') } }
      ]
    });
    cy.contains('label[for="filter-focus-loss-threshold"]', 'Langer Fokusverlust').should('exist');
    cy.get('#filter-focus-loss-threshold').clear().type('12000.5');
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
        if (req.query.longLoading === 'resource') req.alias = 'longLoadingResponses';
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
        TestResultsTablePreferences,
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
    cy.contains('.log-status-chip', 'Testheft').should('contain.text', 'Regeln: 1');

    openFilters();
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

describe('TestResultsFlatTableComponent', () => {
  beforeEach(() => {
    cy.window().then(win => {
      win.localStorage.setItem('id_token', 'ct-dummy-token');
    });

    const endpoint = '/api/admin/workspace/9/test-results/flat-responses';
    const codes = ['P001', 'P002', 'Q001', 'Q002'];
    cy.intercept('GET', endpoint + '/filter-options', {
      codes, groups: [], logins: [], booklets: [], units: [], responses: [],
      responseStatuses: [], tags: [], processingDurations: [], unitProgresses: [],
      sessionBrowsers: [], sessionOs: [], sessionScreens: [], sessionIds: []
    });
    cy.intercept({ method: 'GET', pathname: endpoint }, req => {
      const data = codes.filter(code => code.startsWith(String(req.query.code ?? '')))
        .map((code, index) => ({
          responseId: 123 + index,
          unitId: 456,
          personId: 789 + index,
          code,
          group: 'G1',
          login: 'user1',
          booklet: 'B1',
          unit: 'U1',
          response: 'VAR_1',
          responseStatus: 'VALUE_CHANGED',
          responseValue: '42',
          tags: ['tag-a']
        }));
      req.reply({ data, total: data.length, page: 1, limit: 50 });
    }).as('flatResponses');

    cy.mount(TestResultsFlatTableComponent, {
      imports: [GermanTranslationsTestingModule],
      providers: [
        provideHttpClient(),
        TestResultService,
        TestResultsTablePreferences,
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
    cy.contains('mat-label', /^Code$/).parents('mat-form-field').find('input').as('code');
  });

  it('allows opening the collapsed filters on narrow screens', () => {
    cy.viewport(600, 800);
    cy.get('#flat-filters').should('not.be.visible');
    openFilters();
    cy.get('@code').should('be.visible');
  });

  it('keeps the selected code checked after filtering changes its index', () => {
    openFilters();
    cy.get('@code').click();
    cy.contains('mat-option', 'Q002').click();
    cy.wait('@flatResponses').its('request.query.code').should('equal', 'Q002');
    cy.get('@code').should('have.value', 'Q002').blur();
    cy.get('@code').click();
    cy.contains('mat-option', 'Q002').should('have.attr', 'aria-selected', 'true');
  });

  it('requests flat responses via /test-results/flat-responses', () => {
    openFilters();
    cy.contains('mat-label', 'Antwortstatus').click();
    cy.contains('mat-label', 'Antwortstatus')
      .parents('mat-form-field')
      .find('input')
      .type('VALUE_CHANGED');
    cy.wait('@flatResponses').its('request.query.responseStatus').should('equal', 'VALUE_CHANGED');
  });

  it('does not accept a replacement suggestion at the previously highlighted index on Enter', () => {
    openFilters();
    cy.clock(Date.now(), ['setInterval', 'clearInterval']);
    cy.get('@code').type('P');
    cy.get('mat-option').should('have.length', 2);
    cy.get('@code').type('{downarrow}{downarrow}');
    cy.contains('mat-option', 'P002').invoke('attr', 'id').then(id => {
      cy.get('@code').should('have.attr', 'aria-activedescendant', id);
    });

    cy.get('@code').type('{selectall}Q');
    cy.contains('mat-option', 'Q002').should('be.visible');
    cy.get('@code').type('{enter}').should('have.value', 'Q');
    cy.tick(401);
    cy.wait('@flatResponses').its('request.query.code').should('equal', 'Q');
    cy.get('table').should('contain.text', 'Q001').and('contain.text', 'Q002');
  });

  it('does not mark a replacement suggestion as selected after a mouse selection', () => {
    openFilters();
    cy.get('@code').click();
    cy.contains('mat-option', 'P001').click();
    cy.get('@code').should('have.value', 'P001').type('{selectall}Q');
    cy.contains('mat-option', 'Q001').should('have.attr', 'aria-selected', 'false');
  });

  it('applies the first edit after choosing an autocomplete suggestion', () => {
    openFilters();
    cy.clock(Date.now(), ['setInterval', 'clearInterval']);
    cy.get('@code').click();
    cy.contains('mat-option', 'P001').click();
    cy.wait('@flatResponses').its('request.query.code').should('equal', 'P001');
    cy.get('table').should('contain.text', 'P001').and('not.contain.text', 'P002');

    // Finish the debounce window for the selection before editing the selected value.
    cy.tick(401);
    cy.get('@code').type('{end}{backspace}').should('have.value', 'P00');
    cy.tick(401);
    cy.wait('@flatResponses').its('request.query.code').should('equal', 'P00');
    cy.get('table').should('contain.text', 'P001').and('contain.text', 'P002');
    cy.get('@flatResponses.all').should('have.length', 3);
  });
});
