import { Injectable, signal } from '@angular/core';
import type { ManualCodingTab } from './manual-coding-planning';

/** Presentation state survives tab changes; workflow data stays in the domain facades. */
@Injectable()
export class ManualCodingViewState {
  private readonly rendered = signal<Record<ManualCodingTab, boolean>>({
    preparation: true,
    planning: false,
    training: false,
    execution: false,
    completion: false
  });

  readonly renderedTabs = this.rendered.asReadonly();

  // Open job views stay mounted and reload their own data when the workspace changes.
  private readonly revealed = signal<ReadonlySet<ManualCodingTab>>(new Set());

  readonly selectedManualTabIndex = signal(0);
  readonly showVariableBundlesInfo = signal(false);
  readonly showCoderTrainingsInfo = signal(false);
  readonly showCodingJobsInfo = signal(false);
  readonly showCoderTraining = signal(false);
  readonly showEmptyResponsesDetails = signal(false);
  readonly showDuplicateValuesDetails = signal(false);
  readonly showProgressInfo = signal(false);
  readonly showTotalDetails = signal(false);
  readonly showVariableCoverageInfo = signal(false);
  readonly showAppliedResultsInfo = signal(false);
  readonly showCaseCoverageInfo = signal(false);

  markRendered(tab: ManualCodingTab): void {
    if (!this.rendered()[tab]) this.rendered.update(value => ({ ...value, [tab]: true }));
  }

  isRevealed(tab: ManualCodingTab): boolean {
    return this.revealed().has(tab);
  }

  revealTab(tab: ManualCodingTab): void {
    if (!this.isRevealed(tab)) this.revealed.set(new Set(this.revealed()).add(tab));
  }
}
