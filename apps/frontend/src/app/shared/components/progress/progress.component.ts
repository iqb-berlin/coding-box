import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatProgressBar } from '@angular/material/progress-bar';

@Component({
  selector: 'coding-box-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatProgressBar],
  template: `
    <mat-progress-bar [attr.aria-label]="label()" [mode]="percent() === null ? 'indeterminate' : 'determinate'"
      [value]="percent() ?? 0" />
  `,
  styles: [':host { display: block; min-width: 0; }']
})
export class ProgressComponent {
  readonly label = input.required<string>();
  readonly percent = input<number | null>(null);
}
