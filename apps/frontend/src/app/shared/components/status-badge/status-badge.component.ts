import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatIcon } from '@angular/material/icon';

@Component({
  selector: 'coding-box-status-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon],
  host: { '[attr.data-tone]': 'tone()' },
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
  `]
})
export class StatusBadgeComponent {
  readonly tone = input<'info' | 'success' | 'warning' | 'error'>('info');
  readonly icon = input('');
}
