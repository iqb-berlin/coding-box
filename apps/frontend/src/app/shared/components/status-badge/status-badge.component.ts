import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatIcon } from '@angular/material/icon';

export type StatusTone = 'info' | 'success' | 'warning' | 'error' | 'neutral';

@Component({
  selector: 'coding-box-status-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon],
  host: { '[attr.data-tone]': 'tone()', '[class.outlined]': "appearance() === 'outlined'" },
  template: `
    @if (icon()) { <mat-icon aria-hidden="true">{{ icon() }}</mat-icon> }
    <ng-content />
  `,
  styles: [`
    :host {
      display: flex;
      align-items: center;
      width: fit-content;
      max-width: 100%;
      box-sizing: border-box;
      gap: var(--space-xs);
      padding: var(--space-xs) var(--space-sm-plus);
      border-radius: var(--radius-lg);
      font-size: var(--type-caption);
      font-weight: 500;
      background: var(--ui-canvas);
      color: var(--ui-brand);
      overflow-wrap: anywhere;
    }
    mat-icon {
      flex-shrink: 0;
      font-size: var(--type-body);
      height: 16px;
      width: 16px;
    }
    :host([data-tone='success']) { background: var(--ui-success-bg); color: var(--ui-success); }
    :host([data-tone='warning']) { background: var(--ui-warning-bg); color: var(--ui-warning); }
    :host([data-tone='error']) { background: var(--ui-error-bg); color: var(--ui-error); }
    :host([data-tone='neutral']) { color: var(--ui-ink); }
    :host(.outlined) {
      display: inline-flex;
      gap: var(--space-xs-plus);
      min-height: 28px;
      padding: var(--space-2xs) var(--space-sm);
      border: 1px solid var(--ui-subtle);
      border-radius: var(--radius-md);
      font-size: inherit;
      font-weight: 600;
      line-height: 1.2;
    }
    :host(.outlined) mat-icon {
      width: 18px;
      height: 18px;
      font-size: var(--type-title);
    }
    :host(.outlined[data-tone='info']) {
      border-color: var(--ui-info-accent);
      background: var(--ui-info-tint);
      color: var(--ui-info);
    }
    :host(.outlined[data-tone='warning']) { border-color: var(--ui-warning-accent); }
    :host(.outlined[data-tone='success']) {
      border-color: var(--ui-success-accent);
      color: var(--ui-success-strong);
    }
    :host(.outlined[data-tone='error']) {
      border-color: var(--ui-error-accent);
      background: var(--ui-error-tint);
      color: var(--ui-error-line);
    }
  `]
})
export class StatusBadgeComponent {
  readonly tone = input<StatusTone>('info');
  readonly appearance = input<'filled' | 'outlined'>('filled');
  readonly icon = input('');
}
