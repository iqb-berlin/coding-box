import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { CodingBackgroundJobsService } from '../../services/coding-background-jobs.service';
import { TestPersonCodingService } from '../../services/test-person-coding.service';
import { ManualCodingExportScopeFacade } from './manual-coding-export-scope.facade';
import { JobListLoadOptions, ManualCodingJobsRefreshFacade } from './manual-coding-jobs-refresh.facade';
import { ManualCodingTab } from './manual-coding-planning';
import { ManualCodingPlanningFacade } from './manual-coding-planning.facade';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';

export interface ManualCodingTabLoadOptions extends JobListLoadOptions {
  forceRefresh?: boolean;
  deferStatusChecks?: boolean;
}

interface FreshnessRequest {
  force?: boolean;
  invalidateCache?: boolean;
}

interface PendingRefresh {
  // A refresh follows the active tab. Navigation work belongs only to the tab that requested it.
  refresh?: 'automatic' | 'forced';
  statusTab?: ManualCodingTab;
  freshness?: FreshnessRequest;
}

export interface ManualCodingRefreshContext {
  activeTab: () => ManualCodingTab;
  autoRefreshSetting: () => boolean | null;
  loadAnalysis: () => void;
  loadTabData: (tab: ManualCodingTab, options: ManualCodingTabLoadOptions) => void;
  jobDefinitions: () => { refresh(): void } | undefined;
}

/** Admits status refreshes and resumes coalesced requests after background work. */
@Injectable()
export class ManualCodingRefreshWorkflowFacade {
  private readonly destroyRef = inject(DestroyRef);
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly appService = inject(AppService);
  private readonly backgroundJobs = inject(CodingBackgroundJobsService);
  private readonly coding = inject(TestPersonCodingService);
  private readonly statistics = inject(ManualCodingStatisticsFacade);
  private readonly planning = inject(ManualCodingPlanningFacade);
  private readonly jobsRefresh = inject(ManualCodingJobsRefreshFacade);
  private readonly exportScope = inject(ManualCodingExportScopeFacade);
  private context?: ManualCodingRefreshContext;
  private guardSubscription?: Subscription;
  private stopped = false;
  private lastWindowFocusRefreshAt = 0;
  private pending: PendingRefresh = {};

  constructor() {
    let workspaceId = this.appService.selectedWorkspaceId;
    this.appService.selectedWorkspaceId$.pipe(takeUntilDestroyed()).subscribe(id => {
      if (id !== workspaceId) {
        workspaceId = id;
        this.pending = {};
        this.lastWindowFocusRefreshAt = 0;
      }
    });
    this.destroyRef.onDestroy(() => this.stop());
  }

  connect(context: ManualCodingRefreshContext): void {
    this.context = context;
  }

  start(): void {
    if (this.stopped || this.guardSubscription) return;
    this.guardSubscription = this.backgroundJobs.statusGuardCleared$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(event => {
        if (event.workspaceId === this.appService.selectedWorkspaceId) this.resumePending();
      });
    this.guardSubscription.add(this.coding.autoCodingCompleted$.subscribe(() => this.afterAutoCoding()));
    this.exportScope.loadCodersForExport();
    this.window?.addEventListener('focus', this.handleWindowFocus);
  }

  stop(): void {
    this.stopped = true;
    this.window?.removeEventListener('focus', this.handleWindowFocus);
    this.guardSubscription?.unsubscribe();
    this.pending = {};
  }

  private readonly handleWindowFocus = (): void => {
    const context = this.context;
    if (this.stopped || context?.autoRefreshSetting() !== true ||
      !['execution', 'completion'].includes(context.activeTab())) return;

    const now = Date.now();
    if (now - this.lastWindowFocusRefreshAt < 30000) return;
    if (this.isGuardActive()) {
      this.pending.refresh ??= 'automatic';
      return;
    }

    this.lastWindowFocusRefreshAt = now;
    this.applyPending({ refresh: 'automatic' });
  };

  refreshAllStatistics(): void {
    if (this.stopped) return;
    if (this.isGuardActive()) {
      this.pending.refresh ??= 'automatic';
      return;
    }

    this.invalidateStatusCache();
    this.planning.markPlanningDataAvailable();
    this.statistics.loadCodingProgressOverview();
    this.statistics.loadVariableCoverageOverview();
    this.statistics.loadCaseCoverageOverview();
    this.statistics.loadWorkspaceKappaSummary();
    this.statistics.loadCodingIncompleteVariables();
    this.statistics.loadStatusDistribution();
    this.statistics.loadStatusDistributionV2();
    this.statistics.loadCompletedJobsReadyForApply();
    this.statistics.loadManualFreshnessDecisionData();
  }

