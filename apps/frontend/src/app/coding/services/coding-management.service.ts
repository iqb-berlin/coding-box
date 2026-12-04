import { Injectable, inject } from '@angular/core';
import {
  BehaviorSubject, Observable, of, forkJoin, timer, OperatorFunction, Subscription, EMPTY, lastValueFrom
} from 'rxjs';
import {
  catchError, map, switchMap, takeWhile, finalize, filter
} from 'rxjs/operators';
import { TranslateService } from '@ngx-translate/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { canPrepareBrowserDownload, downloadInBrowser } from '../../shared/utils/browser-download';
import { CodingExecutionService } from './coding-execution.service';
import { CodingStatisticsService } from './coding-statistics.service';
import {
  CodingVersionService,
  RESET_VERSION_JOB_STATUS_POLL_ERROR,
  ResetVersionJobStatus
} from './coding-version.service';
import { CodingExportService } from './coding-export.service';
import { ResponseService } from '../../shared/services/response/response.service';
import {
  SearchResponseItem,
  SearchResponsesParams,
  CodingJobStatus,
  CodingResponseSortBy,
  CodingResponseSortDirection
} from '../../models/coding-interfaces';
import { AppService } from '../../core/services/app.service';
import { CodingStatistics } from '../../../../../../api-dto/coding/coding-statistics';
import { ResponseEntity } from '../../shared/models/response-entity.model';
import { ExportFormat } from '../components/export-dialog/export-dialog.component';
import { CodingBackgroundJobsService } from './coding-background-jobs.service';
import { ActiveStatisticsFetch, pollCodingStatisticsStatus } from './coding-statistics-job-polling';

export type StatisticsVersion = 'v1' | 'v2' | 'v3';
export type ResponseSource = 'base' | 'derived' | 'all';
export type CodingResultsExportFormat = Exclude<ExportFormat, 'json'>;

export interface FilterParams {
  value?: string;
  unitName: string;
  codedStatus: string;
  version: StatisticsVersion;
  code: string;
  codingCode?: string;
  score?: string;
  group: string;
  bookletName: string;
  variableId: string;
  geogebra: boolean;
  responseSource: ResponseSource;
  personLogin: string;
  regexSearch?: boolean;
}

type DownloadOperationKind = 'coding-results' | 'coding-list';

type ActiveDownloadOperation = {
  workspaceId: number;
  jobId: string;
  progressSubject: BehaviorSubject<number | null>;
  nativeCsv: boolean;
  resolve: (value: Blob | string) => void;
  reject: (reason?: unknown) => void;
  pollingSubscription?: Subscription;
  fileSubscription?: Subscription;
  cancelSubscription?: Subscription;
  cancelInProgress?: boolean;
  completedWhileCancelPending?: boolean;
};

const DOWNLOAD_CANCELLED_ERROR_CODE = 'download-cancelled';

type DownloadCancelledError = Error & {
  code: typeof DOWNLOAD_CANCELLED_ERROR_CODE;
};

function createDownloadCancelledError(): DownloadCancelledError {
  const error = new Error('Download cancelled') as DownloadCancelledError;
  error.name = 'DownloadCancelledError';
  error.code = DOWNLOAD_CANCELLED_ERROR_CODE;
  return error;
}

function isDownloadCancelledError(error: unknown): error is DownloadCancelledError {
  return error instanceof Error &&
    (error as Partial<DownloadCancelledError>).code === DOWNLOAD_CANCELLED_ERROR_CODE;
}

@Injectable({
  providedIn: 'root'
})
export class CodingManagementService {
  private executionService = inject(CodingExecutionService);
  private statisticsService = inject(CodingStatisticsService);
  private versionService = inject(CodingVersionService);
  private exportService = inject(CodingExportService);
  private responseService = inject(ResponseService);
  private appService = inject(AppService);
  private translateService = inject(TranslateService);
  private snackBar = inject(MatSnackBar);
  private codingBackgroundJobsService = inject(CodingBackgroundJobsService);

  private _codingStatistics = new BehaviorSubject<CodingStatistics | null>(null);

