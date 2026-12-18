import {
  ChangeDetectionStrategy, Component, computed, input
} from '@angular/core';
import { MatProgressBar } from '@angular/material/progress-bar';

@Component({
  selector: 'coding-box-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatProgressBar],
  template: `
    <mat-progress-bar [attr.aria-label]="label()" [mode]="value() === null ? 'indeterminate' : 'determinate'"
      [value]="value() ?? 0" />
  `,
  styles: [`
    :host { display: block; min-width: 0; overflow: hidden; }
    mat-progress-bar { border-radius: inherit; }
  `]
})
export class ProgressComponent {
  readonly label = input.required<string>();
  readonly percent = input<number | null | undefined>(null);
  readonly value = computed(() => {
    const percent = this.percent();
    return typeof percent === 'number' && Number.isFinite(percent) ?
      Math.max(0, Math.min(100, percent)) : null;
  });
}