  refreshManually(): void {
    const context = this.context;
    if (this.stopped || !context) return;
    const tab = context.activeTab();
    if (this.isGuardActive()) {
      this.pending.refresh = 'forced';
      if (tab !== 'planning') this.pending.freshness = { force: true };
      if (tab === 'training' || tab === 'execution') {
        context.loadTabData(tab, {
          forceRefresh: true,
          reloadCodingJobs: true,
          codingJobsReloadScope: 'active',
          deferStatusChecks: true
        });
      }
      return;
    }

    this.invalidateStatusCache();
    context.loadTabData(tab, {
      forceRefresh: true,
      reloadCodingJobs: true,
      codingJobsReloadScope: 'active'
    });
    this.exportScope.loadJobDefinitionsForExport();
    if (tab !== 'planning') this.loadCodingFreshness({ force: true, invalidateCache: false });
    if (tab === 'preparation') this.jobsRefresh.reload('active');
    context.jobDefinitions()?.refresh();
  }

  loadCodingFreshness(options: FreshnessRequest = {}): void {
    const context = this.context;
    if (this.stopped || !context) return;
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) {
      this.statistics.cancelFreshness(true);
      return;
    }
    if (!options.force && context.autoRefreshSetting() !== true) {
      this.statistics.cancelFreshness();
      return;
    }
    if (this.isGuardActive()) {
      const previous = this.pending.freshness;
      if (!previous?.force || (options.force && options.invalidateCache !== false)) {
        this.pending.freshness = options;
      }
      this.statistics.cancelFreshness();
      return;
    }
    if (options.force && options.invalidateCache !== false) {
      this.coding.invalidateCodingStatusCache(workspaceId);
    }
    this.statistics.loadCodingFreshness(options.force);
  }

  deferTabStatusChecks(tab: ManualCodingTab): boolean {
    if (!this.isGuardActive()) return false;
    this.pending.statusTab = tab;
    return true;
  }

  afterDefinitionsChanged(): void {
    this.invalidateStatusCache();
    this.exportScope.loadJobDefinitionsForExport();
  }

  afterAggregation(includeAnalysis: boolean): void {
    this.invalidateStatusCache();
    this.planning.markPlanningDataAvailable();
    if (includeAnalysis) this.context?.loadAnalysis();
    this.statistics.loadVariableCoverageOverview();
    this.statistics.loadCaseCoverageOverview();
    this.statistics.loadCodingProgressOverview();
    this.statistics.loadCodingIncompleteVariables();
    this.statistics.loadStatusDistributionV2();
    this.jobsRefresh.refreshAfterDataChange('rendered');
    this.exportScope.loadJobDefinitionsForExport();
    this.context?.jobDefinitions()?.refresh();
  }

  afterResultsApplied(): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (workspaceId) this.coding.notifyTestResultsChanged({ workspaceId, statisticsVersion: 'v2' });
    this.refreshAllStatistics();
    this.context?.loadAnalysis();
    this.loadCodingFreshness({ force: true });
    this.jobsRefresh.refreshAfterDataChange('productive');
  }

  afterAutoCoding(): void {
    const context = this.context;
    if (this.stopped || !context) return;
    const enabled = context.autoRefreshSetting() === true;
    if (!enabled || context.activeTab() === 'planning') {
      this.planning.resetPlanningDataBundleState();
      if (enabled) this.jobsRefresh.refreshAfterDataChange('rendered');
      return;
    }

    if (this.isGuardActive()) this.planning.resetPlanningDataBundleState();
    this.refreshAllStatistics();
    this.loadCodingFreshness();
    context.loadAnalysis();
    this.jobsRefresh.refreshAfterDataChange('rendered');
    this.exportScope.loadJobDefinitionsForExport();
    context.jobDefinitions()?.refresh();
  }

  private resumePending(): void {
    // Clear before dispatch. Loading the tab can start another background job.
    const pending = this.pending;
    this.pending = {};
    this.applyPending(pending);
  }

  private applyPending({ refresh, statusTab, freshness }: PendingRefresh): void {
    const context = this.context;
    if (this.stopped || !context) return;
    const tab = context.activeTab();
    if (refresh || statusTab === tab) {
      const options: ManualCodingTabLoadOptions = { reloadCodingJobs: false };
      if (refresh === 'forced') options.forceRefresh = true;
      context.loadTabData(tab, options);
    }
    if (freshness || (refresh && tab !== 'planning')) this.loadCodingFreshness(freshness);
    if (refresh && tab === 'preparation') this.jobsRefresh.reload('active');
  }

  private isGuardActive(): boolean {
    return this.backgroundJobs.isStatusCheckGuardActive(this.appService.selectedWorkspaceId);
  }

  private invalidateStatusCache(): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (workspaceId) this.coding.invalidateCodingStatusCache(workspaceId);
    this.planning.resetPlanningDataBundleState();
  }
}
