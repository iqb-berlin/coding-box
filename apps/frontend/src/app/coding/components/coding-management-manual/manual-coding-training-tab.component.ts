import {
  ChangeDetectionStrategy, Component, inject, input, output, signal, viewChild
} from '@angular/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule } from '@ngx-translate/core';
import { CodingJobsComponent } from '../coding-jobs/coding-jobs.component';
import { ManualCodingExportWorkflowFacade } from './manual-coding-export-workflow.facade';
import { ManualCodingExportScopeFacade } from './manual-coding-export-scope.facade';
import { ManualCodingExportFacade } from './manual-coding-export.facade';
import { CoderTraining } from '../../models/coder-training.model';
import { CoderTrainingsListComponent } from '../coder-trainings-list/coder-trainings-list.component';
import { ManualCodingReviewFacade } from './manual-coding-review.facade';

@Component({
  selector: 'coding-box-manual-coding-training-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslateModule, MatIcon, MatIconButton, MatButton, MatTooltipModule,
    CodingJobsComponent, CoderTrainingsListComponent
  ],
  templateUrl: './manual-coding-training-tab.component.html',
  styleUrl: './manual-coding-training-tab.component.scss',
  host: { style: 'display: contents' }
})
export class ManualCodingTrainingTabComponent {
  private readonly review = inject(ManualCodingReviewFacade);
  private readonly exportWorkflow = inject(ManualCodingExportWorkflowFacade);
  protected readonly isLoadingCodersForExport = inject(ManualCodingExportScopeFacade).isLoadingCodersForExport;
  protected readonly isStartingManualExport = inject(ManualCodingExportFacade).isStarting;

  readonly active = input.required<boolean>();
  readonly renderData = input.required<boolean>();
  readonly showRefresh = input.required<boolean>();
  readonly showLoadHint = input.required<boolean>();
  readonly refreshRequested = output<void>();
  readonly jobsChanged = output<void>();
  readonly workspaceId = input.required<number>();
  readonly editRequested = output<CoderTraining | null>();
  readonly jobs = viewChild<CodingJobsComponent>('trainingCodingJobs');
  readonly trainings = viewChild<CoderTrainingsListComponent>('coderTrainings');
  protected readonly showCoderTrainingsInfo = signal(false);

  openComparison(mode: 'within-training' | 'between-trainings'): void {
    this.review.compare(this.trainings(), mode);
  }

  openTrainingReliability(): void {
    this.review.trainingReliability(this.getAvailableCoderTrainings());
  }

  protected openTrainingExport(): void {
    this.exportWorkflow.openTrainingExport(this.getAvailableCoderTrainings());
  }

  private getAvailableCoderTrainings(): CoderTraining[] {
    const coderTrainingsListComponent = this.trainings();
    return coderTrainingsListComponent?.originalData().length ?
      coderTrainingsListComponent.originalData() :
      coderTrainingsListComponent?.coderTrainings() ?? [];
  }
}
