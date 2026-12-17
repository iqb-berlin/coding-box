import {
  ChangeDetectionStrategy, Component, computed, inject, input, output
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { TranslateModule } from '@ngx-translate/core';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { variableKey } from '../../utils/variable-key.util';
import type { ManualCodingPlanning } from './manual-coding-planning';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';
import { ManualCodingSummaryFacade } from './manual-coding-summary.facade';
import { manualCodingFreshnessPanel } from './manual-coding-freshness-panel';
import type { CodingFreshnessSummaryItemDto } from '../../../../../../../api-dto/coding/coding-freshness.dto';
import type { ManualCodeAvailabilityWarningDto } from '../../../../../../../api-dto/coding/manual-code-availability.dto';
import { getCodingFreshnessChipLabel, isCodingFreshnessOpenWarning } from '../../../shared/utils/coding-freshness-text.util';

type PlanningView = ReturnType<ManualCodingPlanning['getPresentation']> & {
  warnings: {
    visible: ManualCodeAvailabilityWarningDto[];
    expanded: boolean;
    hiddenCount: number;
  };
};

@Component({
  selector: 'coding-box-manual-coding-status-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, MatButton, MatIcon, TranslateModule],
  templateUrl: './manual-coding-status-panel.component.html',
  styleUrl: './manual-coding-status-panel.component.scss'
})
export class ManualCodingStatusPanelComponent {
  private readonly uiTranslate = injectUiTranslator();
  protected readonly statistics = inject(ManualCodingStatisticsFacade);
  protected readonly summary = inject(ManualCodingSummaryFacade);
  protected readonly variableKey = variableKey;

  readonly planningView = input.required<PlanningView>();
  readonly showOverview = input.required<boolean>();
  readonly showNextStep = input.required<boolean>();
  readonly nextStepRequested = output<void>();

  readonly codingFreshnessWarnings = computed(() => (this.statistics.codingFreshnessSummary()?.items || [])
    .filter(item => isCodingFreshnessOpenWarning(item) && (item.version !== 'v3' || this.summary.isCompletionComplete()))
    .sort((a, b) => a.version.localeCompare(b.version) || a.state.localeCompare(b.state)));

  readonly freshnessPanel = computed(() => manualCodingFreshnessPanel(this.codingFreshnessWarnings(), this.uiTranslate));

  getManualFreshnessChipLabel(item: CodingFreshnessSummaryItemDto): string {
    return getCodingFreshnessChipLabel(this.uiTranslate, item);
  }
}
