import { TranslateModule } from '@ngx-translate/core';
import {
  Component, input, ChangeDetectionStrategy
} from '@angular/core';

import { MatIconModule } from '@angular/material/icon';

/**
 * Component for displaying validation guidance with "why" and "how to fix" information
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-validation-guidance',
  standalone: true,
  imports: [TranslateModule, MatIconModule],
  template: `
    <div class="validation-details">
      @if (description()) {
        <p class="validation-details-intro">{{ description() }}</p>
      }

      <div class="validation-guidance">
        @if (whyText()) {
          <div class="info-banner">
            <mat-icon>help</mat-icon>
            <span><strong>{{ 'ui-text.validation-guidance.purpose' | translate }}</strong> {{ whyText() }}</span>
          </div>
        }
        @if (fixHint()) {
          <div class="info-banner">
            <mat-icon>build</mat-icon>
            <span><strong>{{ 'ui-text.validation-guidance.remediation' | translate }}</strong> {{ fixHint() }}</span>
          </div>
        }
      </div>
    </div>
    `,
  styles: [`
    .validation-details {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm-plus);
      padding: var(--space-xs-plus) var(--space-2xs) var(--space-2xs) var(--space-2xs);
    }

    .validation-details-intro {
      margin: 0;
      opacity: 0.9;
    }

    .validation-guidance {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--space-sm-plus);
    }

    @media (max-width: 900px) {
      .validation-guidance {
        grid-template-columns: 1fr;
      }
    }

    .validation-guidance .info-banner {
      margin: 0;
    }

    .info-banner {
      display: flex;
      align-items: flex-start;
      padding: var(--space-sm) var(--space-md);
      border-radius: var(--radius-sm);
      background-color: var(--ws-canvas);
      color: var(--ws-ink);
      border-inline-start: 3px solid var(--primary);
    }

    .info-banner span {
      flex: 1 1 auto;
      min-width: 0;
      white-space: normal;
      overflow-wrap: anywhere;
      line-height: 1.35;
    }

    .info-banner mat-icon {
      flex: 0 0 auto;
      width: 24px;
      height: 24px;
      line-height: 24px;
      margin-right: var(--space-sm);
    }
  `]
})
export class ValidationGuidanceComponent {
  readonly description = input<string>();
  readonly whyText = input<string>();
  readonly fixHint = input<string>();
}
