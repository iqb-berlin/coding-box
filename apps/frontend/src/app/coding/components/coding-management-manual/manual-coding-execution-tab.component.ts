import {
  ChangeDetectionStrategy, Component, inject, input, output, signal, viewChild
} from '@angular/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule } from '@ngx-translate/core';
import { DecimalPipe } from '@angular/common';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import type { CodingJobDefinitionsComponent } from '../coding-job-definitions/coding-job-definitions.component';
import { CodingJobsComponent } from '../coding-jobs/coding-jobs.component';
import { ManualCodingExportWorkflowFacade } from './manual-coding-export-workflow.facade';
import { ManualCodingExportScopeFacade } from './manual-coding-export-scope.facade';
import { ManualCodingExportFacade } from './manual-coding-export.facade';
import type { JobDefinition } from '../../services/coding-job-backend.service';
import { ManualCodingExecutionViewComponent } from './manual-coding-execution-view.component';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';
import { ManualCodingSummaryFacade } from './manual-coding-summary.facade';
import { ManualCodingReviewFacade } from './manual-coding-review.facade';

@Component({
  selector: 'coding-box-manual-coding-execution-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslateModule, MatIcon, MatIconButton, MatButton, MatTooltipModule,
    CodingJobsComponent, ManualCodingExecutionViewComponent, DecimalPipe, MatProgressSpinnerModule
  ],
  templateUrl: './manual-coding-execution-tab.component.html',
  styleUrl: './manual-coding-execution-tab.component.scss',
  host: { style: 'display: contents' }
})
export class ManualCodingExecutionTabComponent {
  private readonly review = inject(ManualCodingReviewFacade);
  private readonly exportWorkflow = inject(ManualCodingExportWorkflowFacade);
  private readonly exportScope = inject(ManualCodingExportScopeFacade);
  protected readonly isLoadingCodersForExport = this.exportScope.isLoadingCodersForExport;
  protected readonly isStartingManualExport = inject(ManualCodingExportFacade).isStarting;

  readonly active = input.required<boolean>();
  readonly renderData = input.required<boolean>();
  readonly showRefresh = input.required<boolean>();
  readonly showLoadHint = input.required<boolean>();
  readonly refreshRequested = output<void>();
  readonly jobsChanged = output<void>();
  readonly canManageManualCodingJobs = input.required<boolean>();
  readonly definitionList = input.required<
    Pick<CodingJobDefinitionsComponent, 'jobDefinitions' | 'isLoading' | 'loadFailed' | 'refresh'> | undefined
  >();

  readonly reviewRequested = output<void>();
  readonly jobs = viewChild<CodingJobsComponent>('productiveCodingJobs');

  private readonly statistics = inject(ManualCodingStatisticsFacade);
  protected readonly isLoadingCaseCoverage = this.statistics.isLoadingCaseCoverage;
  protected readonly caseCoverageOverview = this.statistics.caseCoverageOverview;
  protected readonly effectiveSingleCodedCases = inject(ManualCodingSummaryFacade).effectiveSingleCodedCases;
  protected readonly showCaseCoverageInfo = signal(false);
  protected readonly showCodingJobsInfo = signal(false);

  openExecutionTransferCases(): void {
    this.review.transfer(this.jobs(), this.canManageManualCodingJobs());
  }

  openExecutionReliability(): void {
    this.withDefinitions(definitions => this.review.executionReliability(definitions));
  }

  openExecutionExport(): void {
    this.withDefinitions(definitions => this.exportWorkflow.openExecutionExport(definitions));
  }

  private withDefinitions(action: (definitions?: JobDefinition[]) => void): void {
    const list = this.definitionList();
    if (list?.isLoading()) return;
    if (list?.loadFailed()) {
      list.refresh(action);
      return;
    }
    action(list?.jobDefinitions());
  }
}
