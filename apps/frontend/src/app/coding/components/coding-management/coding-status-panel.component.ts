import {
  ChangeDetectionStrategy, Component, computed, inject, input, output
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { CodingPermissionsService } from '../../services/coding-permissions.service';
import { CodingStatusDataFacade } from './services/coding-status-data.facade';
import { CodingFreshnessPollingFacade } from './services/coding-freshness-polling.facade';
import {
  CodingFreshnessSummaryItemDto
} from '../../../../../../../api-dto/coding/coding-freshness.dto';
import {
  CODING_FRESHNESS_TASK_RESULT_HELP_KEY,
  getCodingFreshnessAffectedTaskResultCount,
  getCodingFreshnessAttentionTitle,
  getCodingFreshnessAutoCodingWarnings,
  getCodingFreshnessAutoCodingButtonLabel,
  getCodingFreshnessChipLabel,
  getCodingFreshnessManualReviewGuidanceText,
  getCodingFreshnessManualReviewWarnings,
  getCodingFreshnessSummaryText,
  getCodingFreshnessVersionLabel
} from '../../../shared/utils/coding-freshness-text.util';

@Component({
  selector: 'coding-box-coding-status-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButton, MatIcon, MatProgressSpinnerModule, TranslateModule],
  templateUrl: './coding-status-panel.component.html',
  styleUrl: './coding-status-panel.component.scss'
})
export class CodingStatusPanelComponent {
  private readonly uiTranslate = injectUiTranslator();
  private readonly translateService = inject(TranslateService);
  private readonly statusData = inject(CodingStatusDataFacade);
  private readonly freshnessPolling = inject(CodingFreshnessPollingFacade);
  protected readonly permissions = inject(CodingPermissionsService);

  readonly totalResponses = input.required<number | null>();
  readonly shouldShowManualCodingStatusRefresh = input.required<boolean>();
  readonly isStartingFreshnessCoding = input.required<boolean>();
  readonly refreshRequested = output<void>();
  readonly retryRequested = output<void>();
  readonly testFilesRequested = output<void>();
  readonly codingRequested = output<'v1' | 'v3'>();
  readonly manualReviewRequested = output<void>();

  readonly codingFreshnessSummary = this.statusData.codingFreshnessSummary;
  private readonly codingFreshnessScope = this.statusData.codingFreshnessScope;
  readonly isLoadingCodingFreshness = this.statusData.isLoadingCodingFreshness;
  readonly autocodingReadiness = this.statusData.autocodingReadiness;
  protected readonly isLoadingAutocodingReadiness = this.statusData.isLoadingAutocodingReadiness;
  readonly autocodingReadinessLoadFailed = this.statusData.autocodingReadinessLoadFailed;
  readonly manualAppliedResultsOverview = this.statusData.manualAppliedResultsOverview;
  protected readonly isLoadingManualAppliedResultsOverview = this.statusData.isLoadingManualAppliedResultsOverview;
  readonly manualAppliedResultsOverviewLoadFailed = this.statusData.manualAppliedResultsOverviewLoadFailed;
  readonly hasLoadedFullCodingStatusOverview = this.statusData.hasLoadedFullCodingStatusOverview;
  readonly activeFreshnessJobId = computed(() => this.freshnessPolling.jobId);
  readonly activeFreshnessJobProgress = this.freshnessPolling.progress;
  private readonly isSecondAutocodingWaitingForManualCoding = this.statusData.isSecondAutocodingWaiting;
  private readonly shouldShowSecondAutocodingWaitingState = this.statusData.shouldShowSecondAutocodingWaiting;
  private readonly codingFreshnessWarnings = this.statusData.warnings;
  readonly hasCodingFreshnessWarnings = this.statusData.hasWarnings;
  readonly codingFreshnessChipWarnings = this.statusData.chipWarnings;

  protected readonly hasImportedResultsWithoutCoding = computed<boolean>(() => this.totalResponses() !== null &&
      !this.hasCodingFreshnessWarnings() &&
      (this.codingFreshnessSummary()?.currentRevision || 0) > 0 &&
      (this.codingFreshnessSummary()?.items || []).length === 0 &&
      this.totalResponses() === 0);

  protected readonly isAutocodingReadinessBlocked = computed<boolean>(() => this.autocodingReadiness()?.readiness === 'BLOCKED');

  get hasCodingFreshnessAttention(): boolean {
    return this.isCodingStatusOverviewPendingManualRefresh ||
      this.autocodingReadinessLoadFailed() ||
      this.isAutocodingReadinessBlocked() ||
      this.hasCodingFreshnessWarnings() ||
      this.hasImportedResultsWithoutCoding();
  }

  get isCodingStatusOverviewPendingManualRefresh(): boolean {
    return !this.hasLoadedFullCodingStatusOverview() &&
      this.shouldShowManualCodingStatusRefresh() &&
      !this.autocodingReadinessLoadFailed() &&
      !this.isAutocodingReadinessBlocked() &&
      !this.hasCodingFreshnessWarnings() &&
      !this.hasImportedResultsWithoutCoding();
  }

  private readonly autoCodingFreshnessWarnings = computed<CodingFreshnessSummaryItemDto[]>(() => getCodingFreshnessAutoCodingWarnings(this.codingFreshnessWarnings()));

  private readonly manualCodingFreshnessWarnings = computed<CodingFreshnessSummaryItemDto[]>(() => getCodingFreshnessManualReviewWarnings(this.codingFreshnessWarnings()));

  readonly hasManualCodingFreshnessAction = computed<boolean>(() => this.manualCodingFreshnessWarnings().length > 0 ||
      this.shouldShowSecondAutocodingWaitingState());

  get codingFreshnessSummaryText(): string {
    if (this.shouldShowSecondAutocodingWaitingState()) {
      if (this.manualAppliedResultsOverviewLoadFailed()) {
        return this.translateService.instant(
          'coding-management.readiness.manual-results-overview-load-failed'
        );
      }

      const remaining = this.manualAppliedResultsOverview()?.remainingResponses || 0;
      const remainingText = remaining > 0 ?
        this.translateService.instant(
          'coding-management.readiness.second-autocoding-waits-remaining',
          { count: remaining }
        ) :
        '';

      return this.translateService.instant(
        'coding-management.readiness.second-autocoding-waits-summary',
        { remaining: remainingText }
      );
    }

    return getCodingFreshnessSummaryText(this.uiTranslate, this.codingFreshnessWarnings());
  }

  protected get codingFreshnessExplanationText(): string {
    if (this.shouldShowSecondAutocodingWaitingState()) {
      return this.translateService.instant(
        'coding-management.readiness.second-autocoding-waits-help',
        { taskResultHelp: this.uiTranslate(CODING_FRESHNESS_TASK_RESULT_HELP_KEY) }
      );
    }

    return this.uiTranslate(CODING_FRESHNESS_TASK_RESULT_HELP_KEY);
  }

  get codingFreshnessPanelTitle(): string {
    if (this.isCodingStatusOverviewPendingManualRefresh) {
      return this.translateService.instant('coding-management.readiness.title-not-checked');
    }

    if (this.autocodingReadinessLoadFailed()) {
      return this.translateService.instant('coding-management.readiness.title-load-failed');
    }

    if (this.isAutocodingReadinessBlocked()) {
      return this.translateService.instant('coding-management.readiness.title-blocked');
    }

    if (this.hasImportedResultsWithoutCoding()) {
      return this.translateService.instant('coding-management.readiness.title-not-started');
    }

    if (this.shouldShowSecondAutocodingWaitingState()) {
      return this.translateService.instant('coding-management.readiness.title-manual-coding-open');
    }

    return getCodingFreshnessAttentionTitle(this.uiTranslate, this.codingFreshnessWarnings());
  }

  get autocodingReadinessSummaryText(): string {
    const autocodingReadinessValue = this.autocodingReadiness();

    if (!autocodingReadinessValue) {
      return '';
    }

    return this.translateService.instant(
      'coding-management.readiness.summary',
      {
        rawResponsesTotal: autocodingReadinessValue.rawResponsesTotal,
        rawResponsesWithRelevantStatus: autocodingReadinessValue.rawResponsesWithRelevantStatus,
        codeableResponses: autocodingReadinessValue.codeableResponses
      }
    );
  }

  get autocodingReadinessDetailsText(): string {
    const autocodingReadinessValue = this.autocodingReadiness();

    if (!autocodingReadinessValue) {
      return '';
    }

    return [
      this.translateService.instant(
        'coding-management.readiness.details-result-units',
        { count: autocodingReadinessValue.resultUnitKeysTotal }
      ),
      this.translateService.instant(
        'coding-management.readiness.details-unit-files',
        { count: autocodingReadinessValue.matchedUnitFiles }
      ),
      this.translateService.instant(
        'coding-management.readiness.details-coding-schemes',
        { count: autocodingReadinessValue.matchedCodingSchemes }
      ),
      this.translateService.instant(
        'coding-management.readiness.details-valid-responses',
        { count: autocodingReadinessValue.validResponses }
      )
    ].join(' · ');
  }

  get autocodingReadinessMissingUnitPreview(): string {
    return this.formatPreview(this.autocodingReadiness()?.missingUnitFiles || [], 5);
  }

  protected get autocodingReadinessMissingCodingSchemePreview(): string {
    return this.formatPreview(this.autocodingReadiness()?.missingCodingSchemes || [], 5);
  }

  get autocodingReadinessInvalidCodingSchemePreview(): string {
    return this.formatPreview(this.autocodingReadiness()?.invalidCodingSchemes || [], 5);
  }

  get autocodingReadinessInvalidVariablePreview(): string {
    const samples = this.autocodingReadiness()?.invalidVariableSamples || [];
    if (samples.length === 0) {
      return '';
    }

    const visible = samples.slice(0, 3)
      .map(sample => {
        const variablePreview = this.formatPreview(sample.sampleVariableIds, 4);
        return `${sample.unitName}: ${variablePreview}`;
      })
      .join(' · ');
    const hidden = samples.length - 3;

    return hidden > 0 ?
      `${visible} · ${this.translateService.instant(
        'coding-management.readiness.additional-items',
        { count: hidden }
      )}` :
      visible;
  }

  protected readonly manualCodingFreshnessGuidanceText = computed<string>(() => getCodingFreshnessManualReviewGuidanceText(this.uiTranslate, this.codingFreshnessWarnings()));

  protected readonly codingFreshnessGroupPreview = computed<string>(() => {
    const groupNames = this.codingFreshnessScope()?.groupNames || [];
    if (groupNames.length === 0) {
      return '';
    }
    const visible = groupNames.slice(0, 4).join(', ');
    const hidden = groupNames.length - 4;
    return hidden > 0 ? `${visible} +${hidden}` : visible;
  });

  hasFreshnessAutoCodingWork(version: 'v1' | 'v3'): boolean {
    return this.autoCodingFreshnessWarnings().some(item => item.version === version);
  }

  getFreshnessChipLabel(item: CodingFreshnessSummaryItemDto): string {
    if (item.version === 'v3' && this.isSecondAutocodingWaitingForManualCoding()) {
      const count = getCodingFreshnessAffectedTaskResultCount([item]);
      const countLabel = `${count} ${count === 1 ? this.uiTranslate('ui-text.coding-management.task-result-singular') : this.uiTranslate('ui-text.coding-management.task-result-plural')}`;
      return this.translateService.instant(
        'coding-management.readiness.second-autocoding-waits-chip',
        {
          version: getCodingFreshnessVersionLabel(this.uiTranslate, item.version),
          count: countLabel
        }
      );
    }

    return getCodingFreshnessChipLabel(this.uiTranslate, item);
  }

  protected getFreshnessAutoCodingButtonLabel(version: 'v1' | 'v3'): string {
    return getCodingFreshnessAutoCodingButtonLabel(this.uiTranslate, this.autoCodingFreshnessWarnings(), version);
  }

  private formatPreview(values: string[], maxItems: number): string {
    if (values.length === 0) {
      return '';
    }

    const visible = values.slice(0, maxItems).join(', ');
    const hidden = values.length - maxItems;

    return hidden > 0 ? `${visible} +${hidden}` : visible;
  }
}
