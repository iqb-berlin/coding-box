import { CdkTrapFocus } from '@angular/cdk/a11y';
import { CommonModule, DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  OnDestroy, OnInit,
  signal,
  viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatAnchor, MatButton, MatIconButton } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  catchError, map, of, timer
} from 'rxjs';
import { ProgressComponent } from '../../../shared/components/progress/progress.component';
import { completionReadinessTitle } from './manual-completion-readiness';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { variableKey } from '../../utils/variable-key.util';
import { ManualCodingPreparationViewComponent } from './manual-coding-preparation-view.component';
import { ManualCodingPlanningViewComponent } from './manual-coding-planning-view.component';
import { ManualCodingExecutionViewComponent } from './manual-coding-execution-view.component';
import { ManualCodingCompletionViewComponent } from './manual-coding-completion-view.component';
import { ManualCodingViewState } from './manual-coding-view-state.service';
import { ManualCodingCompletionFacade } from './manual-coding-completion.facade';
import { CodingJobsReloadScope, ManualCodingJobsRefreshFacade } from './manual-coding-jobs-refresh.facade';
import { ManualCodingTabLoader } from './manual-coding-tab-loader';
import { ManualCodingRefreshWorkflowFacade, ManualCodingTabLoadOptions } from './manual-coding-refresh-workflow.facade';
import { takeUntilWorkspaceChanged } from '../../../shared/utils/workspace-request.operator';
import { CoderTraining } from '../../models/coder-training.model';
import { CoderTrainingComponent } from '../coder-training/coder-training.component';
import { CoderTrainingsListComponent } from '../coder-trainings-list/coder-trainings-list.component';
import { CodingJobDefinitionsComponent } from '../coding-job-definitions/coding-job-definitions.component';
import { CodingJobsComponent } from '../coding-jobs/coding-jobs.component';
import { VariableBundleManagerComponent } from '../variable-bundle-manager/variable-bundle-manager.component';
import { ManualCodingAggregationFacade } from './manual-coding-aggregation.facade';
import { ManualCodingAnalysisFacade } from './manual-coding-analysis.facade';
import { ManualCodingExportWorkflowFacade } from './manual-coding-export-workflow.facade';
import { ManualCodingExportScopeFacade } from './manual-coding-export-scope.facade';
import { ManualCodingExportFacade } from './manual-coding-export.facade';
import { ManualCodingImportFacade } from './manual-coding-import.facade';
import type { ManualCodingFreshnessJobSummary as ManualFreshnessJobSummary } from '../../services/manual-coding-planning-snapshot.model';
import {
  ManualCodingPlanning, ManualCodingTab
} from './manual-coding-planning';
import { ManualCodingPlanningFacade } from './manual-coding-planning.facade';
import { ManualCodingReviewFacade } from './manual-coding-review.facade';
import { ManualCodingTrainingFacade } from './manual-coding-training.facade';
import { ManualCodingSettingsFacade } from './manual-coding-settings.facade';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';
import { ManualCodingSummaryFacade } from './manual-coding-summary.facade';

import { CodingJob } from '../../models/coding-job.model';
import { TestPersonCodingService } from '../../services/test-person-coding.service';

import { AppService } from '../../../core/services/app.service';

import { ResponseMatchingFlag } from '../../../shared/services/workspace/workspace-settings.service';
import { CodingFreshnessSummaryItemDto } from '../../../../../../../api-dto/coding/coding-freshness.dto';
import { UserBackendService } from '../../../shared/services/user/user-backend.service';
import { manualCodingFreshnessPanel } from './manual-coding-freshness-panel';
import {
  getCodingFreshnessAutoCodingWarnings,
  getCodingFreshnessChipLabel,
  getCodingFreshnessManualReviewWarnings,
  isCodingFreshnessOpenWarning
} from '../../../shared/utils/coding-freshness-text.util';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-coding-management-manual',
  templateUrl: './coding-management-manual.component.html',
  styleUrls: ['./coding-management-manual.component.scss'],
  standalone: true,
  providers: [
    ManualCodingAggregationFacade,
    ManualCodingAnalysisFacade,
    ManualCodingCompletionFacade,
    ManualCodingExportFacade,
    ManualCodingExportScopeFacade,
    ManualCodingExportWorkflowFacade,
    ManualCodingImportFacade,
    ManualCodingJobsRefreshFacade,
    ManualCodingPlanningFacade,
    ManualCodingRefreshWorkflowFacade,
    ManualCodingReviewFacade,
    ManualCodingSettingsFacade,
    ManualCodingStatisticsFacade,
    ManualCodingSummaryFacade,
    ManualCodingTrainingFacade,
    ManualCodingViewState
  ],
  imports: [
    CdkTrapFocus,
    ManualCodingPreparationViewComponent,
    ManualCodingPlanningViewComponent,
    ManualCodingExecutionViewComponent,
    ManualCodingCompletionViewComponent,
    TranslateModule,
    MatAnchor,
    CodingJobsComponent,
    CodingJobDefinitionsComponent,
    CoderTrainingsListComponent,
    MatIcon,
    MatButton,
    MatIconButton,
    ProgressComponent,
    MatProgressSpinnerModule,
    MatDialogModule,
    MatTooltipModule,
    VariableBundleManagerComponent,
    CoderTrainingComponent,
    CommonModule,
    FormsModule,
    MatCheckboxModule,
    MatSlideToggleModule,
    MatFormFieldModule,
    MatInputModule,
    MatTabsModule
  ]
})
export class CodingManagementManualComponent implements OnInit, OnDestroy {
  private readonly uiTranslate = injectUiTranslator();

