import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import {
  Observable, filter, finalize, map, take, takeUntil
} from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { takeUntilWorkspaceChanged } from '../../../shared/utils/workspace-request.operator';
import type { CoderTraining } from '../../models/coder-training.model';
import type { JobDefinition } from '../../services/coding-job-backend.service';
import type { CoderTrainingsListComponent } from '../coder-trainings-list/coder-trainings-list.component';
import type { CodingJobsComponent } from '../coding-jobs/coding-jobs.component';
import { CohensKappaStatisticsComponent, CohensKappaStatisticsDialogData } from '../cohens-kappa-statistics/cohens-kappa-statistics.component';
import { DoubleCodedReviewComponent } from '../double-coded-review/double-coded-review.component';
import { ManualCodingExportScopeFacade } from './manual-coding-export-scope.facade';

@Injectable()
export class ManualCodingReviewFacade {
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly translate = injectUiTranslator();
  private readonly scope = inject(ManualCodingExportScopeFacade);
  private readonly app = inject(AppService);
  private readonly destroyRef = inject(DestroyRef);

  compare(list: Pick<CoderTrainingsListComponent, 'openResultsComparison'> | undefined, mode: 'within-training' | 'between-trainings'): void {
    if (!list) {
      this.showError('ui-text.coding-management-manual.trainings-loading');
      return;
    }
    list.openResultsComparison(undefined, mode);
  }

  transfer(jobs: Pick<CodingJobsComponent, 'openTransferCodingCasesDialog'> | undefined, canManage: boolean): void {
    if (!canManage) {
      this.showError('ui-text.coding-jobs.manage-permission-required');
      return;
    }
    if (!jobs) {
      this.showError('ui-text.coding-management-manual.jobs-loading');
      return;
    }
    jobs.openTransferCodingCasesDialog();
  }

  trainingReliability(trainings: CoderTraining[]): void {
    if (!trainings.length) {
      this.showError('ui-text.coding-management-manual.trainings-loading');
      return;
    }
    this.openReliability({ excludeTrainings: false, availableCoderTrainings: trainings });
  }

  executionReliability(rendered?: JobDefinition[]): void {
    if (!this.scope.ensureDefinitionsReady(rendered !== undefined)) {
      this.showError('ui-text.coding-management-manual.definitions-loading');
      return;
    }
    const jobDefinitionIds = this.scope.getDefinitions(rendered).map(item => item.id)
      .filter((id): id is number => Number.isFinite(id));
    this.openReliability({
      excludeTrainings: true,
      scope: jobDefinitionIds.length ? { jobDefinitionIds } : undefined
    });
  }

  private openReliability(data: CohensKappaStatisticsDialogData): void {
    const dialog = this.dialog.open(CohensKappaStatisticsComponent, {
      width: '95vw', maxWidth: '1200px', height: '90vh', data
    });
    const unregister = this.destroyRef.onDestroy(() => dialog.close());
    this.app.selectedWorkspaceId$.pipe(
      take(1), takeUntil(dialog.afterClosed()), takeUntilDestroyed(this.destroyRef), finalize(unregister)
    ).subscribe(() => dialog.close());
  }

  reviewApplied(canApplyResults: boolean): Observable<void> {
    const dialog = this.dialog.open<DoubleCodedReviewComponent, { canApplyResults: boolean }, { resultsApplied: boolean }>(
      DoubleCodedReviewComponent,
      {
        width: '98vw',
        maxWidth: '100vw',
        height: '95vh',
        maxHeight: '100vh',
        data: { canApplyResults }
      }
    );
    return dialog.afterClosed().pipe(
      takeUntilWorkspaceChanged(this.app),
      takeUntilDestroyed(this.destroyRef),
      filter(result => !!result?.resultsApplied),
      map(() => undefined)
    );
  }

  private showError(key: string): void {
    this.snackBar.open(this.translate(key), this.translate('deferred-view.close'), {
      duration: 5000, panelClass: ['error-snackbar']
    });
  }
}