  private readonly emptyStats: CodingStatistics = { totalResponses: 0, statusCounts: {} };

  codingStatistics$ = this._codingStatistics.asObservable();

  private _referenceStatistics = new BehaviorSubject<CodingStatistics | null>(null);
  referenceStatistics$ = this._referenceStatistics.asObservable();

  private _referenceVersion = new BehaviorSubject<StatisticsVersion | null>(null);
  referenceVersion$ = this._referenceVersion.asObservable();

  private _isLoadingStatistics = new BehaviorSubject<boolean>(false);
  isLoadingStatistics$ = this._isLoadingStatistics.asObservable();

  private _resetProgress = new BehaviorSubject<number | null>(null);
  resetProgress$ = this._resetProgress.asObservable();

  private _resetJobId = new BehaviorSubject<string | null>(null);
  resetJobId$ = this._resetJobId.asObservable();

  private resetPollingSubscription: Subscription | null = null;
  private readonly activeStatisticsFetches = new Map<string, ActiveStatisticsFetch>();
  private activeDownloads = new Map<DownloadOperationKind, ActiveDownloadOperation>();

  fetchCodingStatistics(version: StatisticsVersion): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return;

    const fetchKey = this.getStatisticsFetchKey(workspaceId, version);
    if (this.activeStatisticsFetches.has(fetchKey)) {
      return;
    }
    const activeFetch: ActiveStatisticsFetch = {
      workspaceId,
      subscription: new Subscription()
    };
    this.activeStatisticsFetches.set(fetchKey, activeFetch);

    this._isLoadingStatistics.next(true);
    // Reset reference stats
    this._referenceStatistics.next(null);
    this._referenceVersion.next(null);

