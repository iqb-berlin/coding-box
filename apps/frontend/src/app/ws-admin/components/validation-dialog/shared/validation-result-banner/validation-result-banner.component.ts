import {
  Component, input, ChangeDetectionStrategy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';

export type OverallValidationStatus = 'not-run' | 'running' | 'success' | 'failed' | 'partial';

/**
 * Component for displaying overall validation status banner
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-validation-result-banner',
  standalone: true,
  imports: [CommonModule, MatIconModule],
  template: `
    <div class="validation-result" [class]="'validation-' + status()">
      <mat-icon>{{ getStatusIcon() }}</mat-icon>
      <div class="result-content">
        <div class="headline"><strong>{{ headline() }}</strong></div>
        @if (subline()) {
          <div class="subline">{{ subline() }}</div>
        }
        @if (recommendation()) {
          <div class="recommendation">{{ recommendation() }}</div>
        }
      </div>
    </div>
    `,
  styles: [`
    .validation-result {
      display: flex;
      align-items: center;
      margin: var(--space-sm-plus) 0;
      padding: var(--space-sm) var(--space-md);
      border-radius: var(--radius-sm);
      font-weight: 500;
    }

    .validation-running {
      background-color: color-mix(in srgb, var(--ui-info-accent) 10%, transparent);
      color: var(--primary);
      border: 1px solid var(--primary);
    }

    .validation-failed {
      background-color: color-mix(in srgb, var(--ui-error-accent) 10%, transparent);
      color: var(--ui-error);
      border: 1px solid var(--ui-error);
    }

    .validation-success {
      background-color: color-mix(in srgb, var(--ui-success-accent) 10%, transparent);
      color: var(--ui-success-strong);
      border: 1px solid var(--ui-success-strong);
    }

    .validation-not-run {
      background-color: color-mix(in srgb, var(--ui-disabled) 10%, transparent);
      color: var(--ws-muted);
      border: 1px solid var(--ws-muted);
    }

    .validation-partial {
      background-color: color-mix(in srgb, var(--ui-warning-accent) 10%, transparent);
      color: var(--ui-warning);
      border: 1px solid var(--ui-warning);
    }

    .validation-result mat-icon {
      margin-right: var(--space-sm);
      flex-shrink: 0;
    }

    .result-content {
      display: flex;
      flex-direction: column;
      gap: var(--space-xs);
      flex: 1;
    }

    .headline {
      font-size: var(--type-body);
    }

    .subline {
      font-size: var(--type-label);
      font-weight: normal;
    }

    .recommendation {
      font-size: var(--type-small);
      font-weight: normal;
      opacity: 0.9;
    }
  `]
})
export class ValidationResultBannerComponent {
  readonly status = input<OverallValidationStatus>('not-run');
  readonly headline = input('');
  readonly subline = input('');
  readonly recommendation = input('');

  protected getStatusIcon(): string {
    switch (this.status()) {
      case 'running':
        return 'hourglass_empty';
      case 'failed':
        return 'error';
      case 'success':
        return 'check_circle';
      case 'partial':
        return 'warning';
      default:
        return 'radio_button_unchecked';
    }
  }
}
