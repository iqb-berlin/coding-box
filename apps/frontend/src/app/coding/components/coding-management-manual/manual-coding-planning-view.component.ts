import {
  ChangeDetectionStrategy, Component, inject, input, output, viewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { getJobDefinitionDisplayLabel } from '../../utils/job-definition-display.util';
import { ManualCodingStatisticsFacade } from './manual-coding-statistics.facade';
import { CodingJobDefinitionsComponent } from '../coding-job-definitions/coding-job-definitions.component';
import { ManualCodingViewState } from './manual-coding-view-state.service';

@Component({
  selector: 'coding-box-manual-coding-planning-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CodingJobDefinitionsComponent, MatButton, CommonModule, TranslateModule, MatIcon, MatIconButton, MatProgressBarModule, MatProgressSpinnerModule, MatTooltipModule],
  templateUrl: './manual-coding-planning-view.component.html',
  styleUrl: './manual-coding-planning-view.component.scss',
  host: { style: 'display: contents' }
})
export class ManualCodingPlanningViewComponent {
  private readonly translate = inject(TranslateService);
  private readonly statistics = inject(ManualCodingStatisticsFacade);

  readonly shouldShowManualRefreshButton = input(false);
  readonly refreshRequested = output<void>();
  readonly active = input.required<boolean>();
  readonly renderData = input.required<boolean>();
  readonly loading = input.required<boolean>();
  readonly manualRefreshRequested = output<void>();
  readonly definitionsChanged = output<void>();
  readonly jobsCreated = output<void>();
  readonly definitions = viewChild<CodingJobDefinitionsComponent>('jobDefinitions');

  private readonly viewState = inject(ManualCodingViewState);

  protected readonly isLoadingVariableCoverage = this.statistics.isLoadingVariableCoverage;

  protected readonly showVariableCoverageInfo = this.viewState.showVariableCoverageInfo;

  protected getJobDefinitionIdentityLabel(definition: { id: number; name?: string }): string {
    return getJobDefinitionDisplayLabel(definition);
  }

  protected getStatusLabel(status: string): string {
    return ['draft', 'pending_review', 'approved'].includes(status) ?
      this.translate.instant(`manual-job-status.${status}`) : status;
  }

  protected readonly variableCoverageOverview = this.statistics.variableCoverageOverview;
}
