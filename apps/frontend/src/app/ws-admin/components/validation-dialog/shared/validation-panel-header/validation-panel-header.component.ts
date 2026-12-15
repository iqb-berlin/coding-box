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
      gap: 4px 8px;
      align-items: center;
      padding: 6px 10px;
      border-radius: 6px;
      border-left: 3px solid transparent;
    }

    .validation-panel-header.validation-running {
      background-color: rgba(33, 150, 243, 0.04);
      border-left-color: var(--primary);
    }

    .validation-panel-header.validation-success {
      background-color: rgba(76, 175, 80, 0.04);
      border-left-color: #4CAF50;
    }

    .validation-panel-header.validation-failed {
      background-color: rgba(244, 67, 54, 0.04);
      border-left-color: #F44336;
    }

    .validation-panel-header.validation-not-run {
      background-color: rgba(158, 158, 158, 0.03);
      border-left-color: #9E9E9E;
    }

    .header-title {
      display: flex;
      align-items: center;
      gap: 8px;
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
      padding: 1px 8px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 500;
      line-height: 18px;
      border: 1px solid rgba(0, 0, 0, 0.08);
    }

    .validation-badge.validation-running {
      background-color: rgba(33, 150, 243, 0.06);
      color: var(--primary);
    }

    .validation-badge.validation-success {
      background-color: rgba(76, 175, 80, 0.06);
      color: #1B5E20;
    }

    .validation-badge.validation-failed {
      background-color: rgba(244, 67, 54, 0.06);
      color: #B71C1C;
    }

    .validation-badge.validation-not-run {
      background-color: rgba(158, 158, 158, 0.06);
      color: #616161;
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