  protected readonly variableKey = variableKey;

  private readonly destroyRef = inject(DestroyRef);
  protected readonly training = inject(ManualCodingTrainingFacade);
  private readonly review = inject(ManualCodingReviewFacade);
  private readonly importFacade = inject(ManualCodingImportFacade);
  private readonly statistics = inject(ManualCodingStatisticsFacade);
  private readonly viewState = inject(ManualCodingViewState);
  private readonly summary = inject(ManualCodingSummaryFacade);
  private readonly completion = inject(ManualCodingCompletionFacade);
  private readonly settings = inject(ManualCodingSettingsFacade);
  private readonly aggregation = inject(ManualCodingAggregationFacade);
  private readonly analysis = inject(ManualCodingAnalysisFacade);
  private readonly planningData = inject(ManualCodingPlanningFacade);
  private readonly exportScope = inject(ManualCodingExportScopeFacade);
  private readonly exports = inject(ManualCodingExportFacade);
  private readonly exportWorkflow = inject(ManualCodingExportWorkflowFacade);
  private readonly jobsRefresh = inject(ManualCodingJobsRefreshFacade);
  private readonly refreshWorkflow = inject(ManualCodingRefreshWorkflowFacade);

  readonly productiveCodingJobsComponent = viewChild<CodingJobsComponent>('productiveCodingJobs');

  readonly trainingCodingJobsComponent = viewChild<CodingJobsComponent>('trainingCodingJobs');

  readonly codingJobDefinitionsComponent = viewChild<CodingJobDefinitionsComponent>('jobDefinitions');

  readonly coderTrainingsListComponent = viewChild<CoderTrainingsListComponent>('coderTrainings');

  private testPersonCodingService = inject(TestPersonCodingService);

