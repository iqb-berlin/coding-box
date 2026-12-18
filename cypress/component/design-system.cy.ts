import {
  ChangeDetectionStrategy, Component, inject, signal
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogClose } from '@angular/material/dialog';
import { ActionGroupComponent } from '../../apps/frontend/src/app/shared/components/action-group/action-group.component';
import { AutocompleteFilterComponent } from '../../apps/frontend/src/app/shared/components/autocomplete-filter/autocomplete-filter.component';
import { DialogComponent } from '../../apps/frontend/src/app/shared/components/dialog/dialog.component';
import { LoadingStateComponent } from '../../apps/frontend/src/app/shared/components/loading-state/loading-state.component';
import { FeedbackComponent } from '../../apps/frontend/src/app/shared/components/feedback/feedback.component';
import { ProgressComponent } from '../../apps/frontend/src/app/shared/components/progress/progress.component';
import { StatusBadgeComponent } from '../../apps/frontend/src/app/shared/components/status-badge/status-badge.component';
import { TableRegionComponent } from '../../apps/frontend/src/app/shared/components/table-region/table-region.component';
import { WorkspaceActionsComponent } from '../../apps/frontend/src/app/shared/components/workspace-actions/workspace-actions.component';
import { checkAccessibility, sizes } from '../support/design-checks';

@Component({
  imports: [DialogComponent, MatButtonModule, MatDialogClose],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <coding-box-dialog titleText="Änderungen verwerfen?" variant="warning">
      <p>Die eingegebenen Filter werden zurückgesetzt.</p>
      <button dialogAction mat-button [mat-dialog-close]="false">Abbrechen</button>
      <button dialogAction mat-flat-button color="warn" [mat-dialog-close]="true">Verwerfen</button>
    </coding-box-dialog>
  `
})
class ExampleDialog {}

@Component({
  imports: [
    ActionGroupComponent, AutocompleteFilterComponent, LoadingStateComponent, TableRegionComponent,
    WorkspaceActionsComponent, MatButtonModule, FeedbackComponent, StatusBadgeComponent, ProgressComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="app--workspace">
      <h1>Komponentenübersicht</h1>
      <h2>Aktionen</h2>
      <coding-box-workspace-actions aria-label="Arbeitsbereich">
        <button primaryAction mat-flat-button color="primary" (click)="open()">Dialog öffnen</button>
        <button listAction mat-stroked-button>Aktualisieren</button>
        <button detailAction mat-button disabled>Speichern</button>
      </coding-box-workspace-actions>
      <h2>Filter und Auswahl</h2>
      <coding-box-action-group label="Filter">
        <coding-box-autocomplete-filter label="Aufgabe" [options]="['A1', 'B2']" [value]="value()"
          [errorText]="value() === '[' ? 'Ungültiger Ausdruck' : ''" (valueChange)="value.set($event)" />
        <button mat-button (click)="value.set('')">Zurücksetzen</button>
      </coding-box-action-group>
      <h2>Tabelle</h2>
      <coding-box-table-region label="Ergebnisse">
        <table class="mat-elevation-z2">
          <thead><tr><th>Aufgabe</th><th>Status</th><th>Antworten</th></tr></thead>
          <tbody>
            <tr><td>A1</td><td><coding-box-status-badge tone="success">Vollständig</coding-box-status-badge></td><td>12</td></tr>
            <tr><td>B2</td><td><coding-box-status-badge tone="warning">Unvollständig</coding-box-status-badge></td><td>5</td></tr>
            <tr><td>C3</td><td><coding-box-status-badge tone="error">Fehler</coding-box-status-badge></td><td>0</td></tr>
          </tbody>
        </table>
      </coding-box-table-region>
      <coding-box-loading-state [diameter]="32">Ergebnisse werden geladen</coding-box-loading-state>
      <coding-box-progress label="Ergebnisse" [percent]="0" />
      <coding-box-feedback kind="empty">Keine weiteren Aufgaben vorhanden.</coding-box-feedback>
      <coding-box-feedback kind="info">Drei Aufgaben geladen.</coding-box-feedback>
      <coding-box-feedback kind="warning">Eine Bewertung steht noch aus.</coding-box-feedback>
      @if (value() === '[') {
        <coding-box-feedback kind="error">Der Filter konnte nicht angewendet werden.</coding-box-feedback>
      }
    </main>
  `,
  styles: [`
    main { padding: var(--space-md); background: var(--ui-canvas); color: var(--ui-ink); }
    h2 { margin-block: var(--space-md) var(--space-sm); font-size: var(--type-title); }
    table { width: 100%; min-width: 36rem; background: var(--ui-surface); border-collapse: collapse; }
    th, td { padding: var(--space-sm); text-align: start; border-bottom: 1px solid var(--ui-line); }
  `]
})
class ComponentLibrary {
  readonly value = signal('');
  private readonly dialog = inject(MatDialog);

  open() {
    this.dialog.open(ExampleDialog).afterClosed().subscribe(reset => {
      if (reset) this.value.set('');
    });
  }
}

describe('Component library', () => {
  for (const { name, width, height } of sizes) {
    it(`renders the shared controls on ${name} and restores focus after cancelling`, () => {
      cy.viewport(width, height);
      cy.mount(ComponentLibrary);
      cy.get('coding-box-table-region').should(width < 608 ? 'have.attr' : 'not.have.attr', 'tabindex');
      cy.get('main').should(([main]) => {
        expect(main.scrollWidth).to.be.at.most(main.clientWidth + 1);
      });
      cy.contains('button', 'Dialog öffnen').should('have.css', 'background-color', 'rgb(0, 96, 100)');
      cy.get('coding-box-table-region table').should('not.have.css', 'box-shadow', 'none');
      cy.get('coding-box-progress mat-progress-bar').should('have.attr', 'aria-valuenow', '0');
      cy.get('coding-box-status-badge').should('have.length', 3);
      cy.get('input').click();
      cy.contains('mat-option', 'B2').click();
      cy.get('input').should('have.value', 'B2').clear().type('[');
      cy.contains('mat-error', 'Ungültiger Ausdruck').should('be.visible');
      cy.get('input').should('have.attr', 'aria-invalid', 'true').blur();
      cy.get('coding-box-loading-state[role="status"]').should('contain.text', 'Ergebnisse');
      checkAccessibility();
      cy.contains('button', 'Dialog öffnen').focus().click();
      cy.get('coding-box-feedback[role="alert"]').should('contain.text', 'Filter');
      cy.contains('button', 'Verwerfen').should('have.css', 'background-color', 'rgb(211, 47, 47)');
      cy.get('mat-dialog-actions button').should('have.length', 2);
      cy.get('mat-dialog-container').should('have.attr', 'aria-labelledby');
      checkAccessibility();
      cy.contains('button', 'Abbrechen').click();
      cy.focused().should('contain.text', 'Dialog öffnen');
      cy.get('input').should('have.value', '[');
      cy.contains('button', 'Dialog öffnen').click();
      cy.contains('button', 'Verwerfen').click();
      cy.get('input').should('have.value', '');
    });
  }
});
