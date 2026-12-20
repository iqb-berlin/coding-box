import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'coding-box-table-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Keep the native tab order for search fields, selects and independent actions.
  host: { role: 'group', '[attr.aria-label]': 'label()' },
  template: `
    <ng-content select="[tableSearch]" />
    <ng-content select="[tableSummary]" />
    <ng-content />
  `,
  styles: [`
    :host {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: var(--space-compact);
      min-width: 0;
    }
  `]
})
export class TableToolbarComponent {
  readonly label = input.required<string>();
}
