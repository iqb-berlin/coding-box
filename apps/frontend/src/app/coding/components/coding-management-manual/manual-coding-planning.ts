import { UiTranslator } from '../../../shared/utils/ui-translator';
import type { ManualCodingPlanningSnapshot } from '../../services/manual-coding-planning-snapshot.model';

export type PlanningStatusState =
  'not-checked' |
  'loading' |
  'coverage-unavailable' |
  'planning-data-required' |
  'preparation-required' |
  'warning' |
  'planning-incomplete' |
  'planning-ready' |
  'training-ready' |
  'execution-ready' |
  'double-coding-review-ready' |
  'stale-source-review' |
  'completion-ready' |
  'progress-unavailable' |
  'complete';

export type ManualCodingTab = 'preparation' | 'planning' | 'training' | 'execution' | 'completion';

export interface ManualFreshnessTarget {
  tab: ManualCodingTab;
  sectionId: string;
  action: 'navigate' | 'double-coding-review';
}

export interface ManualCodingPlanningState {
  hasVariableCoverageConflicts: boolean;
  hasManualCodeAvailabilityWarnings: boolean;
  activeManualTab: ManualCodingTab;
  hasLoadedPlanningDataBundle: boolean;
  isPlanningStatusLoading: boolean;
  coverageUnavailable: boolean;
  shouldRequirePlanningDataRefresh: boolean;
  hasPreparationRefreshTarget: boolean;
  variableCoverageOverview: ManualCodingPlanningSnapshot['variableCoverageOverview'];
  caseCoverageOverview: ManualCodingPlanningSnapshot['caseCoverageOverview'];
  isPlanningReady: boolean;
  hasActiveTrainingCodingJobs: boolean;
  codingProgressOverview: ManualCodingPlanningSnapshot['codingProgressOverview'];
  hasExecutionOpenWorkForFreshness: boolean;
  hasOpenDoubleCodingReviewConflicts: boolean;
  hasStaleSourceManualJobs: boolean;
  isCompletionComplete: boolean;
  appliedResultsOverview: ManualCodingPlanningSnapshot['appliedResultsOverview'];
  hasCompletionReadyWorkForFreshness: boolean;
  canShowManualCompletionTab: boolean;
  isResponseAnalysisOutdated: boolean;
  manualCodeAvailabilityWarningCount: number;
  manualFreshnessJobSummary: ManualCodingPlanningSnapshot['manualFreshnessJobSummary'];
  openDoubleCodingConflictCount: number;
  getAvailableCasesForNewJobs: number;
  getUnavailableCasesForNewJobs: number;
}

interface PlanningPresentation {
  status: {
    className: string;
    icon: string;
    title: string;
    description: string;
  };
  nextStep: {
    icon: string;
    title: string;
    description: string;
    actionLabel: string;
    target: ManualFreshnessTarget;
    refreshesPlanning: boolean;
  };
}

type Presenter = (translate: UiTranslator, state: ManualCodingPlanningState) => PlanningPresentation;

function navigate(tab: ManualCodingTab, sectionId: string): ManualFreshnessTarget {
  return { tab, sectionId, action: 'navigate' };
}

function incompleteDescription(translate: UiTranslator, state: ManualCodingPlanningState): string {
  const missing = state.variableCoverageOverview?.missingVariables || 0;
  if (missing > 0) return translate('ui-text.manual-coding-planning.description-missing-variables', { value1: missing });
  return translate('ui-text.manual-coding-planning.description-undistributed-cases', {
    value1: state.caseCoverageOverview?.effectiveUnassignedCases || 0
  });
}

function incompleteHint(translate: UiTranslator, state: ManualCodingPlanningState): string {
  const unassigned = state.caseCoverageOverview?.effectiveUnassignedCases || 0;
  if (!unassigned) return translate('ui-text.manual-coding-planning.hint-missing-variables');
  const unavailable = state.getUnavailableCasesForNewJobs;
  const hint = unavailable > 0 ? translate('ui-text.manual-coding-planning.hint-reserved-cases', { value1: unavailable }) : '';
  return translate('ui-text.manual-coding-planning.hint-available-cases', {
    value1: unassigned, value2: state.getAvailableCasesForNewJobs, value3: hint
  });
}

