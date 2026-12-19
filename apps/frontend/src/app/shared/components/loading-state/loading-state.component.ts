import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

@Component({
  selector: 'coding-box-loading-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatProgressSpinnerModule],
  host: { role: 'status', 'aria-atomic': 'true' },
  template: `
    <mat-spinner aria-hidden="true" [diameter]="diameter()" />
    <p class="loading-text"><ng-content /></p>
  `,
  styles: [`
    :host {
      display: grid;
      justify-items: center;
      gap: var(--space-md);
      padding-block: var(--space-lg);
      color: var(--ui-muted);
      text-align: center;
    }
    p { margin: 0; }
  `]
})
export class LoadingStateComponent {
  readonly diameter = input(40);
}
