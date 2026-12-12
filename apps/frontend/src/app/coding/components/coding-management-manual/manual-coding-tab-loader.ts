import type { ManualCodingTab } from './manual-coding-planning';
import type { ManualCodingTabLoadOptions } from './manual-coding-refresh-workflow.facade';

interface TabLoads {
  markLoaded(tab: ManualCodingTab): void;
  deferStatusChecks(tab: ManualCodingTab): boolean;
  restorePlanning(): boolean;
  loadAnalysis(): void;
  loadPlanning(force: boolean): void;
  loadExecutionStatistics(): void;
  loadCompletionStatistics(): void;
  loadJobs(tab: 'training' | 'execution', options: ManualCodingTabLoadOptions): void;
}

export class ManualCodingTabLoader {
  private pendingTab: ManualCodingTab | null = null;

  constructor(private readonly actions: TabLoads) {}

  resetWorkspace(): void {
    this.pendingTab = null;
  }

  tabToLoadAfterSettings(enabled: boolean, initial: boolean, activeTab: ManualCodingTab): ManualCodingTab | null {
    const pending = this.pendingTab;
    this.pendingTab = null;
    if (!enabled) return null;
    return pending ?? (initial ? null : activeTab);
  }

  load(
    tab: ManualCodingTab,
    workspaceId: number | null,
    autoRefresh: boolean | null,
    options: ManualCodingTabLoadOptions = {}
  ): void {
    const { forceRefresh = false, deferStatusChecks = false } = options;
    const restored = !forceRefresh && this.actions.restorePlanning();
    if (workspaceId && !forceRefresh && !this.allowAutomaticLoad(tab, autoRefresh, restored)) return;

    this.actions.markLoaded(tab);
    const deferStatus = () => deferStatusChecks || this.actions.deferStatusChecks(tab);
    switch (tab) {
      case 'preparation':
        if (!restored) this.actions.loadAnalysis();
        break;
      case 'planning':
        if (!restored && (forceRefresh || autoRefresh) && !deferStatus()) this.actions.loadPlanning(forceRefresh);
        break;
      case 'execution':
        if (!deferStatus()) this.actions.loadExecutionStatistics();
        this.actions.loadJobs(tab, options);
        break;
      case 'training':
        this.actions.loadJobs(tab, options);
        break;
      case 'completion':
        if (!deferStatus()) this.actions.loadCompletionStatistics();
        break;
      default:
        break;
    }
  }

  private allowAutomaticLoad(tab: ManualCodingTab, autoRefresh: boolean | null, restored: boolean): boolean {
    if (autoRefresh === null) this.pendingTab = tab;
    return autoRefresh === true || (restored && (tab === 'preparation' || tab === 'planning'));
  }
}