const presenters: Record<PlanningStatusState, Presenter> = {
  'not-checked': translate => ({
    status: {
      className: 'status-ready',
      icon: 'help_outline',
      title: translate('ui-text.manual-coding-planning.status-not-checked'),
      description: translate('ui-text.manual-coding-planning.description-not-checked')
    },
    nextStep: {
      icon: 'fact_check',
      title: translate('coding.schemer.check-coding-status'),
      description: translate('ui-text.manual-coding-planning.hint-not-checked'),
      actionLabel: translate('ui-text.manual-coding-planning.open-planning'),
      target: navigate('planning', 'manual-planning'),
      refreshesPlanning: false
    }
  }),
  loading: translate => ({
    status: {
      className: 'status-ready',
      icon: 'sync',
      title: translate('ui-text.manual-coding-planning.status-loading'),
      description: translate('ui-text.manual-coding-planning.description-loading')
    },
    nextStep: {
      icon: 'sync',
      title: translate('ui-text.manual-coding-planning.loading-plan'),
      description: translate('ui-text.manual-coding-planning.hint-loading'),
      actionLabel: translate('process-overview.refresh'),
      target: navigate('planning', 'manual-planning'),
      refreshesPlanning: true
    }
  }),
  'coverage-unavailable': translate => ({
    status: {
      className: 'status-attention',
      icon: 'sync_problem',
      title: translate('ui-text.manual-coding-planning.status-coverage-unavailable'),
      description: translate('ui-text.manual-coding-planning.description-coverage-unavailable')
    },
    nextStep: {
      icon: 'refresh',
      title: translate('coding-management-manual.buttons.refresh-planning-aria'),
      description: translate('ui-text.manual-coding-planning.hint-retry'),
      actionLabel: translate('process-overview.refresh'),
      target: navigate('planning', 'manual-planning'),
      refreshesPlanning: true
    }
  }),
  'planning-data-required': translate => ({
    status: {
      className: 'status-ready',
      icon: 'refresh',
      title: translate('coding-management-manual.buttons.refresh-planning-aria'),
      description: translate('ui-text.manual-coding-planning.description-on-demand')
    },
    nextStep: {
      icon: 'refresh',
      title: translate('ui-text.manual-coding-planning.load-plan'),
      description: translate('ui-text.manual-coding-planning.hint-on-demand'),
      actionLabel: translate('process-overview.refresh'),
      target: navigate('planning', 'manual-planning'),
      refreshesPlanning: true
    }
  }),
  'preparation-required': (translate, state) => ({
    status: {
      className: 'status-attention',
      icon: 'tune',
      title: translate('ui-text.manual-coding-planning.status-stale-preparation'),
      description: state.isResponseAnalysisOutdated ?
        translate('ui-text.manual-coding-planning.description-stale-analysis') :
        translate('ui-text.manual-coding-planning.description-preparation-open')
    },
    nextStep: {
      icon: 'tune',
      title: translate('ui-text.manual-coding-planning.status-stale-preparation'),
      description: state.isResponseAnalysisOutdated ?
        translate('ui-text.manual-coding-planning.hint-stale-analysis') :
        translate('ui-text.manual-coding-planning.hint-preparation-open'),
      actionLabel: translate('ui-text.manual-coding-planning.open-preparation'),
      target: navigate('preparation', 'manual-preparation'),
      refreshesPlanning: false
    }
  }),
  warning: (translate, state) => ({
    status: {
      className: state.hasVariableCoverageConflicts ? 'status-warning' : 'status-attention',
      icon: 'warning',
      title: state.hasVariableCoverageConflicts ?
        translate('ui-text.manual-coding-planning.status-conflicts') :
        translate('ui-text.manual-coding-planning.status-manual-codes'),
      description: state.hasVariableCoverageConflicts ?
        translate('ui-text.manual-coding-planning.description-conflicts', { value1: state.variableCoverageOverview?.conflictedVariables || 0 }) :
        translate('ui-text.manual-coding-planning.description-manual-codes', { value1: state.manualCodeAvailabilityWarningCount })
    },
    nextStep: {
      icon: 'warning',
      title: state.hasVariableCoverageConflicts ?
        translate('ui-text.manual-coding-planning.resolve-conflicts') :
        translate('ui-text.manual-coding-planning.add-manual-codes'),
      description: state.hasVariableCoverageConflicts ?
        translate('ui-text.manual-coding-planning.hint-conflicts') :
        translate('ui-text.manual-coding-planning.hint-manual-codes'),
      actionLabel: state.hasVariableCoverageConflicts ?
        translate('ui-text.manual-coding-planning.open-definitions') :
        translate('ui-text.manual-coding-planning.show-affected-variables'),
      target: navigate('planning', state.hasVariableCoverageConflicts ? 'manual-planning' : 'manual-variable-coverage'),
      refreshesPlanning: false
    }
  }),
  'planning-incomplete': (translate, state) => ({
    status: {
      className: 'status-attention',
      icon: 'assignment_late',
      title: translate('ui-text.manual-coding-planning.status-incomplete'),
      description: incompleteDescription(translate, state)
    },
    nextStep: {
      icon: 'route',
      title: translate('ui-text.manual-coding-planning.distribute-cases'),
      description: incompleteHint(translate, state),
      actionLabel: translate('ui-text.manual-coding-planning.open-definitions'),
      target: navigate('planning', 'manual-planning'),
      refreshesPlanning: false
    }
  }),
  'planning-ready': translate => ({
    status: {
      className: 'status-ready',
      icon: 'route',
      title: translate('ui-text.manual-coding-planning.status-planning-ready'),
      description: translate('ui-text.manual-coding-planning.description-planning-ready')
    },
    nextStep: {
      icon: 'route',
      title: translate('ui-text.manual-coding-planning.create-definition'),
      description: translate('ui-text.manual-coding-planning.hint-create-definition'),
      actionLabel: translate('ui-text.manual-coding-planning.open-definitions'),
      target: navigate('planning', 'manual-planning'),
      refreshesPlanning: false
    }
  }),
  'training-ready': (translate, state) => ({
    status: {
      className: 'status-ready',
      icon: 'school',
      title: translate('ui-text.manual-coding-planning.status-training-active'),
      description: state.isCompletionComplete ?
        translate('ui-text.manual-coding-planning.description-complete') :
        translate('ui-text.manual-coding-planning.description-training-active', { value1: state.manualFreshnessJobSummary?.activeTrainingJobs || 0 })
    },
    nextStep: {
      icon: 'school',
      title: translate('ui-text.manual-coding-planning.review-training'),
      description: translate('ui-text.manual-coding-planning.hint-training-active'),
      actionLabel: translate('ui-text.manual-coding-planning.open-training'),
      target: navigate('training', 'manual-support'),
      refreshesPlanning: false
    }
  }),
  'execution-ready': (translate, state) => ({
    status: {
      className: 'status-ready',
      icon: 'play_circle',
      title: translate('ui-text.manual-coding-planning.status-execution-ready'),
      description: state.isCompletionComplete ?
        translate('ui-text.manual-coding-planning.description-complete') :
        translate('ui-text.manual-coding-planning.description-execution-ready')
    },
    nextStep: {
      icon: 'play_circle',
      title: translate('ui-text.manual-coding-planning.execute-jobs'),
      description: translate('ui-text.manual-coding-planning.hint-execution-ready'),
      actionLabel: translate('ui-text.manual-coding-completion-view.open-jobs'),
      target: navigate('execution', 'manual-execution'),
      refreshesPlanning: false
    }
  }),
  'double-coding-review-ready': (translate, state) => ({
    status: {
      className: 'status-attention',
      icon: 'compare',
      title: translate('ui-text.manual-coding-planning.status-review-pending'),
      description: state.isCompletionComplete ?
        translate('ui-text.manual-coding-planning.description-complete') :
        translate('ui-text.manual-coding-planning.description-review-pending', { value1: state.openDoubleCodingConflictCount })
    },
    nextStep: {
      icon: 'compare',
      title: translate('ui-text.manual-coding-planning.resolve-double-coding'),
      description: translate('ui-text.manual-coding-planning.hint-review-pending'),
      actionLabel: translate('ui-text.manual-coding-planning.open-double-coding-review'),
      target: { tab: 'execution', sectionId: 'manual-execution', action: 'double-coding-review' },
      refreshesPlanning: false
    }
  }),
  // Outdated source jobs must be inspected in execution before a refresh or apply action.
  'stale-source-review': (translate, state) => ({
    status: {
      className: 'status-attention',
      icon: 'sync_problem',
      title: translate('ui-text.manual-coding-planning.status-stale-jobs'),
      description: state.isCompletionComplete ?
        translate('ui-text.manual-coding-planning.description-complete') :
        translate('ui-text.manual-coding-planning.description-stale-jobs', { value1: state.manualFreshnessJobSummary?.staleSourceJobs || 0 })
    },
    nextStep: {
      icon: 'sync_problem',
      title: translate('ui-text.manual-coding-planning.review-stale-jobs'),
      description: translate('ui-text.manual-coding-planning.hint-stale-jobs'),
      actionLabel: translate('ui-text.manual-coding-planning.review-stale-jobs'),
      target: navigate('execution', 'manual-execution'),
      refreshesPlanning: false
    }
  }),
  'completion-ready': (translate, state) => ({
    status: {
      className: 'status-attention',
      icon: 'published_with_changes',
      title: state.canShowManualCompletionTab ?
        translate('ui-text.manual-coding-planning.status-completion-ready') :
        translate('ui-text.manual-coding-planning.status-cases-complete'),
      description: state.canShowManualCompletionTab ?
        translate('ui-text.manual-coding-planning.description-apply-ready') :
        translate('ui-text.manual-coding-planning.description-cases-complete')
    },
    nextStep: {
      icon: 'published_with_changes',
      title: state.canShowManualCompletionTab ?
        translate('ui-text.manual-coding-planning.apply-results') :
        translate('ui-text.manual-coding-planning.review-jobs'),
      description: state.canShowManualCompletionTab ?
        translate('ui-text.manual-coding-planning.hint-apply-ready') :
        translate('ui-text.manual-coding-planning.hint-cases-complete'),
      actionLabel: state.canShowManualCompletionTab ? translate('ui-text.manual-coding-planning.open-completion') : translate('ui-text.manual-coding-completion-view.open-jobs'),
      target: state.canShowManualCompletionTab ? navigate('completion', 'manual-completion') : navigate('execution', 'manual-execution'),
      refreshesPlanning: false
    }
  }),
  'progress-unavailable': translate => ({
    status: {
      className: 'status-attention',
      icon: 'sync_problem',
      title: translate('ui-text.manual-coding-planning.status-progress-unavailable'),
      description: translate('ui-text.manual-coding-planning.description-progress-unavailable')
    },
    nextStep: {
      icon: 'sync',
      title: translate('ui-text.manual-coding-planning.check-progress'),
      description: translate('ui-text.manual-coding-planning.hint-progress-unavailable'),
      actionLabel: translate('process-overview.refresh'),
      target: navigate('planning', 'manual-planning'),
      refreshesPlanning: true
    }
  }),
  complete: (translate, state) => ({
    status: {
      className: 'status-complete',
      icon: 'check_circle',
      title: translate('ui-text.manual-coding-planning.status-complete'),
      description: translate('ui-text.manual-coding-planning.description-complete')
    },
    nextStep: {
      icon: 'published_with_changes',
      title: translate('ui-text.manual-coding-planning.workflow-complete'),
      description: translate('ui-text.manual-coding-planning.hint-complete'),
      actionLabel: state.canShowManualCompletionTab ? translate('ui-text.manual-coding-planning.view-completion') : translate('ui-text.manual-coding-completion-view.open-jobs'),
      target: state.canShowManualCompletionTab ? navigate('completion', 'manual-completion') : navigate('execution', 'manual-execution'),
      refreshesPlanning: false
    }
  })
};

