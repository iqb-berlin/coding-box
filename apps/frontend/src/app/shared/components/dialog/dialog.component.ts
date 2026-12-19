import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatDialogTitle, MatDialogContent, MatDialogActions } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';

@Component({
  selector: 'coding-box-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogTitle, MatDialogContent, MatDialogActions, MatIcon],
  host: { '[attr.data-variant]': 'variant()' },
  template: `
    <h2 mat-dialog-title>
      @if (variant() !== 'confirm' && variant() !== 'destructive') {
        <mat-icon aria-hidden="true">{{ variant() }}</mat-icon>
      }
      {{ titleText() }}
    </h2>
    <mat-dialog-content><ng-content /></mat-dialog-content>
    <mat-dialog-actions align="end"><ng-content select="[dialogAction]" /></mat-dialog-actions>
  `,
  styles: [`
    :host { display: contents; }
    mat-icon { vertical-align: middle; margin-inline-end: var(--space-sm); }
    :host([data-variant=warning]) mat-icon { color: var(--ui-warning); }
    :host([data-variant=error]) mat-icon { color: var(--ui-error); }
  `]
})
export class DialogComponent {
  readonly titleText = input.required<string>();
  readonly variant = input<'info' | 'warning' | 'error' | 'confirm' | 'destructive'>('confirm');
}
