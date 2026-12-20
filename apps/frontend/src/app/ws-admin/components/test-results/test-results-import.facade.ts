import {
  DestroyRef, Injectable, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { TranslateService } from '@ngx-translate/core';
import {
  BehaviorSubject, ReplaySubject, Subject, takeUntil
} from 'rxjs';
import { injectUiTranslator } from '../../../shared/utils/ui-translator';
import { AppService } from '../../../core/services/app.service';
import { TestResultService, TestResultsOverviewResponse } from '../../../shared/services/test-result/test-result.service';
import { takeUntilWorkspaceChanged } from '../../../shared/utils/workspace-request.operator';
import { TestCenterImportComponent } from '../test-center-import/test-center-import.component';
import { PendingUploadBatch, TestResultsUploadStateService } from '../../services/test-results-upload-state.service';
import { ImportResultDto } from '../../../../../../../api-dto/files/import-options.dto';
import { TestResultsUploadResultDto } from '../../../../../../../api-dto/files/test-results-upload-result.dto';
import { TestResultsImportProgressDialogComponent, TestResultsImportProgressState } from './test-results-import-progress-dialog.component';
import { TestResultsUploadResultDialogComponent, TestResultsUploadResultDialogData } from './test-results-upload-result-dialog.component';
import {
  OverwriteMode, TestResultsUploadOptionsDialogComponent, TestResultsUploadOptionsDialogData, TestResultsUploadOptionsDialogResult
} from './test-results-upload-options-dialog.component';
import { TestResultsStatisticsFacade } from './test-results-statistics.facade';

import { emptyOverview, loadImportOverview } from './testcenter-overview';

interface TestCenterImportResult {
  didImport: boolean;
  resultType?: 'logs' | 'responses';
  importedLogs?: boolean;
  importedResponses?: boolean;
  uploadResult?: ImportResultDto;
  issues?: TestResultsUploadResultDto['issues'];
  logMetrics?: TestResultsUploadResultDto['logMetrics'];
}

function importLogMetrics({ uploadResult, logMetrics }: TestCenterImportResult) {
  if (!uploadResult) return logMetrics;
  return {
    bookletsWithLogs: uploadResult.bookletsWithLogs ?? 0,
    totalBooklets: uploadResult.totalBooklets ?? 0,
    unitsWithLogs: uploadResult.unitsWithLogs ?? 0,
    totalUnits: uploadResult.totalUnits ?? 0,
    bookletDetails: uploadResult.bookletDetails || [],
    unitDetails: uploadResult.unitDetails || []
  };
}

interface ImportAttempt {
  workspaceId: number;
  cancellation: ReplaySubject<void>;
  ownedDialogs: Set<MatDialogRef<unknown>>;
  cancelled: boolean;
  cancel(): void;
}

/** Import attempt orchestration; chunked uploads retain their existing workspace service. */
@Injectable()
export class TestResultsImportFacade {
  private readonly uiTranslate = injectUiTranslator();

  private readonly destroyRef = inject(DestroyRef);
  private readonly appService = inject(AppService);
  private readonly testResultService = inject(TestResultService);
  private readonly dialog = inject(MatDialog);
  private readonly translateService = inject(TranslateService);
  private readonly uploadStateService = inject(TestResultsUploadStateService);
  private readonly statistics = inject(TestResultsStatisticsFacade);
  private cancelTestCenterImport: (() => void) | null = null;
  readonly imported$ = new Subject<void>();
  readonly loadingChanged$ = new Subject<boolean>();
  private readonly isUploadingResultsState = signal<boolean>(false);
  readonly isUploadingResults = this.isUploadingResultsState.asReadonly();

  private readonly uploadingMessageState = signal(this.uiTranslate('ui-text.test-results-import.uploading'));
  readonly uploadingMessage = this.uploadingMessageState.asReadonly();
  private readonly overview = this.statistics.overview;
  private readonly manualAppliedResultsOverview = this.statistics.manualAppliedResultsOverview;
  private readonly manualAppliedResultsOverviewLoadFailed = this.statistics.manualAppliedResultsOverviewLoadFailed;

  updateUploadProgress(batch?: PendingUploadBatch): void {
    this.isUploadingResultsState.set(!!batch);
    if (!batch) return;

    if (batch.completedCount === batch.totalJobs) {
      this.uploadingMessageState.set(this.uiTranslate('ui-text.test-results-upload-state.preparing-result'));
    } else if (batch.phase === 'reading') {
      this.uploadingMessageState.set(this.uiTranslate('ui-text.test-results-upload-state.reading-file-progress', { progress: batch.progress }));
    } else {
      this.uploadingMessageState.set(this.uiTranslate('ui-text.test-results-upload-state.processing'));
    }
  }

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.cancelTestCenterImport?.();
      this.imported$.complete(); this.loadingChanged$.complete();
    });
  }

  private startImportAttempt(): ImportAttempt {
    this.cancelTestCenterImport?.();
    const workspaceId = this.appService.selectedWorkspaceId;
    const cancellation = new ReplaySubject<void>(1);
    const ownedDialogs = new Set<MatDialogRef<unknown>>();
    const attempt: ImportAttempt = {
      workspaceId,
      cancellation,
      ownedDialogs,
      cancelled: false,
      cancel: () => {
        if (attempt.cancelled) return;
        attempt.cancelled = true;
        cancellation.next();
        cancellation.complete();
        ownedDialogs.forEach(ref => ref.close());
        ownedDialogs.clear();
        if (this.cancelTestCenterImport === attempt.cancel) this.cancelTestCenterImport = null;
      }
    };
    this.cancelTestCenterImport = attempt.cancel;
    this.appService.selectedWorkspaceId$.pipe(takeUntil(cancellation)).subscribe(id => {
      if (id !== workspaceId) attempt.cancel();
    });
    return attempt;
  }

  async testCenterImport(): Promise<void> {
    if (this.destroyRef.destroyed) return;
    const attempt = this.startImportAttempt();
    const { workspaceId, cancellation, ownedDialogs } = attempt;
    const initial = workspaceId ? await loadImportOverview(
      () => this.testResultService.getWorkspaceOverview(workspaceId), cancellation, 'before'
    ) : null;
    if (attempt.cancelled) return;
    const before = initial || this.overview() || emptyOverview();

    const dialogRef = this.dialog.open(TestCenterImportComponent, {
      width: '1200px',
      maxWidth: '95vw',
      minHeight: 'min(800px, 85dvh)',
      disableClose: true,
      data: {
        importType: 'testResults'
      }
    });
    ownedDialogs.add(dialogRef);

    dialogRef.afterClosed().pipe(takeUntil(cancellation), takeUntilDestroyed(this.destroyRef))
      .subscribe((result: TestCenterImportResult | boolean | undefined) => {
        ownedDialogs.delete(dialogRef);
        if (result && workspaceId) this.testResultService.invalidateCache(workspaceId);
        if (result && typeof result === 'object' && result.didImport) {
          this.finishImport(attempt, before, result).finally(attempt.cancel);
        } else {
          attempt.cancel();
        }
        if (result) this.imported$.next();
      });
  }

  private async refreshOverview(attempt: ImportAttempt) {
    const { workspaceId, cancellation, ownedDialogs } = attempt;
    const progressState$ = new BehaviorSubject<TestResultsImportProgressState>({
      title: 'Testcenter-Import',
      icon: 'upload_file',
      phase: 'refreshingOverview',
      phaseLabel: this.uiTranslate('ui-text.test-results-upload-result-dialog.refreshing-overview'),
      message: this.uiTranslate('ui-text.test-results-import.completed-refreshing'),
      mode: 'indeterminate'
    });
    const progressDialogRef = this.dialog.open(
      TestResultsImportProgressDialogComponent,
      {
        width: '560px',
        maxWidth: '95vw',
        disableClose: true,
        data: { state$: progressState$ }
      }
    );
    ownedDialogs.add(progressDialogRef);

    try {
      if (!workspaceId) return null;
      const overview = await loadImportOverview(
        () => this.testResultService.getWorkspaceOverview(workspaceId), cancellation, 'after'
      );
      if (attempt.cancelled || !overview) return null;
      progressState$.next({
        title: 'Testcenter-Import',
        icon: 'upload_file',
        phase: 'completed',
        phaseLabel: this.uiTranslate('ui-text.test-results-import.ready'),
        message: this.uiTranslate('ui-text.test-results-import.overview-loaded'),
        percent: 100,
        mode: 'determinate'
      });
      return overview;
    } finally {
      if (ownedDialogs.delete(progressDialogRef)) progressDialogRef.close();
      progressState$.complete();
    }
  }

  private async finishImport(
    attempt: ImportAttempt, beforeOverview: TestResultsOverviewResponse, payload: TestCenterImportResult
  ): Promise<void> {
    const { workspaceId } = attempt;
    const current = await this.refreshOverview(attempt);
    if (attempt.cancelled) return;
    const overviewPending = !current;
    const afterOverview = current || this.overview() || (workspaceId ? beforeOverview : emptyOverview());
    const delta = {
      testPersons: afterOverview.testPersons - beforeOverview.testPersons,
      testGroups: afterOverview.testGroups - beforeOverview.testGroups,
      uniqueBooklets:
        afterOverview.uniqueBooklets - beforeOverview.uniqueBooklets,
      uniqueUnits: afterOverview.uniqueUnits - beforeOverview.uniqueUnits,
      uniqueResponses:
        afterOverview.uniqueResponses - beforeOverview.uniqueResponses
    };

    let codingFreshness = payload.uploadResult?.codingFreshness || null;
    if (!codingFreshness && workspaceId) {
      codingFreshness = await this.statistics.fetchCodingFreshnessSummary(workspaceId);
    }
    if (attempt.cancelled) return;
    if (codingFreshness) {
      this.statistics.acceptImportedFreshness(codingFreshness);
    }
    const manualOverviewResult = workspaceId ?
      await this.statistics.fetchManualAppliedResultsOverview(workspaceId) :
      {
        overview: this.manualAppliedResultsOverview(),
        loadFailed: this.manualAppliedResultsOverviewLoadFailed()
      };
    if (attempt.cancelled) return;
    this.statistics.acceptImportedManualOverview(manualOverviewResult);

    const dialogResult: TestResultsUploadResultDto = {
      expected: { ...delta },
      before: {
        testPersons: beforeOverview.testPersons,
        testGroups: beforeOverview.testGroups,
        uniqueBooklets: beforeOverview.uniqueBooklets,
        uniqueUnits: beforeOverview.uniqueUnits,
        uniqueResponses: beforeOverview.uniqueResponses
      },
      after: {
        testPersons: afterOverview.testPersons,
        testGroups: afterOverview.testGroups,
        uniqueBooklets: afterOverview.uniqueBooklets,
        uniqueUnits: afterOverview.uniqueUnits,
        uniqueResponses: afterOverview.uniqueResponses
      },
      delta,
      responseStatusCounts: afterOverview.responseStatusCounts,
      issues: payload.uploadResult?.issues || payload.issues || [],
      logMetrics: importLogMetrics(payload),
      importedLogs: payload.importedLogs,
      importedResponses: payload.importedResponses,
      overviewPending,
      overviewMessage: overviewPending ?
        this.translateService.instant('testcenter-import.overview-pending') :
        undefined,
      codingFreshness: codingFreshness || undefined
    };

    this.dialog.open(TestResultsUploadResultDialogComponent, {
      width: '1040px',
      maxWidth: '95vw',
      data: {
        resultType: payload.resultType || 'responses',
        result: dialogResult,
        logMetricsScope: 'workspace',
        manualAppliedResultsOverview: manualOverviewResult.overview,
        manualAppliedResultsOverviewLoadFailed: manualOverviewResult.loadFailed
      } satisfies TestResultsUploadResultDialogData
    });
  }

  onFileSelected(
    targetElement: EventTarget | null,
    resultType: 'logs' | 'responses'
  ) {
    if (targetElement) {
      const inputElement = targetElement as HTMLInputElement;
      if (inputElement.files && inputElement.files.length > 0) {
        const optionsRef = this.dialog.open<
          TestResultsUploadOptionsDialogComponent,
          TestResultsUploadOptionsDialogData,
        TestResultsUploadOptionsDialogResult | undefined
        >(TestResultsUploadOptionsDialogComponent, {
          width: '600px',
          data: {
            resultType,
            defaultOverwriteMode: 'skip',
            defaultScope: 'person'
          }
        });

        optionsRef
          .beforeClosed().pipe(takeUntilWorkspaceChanged(this.appService), takeUntilDestroyed(this.destroyRef))
          .subscribe(
            (options: TestResultsUploadOptionsDialogResult | undefined) => {
              if (!options) {
                return;
              }

              const overwriteMode: OverwriteMode = options.overwriteMode;
              const scope = options.scope;
              const filters = {
                groupName: options.groupName,
                bookletName: options.bookletName,
                unitNameOrAlias: options.unitNameOrAlias,
                variableId: options.variableId,
                subform: options.subform
              };

              const overwriteExisting = overwriteMode !== 'skip';
              const workspaceId = this.appService.selectedWorkspaceId;
              const beforeOverview = this.overview() || emptyOverview();
              this.loadingChanged$.next(true);
              this.isUploadingResultsState.set(true);
              this.uploadingMessageState.set(resultType === 'responses' ?
                this.uiTranslate('ui-text.test-results-import.importing-responses') : this.uiTranslate('ui-text.test-results-import.importing-logs'));
              this.uploadStateService.startChunkedUpload(
                workspaceId,
                inputElement.files![0],
                resultType,
                {
                  overwriteExisting, overwriteMode, scope, filters
                },
                beforeOverview
              ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
                error: () => {
                  this.loadingChanged$.next(false);
                  this.isUploadingResultsState.set(false);
                }
              });
            }
          );
      }
    }
  }
}
