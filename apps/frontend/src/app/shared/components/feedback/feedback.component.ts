import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatIcon } from '@angular/material/icon';

@Component({
  selector: 'coding-box-feedback',
  imports: [MatIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-kind]': 'kind()',
    '[attr.role]': "kind() === 'error' ? 'alert' : 'status'"
  },
  template: `
    <mat-icon aria-hidden="true">{{ icons[kind()] }}</mat-icon>
    <span><ng-content /></span>
  `,
  styles: [`
    :host {
      display: flex;
      align-items: flex-start;
      gap: var(--space-compact);
      margin: var(--space-md) 0;
      padding: var(--space-md);
      border: 1px solid var(--ui-info-line);
      border-radius: var(--radius-md);
      color: var(--ui-info);
      background: var(--ui-info-bg);
      font-size: var(--type-label);
      font-weight: 500;
    }
    mat-icon { flex-shrink: 0; }
    span { min-width: 0; overflow-wrap: anywhere; }
    :host([data-kind='error']) {
      background: var(--ui-error-tint);
      border-color: var(--ui-brown-bg);
      color: var(--ui-error);
    }
    :host([data-kind='warning']) {
      background: var(--ui-warning-bg);
      border-color: var(--ui-warning-line);
      color: var(--ui-warning);
    }
    :host([data-kind='empty']) {
      align-items: center;
      gap: var(--space-sm);
      background: var(--ui-surface-raised);
      border: 1px dashed color-mix(in srgb, var(--ui-shadow) 16%, transparent);
      color: var(--ui-muted);
      margin-top: 0;
      font-weight: 400;
    }
    :host([data-kind='empty']) mat-icon { color: var(--ui-brand); }
  `]
})
export class FeedbackComponent {
  readonly kind = input.required<'empty' | 'info' | 'warning' | 'error'>();
  protected readonly icons = {
    empty: 'info', info: 'info', warning: 'warning', error: 'error'
  };
}