/** Pure planning decisions and their presentation, independent of requests and Angular. */
export class ManualCodingPlanning {
  private readonly status: PlanningStatusState;

  constructor(private readonly state: ManualCodingPlanningState, private readonly translate: UiTranslator) {
    this.status = this.resolvePlanningStatus();
  }

  getPresentation(): PlanningPresentation {
    return presenters[this.status](this.translate, this.state);
  }

  getPlanningStatusState(): PlanningStatusState {
    return this.status;
  }

  private getPreparationStatus(): PlanningStatusState | null {
    if (this.state.activeManualTab !== 'planning' &&
      !this.state.hasLoadedPlanningDataBundle) {
      return 'not-checked';
    }

    if (this.state.isPlanningStatusLoading) {
      return 'loading';
    }

    if (this.state.coverageUnavailable) {
      return 'coverage-unavailable';
    }

    if (this.state.shouldRequirePlanningDataRefresh) {
      return 'planning-data-required';
    }

    if (this.state.hasPreparationRefreshTarget) {
      return 'preparation-required';
    }

    if (this.state.hasManualCodeAvailabilityWarnings || this.state.hasVariableCoverageConflicts) {
      return 'warning';
    }

    if ((this.state.variableCoverageOverview?.missingVariables || 0) > 0 ||
        (this.state.caseCoverageOverview?.effectiveUnassignedCases || 0) > 0) {
      return 'planning-incomplete';
    }

    return null;
  }

