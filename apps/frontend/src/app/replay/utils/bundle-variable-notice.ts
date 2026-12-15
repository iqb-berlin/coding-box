import type { TranslateService } from '@ngx-translate/core';
import type { BundleVariableStatus } from '../services/units-replay.service';

export function bundleVariableNotice(status: BundleVariableStatus, translate: TranslateService): {
  label: string;
  tooltip: string;
} | null {
  switch (status) {
    case 'aggregated':
      return {
        label: translate.instant('ui-text.code-selector.aggregated-label'),
        tooltip: translate.instant('ui-text.code-selector.aggregated-tooltip')
      };
    case 'empty':
      return {
        label: translate.instant('ui-text.code-selector.empty-label'),
        tooltip: translate.instant('ui-text.code-selector.empty-tooltip')
      };
    case 'not-coded':
      return {
        label: translate.instant('ui-text.code-selector.unassigned-label'),
        tooltip: translate.instant('ui-text.code-selector.unassigned-tooltip')
      };
    case 'not-available':
      return {
        label: translate.instant('ui-text.code-selector.unavailable-label'),
        tooltip: translate.instant('code-selector.bundle-not-available-tooltip')
      };
    case 'auto-coded':
      return {
        label: translate.instant('code-selector.bundle-auto-coded-label'),
        tooltip: translate.instant('code-selector.bundle-auto-coded-tooltip')
      };
    default:
      return null;
  }
}
