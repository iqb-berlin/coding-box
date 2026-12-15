import type { TranslateService } from '@ngx-translate/core';
import type { ReplayCodingService } from '../services/replay-coding.service';
import type { BundleVariableStatus, UnitsReplayUnit } from '../services/units-replay.service';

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

export function bundleVariableNavigationState(
  status: BundleVariableStatus,
  target: UnitsReplayUnit | undefined,
  coding: ReplayCodingService | undefined,
  translate: TranslateService
): { status: BundleVariableStatus; statusLabel?: string; tooltip: string } {
  const notice = bundleVariableNotice(status, translate);
  if (notice) return { status, statusLabel: notice.label, tooltip: notice.tooltip };

  // The open-only view retains the full bundle context but omits filtered tasks.
  if (!target) {
    return {
      status,
      statusLabel: translate.instant('ui-text.code-selector.filtered-label'),
      tooltip: status === 'manual-coded' ?
        translate.instant('ui-text.code-selector.filtered-coded-tooltip') :
        translate.instant('ui-text.code-selector.filtered-tooltip')
    };
  }

  const coded = coding?.isUnitCoded(target) ?? status === 'manual-coded';
  return {
    status: coded ? 'manual-coded' : 'manual-open',
    tooltip: coded ?
      translate.instant('code-selector.bundle-manual-coded-tooltip') :
      translate.instant('code-selector.bundle-open-tooltip')
  };
}
