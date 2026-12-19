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
import { FilterBarComponent } from '../../apps/frontend/src/app/shared/components/filter-bar/filter-bar.component';
import { PageHeaderComponent } from '../../apps/frontend/src/app/shared/components/page-header/page-header.component';
import { SplitViewComponent } from '../../apps/frontend/src/app/shared/components/split-view/split-view.component';
import { TableToolbarComponent } from '../../apps/frontend/src/app/shared/components/table-toolbar/table-toolbar.component';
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
    FilterBarComponent, PageHeaderComponent, SplitViewComponent, TableToolbarComponent,
    ActionGroupComponent, AutocompleteFilterComponent, LoadingStateComponent, TableRegionComponent,
    WorkspaceActionsComponent, MatButtonModule, FeedbackComponent, StatusBadgeComponent, ProgressComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="app--workspace">
      <coding-box-page-header>
        <h1 pageTitle>Komponentenübersicht</h1>
        <p pageDescription>Beispiele für die Kodierbox</p>
        <coding-box-status-badge appearance="outlined" icon="info">Vorschau</coding-box-status-badge>
      </coding-box-page-header>
      <h2>Aktionen</h2>
      <coding-box-workspace-actions aria-label="Arbeitsbereich">
        <button primaryAction mat-flat-button color="primary" (click)="open()">Dialog öffnen</button>
        <button listAction mat-stroked-button>Aktualisieren</button>
        <button detailAction mat-button disabled>Speichern</button>
      </coding-box-workspace-actions>
      <h2>Filter und Auswahl</h2>
      <coding-box-filter-bar label="Aufgaben filtern">
        <coding-box-autocomplete-filter label="Aufgabe" [options]="['A1', 'B2']" [value]="value()"
          [errorText]="value() === '[' ? 'Ungültiger Ausdruck' : ''" (valueChange)="value.set($event)" />
        <coding-box-action-group filterActions label="Filter">
          <button mat-button (click)="value.set('')">Zurücksetzen</button>
        </coding-box-action-group>
      </coding-box-filter-bar>
      <h2>Tabelle</h2>
      <coding-box-table-toolbar label="Ergebnisaktionen">
        <span tableSummary>3 Aufgaben</span>
        <button mat-button (click)="value.set('A1')">Erste Aufgabe auswählen</button>
      </coding-box-table-toolbar>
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
      <coding-box-feedback kind="info" announce="off">Drei Aufgaben geladen.</coding-box-feedback>
      <coding-box-feedback kind="warning">Eine Bewertung steht noch aus.</coding-box-feedback>
      @if (value() === '[') {
        <coding-box-feedback kind="error">
          <strong feedbackTitle>Fehler</strong>
          Der Filter konnte nicht angewendet werden.
          <button feedbackAction mat-button (click)="value.set('')">Filter löschen</button>
        </coding-box-feedback>
      }
      <h2>Arbeitsansicht</h2>
      <coding-box-split-view label="Breite der Vorschau" panelId="preview">
        <div splitMain class="task">Aufgabe</div>
        <div>Vorschau</div>
      </coding-box-split-view>
    </main>
  `,
  styles: [`
    .task { flex: 1; min-width: 0; }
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
  it('resizes the side panel by keyboard and keeps its width when stacking the panes', () => {
    cy.viewport(1366, 900);
    cy.mount(ComponentLibrary);
    cy.get('[role="separator"]').as('handle').should('have.attr', 'aria-controls', 'preview');
    cy.get('@handle').focus().type('{leftarrow}').should('have.attr', 'aria-valuenow', '360');
    cy.get('#preview').should('have.css', 'width', '360px');
    cy.get('@handle').type('{home}').should('have.attr', 'aria-valuenow', '250');
    cy.get('@handle').type('{end}').should(handle => {
      expect(handle.attr('aria-valuenow')).to.equal(handle.attr('aria-valuemax'));
    });
    cy.get('@handle').type('{home}{leftarrow}');
    cy.viewport(390, 844);
    cy.get('@handle').should('not.be.visible');
    cy.get('#preview').should('be.visible');
    cy.viewport(1366, 900);
    cy.get('#preview').should('have.css', 'width', '260px');
  });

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
      cy.get('coding-box-table-region coding-box-status-badge').should('have.length', 3);
      cy.get('coding-box-page-header').should('contain.text', 'Vorschau').find('h1').should('exist');
      cy.get('coding-box-filter-bar[role="search"]').should('have.attr', 'aria-label', 'Aufgaben filtern');
      cy.get('coding-box-table-toolbar[role="group"]').should('contain.text', '3 Aufgaben');
      cy.get('coding-box-feedback[data-kind="info"]').should('not.have.attr', 'role');
      cy.get('coding-box-feedback[data-kind="warning"]').should('have.attr', 'role', 'status');
      cy.get('mat-form-field').should(([field]) => {
        const styles = field.ownerDocument.defaultView!.getComputedStyle(field);
        const outline = styles.getPropertyValue('--mat-form-field-outlined-outline-color').trim();
        expect(outline).to.equal(styles.getPropertyValue('--ui-field-outline').trim()).and.not.be.empty;
      });
      cy.get('[role="separator"]').should(width > 1200 ? 'be.visible' : 'not.be.visible');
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
      cy.contains('button', 'Erste Aufgabe auswählen').click();
      cy.get('input').should('have.value', 'A1').clear().type('[').blur();
      cy.contains('button', 'Filter löschen').click();
      cy.get('coding-box-feedback[role="alert"]').should('not.exist');
      cy.get('input').should('have.value', '');
    });
  }
});
