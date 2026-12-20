import {
  ChangeDetectionStrategy, Component, computed, input
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';

@Component({
  selector: 'coding-box-feedback',
  imports: [MatIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-kind]': 'kind()',
    '[attr.role]': 'role()',
    '[class.panel]': "appearance() === 'panel'"
  },
  template: `
    <ng-content select="[feedbackIcon]">
      <mat-icon aria-hidden="true">{{ icon() || icons[kind()] }}</mat-icon>
    </ng-content>
    <ng-content select="[feedbackTitle]" />
    <ng-content />
    <ng-content select="[feedbackAction]" />
  `,
  styles: [`
    :host {
      display: flex;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    :host(.panel) {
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
    :host(.panel[data-kind='error']) {
      background: var(--ui-error-tint);
      border-color: var(--ui-brown-bg);
      color: var(--ui-error);
    }
    :host(.panel[data-kind='warning']) {
      background: var(--ui-warning-bg);
      border-color: var(--ui-warning-line);
      color: var(--ui-warning);
    }
    :host(.panel[data-kind='empty']) {
      align-items: center;
      gap: var(--space-sm);
      background: var(--ui-surface-raised);
      border: 1px dashed color-mix(in srgb, var(--ui-shadow) 16%, transparent);
      color: var(--ui-muted);
      margin-top: 0;
      font-weight: 400;
    }
    :host(.panel[data-kind='empty']) mat-icon { color: var(--ui-brand); }
  `]
})
export class FeedbackComponent {
  readonly kind = input.required<'empty' | 'info' | 'warning' | 'error'>();
  readonly icon = input('');
  readonly appearance = input<'panel' | 'inline'>('panel');
  readonly announce = input<'auto' | 'off' | 'polite' | 'assertive'>('auto');
  protected readonly role = computed(() => {
    switch (this.announce()) {
      case 'off': return null;
      case 'polite': return 'status';
      case 'assertive': return 'alert';
      default: return this.kind() === 'error' ? 'alert' : 'status';
    }
  });

  protected readonly icons = {
    empty: 'info', info: 'info', warning: 'warning', error: 'error'
  };
}