  private resolvePlanningStatus(): PlanningStatusState {
    const preparationStatus = this.getPreparationStatus();
    if (preparationStatus) return preparationStatus;

    if (this.state.isPlanningReady && this.state.hasActiveTrainingCodingJobs) {
      return 'training-ready';
    }

    if (this.state.isPlanningReady &&
        !!this.state.codingProgressOverview &&
        this.state.hasExecutionOpenWorkForFreshness) {
      return 'execution-ready';
    }

    if (this.state.isPlanningReady && this.state.hasOpenDoubleCodingReviewConflicts) {
      return 'double-coding-review-ready';
    }

    if (this.state.isPlanningReady && this.state.hasStaleSourceManualJobs) {
      return 'stale-source-review';
    }

    if (this.state.isCompletionComplete) {
      return 'complete';
    }

    if (this.state.isPlanningReady &&
        !!this.state.codingProgressOverview &&
        !!this.state.appliedResultsOverview &&
        this.state.hasCompletionReadyWorkForFreshness) {
      return 'completion-ready';
    }

    if (this.state.isPlanningReady && !this.state.codingProgressOverview) {
      return 'progress-unavailable';
    }

    return 'planning-ready';
  }

  getPlanningStatusClass(): string {
    return this.getPresentation().status.className;
  }

  getPlanningStatusIcon(): string {
    return this.getPresentation().status.icon;
  }

  getPlanningStatusTitle(): string {
    return this.getPresentation().status.title;
  }

  getPlanningStatusDescription(): string {
    return this.getPresentation().status.description;
  }

  getPlanningNextStepTitle(): string {
    return this.getPresentation().nextStep.title;
  }

  getPlanningNextStepDescription(): string {
    return this.getPresentation().nextStep.description;
  }

  getPlanningNextStepActionLabel(): string {
    return this.getPresentation().nextStep.actionLabel;
  }

  getPlanningNextStepTarget(): ManualFreshnessTarget {
    return this.getPresentation().nextStep.target;
  }

  getPlanningNextStepIcon(): string {
    return this.getPresentation().nextStep.icon;
  }

  getPlanningNextStepTargetSection(): string {
    return this.getPlanningNextStepTarget().sectionId;
  }

  getPlanningNextStepTargetTab(): ManualCodingTab {
    return this.getPlanningNextStepTarget().tab;
  }
}