    let hasStartedStatisticsLoad = false;
    const jobStartSubscription = this.executionService.createCodingStatisticsJob(workspaceId, version)
      .pipe(
        catchError(() => {
          this.showErrorSnackbar('coding-management.loading.creating-coding-statistics');
          return EMPTY;
        }),
        finalize(() => {
          if (!hasStartedStatisticsLoad) {
            this.finishStatisticsFetch(fetchKey, activeFetch);
          }
        })
      )
      .subscribe(({ jobId }) => {
        hasStartedStatisticsLoad = true;
        if (!this.isActiveStatisticsFetch(fetchKey, activeFetch)) {
          return;
        }
        if (!jobId) {
          this.handleNoJobIdStatistics(workspaceId, version, fetchKey, activeFetch);
        } else {
          this.pollStatisticsJob(workspaceId, jobId, version, fetchKey, activeFetch);
        }
      });
    activeFetch.subscription.add(jobStartSubscription);
  }

  cancelViewBoundStatisticsFetches(workspaceId?: number): void {
    [...this.activeStatisticsFetches.entries()]
      .filter(([, activeFetch]) => workspaceId === undefined || activeFetch.workspaceId === workspaceId)
      .forEach(([fetchKey, activeFetch]) => this.finishStatisticsFetch(fetchKey, activeFetch));
  }

  private handleNoJobIdStatistics(
    workspaceId: number,
    version: StatisticsVersion,
    fetchKey: string,
    activeFetch: ActiveStatisticsFetch
  ): void {
    if (version === 'v2') {
      // v2 compares to v1
      const statisticsSubscription = forkJoin({
        current: this.statisticsService.getCodingStatistics(workspaceId, 'v2'),
        reference: this.statisticsService.getCodingStatistics(workspaceId, 'v1')
      }).pipe(
        this.handleStatisticsError({ current: this.emptyStats, reference: this.emptyStats }),
        finalize(() => this.finishStatisticsFetch(fetchKey, activeFetch))
      ).subscribe((result: { current: CodingStatistics; reference: CodingStatistics }) => {
        if (!this.isActiveStatisticsFetch(fetchKey, activeFetch)) {
          return;
        }
        const { current, reference } = result;
        this._codingStatistics.next(current);
        this._referenceStatistics.next(reference);
        this._referenceVersion.next('v1');
      });
      activeFetch.subscription.add(statisticsSubscription);
    } else if (version === 'v3') {
      // v3 compares to v2 if v2 has data, otherwise to v1
      const statisticsSubscription = forkJoin({
        current: this.statisticsService.getCodingStatistics(workspaceId, 'v3'),
        v2Stats: this.statisticsService.getCodingStatistics(workspaceId, 'v2'),
        v1Stats: this.statisticsService.getCodingStatistics(workspaceId, 'v1')
      }).pipe(
        this.handleStatisticsError({
          current: this.emptyStats,
          v2Stats: this.emptyStats,
          v1Stats: this.emptyStats
        }),
        finalize(() => this.finishStatisticsFetch(fetchKey, activeFetch))
      ).subscribe((result: { current: CodingStatistics; v2Stats: CodingStatistics; v1Stats: CodingStatistics }) => {
        if (!this.isActiveStatisticsFetch(fetchKey, activeFetch)) {
          return;
        }
        const { current, v2Stats, v1Stats } = result;
        this._codingStatistics.next(current);
        if (this.statisticsDiffer(v2Stats, v1Stats)) {
          this._referenceStatistics.next(v2Stats);
          this._referenceVersion.next('v2');
        } else {
          this._referenceStatistics.next(v1Stats);
          this._referenceVersion.next('v1');
        }
      });
      activeFetch.subscription.add(statisticsSubscription);
    } else {
      const statisticsSubscription = this.statisticsService.getCodingStatistics(workspaceId, version)
        .pipe(
          catchError(() => {
            this.showErrorSnackbar('coding-management.descriptions.error-statistics');
            return of({ totalResponses: 0, statusCounts: {} });
          }),
          finalize(() => this.finishStatisticsFetch(fetchKey, activeFetch))
        )
        .subscribe(statistics => {
          if (!this.isActiveStatisticsFetch(fetchKey, activeFetch)) {
            return;
          }
          this._codingStatistics.next(statistics);
        });
      activeFetch.subscription.add(statisticsSubscription);
    }
  }

  private pollStatisticsJob(
    workspaceId: number,
    jobId: string,
    version: StatisticsVersion,
    fetchKey: string,
    activeFetch: ActiveStatisticsFetch
  ): void {
    let waitsForReferenceStatistics = false;
    const pollingSubscription = pollCodingStatisticsStatus(
      () => this.executionService.getCodingStatisticsJobStatus(workspaceId, jobId),
      () => this.snackBar.open(this.translateService.instant('ui-text.coding-statistics.status-load-failed'), undefined, { duration: 5000 })
    ).pipe(
      finalize(() => {
        if (!waitsForReferenceStatistics) {
          this.finishStatisticsFetch(fetchKey, activeFetch);
        }
      })
    ).subscribe((status: CodingJobStatus) => {
      if (!this.isActiveStatisticsFetch(fetchKey, activeFetch)) {
        return;
      }
      if (status.status === 'completed' && status.result) {
        this._codingStatistics.next(status.result);
        waitsForReferenceStatistics = this.fetchReferenceStatisticsAfterJob(
          workspaceId,
          version,
          fetchKey,
          activeFetch
        );
      } else if (['failed', 'cancelled', 'paused'].includes(status.status)) {
        this.snackBar.open(`Statistik-Job ${status.status}`, this.translateService.instant('deferred-view.close'), { duration: 5000, panelClass: ['error-snackbar'] });
      }
    });
    activeFetch.subscription.add(pollingSubscription);
  }

  private getStatisticsFetchKey(workspaceId: number, version: StatisticsVersion): string {
    return `${workspaceId}:${version}`;
  }

  private finishStatisticsFetch(fetchKey: string, activeFetch?: ActiveStatisticsFetch): void {
    const currentFetch = this.activeStatisticsFetches.get(fetchKey);
    if (!currentFetch || (activeFetch && currentFetch !== activeFetch)) {
      return;
    }
    this.activeStatisticsFetches.delete(fetchKey);
    if (!currentFetch.subscription.closed) {
      currentFetch.subscription.unsubscribe();
    }
    this._isLoadingStatistics.next(this.activeStatisticsFetches.size > 0);
  }

  private isActiveStatisticsFetch(fetchKey: string, activeFetch: ActiveStatisticsFetch): boolean {
    return this.activeStatisticsFetches.get(fetchKey) === activeFetch;
  }

  private fetchReferenceStatisticsAfterJob(
    workspaceId: number,
    version: StatisticsVersion,
    fetchKey: string,
    activeFetch: ActiveStatisticsFetch
  ): boolean {
    if (version === 'v2') {
      const referenceSubscription = this.statisticsService.getCodingStatistics(workspaceId, 'v1')
        .pipe(
          catchError(() => of({ totalResponses: 0, statusCounts: {} })),
          finalize(() => this.finishStatisticsFetch(fetchKey, activeFetch))
        )
        .subscribe(ref => {
          if (!this.isActiveStatisticsFetch(fetchKey, activeFetch)) {
            return;
          }
          this._referenceStatistics.next(ref);
          this._referenceVersion.next('v1');
        });
      activeFetch.subscription.add(referenceSubscription);
      return true;
    }

    if (version === 'v3') {
      const referenceSubscription = forkJoin({
        v2Stats: this.statisticsService.getCodingStatistics(workspaceId, 'v2'),
        v1Stats: this.statisticsService.getCodingStatistics(workspaceId, 'v1')
      }).pipe(
        catchError(() => of({
          v2Stats: { totalResponses: 0, statusCounts: {} },
          v1Stats: { totalResponses: 0, statusCounts: {} }
        })),
        finalize(() => this.finishStatisticsFetch(fetchKey, activeFetch))
      ).subscribe((result: { v2Stats: CodingStatistics; v1Stats: CodingStatistics }) => {
        if (!this.isActiveStatisticsFetch(fetchKey, activeFetch)) {
          return;
        }
        const { v2Stats, v1Stats } = result;
        if (this.statisticsDiffer(v2Stats, v1Stats)) {
          this._referenceStatistics.next(v2Stats);
          this._referenceVersion.next('v2');
        } else {
          this._referenceStatistics.next(v1Stats);
          this._referenceVersion.next('v1');
        }
      });
      activeFetch.subscription.add(referenceSubscription);
      return true;
    }
    return false;
  }

  fetchResponsesByStatus(
    status: string,
    version: StatisticsVersion,
    page: number,
    limit: number,
    sortBy?: CodingResponseSortBy,
    sortDirection?: CodingResponseSortDirection
  ): Observable<{ data: ResponseEntity[], total: number }> {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return of({ data: [], total: 0 });

    return this.statisticsService.getResponsesByStatus(workspaceId, status, version, page, limit, sortBy, sortDirection)
      .pipe(
        catchError(() => {
          this.snackBar.open(this.translateService.instant('coding-management.descriptions.error-responses-status', { status: status }), this.translateService.instant('deferred-view.close'), {
            duration: 5000,
            panelClass: ['error-snackbar']
          });
          return of({
            data: [], total: 0, page, limit
          });
        }),
        map(response => ({
          data: response.data,
          total: response.total
        }))
      );
  }

  searchResponses(
    filterParams: FilterParams,
    page: number,
    limit: number,
    sortBy?: CodingResponseSortBy,
    sortDirection?: CodingResponseSortDirection
  ): Observable<{ data: SearchResponseItem[], total: number }> {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return of({ data: [], total: 0 });

    const backendParams: SearchResponsesParams = {
      value: filterParams.value,
      unitName: filterParams.unitName,
      codedStatus: filterParams.codedStatus,
      version: filterParams.version,
      code: filterParams.code,
      codingCode: filterParams.codingCode,
      score: filterParams.score,
      group: filterParams.group,
      bookletName: filterParams.bookletName,
      variableId: filterParams.variableId,
      geogebra: filterParams.geogebra,
      responseSource: filterParams.responseSource,
      personLogin: filterParams.personLogin,
      regexSearch: filterParams.regexSearch,
      sortBy,
      sortDirection
    };

    return this.responseService.searchResponses(workspaceId, backendParams, page, limit)
      .pipe(
        catchError(() => {
          this.showErrorSnackbar(this.translateService.instant('ui-text.coding-management.filter-failed'), false);
          return of({ data: [], total: 0 });
        })
      );
  }

  hasGeogebraResponses(): Observable<boolean> {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return of(false);
    return this.responseService.hasGeogebraResponses(workspaceId);
  }

  checkActiveResetJob(): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return;

    this.versionService.getActiveResetVersionJob(workspaceId).subscribe(activeJob => {
      if (activeJob.hasActiveJob && activeJob.jobId) {
        this.codingBackgroundJobsService.setJobRunning(
          workspaceId,
          'autocoder-reset',
          true,
          activeJob.jobId
        );
        this._resetJobId.next(activeJob.jobId);
        this._resetProgress.next(activeJob.progress ?? 0);
        this.startResetPolling(workspaceId, activeJob.jobId);
      }
    });
  }

  resetCodingVersion(version: StatisticsVersion, unitFilters?: string[], variableFilters?: string[]): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return;

    this.versionService.resetCodingVersion(workspaceId, version, unitFilters, variableFilters).subscribe({
      next: ({ jobId }) => {
        this.codingBackgroundJobsService.setJobRunning(
          workspaceId,
          'autocoder-reset',
          true,
          jobId
        );
        this._resetJobId.next(jobId);
        this._resetProgress.next(0);
        this.startResetPolling(workspaceId, jobId);
      },
      error: err => {
        if (err.status === 409) {
          this.showErrorSnackbar(err.error?.message || 'coding-management.descriptions.error-reset-conflict', false);
        } else {
          this.showErrorSnackbar('coding-management.descriptions.error-reset');
        }
      }
    });
  }

  private startResetPolling(workspaceId: number, jobId: string): void {
    this.stopResetPolling();

    this.resetPollingSubscription = timer(0, 2000).pipe(
      switchMap(() => this.versionService.getResetVersionJobStatus(workspaceId, jobId)
        .pipe(catchError(() => of(null)))),
      filter((status): status is ResetVersionJobStatus => (
        status !== null &&
        !this.isTransientResetStatusPollingError(status)
      )),
      takeWhile(
        (status: ResetVersionJobStatus) => ['pending', 'processing'].includes(status.status),
        true
      )
    ).subscribe((status: ResetVersionJobStatus) => {
      this._resetProgress.next(status.progress);

      if (status.status === 'completed') {
        this.codingBackgroundJobsService.setJobRunning(
          workspaceId,
          'autocoder-reset',
          false,
          jobId
        );
        this._resetProgress.next(null);
        this._resetJobId.next(null);

        if (status.result) {
          let cascadeText = '';
          if (status.result.cascadeResetVersions?.length > 0) {
            cascadeText = ` (+ ${status.result.cascadeResetVersions.join(', ')})`;
          }
          this.snackBar.open(
            this.translateService.instant('ui-text.coding-management.responses-reset', { affectedResponseCount: status.result.affectedResponseCount, cascadeText: cascadeText }),
            this.translateService.instant('deferred-view.close'),
            { duration: 5000, panelClass: ['success-snackbar'] }
          );
        }
      } else if (status.status === 'failed') {
        this.codingBackgroundJobsService.setJobRunning(
          workspaceId,
          'autocoder-reset',
          false,
          jobId
        );
        this._resetProgress.next(null);
        this._resetJobId.next(null);
        this.showErrorSnackbar('coding-management.descriptions.error-reset');
      } else if (!['pending', 'processing'].includes(status.status)) {
        this.codingBackgroundJobsService.setJobRunning(
          workspaceId,
          'autocoder-reset',
          false,
          jobId
        );
        this._resetProgress.next(null);
        this._resetJobId.next(null);
      }
    });
  }

  private isTransientResetStatusPollingError(status: ResetVersionJobStatus): boolean {
    return status.status === 'failed' &&
      status.error === RESET_VERSION_JOB_STATUS_POLL_ERROR;
  }

  private stopResetPolling(): void {
    if (this.resetPollingSubscription) {
      this.resetPollingSubscription.unsubscribe();
      this.resetPollingSubscription = null;
    }
  }

  // --- Download Helpers ---

  downloadCodingList(format: ExportFormat, trainingRequired?: boolean): void {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return;

    this.performBackgroundCodingListDownload(workspaceId, format, trainingRequired);
  }

  downloadCodingResults(
    version: StatisticsVersion,
    format: CodingResultsExportFormat,
    missingsProfileId: number,
    includeReplayUrls: boolean,
    includeResponseValues: boolean = true,
    includeGeoGebraFiles: boolean = false,
    includeGeoGebraResponseValues: boolean = false
  ): Promise<void> {
    const workspaceId = this.appService.selectedWorkspaceId;
    if (!workspaceId) return Promise.resolve();

    return this.performBackgroundDownload(
      workspaceId,
      version,
      format,
      missingsProfileId,
      includeReplayUrls,
      includeResponseValues,
      includeGeoGebraFiles,
      includeGeoGebraResponseValues
    );
  }

  downloadProgress$ = new BehaviorSubject<number | null>(null);

  private async performBackgroundDownload(
    workspaceId: number,
    version: StatisticsVersion,
    format: CodingResultsExportFormat,
    missingsProfileId: number,
    includeReplayUrls: boolean,
    includeResponseValues: boolean,
    includeGeoGebraFiles: boolean,
    includeGeoGebraResponseValues: boolean
  ): Promise<void> {
    this.downloadProgress$.next(0);

    try {
      // Start the job
      const jobStartResult = await lastValueFrom(this.exportService.startExportJob(
        workspaceId,
        'results-by-version',
        version,
        format,
        includeReplayUrls,
        undefined,
        includeResponseValues,
        includeGeoGebraFiles,
        includeGeoGebraResponseValues,
        missingsProfileId
      ), { defaultValue: undefined });

      if (!jobStartResult) {
        this.showErrorSnackbar('Failed to start export job', false);
        this.downloadProgress$.next(null);
        return;
      }
      const { jobId } = jobStartResult;

      // Poll for status
      const ext = this.getCodingResultsDownloadExtension(format, includeGeoGebraFiles);
      const file = await this.pollJobAndProgress('coding-results', workspaceId, jobId, this.downloadProgress$, ext === 'csv' && canPrepareBrowserDownload(this.appService.serverUrl));
      downloadInBrowser(typeof file === 'string' ? `${file}?version=${version}` : file, `coding-results-${version}-${this.getDateString()}.${ext}`);
      this.showSuccessSnackbar(this.translateService.instant(typeof file === 'string' ?
        'coding-management.download-dialog.download-started' : 'coding-management.download-dialog.download-complete'));
    } catch (error) {
      if (isDownloadCancelledError(error)) {
        this.showInfoSnackbar(this.translateService.instant('coding-management.download-dialog.download-cancelled'));
        return;
      }
      this.showErrorSnackbar(this.getDownloadFailureMessage(error), false);
    } finally {
      this.clearActiveDownload('coding-results');
      this.downloadProgress$.next(null);
    }
  }

  private getCodingResultsDownloadExtension(
    format: CodingResultsExportFormat,
    includeGeoGebraFiles: boolean
  ): 'csv' | 'xlsx' | 'zip' {
    if (includeGeoGebraFiles) {
      return 'zip';
    }

    return format === 'csv' ? 'csv' : 'xlsx';
  }

  codingListDownloadProgress$ = new BehaviorSubject<number | null>(null);

  async performBackgroundCodingListDownload(
    workspaceId: number,
    format: ExportFormat,
    trainingRequired?: boolean
  ): Promise<void> {
    this.codingListDownloadProgress$.next(0);

    try {
      this.showInfoSnackbar(this.translateService.instant('coding-management.descriptions.job-started', { defaultValue: this.translateService.instant('coding-management.descriptions.job-started') }));

      const jobStartResult = await lastValueFrom(this.exportService.startExportJob(
        workspaceId,
        'coding-list',
        undefined,
        format,
        false,
        trainingRequired
      ), { defaultValue: undefined });

      if (!jobStartResult) {
        this.showErrorSnackbar('Failed to start export job', false);
        this.codingListDownloadProgress$.next(null);
        return;
      }
      const { jobId } = jobStartResult;

      const blob = await this.pollJobAndProgress('coding-list', workspaceId, jobId, this.codingListDownloadProgress$);

      const ext = format === 'excel' ? 'xlsx' : format;
      downloadInBrowser(blob, `coding-list-${this.getDateString()}.${ext}`);

      this.showSuccessSnackbar(this.translateService.instant('coding-management.download-dialog.download-complete'));
    } catch (error) {
      if (isDownloadCancelledError(error)) {
        this.showInfoSnackbar(this.translateService.instant('coding-management.download-dialog.download-cancelled'));
        return;
      }
      this.showErrorSnackbar(this.getDownloadFailureMessage(error), false);
    } finally {
      this.clearActiveDownload('coding-list');
      this.codingListDownloadProgress$.next(null);
    }
  }

  private pollJobAndProgress(
    kind: DownloadOperationKind,
    workspaceId: number,
    jobId: string,
    progressSubject: BehaviorSubject<number | null>,
    nativeCsv = false
  ): Promise<Blob | string> {
    return new Promise<Blob | string>((resolve, reject) => {
      const operation: ActiveDownloadOperation = {
        workspaceId,
        jobId,
        progressSubject,
        nativeCsv,
        resolve,
        reject
      };

      const subscription = timer(0, 2000).pipe(
        switchMap(() => this.exportService.getExportJobStatus(workspaceId, jobId)),
        takeWhile(
          status => 'status' in status &&
            ['pending', 'processing'].includes(status.status),
          true
        )
      ).subscribe({
        next: status => {
          if (!('status' in status)) {
            subscription.unsubscribe();
            operation.pollingSubscription = undefined;
            this.activeDownloads.delete(kind);
            reject(new Error(status.error));
            return;
          }
          if (status.status === 'completed') {
            subscription.unsubscribe();
            operation.pollingSubscription = undefined;
            progressSubject.next(100);
            if (operation.cancelInProgress) {
              operation.completedWhileCancelPending = true;
              return;
            }
            this.startDownloadForCompletedExport(kind, operation);
          } else if (status.status === 'failed' || status.status === 'cancelled') {
            subscription.unsubscribe();
            operation.pollingSubscription = undefined;
            this.activeDownloads.delete(kind);
            reject(status.status === 'cancelled' ?
              createDownloadCancelledError() :
              new Error(status.error || 'Job failed'));
          } else {
            const progress = Math.round(status.progress || 0);
            progressSubject.next(progress);
          }
        },
        error: err => {
          subscription.unsubscribe();
          operation.pollingSubscription = undefined;
          this.activeDownloads.delete(kind);
          reject(err);
        }
      });

      operation.pollingSubscription = subscription;
      this.activeDownloads.set(kind, operation);
    });
  }

  cancelCodingResultsDownload(): void {
    this.cancelActiveDownload('coding-results');
  }

  cancelCodingListDownload(): void {
    this.cancelActiveDownload('coding-list');
  }

  private cancelActiveDownload(kind: DownloadOperationKind): void {
    const operation = this.activeDownloads.get(kind);
    if (!operation) {
      return;
    }

    if (operation.cancelInProgress) {
      return;
    }

    if (operation.fileSubscription && !operation.pollingSubscription) {
      operation.fileSubscription.unsubscribe();
      this.activeDownloads.delete(kind);
      operation.progressSubject.next(null);
      operation.reject(createDownloadCancelledError());
      return;
    }

    operation.cancelInProgress = true;
    operation.cancelSubscription = this.exportService.cancelExportJob(operation.workspaceId, operation.jobId)
      .subscribe({
        next: response => {
          operation.cancelInProgress = false;
          if (!response.success) {
            this.handleCancelFailure(kind, operation, response.message);
            return;
          }

          operation.pollingSubscription?.unsubscribe();
          operation.fileSubscription?.unsubscribe();
          this.activeDownloads.delete(kind);
          operation.progressSubject.next(null);
          operation.reject(createDownloadCancelledError());
        },
        error: () => {
          this.handleCancelFailure(kind, operation);
        }
      });
  }

  private handleCancelFailure(
    kind: DownloadOperationKind,
    operation: ActiveDownloadOperation,
    message?: string
  ): void {
    operation.cancelInProgress = false;
    operation.cancelSubscription = undefined;
    this.showErrorSnackbar(
      message ||
      this.translateService.instant('coding-management.download-dialog.cancel-failed'),
      false
    );

    if (operation.completedWhileCancelPending) {
      this.startDownloadForCompletedExport(kind, operation);
    }
  }

  private startDownloadForCompletedExport(
    kind: DownloadOperationKind,
    operation: ActiveDownloadOperation
  ): void {
    operation.completedWhileCancelPending = false;
    const transfer: Observable<Blob | string> = operation.nativeCsv ?
      this.exportService.prepareResultsCsvDownload(operation.workspaceId, operation.jobId) :
      this.exportService.downloadExportFile(operation.workspaceId, operation.jobId);
    operation.fileSubscription = transfer.subscribe({
      next: fileBlob => {
        this.activeDownloads.delete(kind);
        operation.resolve(fileBlob);
      },
      error: error => {
        this.activeDownloads.delete(kind);
        operation.reject(error);
      }
    });
  }

  private clearActiveDownload(kind: DownloadOperationKind): void {
    const operation = this.activeDownloads.get(kind);
    if (!operation) {
      return;
    }
    operation.pollingSubscription?.unsubscribe();
    operation.fileSubscription?.unsubscribe();
    operation.cancelSubscription?.unsubscribe();
    this.activeDownloads.delete(kind);
  }

  // --- Private Helpers ---

  private statisticsDiffer(stats1: CodingStatistics, stats2: CodingStatistics): boolean {
    if (stats1.totalResponses !== stats2.totalResponses) return true;
    if ((stats1.baseResponseCount || 0) !== (stats2.baseResponseCount || 0)) return true;
    if ((stats1.derivedResponseCount || 0) !== (stats2.derivedResponseCount || 0)) return true;
    if ((stats1.derivedVariableCount || 0) !== (stats2.derivedVariableCount || 0)) return true;
    const allStatuses = new Set([...Object.keys(stats1.statusCounts), ...Object.keys(stats2.statusCounts)]);
    for (const status of allStatuses) {
      if ((stats1.statusCounts[status] || 0) !== (stats2.statusCounts[status] || 0)) return true;
    }
    const allDerivedStatuses = new Set([
      ...Object.keys(stats1.derivedStatusCounts || {}),
      ...Object.keys(stats2.derivedStatusCounts || {})
    ]);
    for (const status of allDerivedStatuses) {
      if ((stats1.derivedStatusCounts?.[status] || 0) !== (stats2.derivedStatusCounts?.[status] || 0)) return true;
    }
    return false;
  }

  private handleStatisticsError<T>(fallback: T): OperatorFunction<T, T> {
    return catchError(() => {
      this.showErrorSnackbar('coding-management.descriptions.error-statistics');
      return of(fallback);
    });
  }

  private showSuccessSnackbar(msg: string): void {
    this.snackBar.open(msg, this.translateService.instant('deferred-view.close'), { duration: 5000, panelClass: ['success-snackbar'] });
  }

  private showErrorSnackbar(msgKey: string, translate = true): void {
    const msg = translate ? this.translateService.instant(msgKey) : msgKey;
    this.snackBar.open(msg, this.translateService.instant('close'), { duration: 5000, panelClass: ['error-snackbar'] });
  }

  private showInfoSnackbar(msg: string): void {
    this.snackBar.open(msg, this.translateService.instant('deferred-view.close'), { duration: 3000 });
  }

  private getDownloadFailureMessage(error: unknown): string {
    const summary = this.translateService.instant(
      'coding-management.download-dialog.download-failed'
    );
    let details = '';
    if (error instanceof Error) {
      details = error.message.trim();
    } else if (typeof error === 'string') {
      details = error.trim();
    }

    return details ? `${summary}: ${details}` : summary;
  }

  private getDateString(): string {
    return new Date().toISOString().slice(0, 10);
  }
}
