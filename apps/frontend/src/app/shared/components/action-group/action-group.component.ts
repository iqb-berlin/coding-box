import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'coding-box-action-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'group', '[attr.aria-label]': 'label()' },
  template: '<ng-content />',
  styles: [`
    :host {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: var(--space-sm);
      min-width: 0;
    }

    :host:empty {
      display: none;
    }
  `]
})
export class ActionGroupComponent {
  readonly label = input.required<string>();
}