  private appService = inject(AppService);
  private userBackendService = inject(UserBackendService);
  private translateService = inject(TranslateService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private document = inject(DOCUMENT);

  protected readonly validationProgress = this.importFacade.progress;
  protected readonly isLoading = this.importFacade.isImporting;
  readonly canApplyManualCodingResults = signal(false);
  readonly canManageManualCodingJobs = signal(false);
  readonly selectedManualTabIndex = this.viewState.selectedManualTabIndex;
  readonly manualCodingTabs: ManualCodingTab[] = [
    'preparation',
    'planning',
    'training',
    'execution',
    'completion'
  ];

  readonly renderedManualTabs = this.viewState.renderedTabs;

  private get hasLoadedPlanningDataBundle(): boolean { return this.planningData.hasLoadedPlanningDataBundle; }

  private readonly tabLoader = new ManualCodingTabLoader({
    markLoaded: tab => this.viewState.revealTab(tab),
    deferStatusChecks: tab => this.refreshWorkflow.deferTabStatusChecks(tab),
    restorePlanning: () => this.planningData.restorePlanningDataBundleSnapshot(),
    loadAnalysis: () => this.loadResponseAnalysis(),
    loadPlanning: force => this.planningData.loadPlanningDataBundle(force),
    loadExecutionStatistics: () => {
      this.statistics.loadCodingProgressOverview();
      this.statistics.loadCaseCoverageOverview();
      this.statistics.loadWorkspaceKappaSummary();
    },
    loadCompletionStatistics: () => {
      this.statistics.loadCodingIncompleteVariables();
      this.statistics.loadCompletedJobsReadyForApply();
    },
    loadJobs: (tab, options) => this.jobsRefresh.loadForTab(tab, options)
  });

  private readonly manualCodingTabsWithoutCompletion: ManualCodingTab[] = [
    'preparation',
    'planning',
    'training',
    'execution'
  ];

  // Granular loading states
  protected readonly isLoadingVariableCoverage = this.statistics.isLoadingVariableCoverage;
  protected readonly isLoadingCaseCoverage = this.statistics.isLoadingCaseCoverage;
  readonly isLoadingCodingProgress = this.statistics.isLoadingCodingProgress;
  readonly isLoadingManualCodeAvailability = this.statistics.isLoadingManualCodeAvailability;
  private get isLoadingManualCodingScopeSummary(): boolean { return this.statistics.isLoadingManualCodingScopeSummary(); }
  readonly isLoadingCodingIncompleteVariables = this.statistics.isLoadingCodingIncompleteVariables;
  readonly isLoadingAppliedResultsOverview = this.statistics.isLoadingAppliedResultsOverview;
  readonly isLoadingKappaSummary = this.statistics.isLoadingKappaSummary;

  // Response matching mode configuration
  readonly responseMatchingFlags = this.settings.responseMatchingFlags;
  readonly isLoadingMatchingMode = this.settings.isLoadingMatchingMode;
  protected readonly isSavingMatchingMode = this.settings.isSavingMatchingMode;
  protected ResponseMatchingFlag = ResponseMatchingFlag; // Expose enum to template

  // Response analysis data
  readonly responseAnalysis = this.analysis.responseAnalysis;
  protected readonly responseAnalysisError = this.analysis.responseAnalysisError;

  readonly isLoadingResponseAnalysis = this.analysis.isLoadingResponseAnalysis;
  protected readonly showEmptyResponsesDetails = this.viewState.showEmptyResponsesDetails;
  protected readonly showDuplicateValuesDetails = this.viewState.showDuplicateValuesDetails;
  protected readonly isApplyingEmptyCoding = this.aggregation.isApplyingEmptyCoding;
  readonly showProgressInfo = this.viewState.showProgressInfo;
  protected readonly showTotalDetails = this.viewState.showTotalDetails;
  protected readonly showVariableCoverageInfo = this.viewState.showVariableCoverageInfo;
  protected readonly showCaseCoverageInfo = this.viewState.showCaseCoverageInfo;
  protected readonly showAppliedResultsInfo = this.viewState.showAppliedResultsInfo;
  protected readonly showVariableBundlesInfo = this.viewState.showVariableBundlesInfo;
  protected readonly showCoderTrainingsInfo = this.viewState.showCoderTrainingsInfo;
  protected readonly showCodingJobsInfo = this.viewState.showCodingJobsInfo;

  // Duplicate aggregation state
  readonly duplicateAggregationThreshold = this.settings.duplicateAggregationThreshold;
  readonly isApplyingDuplicateAggregation = this.aggregation.isApplyingDuplicateAggregation;

  protected readonly emptyPageIndex = this.analysis.emptyPageIndex;
  protected readonly emptyPageSize = this.analysis.emptyPageSize;
  protected readonly duplicatePageIndex = this.analysis.duplicatePageIndex;
  protected readonly duplicatePageSize = this.analysis.duplicatePageSize;

  readonly codingProgressOverview = this.statistics.codingProgressOverview;

  readonly variableCoverageOverview = this.statistics.variableCoverageOverview;

  readonly caseCoverageOverview = this.statistics.caseCoverageOverview;

  readonly workspaceKappaSummary = this.statistics.workspaceKappaSummary;

  readonly codingIncompleteVariables = this.statistics.codingIncompleteVariables;

  protected readonly manualCodingScopeSummary = this.statistics.manualCodingScopeSummary;
  readonly manualCodeAvailabilityWarnings = this.statistics.manualCodeAvailabilityWarnings;

  readonly statusDistribution = this.statistics.statusDistribution;

  readonly statusDistributionV2 = this.statistics.statusDistributionV2;

  readonly appliedResultsOverview = this.statistics.appliedResultsOverview;

  readonly completedJobsReadyForApply = this.statistics.completedJobsReadyForApply;
  readonly completedJobsBlockedForReview = this.statistics.completedJobsBlockedForReview;
  readonly codingFreshnessSummary = this.statistics.codingFreshnessSummary;
  private get manualFreshnessJobSummary(): ManualFreshnessJobSummary | null { return this.statistics.manualFreshnessJobSummary; }
  private get openDoubleCodingConflictCount(): number { return this.statistics.openDoubleCodingConflictCount; }

  protected readonly isLoadingCompletedJobsReadyForApply = this.statistics.isLoadingCompletedJobsReadyForApply;
  readonly isLoadingCodingFreshness = this.statistics.isLoadingCodingFreshness;
  readonly isLoadingManualFreshnessJobSummary = this.statistics.isLoadingManualFreshnessJobSummary;
  readonly isLoadingDoubleCodingConflictSummary = this.statistics.isLoadingDoubleCodingConflictSummary;

  protected readonly isApplyingCodingResults = this.completion.isApplyingCodingResults;
  protected readonly emptyResponseMissing = this.settings.emptyResponseMissing;

  readonly coders = this.exportScope.coders;
  readonly isStartingManualExport = this.exports.isStarting;
  protected readonly isLoadingCodersForExport = this.exportScope.isLoadingCodersForExport;
  private readonly manualFreshnessFocusParam = 'manual-freshness';
  private pendingManualFreshnessFocus = false;
  private manualFreshnessPlanningRequested = false;

  readonly planningView = computed(() => {
    const warnings = this.manualCodeAvailabilityWarnings();
    const planning = new ManualCodingPlanning({
      hasVariableCoverageConflicts: this.hasVariableCoverageConflicts(),
      hasManualCodeAvailabilityWarnings: warnings.length > 0,
      activeManualTab: this.activeManualTab,
      hasLoadedPlanningDataBundle: this.hasLoadedPlanningDataBundle,
      isPlanningStatusLoading: this.isPlanningStatusLoading(),
      coverageUnavailable: this.statistics.coverageUnavailable(),
      shouldRequirePlanningDataRefresh: this.shouldRequirePlanningDataRefresh(),
      hasPreparationRefreshTarget: this.hasPreparationRefreshTarget(),
      variableCoverageOverview: this.variableCoverageOverview(),
      caseCoverageOverview: this.caseCoverageOverview(),
      isPlanningReady: this.isPlanningReady(),
      hasActiveTrainingCodingJobs: this.hasActiveTrainingCodingJobs(),
      codingProgressOverview: this.codingProgressOverview(),
      hasExecutionOpenWorkForFreshness: this.hasExecutionOpenWorkForFreshness(),
      hasOpenDoubleCodingReviewConflicts: this.hasOpenDoubleCodingReviewConflicts(),
      hasStaleSourceManualJobs: this.hasStaleSourceManualJobs(),
      isCompletionComplete: this.isCompletionComplete(),
      appliedResultsOverview: this.appliedResultsOverview(),
      hasCompletionReadyWorkForFreshness: this.hasCompletionReadyWorkForFreshness(),
      canShowManualCompletionTab: this.canShowManualCompletionTab(),
      isResponseAnalysisOutdated: this.isResponseAnalysisOutdated(),
      manualCodeAvailabilityWarningCount: warnings.length,
      manualFreshnessJobSummary: this.manualFreshnessJobSummary,
      openDoubleCodingConflictCount: this.openDoubleCodingConflictCount,
      getAvailableCasesForNewJobs: this.getAvailableCasesForNewJobs(),
      getUnavailableCasesForNewJobs: this.getUnavailableCasesForNewJobs()
    }, this.uiTranslate);
    const warningsExpanded = this.statistics.showAllManualCodeAvailabilityWarnings();
    const warningPreviewLimit = 5;
    return {
      ...planning.getPresentation(),
      warnings: {
        visible: warningsExpanded ? warnings : warnings.slice(0, warningPreviewLimit),
        expanded: warningsExpanded,
        hiddenCount: Math.max(0, warnings.length - warningPreviewLimit)
      }
    };
  });

  constructor() {
    this.refreshWorkflow.connect({
      activeTab: () => this.activeManualTab,
      autoRefreshSetting: () => this.settings.autoRefreshSetting(),
      loadAnalysis: () => this.loadResponseAnalysis(),
      loadTabData: (tab, options) => this.loadManualTabData(tab, options),
      jobDefinitions: () => this.codingJobDefinitionsComponent()
    });
    this.jobsRefresh.connectViews({
      activeTab: () => this.activeManualTab,
      productive: () => this.productiveCodingJobsComponent(),
      training: () => this.trainingCodingJobsComponent(),
      coderTrainings: () => this.coderTrainingsListComponent()
    });
  }

  ngOnInit(): void {
    this.completion.resultsApplied$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.refreshAfterApplyingCodingResults());
    this.aggregation.refreshRequested$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(request => {
      if (request.scope === 'all') this.refreshAllStatistics();
      else this.refreshAggregationDependentViews(request.includeResponseAnalysis);
    });
    this.planningData.freshnessRefreshRequested$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(options => this.refreshWorkflow.loadCodingFreshness(options));
    this.planningData.restored$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.viewState.revealTab('planning');
      this.focusManualFreshnessTargetIfReady();
    });
    this.analysis.setViewActivity(() => this.isResponseAnalysisTab(this.activeManualTab));
    this.analysis.reloadRequested$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.loadResponseAnalysis());
    this.analysis.viewUpdated$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.focusManualFreshnessTargetIfReady();
    });
    this.statistics.settled$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.focusManualFreshnessTargetIfReady();
    });
    this.pendingManualFreshnessFocus =
      this.route.snapshot.queryParamMap.get('focus') === this.manualFreshnessFocusParam;

    this.exportScope.loadCodersForExport();

    // Set up debounced statistics refresh
    this.jobsRefresh.definitionChanges$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(reloadScope => {
        this.invalidateCodingStatusCache();
        this.exportScope.loadJobDefinitionsForExport();
        this.loadManualTabData(this.activeManualTab);
        this.refreshCodingJobsAfterDataChange(reloadScope);
      });

    this.settings.settled$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.focusManualFreshnessTargetIfReady());

    this.settings.thresholdSaved$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.refreshAggregationDependentViews());

    this.testPersonCodingService.autoCodingCompleted$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.refreshWorkflow.afterAutoCoding());

    this.refreshWorkflow.start();

    this.training.generated$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.refreshAllStatistics();
      this.refreshCodingJobsAfterDataChange('training');
    });
    this.settings.watchWorkspaceSettings().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(({ enabled, initial }) => {
      if (initial || enabled) this.loadManualTabData(this.activeManualTab);
      if (enabled && this.activeManualTab !== 'planning') this.refreshWorkflow.loadCodingFreshness();
    });
    this.loadManualCodingApplyPermission();
  }

  ngOnDestroy(): void {
    this.discardPendingPlanningDataBundle();
    this.cancelResponseAnalysisRequest();
    this.refreshWorkflow.stop();
  }

  get activeManualTab(): ManualCodingTab {
    return this.visibleManualCodingTabs[this.selectedManualTabIndex()] || 'preparation';
  }

  private isResponseAnalysisTab(tab: ManualCodingTab): boolean {
    return tab === 'preparation' || tab === 'planning';
  }

  private cancelResponseAnalysisRequest(
    options: { markNotLoading?: boolean } = {}
  ): void { return this.analysis.cancelResponseAnalysisRequest(options); }

  private handOffResponseAnalysisGuardUntilComplete(): void { return this.analysis.handOffResponseAnalysisGuardUntilComplete(); }

  private stopResponseAnalysisView(): void {
    this.discardPendingPlanningDataBundle();
    this.cancelResponseAnalysisRequest();
    this.handOffResponseAnalysisGuardUntilComplete();
  }

  protected get workspaceId(): number {
    return this.appService.selectedWorkspaceId;
  }

  get visibleManualCodingTabs(): ManualCodingTab[] {
    if (this.canShowManualCompletionTab()) {
      return this.manualCodingTabs;
    }

    return this.manualCodingTabsWithoutCompletion;
  }

  protected getManualTabLabel(tab: ManualCodingTab): string {
    return this.translateService.instant(`manual-tabs.${tab}`);
  }

  protected isManualTab(tab: ManualCodingTab): boolean {
    return this.activeManualTab === tab;
  }

  protected shouldRenderManualTab(tab: ManualCodingTab): boolean {
    return this.renderedManualTabs()[tab] || this.isManualTab(tab);
  }

  shouldRenderManualTabData(tab: ManualCodingTab): boolean {
    return this.viewState.isRevealed(tab) ||
      !this.appService.selectedWorkspaceId ||
      this.settings.autoRefreshSetting() === true;
  }

  shouldShowManualRefreshButton(): boolean {
    return !!this.appService.selectedWorkspaceId &&
      this.settings.autoRefreshSetting() !== null &&
      (this.activeManualTab === 'planning' ||
        this.settings.autoRefreshSetting() === false);
  }

  shouldShowManualTabLoadHint(tab: ManualCodingTab): boolean {
    const tabSupportsManualLoadHint =
      tab === 'preparation' || tab === 'training' || tab === 'execution';

    return tabSupportsManualLoadHint &&
      this.isManualTab(tab) &&
      this.shouldShowManualRefreshButton() &&
      !this.shouldRenderManualTabData(tab);
  }

  shouldShowPlanningOverview(): boolean {
    return this.isManualTab('planning') &&
      !this.statistics.coverageUnavailable() &&
      this.hasPlanningDataBundleSnapshot();
  }

  onManualTabChanged(index: number): void {
    if (this.selectedManualTabIndex() === index) {
      return;
    }

    const previousTab = this.activeManualTab;
    this.selectedManualTabIndex.set(index);
    if (this.isResponseAnalysisTab(previousTab) &&
      !this.isResponseAnalysisTab(this.activeManualTab)) {
      this.stopResponseAnalysisView();
    }
    this.loadManualTabData(this.activeManualTab);
  }

  goToManualTab(tab: ManualCodingTab, sectionId?: string): void {
    const tabIndex = this.visibleManualCodingTabs.indexOf(tab);
    if (tabIndex < 0) {
      return;
    }

    this.onManualTabChanged(tabIndex);

    if (sectionId) {
      setTimeout(() => this.scrollToSection(sectionId), 0);
    }
  }

  protected onExternalCodingFileSelected(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.importFacade.selectFile(event.target);
  }

  openTrainingComparison(): void {
    this.review.compare(this.coderTrainingsListComponent(), 'between-trainings');
  }

  openTrainingDiscussion(): void {
    this.review.compare(this.coderTrainingsListComponent(), 'within-training');
  }

  openTrainingReliability(): void {
    this.review.trainingReliability(this.getAvailableCoderTrainings());
  }

  openExecutionTransferCases(): void {
    this.review.transfer(this.productiveCodingJobsComponent(), this.canManageManualCodingJobs());
  }

  openExecutionReliability(): void {
    this.review.executionReliability(this.codingJobDefinitionsComponent()?.jobDefinitions());
  }

  protected openExecutionDoubleCodedReview(): void {
    this.review.reviewApplied(this.canApplyManualCodingResults()).subscribe(() => {
      this.refreshAllStatistics();
      this.refreshCodingJobsAfterDataChange('productive');
    });
  }

  protected openTrainingExport(): void {
    this.exportWorkflow.openTrainingExport(this.getAvailableCoderTrainings());
  }

  openExecutionExport(): void {
    this.exportWorkflow.openExecutionExport(this.codingJobDefinitionsComponent()?.jobDefinitions());
  }

  private getAvailableCoderTrainings(): CoderTraining[] {
    const coderTrainingsListComponent = this.coderTrainingsListComponent();
    return coderTrainingsListComponent?.originalData().length ?
      coderTrainingsListComponent.originalData() :
      coderTrainingsListComponent?.coderTrainings() ?? [];
  }

  /**
   * Event handler for job definition changes (create, update, delete)
   * Uses debouncing to prevent excessive API calls
   */
  protected onJobDefinitionChanged(reloadScope: CodingJobsReloadScope = 'active'): void {
    this.jobsRefresh.definitionChanged(reloadScope);
  }

  /**
   * Refreshes all statistics with individual loading states
   */
  protected refreshAllStatistics(): void {
    this.refreshWorkflow.refreshAllStatistics();
  }

  reloadCodingJobsList(reloadScope: CodingJobsReloadScope = 'active'): void {
    this.jobsRefresh.reload(reloadScope);
  }

  refreshManualCodingPlanning(): void {
    this.refreshWorkflow.refreshManually();
  }

  private refreshCodingJobsAfterDataChange(reloadScope: CodingJobsReloadScope): void {
    this.jobsRefresh.refreshAfterDataChange(reloadScope);
  }

  protected isAnyPlanningDataLoading(): boolean {
    return this.isLoadingResponseAnalysis() ||
      this.isLoadingCodingProgress() ||
      this.isLoadingVariableCoverage() ||
      this.isLoadingCaseCoverage() ||
      this.isLoadingManualCodeAvailability() ||
      this.isLoadingManualCodingScopeSummary ||
      this.isLoadingCodingIncompleteVariables() ||
      this.isLoadingAppliedResultsOverview() ||
      this.isLoadingManualFreshnessJobSummary() ||
      this.isLoadingDoubleCodingConflictSummary() ||
      this.isLoadingMatchingMode();
  }

  private isPlanningStatusLoading(): boolean {
    return this.isLoadingInitialResponseAnalysisForStatus() ||
      this.isLoadingCodingProgress() ||
      this.isLoadingVariableCoverage() ||
      this.isLoadingCaseCoverage() ||
      this.isLoadingManualCodeAvailability() ||
      this.isLoadingCodingIncompleteVariables() ||
      this.isLoadingAppliedResultsOverview() ||
      this.isLoadingManualFreshnessJobSummary() ||
      this.isLoadingDoubleCodingConflictSummary() ||
      this.isLoadingMatchingMode();
  }

  private isLoadingInitialResponseAnalysisForStatus(): boolean {
    return this.isLoadingResponseAnalysis() && !this.responseAnalysis();
  }

  private hasPlanningDataBundleSnapshot(): boolean {
    return this.hasLoadedPlanningDataBundle;
  }

  private shouldWaitForPlanningDataBundle(): boolean {
    return !!this.appService.selectedWorkspaceId &&
      !this.hasPlanningDataBundleSnapshot();
  }

  private shouldRequirePlanningDataRefresh(): boolean {
    return this.activeManualTab === 'planning' &&
      this.shouldWaitForPlanningDataBundle();
  }

  protected readonly getOpenCodingCases = this.summary.getOpenCodingCases;

  readonly getAvailableCasesForNewJobs = this.summary.getAvailableCasesForNewJobs;

  readonly getUnavailableCasesForNewJobs = this.summary.getUnavailableCasesForNewJobs;

  protected readonly getVariableCoveragePercentage = this.summary.getVariableCoveragePercentage;

  protected readonly getAppliedResultsPercentage = this.summary.getAppliedResultsPercentage;

  readonly getCurrentRawManualResponses = this.summary.getCurrentRawManualResponses;

  readonly getResponseAnalysisReferenceRawCases = this.summary.getResponseAnalysisReferenceRawCases;

  readonly getManualStatusPoolCount = this.summary.getManualStatusPoolCount;

  readonly getEffectiveManualCaseCount = this.summary.getEffectiveManualCaseCount;

  readonly getManualCaseScopeSummaryText = this.summary.getManualCaseScopeSummaryText;

  readonly isResponseAnalysisOutdated = this.summary.isResponseAnalysisOutdated;

  readonly hasResponseAnalysisRestScopeDifference = this.summary.hasResponseAnalysisRestScopeDifference;

  scrollToSection(sectionId: string): void {
    this.document.getElementById(sectionId)?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  }

  readonly hasPreparationWarnings = this.summary.hasPreparationWarnings;

  readonly isPreparationReady = this.summary.isPreparationReady;

  readonly hasPlanningWarnings = this.summary.hasPlanningWarnings;

  readonly hasVariableCoverageConflicts = this.summary.hasVariableCoverageConflicts;

  readonly isPlanningReady = this.summary.isPlanningReady;

  readonly hasExecutionOpenWork = this.summary.hasExecutionOpenWork;

  private readonly hasPreparationRefreshTarget = this.summary.hasPreparationRefreshTarget;

  private readonly hasActiveTrainingCodingJobs = this.summary.hasActiveTrainingCodingJobs;

  private readonly hasStaleSourceManualJobs = this.summary.hasStaleSourceManualJobs;

  private readonly hasOpenDoubleCodingReviewConflicts = this.summary.hasOpenDoubleCodingReviewConflicts;

  private readonly hasExecutionOpenWorkForFreshness = this.summary.hasExecutionOpenWorkForFreshness;

  private readonly hasCompletionReadyWorkForFreshness = this.summary.hasCompletionReadyWorkForFreshness;

  readonly isCompletionComplete = this.summary.isCompletionComplete;

  readonly hasManualCodingProgressScope = this.summary.hasManualCodingProgressScope;

  readonly hasCompletedJobsReadyForApply = this.summary.hasCompletedJobsReadyForApply;

  protected readonly hasCompletedJobsBlockedForReview = this.summary.hasCompletedJobsBlockedForReview;

  canApplyCompletedJobResults(): boolean {
    return this.productiveCodingJobsComponent()?.canApplyResults() ??
      this.canApplyManualCodingResults();
  }

  canShowCompletedJobApplyActions(): boolean {
    return this.hasCompletedJobsReadyForApply() &&
      this.canApplyCompletedJobResults();
  }

  getCompletionActionTitle(): string {
    return completionReadinessTitle({
      complete: this.isCompletionComplete(), readyJobs: this.completedJobsReadyForApply().length, reviewJobs: this.completedJobsBlockedForReview().length, executionOpen: this.hasExecutionOpenWork()
    }, this.uiTranslate);
  }

  getCodingJobResultSummary(job: CodingJob): string {
    const totalUnits = job.totalUnits ?? 0;
    const codedUnits = job.codedUnits ?? 0;

    if (totalUnits > 0) {
      return this.uiTranslate('ui-text.coding-management-manual.coded-results', { codedUnits: codedUnits, totalUnits: totalUnits });
    }

    return this.uiTranslate('ui-text.coding-management-manual.results-available');
  }

  protected isApplyingJobResults(jobId: number): boolean {
    return this.completion.isApplyingJobResults(jobId);
  }

  protected applyCompletedJobResults(job: CodingJob): void {
    this.completion.applyCompletedJobResults(job, () => this.canApplyCompletedJobResults());
  }

  applyAllCompletedJobResults(): void {
    this.completion.applyAllCompletedJobResults(() => this.canApplyCompletedJobResults());
  }

  performPlanningNextStep(): void {
    if (this.planningView().nextStep.refreshesPlanning) {
      this.refreshManualCodingPlanning();
      return;
    }

    this.followManualFreshnessTarget();
  }

  get codingFreshnessWarnings(): CodingFreshnessSummaryItemDto[] {
    const warnings = this.allCodingFreshnessWarnings();
    if (this.isCompletionComplete()) {
      return warnings;
    }

    return warnings.filter(item => item.version !== 'v3');
  }

  private readonly allCodingFreshnessWarnings = computed<CodingFreshnessSummaryItemDto[]>(() => (this.codingFreshnessSummary()?.items || [])
    .filter(isCodingFreshnessOpenWarning)
    .sort((a, b) => (
      a.version.localeCompare(b.version) ||
        a.state.localeCompare(b.state)
    )));

  get hasCodingFreshnessWarnings(): boolean {
    return this.codingFreshnessWarnings.length > 0;
  }

  protected toggleManualCodeAvailabilityWarnings(): void {
    this.statistics.toggleManualCodeAvailabilityWarnings();
  }

  get autoCodingFreshnessWarnings(): CodingFreshnessSummaryItemDto[] {
    return getCodingFreshnessAutoCodingWarnings(this.codingFreshnessWarnings);
  }

  get manualCodingFreshnessWarnings(): CodingFreshnessSummaryItemDto[] {
    return getCodingFreshnessManualReviewWarnings(this.codingFreshnessWarnings);
  }

  private readonly freshnessPanel = computed(() => manualCodingFreshnessPanel(this.codingFreshnessWarnings, this.uiTranslate));

  get manualCodingFreshnessPanelTitle(): string { return this.freshnessPanel().title; }

  get manualCodingFreshnessSummaryText(): string { return this.freshnessPanel().summary; }

  get manualCodingFreshnessExplanationText(): string { return this.freshnessPanel().explanation; }

  getManualFreshnessChipLabel(item: CodingFreshnessSummaryItemDto): string {
    return getCodingFreshnessChipLabel(this.uiTranslate, item);
  }

  private refreshAggregationDependentViews(includeResponseAnalysis = true): void {
    this.invalidateCodingStatusCache();
    this.planningData.markPlanningDataAvailable();
    if (includeResponseAnalysis) {
      this.loadResponseAnalysis();
    }
    this.statistics.loadVariableCoverageOverview();
    this.statistics.loadCaseCoverageOverview();
    this.statistics.loadCodingProgressOverview();
    this.statistics.loadCodingIncompleteVariables();
    this.statistics.loadStatusDistributionV2();
    this.refreshCodingJobsAfterDataChange('rendered');
    this.exportScope.loadJobDefinitionsForExport();

    const codingJobDefinitionsComponent = this.codingJobDefinitionsComponent();
    if (codingJobDefinitionsComponent) {
      codingJobDefinitionsComponent.refresh();
    }
  }

  private loadManualTabData(tab: ManualCodingTab, options: ManualCodingTabLoadOptions = {}): void {
    if (!this.isManualTabAvailable(tab)) return;

    this.viewState.markRendered(tab);
    this.tabLoader.load(tab, this.appService.selectedWorkspaceId, this.settings.autoRefreshSetting(), options);
  }

  private discardPendingPlanningDataBundle(): void { return this.planningData.discardPendingPlanningDataBundle(); }

  private loadManualCodingApplyPermission(): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    const { userId, isAdmin } = this.appService.authData;
    const level = isAdmin || !workspaceId || userId <= 0 ?
      of(isAdmin ? 3 : 0) :
      this.userBackendService.getUsers(workspaceId).pipe(
        map(users => users.find(user => user.id === userId)?.accessLevel ?? 0),
        catchError(() => of(0))
      );

    level.pipe(takeUntilWorkspaceChanged(this.appService), takeUntilDestroyed(this.destroyRef)).subscribe(accessLevel => {
      const activeTab = this.activeManualTab;
      this.canManageManualCodingJobs.set(accessLevel >= 2);
      this.canApplyManualCodingResults.set(accessLevel >= 3);
      this.keepAvailableManualTabSelected(activeTab);
      this.requestManualFreshnessFocusIfNeeded();
    });
  }

  private canShowManualCompletionTab(): boolean {
    return this.canApplyManualCodingResults();
  }

  private isManualTabAvailable(tab: ManualCodingTab): boolean {
    return this.visibleManualCodingTabs.includes(tab);
  }

  private keepAvailableManualTabSelected(previousActiveTab: ManualCodingTab): void {
    if (this.isManualTabAvailable(previousActiveTab)) {
      this.selectedManualTabIndex.set(this.visibleManualCodingTabs.indexOf(previousActiveTab));
      return;
    }

    const executionTabIndex = this.visibleManualCodingTabs.indexOf('execution');
    this.selectedManualTabIndex.set(executionTabIndex >= 0 ? executionTabIndex : 0);
    this.loadManualTabData(this.activeManualTab);
  }

  private requestManualFreshnessFocusIfNeeded(): void {
    if (!this.pendingManualFreshnessFocus || this.manualFreshnessPlanningRequested) {
      return;
    }

    this.manualFreshnessPlanningRequested = true;
    this.goToManualTab('planning');
    this.focusManualFreshnessTargetIfReady();
  }

  private focusManualFreshnessTargetIfReady(): void {
    if (!this.pendingManualFreshnessFocus ||
        !this.manualFreshnessPlanningRequested ||
        this.isAnyPlanningDataLoading() ||
        this.shouldWaitForPlanningDataBundle()) {
      return;
    }

    this.pendingManualFreshnessFocus = false;
    this.followManualFreshnessTarget();
  }

  private followManualFreshnessTarget(): void {
    const { target } = this.planningView().nextStep;
    this.goToManualTab(target.tab, target.sectionId);

    if (target.action === 'double-coding-review') {
      timer(0).pipe(
        takeUntilWorkspaceChanged(this.appService),
        takeUntilDestroyed(this.destroyRef)
      ).subscribe(() => this.openExecutionDoubleCodedReview());
    }
  }

  navigateToCodingManagementOverview(): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) {
      return;
    }

    this.router.navigate([`/workspace-admin/${workspaceId}/coding/management`]);
  }

  private refreshAfterApplyingCodingResults(): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (workspaceId) {
      this.testPersonCodingService.notifyTestResultsChanged({
        workspaceId,
        statisticsVersion: 'v2'
      });
    }
    this.refreshAllStatistics();
    this.loadResponseAnalysis();
    this.refreshWorkflow.loadCodingFreshness({ force: true });
    this.refreshCodingJobsAfterDataChange('productive');
  }

  private invalidateCodingStatusCache(): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (workspaceId) {
      this.testPersonCodingService.invalidateCodingStatusCache(workspaceId);
    }
    this.resetPlanningDataBundleState();
  }

  private resetPlanningDataBundleState(): void { return this.planningData.resetPlanningDataBundleState(); }

  /**
   * Returns the effective number of coding cases needed, accounting for aggregated groups.
   * When aggregation is applied, each group only needs one coding case (the rest are auto-applied),
   * so the effective count is: totalIncompleteResponses - (totalResponsesInGroups - numberOfGroups)
   */
  protected readonly effectiveCodingCases = this.summary.effectiveCodingCases;

  protected readonly aggregationSavings = this.summary.aggregationSavings;

  readonly hasDeriveErrorManualCases = this.summary.hasDeriveErrorManualCases;

  readonly deriveErrorManualCases = this.summary.deriveErrorManualCases;

  readonly deriveErrorAppliedCases = this.summary.deriveErrorAppliedCases;

  readonly deriveErrorRemainingCases = this.summary.deriveErrorRemainingCases;

  protected get isDuplicateAggregationActive(): boolean {
    return !this.hasMatchingFlag(ResponseMatchingFlag.NO_AGGREGATION);
  }

  protected readonly responseAnalysisAggregationSavings = this.summary.responseAnalysisAggregationSavings;

  readonly hasDuplicateFindingsWithoutAggregation = this.summary.hasDuplicateFindingsWithoutAggregation;

  protected getVariableEffectiveCaseCount(variable: {
    responseCount: number;
    uniqueCasesAfterAggregation?: number;
  }): number { return this.summary.getVariableEffectiveCaseCount(variable); }

  protected readonly effectiveSingleCodedCases = this.summary.effectiveSingleCodedCases;

  protected hasMatchingFlag(flag: ResponseMatchingFlag): boolean { return this.aggregation.hasMatchingFlag(flag); }

  protected hasUnsavedResponseMatchingChanges(): boolean { return this.aggregation.hasUnsavedResponseMatchingChanges(); }

  hasPendingAggregationOptionsWithoutAggregation(): boolean { return this.aggregation.hasPendingAggregationOptionsWithoutAggregation(); }

  onAggregationModeChanged(aggregateResponses: boolean): void { return this.aggregation.onAggregationModeChanged(aggregateResponses); }

  toggleMatchingFlag(flag: ResponseMatchingFlag): void { return this.aggregation.toggleMatchingFlag(flag); }

  loadResponseAnalysis(): void { return this.analysis.loadResponseAnalysis(); }

  protected restartAnalysis(rollbackResponseMatchingFlags?: ResponseMatchingFlag[]): void { return this.aggregation.restartAnalysis(rollbackResponseMatchingFlags); }

  refreshResponseAnalysis(): void {
    this.loadResponseAnalysis();
  }

  protected onApplyEmptyResponseCoding(): void { return this.aggregation.onApplyEmptyResponseCoding(this.canApplyCompletedJobResults(), this.emptyResponseMissing()); }

  onApplyDuplicateAggregation(): void { return this.aggregation.onApplyDuplicateAggregation(); }

  onDeactivateDuplicateAggregation(): void { return this.aggregation.onDeactivateDuplicateAggregation(); }

  onThresholdChanged(newValue: number | string | null): void { return this.aggregation.onThresholdChanged(newValue); }

  protected readonly hasUncodedEmptyResponses = this.summary.hasUncodedEmptyResponses;

  protected readonly getUncodedCount = this.summary.getUncodedCount;
}
