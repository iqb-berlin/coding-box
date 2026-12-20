import {
  Component, input, ChangeDetectionStrategy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { injectUiTranslator } from '../../../../../shared/utils/ui-translator';

export type ValidationStatus = 'not-run' | 'running' | 'success' | 'failed';

/**
 * Reusable component for displaying validation panel headers with status indicators
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-validation-panel-header',
  standalone: true,
  imports: [CommonModule, MatIconModule],
  template: `
    <div class="validation-panel-header" [class]="'validation-' + status()">
      <div class="header-title">
        <mat-icon>{{ getStatusIcon() }}</mat-icon>
        <span class="title-text">{{ title() }}</span>
      </div>
      <div class="header-badge">
        <span class="validation-badge" [class]="'validation-' + status()">
          {{ getBadgeText() }}
        </span>
      </div>
    </div>
  `,
  styles: [`
    .validation-panel-header {
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: var(--space-xs) var(--space-sm);
      align-items: center;
      padding: var(--space-xs-plus) var(--space-sm-plus);
      border-radius: var(--radius-compact);
      border-left: 3px solid transparent;
    }

    .validation-panel-header.validation-running {
      background-color: color-mix(in srgb, var(--ui-info-accent) 4%, transparent);
      border-left-color: var(--primary);
    }

    .validation-panel-header.validation-success {
      background-color: color-mix(in srgb, var(--ui-success-accent) 4%, transparent);
      border-left-color: var(--ui-success-accent);
    }

    .validation-panel-header.validation-failed {
      background-color: color-mix(in srgb, var(--ui-error-accent) 4%, transparent);
      border-left-color: var(--ui-error-accent);
    }

    .validation-panel-header.validation-not-run {
      background-color: color-mix(in srgb, var(--ui-disabled) 3%, transparent);
      border-left-color: var(--ui-disabled);
    }

    .header-title {
      display: flex;
      align-items: center;
      gap: var(--space-sm);
    }

    .header-badge {
      margin-left: auto;
    }

    .title-text {
      font-weight: 500;
    }

    .validation-badge {
      display: inline-flex;
      align-items: center;
      padding: var(--space-hairline) var(--space-sm);
      border-radius: var(--radius-pill);
      font-size: var(--type-caption);
      font-weight: 500;
      line-height: 18px;
      border: 1px solid color-mix(in srgb, var(--ui-shadow) 8%, transparent);
    }

    .validation-badge.validation-running {
      background-color: color-mix(in srgb, var(--ui-info-accent) 6%, transparent);
      color: var(--primary);
    }

    .validation-badge.validation-success {
      background-color: color-mix(in srgb, var(--ui-success-accent) 6%, transparent);
      color: var(--ui-success-strong);
    }

    .validation-badge.validation-failed {
      background-color: color-mix(in srgb, var(--ui-error-accent) 6%, transparent);
      color: var(--ui-error-line);
    }

    .validation-badge.validation-not-run {
      background-color: color-mix(in srgb, var(--ui-disabled) 6%, transparent);
      color: var(--ui-muted);
    }
  `]
})
export class ValidationPanelHeaderComponent {
  private readonly uiTranslate = injectUiTranslator();

  readonly title = input('');
  readonly status = input<ValidationStatus>('not-run');
  readonly badgeText = input<string>();
  readonly errorCount = input<number>();

  protected getStatusIcon(): string {
    switch (this.status()) {
      case 'running':
        return 'hourglass_empty';
      case 'failed':
        return 'error';
      case 'success':
        return 'check_circle';
      default:
        return 'radio_button_unchecked';
    }
  }

  protected getBadgeText(): string {
    const badgeText = this.badgeText();
    if (badgeText) {
      return badgeText;
    }

    const errorCount = this.errorCount();
    switch (this.status()) {
      case 'running':
        return this.uiTranslate('ui-text.validation-panel-header.running');
      case 'failed':
        return errorCount !== undefined ? this.uiTranslate('ui-text.validation-panel-header.failed', { errorCount: errorCount }) : this.uiTranslate('ws-admin.export-options.item-dataset-diagnostics-severity-error');
      case 'success':
        return 'OK';
      default:
        return this.uiTranslate('ui-text.validation-panel-header.not-run');
    }
  }
}
