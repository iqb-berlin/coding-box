import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import {
  EMPTY, NEVER, Observable, Subject, of, throwError
} from 'rxjs';
import { GermanTranslationsTestingModule } from '../../../testing/german-translations';
import { CodingManagementService } from './coding-management.service';
import {
  CodingJobStatus
} from '../../models/coding-interfaces';
import { CodingExecutionService } from './coding-execution.service';
import { CodingStatisticsService } from './coding-statistics.service';
import { CodingExportService } from './coding-export.service';
import {
  CodingVersionService,
  RESET_VERSION_JOB_STATUS_POLL_ERROR
} from './coding-version.service';
import { ResponseService } from '../../shared/services/response/response.service';
import { AppService } from '../../core/services/app.service';
import { CodingStatistics } from '../../../../../../api-dto/coding/coding-statistics';
import { CodingBackgroundJobsService } from './coding-background-jobs.service';
import type { ExportJobStatusResponseDto } from '../../../../../../api-dto/coding/export-request.dto';

describe('CodingManagementService', () => {
  let service: CodingManagementService;
  let executionServiceMock: jest.Mocked<CodingExecutionService>;
  let statisticsServiceMock: jest.Mocked<CodingStatisticsService>;
  let exportServiceMock: jest.Mocked<CodingExportService>;
  let versionServiceMock: jest.Mocked<CodingVersionService>;
  let responseServiceMock: jest.Mocked<ResponseService>;
  let appServiceMock: jest.Mocked<AppService>;
  let translateServiceMock: jest.Mocked<TranslateService>;
  let snackBarMock: jest.Mocked<MatSnackBar>;
  let codingBackgroundJobsService: CodingBackgroundJobsService;

  const mockCodingStatistics: CodingStatistics = {
    totalResponses: 100,
    statusCounts: {
      coded: 50,
      pending: 50
    }
  };

  beforeEach(() => {
    // Create mocks
    executionServiceMock = {
      createCodingStatisticsJob: jest.fn(),
      getCodingJobStatus: jest.fn(),
      getCodingStatisticsJobStatus: jest.fn()
    } as unknown as jest.Mocked<CodingExecutionService>;

    statisticsServiceMock = {
      getCodingStatistics: jest.fn(),
      getResponsesByStatus: jest.fn()
    } as unknown as jest.Mocked<CodingStatisticsService>;

    exportServiceMock = {
      getCodingListAsCsv: jest.fn(),
      getCodingListAsExcel: jest.fn(),
      getCodingResultsByVersion: jest.fn(),
      getCodingResultsByVersionAsExcel: jest.fn(),
      startExportJob: jest.fn(),
      getExportJobStatus: jest.fn(),
      prepareResultsCsvDownload: jest.fn(),
      downloadExportFile: jest.fn(),
      cancelExportJob: jest.fn()
    } as unknown as jest.Mocked<CodingExportService>;

    versionServiceMock = {
      resetCodingVersion: jest.fn(),
      getActiveResetVersionJob: jest.fn(),
      getResetVersionJobStatus: jest.fn()
    } as unknown as jest.Mocked<CodingVersionService>;

    responseServiceMock = {
      searchResponses: jest.fn()
    } as unknown as jest.Mocked<ResponseService>;

    appServiceMock = {
      selectedWorkspaceId: 1
    } as unknown as jest.Mocked<AppService>;

    translateServiceMock = {
      instant: jest.fn().mockImplementation(key => key)
    } as unknown as jest.Mocked<TranslateService>;

    snackBarMock = {
      open: jest.fn().mockReturnValue({ dismiss: jest.fn() })
    } as unknown as jest.Mocked<MatSnackBar>;

    TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule],
      providers: [
        CodingManagementService,
        { provide: CodingExecutionService, useValue: executionServiceMock },
        { provide: CodingStatisticsService, useValue: statisticsServiceMock },
        { provide: CodingExportService, useValue: exportServiceMock },
        { provide: CodingVersionService, useValue: versionServiceMock },
        { provide: ResponseService, useValue: responseServiceMock },
        { provide: AppService, useValue: appServiceMock },
        { provide: TranslateService, useValue: translateServiceMock },
        { provide: MatSnackBar, useValue: snackBarMock }
      ]
    });

    service = TestBed.inject(CodingManagementService);
    codingBackgroundJobsService = TestBed.inject(CodingBackgroundJobsService);
  });

  describe('fetchCodingStatistics', () => {
    it('should create a job and poll for results when workspaceId is present', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        // Arrange
        const jobId = 'job-123';
        executionServiceMock.createCodingStatisticsJob.mockReturnValue(of({ jobId, message: 'test' }));

        // First poll: processing
        executionServiceMock.getCodingStatisticsJobStatus.mockReturnValueOnce(of({
          status: 'processing',
          progress: 50,
          result: undefined
        } as CodingJobStatus));

        // Second poll: completed
        executionServiceMock.getCodingStatisticsJobStatus.mockReturnValueOnce(of({
          status: 'completed',
          progress: 100,
          result: mockCodingStatistics
        } as CodingJobStatus));

        // Mock reference stats calls (v1 is default fallback)
        statisticsServiceMock.getCodingStatistics.mockReturnValue(of({ totalResponses: 0, statusCounts: {} }));

        // Act
        service.fetchCodingStatistics('v1');

        // Assert
        expect(executionServiceMock.createCodingStatisticsJob).toHaveBeenCalledWith(1, 'v1');

        // Advance time for polling (timer(0, 2000))
        await jest.advanceTimersByTimeAsync(0); // initial
        expect(executionServiceMock.getCodingStatisticsJobStatus).toHaveBeenCalledTimes(1);
        expect(executionServiceMock.getCodingJobStatus).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(2000); // next poll
        expect(executionServiceMock.getCodingStatisticsJobStatus).toHaveBeenCalledTimes(2);

        // Check if statistics were emitted
        let currentStats: CodingStatistics | null | undefined;
        service.codingStatistics$.subscribe(stats => {
          currentStats = stats;
        });
        expect(currentStats).toEqual(mockCodingStatistics);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should handle missing workspaceId', () => {
      Object.defineProperty(appServiceMock, 'selectedWorkspaceId', { get: () => null });
      service.fetchCodingStatistics('v1');
      expect(executionServiceMock.createCodingStatisticsJob).not.toHaveBeenCalled();
    });

    it('should not start duplicate statistics jobs for the same workspace and version while one is active', () => {
      const jobStart$ = new Subject<{ jobId: string; message: string }>();
      executionServiceMock.createCodingStatisticsJob.mockReturnValue(jobStart$);

      service.fetchCodingStatistics('v1');
      service.fetchCodingStatistics('v1');

      expect(executionServiceMock.createCodingStatisticsJob).toHaveBeenCalledTimes(1);
    });

    it('lets a slow job status request finish before polling again', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const status = new Subject<CodingJobStatus>();
        executionServiceMock.createCodingStatisticsJob.mockReturnValue(of({ jobId: 'slow-job', message: '' }));
        executionServiceMock.getCodingStatisticsJobStatus.mockReturnValue(status);

        service.fetchCodingStatistics('v1');
        await jest.advanceTimersByTimeAsync(6000);
        expect(executionServiceMock.getCodingStatisticsJobStatus).toHaveBeenCalledTimes(1);
        status.next({ status: 'completed', progress: 100, result: mockCodingStatistics } as CodingJobStatus);

        let statistics: CodingStatistics | null | undefined;
        service.codingStatistics$.subscribe(value => { statistics = value; });
        expect(statistics).toEqual(mockCodingStatistics);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should cancel view-bound statistics polling without cancelling other background operations', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const jobId = 'statistics-job-1';
        const setJobRunningSpy = jest.spyOn(codingBackgroundJobsService, 'setJobRunning');
        executionServiceMock.createCodingStatisticsJob.mockReturnValue(of({ jobId, message: 'test' }));
        executionServiceMock.getCodingStatisticsJobStatus.mockReturnValue(of({
          status: 'processing',
          progress: 50,
          result: undefined
        } as CodingJobStatus));
        let isLoading: boolean | undefined;
        service.isLoadingStatistics$.subscribe(value => {
          isLoading = value;
        });

        service.fetchCodingStatistics('v1');

        await jest.advanceTimersByTimeAsync(0);
        expect(executionServiceMock.getCodingStatisticsJobStatus).toHaveBeenCalledTimes(1);
        expect(isLoading).toBe(true);

        service.cancelViewBoundStatisticsFetches(1);
        await jest.advanceTimersByTimeAsync(2000);

        expect(executionServiceMock.getCodingStatisticsJobStatus).toHaveBeenCalledTimes(1);
        expect(isLoading).toBe(false);
        expect(setJobRunningSpy).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('should allow statistics to be fetched again after a view-bound polling cancellation', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const jobId = 'statistics-job-1';
        executionServiceMock.createCodingStatisticsJob.mockReturnValue(of({ jobId, message: 'test' }));
        executionServiceMock.getCodingStatisticsJobStatus
          .mockReturnValueOnce(of({
            status: 'processing',
            progress: 50,
            result: undefined
          } as CodingJobStatus))
          .mockReturnValueOnce(of({
            status: 'completed',
            progress: 100,
            result: mockCodingStatistics
          } as CodingJobStatus));

        service.fetchCodingStatistics('v1');
        await jest.advanceTimersByTimeAsync(0);

        service.cancelViewBoundStatisticsFetches(1);
        service.fetchCodingStatistics('v1');
        await jest.advanceTimersByTimeAsync(0);

        expect(executionServiceMock.createCodingStatisticsJob).toHaveBeenCalledTimes(2);
        expect(executionServiceMock.getCodingStatisticsJobStatus).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should not synchronously fetch statistics when job creation fails', () => {
      executionServiceMock.createCodingStatisticsJob.mockReturnValue(throwError(() => new Error('Failed')));
      statisticsServiceMock.getCodingStatistics.mockReturnValue(of(mockCodingStatistics));
      let isLoading: boolean | undefined;
      service.isLoadingStatistics$.subscribe(value => {
        isLoading = value;
      });

      service.fetchCodingStatistics('v1');

      expect(statisticsServiceMock.getCodingStatistics).not.toHaveBeenCalled();
      expect(snackBarMock.open).toHaveBeenCalledWith(
        'coding-management.loading.creating-coding-statistics',
        'close',
        { duration: 5000, panelClass: ['error-snackbar'] }
      );
      expect(isLoading).toBe(false);
    });
  });

  describe('resetCodingVersion', () => {
    it.each([
      [undefined, undefined],
      [['DHB003'], []],
      [['DHB003', 'DHB004'], ['V1', 'V2']],
      [[], ['V1']]
    ])('forwards unit %j and variable %j filters to the reset service', (unitFilters, variableFilters) => {
      versionServiceMock.resetCodingVersion.mockReturnValue(EMPTY);

      service.resetCodingVersion('v1', unitFilters, variableFilters);

      expect(versionServiceMock.resetCodingVersion).toHaveBeenCalledWith(1, 'v1', unitFilters, variableFilters);
    });

    it('warns once after a timeout and retries only the status when asked', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const action = new Subject<void>();
        const dismiss = jest.fn();
        snackBarMock.open.mockReturnValueOnce({ dismiss, onAction: () => action } as never);
        versionServiceMock.resetCodingVersion.mockReturnValue(of({ jobId: 'reset1', message: 'started' }));
        versionServiceMock.getResetVersionJobStatus.mockReturnValue(NEVER);
        service.resetCodingVersion('v1');
        await jest.advanceTimersByTimeAsync(29_999);
        expect(snackBarMock.open).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(snackBarMock.open).toHaveBeenCalledWith(
          'ui-text.coding-management.reset-status-unavailable',
          'ui-text.coding-management.check-reset-status',
          { duration: 0 }
        );
        await jest.advanceTimersByTimeAsync(70_000);
        expect(snackBarMock.open).toHaveBeenCalledTimes(1);
        expect(codingBackgroundJobsService.isStatusCheckGuardActive(1)).toBe(true);
        expect(versionServiceMock.getResetVersionJobStatus).toHaveBeenCalledTimes(4);

        versionServiceMock.getResetVersionJobStatus.mockReturnValue(of({ status: 'completed', progress: 100 }));
        action.next();
        await jest.advanceTimersByTimeAsync(0);
        expect(versionServiceMock.getResetVersionJobStatus).toHaveBeenLastCalledWith(1, 'reset1');
        expect(versionServiceMock.resetCodingVersion).toHaveBeenCalledTimes(1);
        expect(dismiss).toHaveBeenCalledTimes(1);
        expect(action.observed).toBe(false);
        expect(codingBackgroundJobsService.isStatusCheckGuardActive(1)).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('clears a warning automatically on recovery without unlocking an active reset', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const dismiss = jest.fn();
        snackBarMock.open.mockReturnValueOnce({ dismiss, onAction: () => EMPTY } as never);
        versionServiceMock.resetCodingVersion.mockReturnValue(of({ jobId: 'reset1', message: 'started' }));
        versionServiceMock.getResetVersionJobStatus.mockReturnValue(of({
          status: 'failed', progress: 0, error: RESET_VERSION_JOB_STATUS_POLL_ERROR
        }));
        service.resetCodingVersion('v1');
        await jest.advanceTimersByTimeAsync(2000);
        expect(snackBarMock.open).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(2000);
        expect(snackBarMock.open).toHaveBeenCalledTimes(1);
        versionServiceMock.getResetVersionJobStatus.mockReturnValueOnce(of({ status: 'processing', progress: 50 }));
        await jest.advanceTimersByTimeAsync(2000);
        expect(dismiss).toHaveBeenCalledTimes(1);
        expect(codingBackgroundJobsService.isStatusCheckGuardActive(1)).toBe(true);
        versionServiceMock.getResetVersionJobStatus.mockReturnValueOnce(of({ status: 'completed', progress: 100 }));
        await jest.advanceTimersByTimeAsync(2000);
        expect(codingBackgroundJobsService.isStatusCheckGuardActive(1)).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should keep the reset guard active after a transient polling error', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const setJobRunningSpy = jest.spyOn(codingBackgroundJobsService, 'setJobRunning');
        versionServiceMock.resetCodingVersion.mockReturnValue(of({
          jobId: 'reset-job-1',
          message: 'started'
        }));
        versionServiceMock.getResetVersionJobStatus
          .mockReturnValueOnce(of({
            status: 'failed',
            progress: 0,
            error: RESET_VERSION_JOB_STATUS_POLL_ERROR
          }))
          .mockReturnValueOnce(of({
            status: 'completed',
            progress: 100,
            result: {
              affectedResponseCount: 3,
              cascadeResetVersions: [],
              message: 'completed'
            }
          }));

        service.resetCodingVersion('v1', ['DHB003'], ['V1']);

        expect(versionServiceMock.resetCodingVersion).toHaveBeenCalledWith(1, 'v1', ['DHB003'], ['V1']);

        expect(setJobRunningSpy).toHaveBeenCalledWith(
          1,
          'autocoder-reset',
          true,
          'reset-job-1'
        );
        expect(codingBackgroundJobsService.isStatusCheckGuardActive(1)).toBe(true);

        await jest.advanceTimersByTimeAsync(0);

        expect(setJobRunningSpy).not.toHaveBeenCalledWith(
          1,
          'autocoder-reset',
          false,
          'reset-job-1'
        );
        expect(codingBackgroundJobsService.isStatusCheckGuardActive(1)).toBe(true);

        await jest.advanceTimersByTimeAsync(2000);

        expect(setJobRunningSpy).toHaveBeenLastCalledWith(
          1,
          'autocoder-reset',
          false,
          'reset-job-1'
        );
        expect(codingBackgroundJobsService.isStatusCheckGuardActive(1)).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('searchResponses', () => {
    it('should forward response value, coding code and score filters', () => {
      responseServiceMock.searchResponses.mockReturnValue(of({ data: [], total: 0 }) as never);

      service.searchResponses({
        value: 'antwort',
        unitName: '',
        codedStatus: '',
        version: 'v2',
        code: '',
        codingCode: '7',
        score: '1',
        group: '',
        bookletName: '',
        variableId: '',
        geogebra: false,
        responseSource: 'all',
        personLogin: ''
      }, 1, 100).subscribe();

      expect(responseServiceMock.searchResponses).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          value: 'antwort',
          codingCode: '7',
          score: '1',
          version: 'v2'
        }),
        1,
        100
      );
    });
  });

  describe.each(['coding-results', 'coding-list'] as const)('%s export startup', kind => {
    const startDownload = () => (kind === 'coding-results' ?
      service.downloadCodingResults('v2', 'csv', 7, false, true) :
      service.performBackgroundCodingListDownload(1, 'csv'));
    const getProgress = () => (kind === 'coding-results' ?
      service.downloadProgress$.getValue() : service.codingListDownloadProgress$.getValue());

    it('handles an empty startup stream and clears progress without polling', async () => {
      exportServiceMock.startExportJob.mockReturnValue(EMPTY);

      await startDownload();

      expect(snackBarMock.open).toHaveBeenCalledWith(
        'Failed to start export job',
        'close',
        { duration: 5000, panelClass: ['error-snackbar'] }
      );
      expect(getProgress()).toBeNull();
      expect(exportServiceMock.getExportJobStatus).not.toHaveBeenCalled();
      expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();
    });

    it('reports startup errors and clears progress without polling', async () => {
      exportServiceMock.startExportJob.mockReturnValue(throwError(() => new Error('startup failed')));

      await startDownload();

      expect(snackBarMock.open).toHaveBeenCalledWith(
        'coding-management.download-dialog.download-failed: startup failed',
        'close',
        { duration: 5000, panelClass: ['error-snackbar'] }
      );
      expect(getProgress()).toBeNull();
      expect(exportServiceMock.getExportJobStatus).not.toHaveBeenCalled();
      expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();
    });

    it('waits for startup completion and uses the final emitted job', async () => {
      const startup = new Subject<{ jobId: string; message: string }>();
      exportServiceMock.startExportJob.mockReturnValue(startup);
      exportServiceMock.getExportJobStatus.mockReturnValue(of<ExportJobStatusResponseDto>({ status: 'completed', progress: 100 }));
      exportServiceMock.downloadExportFile.mockReturnValue(of(new Blob(['csv data'])));
      global.URL.createObjectURL = jest.fn();
      global.URL.revokeObjectURL = jest.fn();

      const download = startDownload();
      startup.next({ jobId: 'first-job', message: 'started' });
      startup.next({ jobId: 'final-job', message: 'started' });
      await Promise.resolve();
      expect(exportServiceMock.getExportJobStatus).not.toHaveBeenCalled();
      expect(getProgress()).toBe(0);

      startup.complete();
      await download;

      expect(exportServiceMock.getExportJobStatus).toHaveBeenCalledWith(1, 'final-job');
      expect(exportServiceMock.getExportJobStatus).toHaveBeenCalledTimes(1);
      expect(exportServiceMock.downloadExportFile).toHaveBeenCalledWith(1, 'final-job');
      expect(getProgress()).toBeNull();
    });
  });

  describe('downloadCodingList', () => {
    it('should download CSV', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'completed', progress: 100 }) as never);
      const mockBlob = new Blob(['csv data'], { type: 'text/csv' });
      exportServiceMock.downloadExportFile.mockReturnValue(of(mockBlob));

      global.URL.createObjectURL = jest.fn();
      global.URL.revokeObjectURL = jest.fn();

      service.downloadCodingList('csv');
      await new Promise(r => { setTimeout(r, 50); });

      expect(exportServiceMock.startExportJob).toHaveBeenCalledWith(1, 'coding-list', undefined, 'csv', false, undefined);
      expect(exportServiceMock.getExportJobStatus).toHaveBeenCalledWith(1, 'job-1');
      expect(exportServiceMock.downloadExportFile).toHaveBeenCalledWith(1, 'job-1');
    });

    it('should download Excel', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'completed', progress: 100 }) as never);
      const mockBlob = new Blob(['excel data'], { type: 'application/xlsx' });
      exportServiceMock.downloadExportFile.mockReturnValue(of(mockBlob));

      global.URL.createObjectURL = jest.fn();
      global.URL.revokeObjectURL = jest.fn();

      service.downloadCodingList('excel');
      await new Promise(r => { setTimeout(r, 50); });

      expect(exportServiceMock.startExportJob).toHaveBeenCalledWith(1, 'coding-list', undefined, 'excel', false, undefined);
      expect(exportServiceMock.getExportJobStatus).toHaveBeenCalledWith(1, 'job-1');
      expect(exportServiceMock.downloadExportFile).toHaveBeenCalledWith(1, 'job-1');
    });
  });

  describe('downloadCodingResults', () => {
    it.each(['v1', 'v2', 'v3'] as const)('hands the %s CSV to the native download manager on HTTPS', async version => {
      const original = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
      Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
      const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      try {
        exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'saved', message: 'started' }));
        exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'completed', progress: 100 }) as never);
        exportServiceMock.prepareResultsCsvDownload.mockReturnValue(of('/file'));
        await service.downloadCodingResults(version, 'csv', 7, false);
        expect(exportServiceMock.prepareResultsCsvDownload).toHaveBeenCalledWith(1, 'saved');
        expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();
        expect(click).toHaveBeenCalled();
      } finally {
        click.mockRestore();
        if (original) Object.defineProperty(window, 'isSecureContext', original);
        else Reflect.deleteProperty(window, 'isSecureContext');
      }
    });

    it('should pass response value option to background export job', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'completed', progress: 100 }) as never);
      const mockBlob = new Blob(['csv data'], { type: 'text/csv' });
      exportServiceMock.downloadExportFile.mockReturnValue(of(mockBlob));

      global.URL.createObjectURL = jest.fn();
      global.URL.revokeObjectURL = jest.fn();

      await service.downloadCodingResults('v1', 'csv', 7, true, false);

      expect(exportServiceMock.startExportJob).toHaveBeenCalledWith(
        1,
        'results-by-version',
        'v1',
        'csv',
        true,
        undefined,
        false,
        false,
        false,
        7
      );
    });

    it('should show the profile validation reason when a v1 export job fails', async () => {
      const validationError = "Missing profile 7 must define 'mnr'";
      exportServiceMock.startExportJob.mockReturnValue(of({
        jobId: 'job-1',
        message: 'started'
      }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({
        status: 'failed',
        progress: 0,
        error: validationError
      }) as never);

      await service.downloadCodingResults(
        'v1',
        'csv',
        7,
        false,
        true,
        false,
        false
      );

      expect(snackBarMock.open).toHaveBeenCalledWith(
        `coding-management.download-dialog.download-failed: ${validationError}`,
        'close',
        { duration: 5000, panelClass: ['error-snackbar'] }
      );
      expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();
    });

    it('should pass GeoGebra package option to background export job', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'completed', progress: 100 }) as never);
      const mockBlob = new Blob(['zip data'], { type: 'application/zip' });
      exportServiceMock.downloadExportFile.mockReturnValue(of(mockBlob));

      global.URL.createObjectURL = jest.fn();
      global.URL.revokeObjectURL = jest.fn();

      await service.downloadCodingResults('v2', 'excel', 7, false, true, true);

      expect(exportServiceMock.startExportJob).toHaveBeenCalledWith(
        1,
        'results-by-version',
        'v2',
        'excel',
        false,
        undefined,
        true,
        true,
        false,
        7
      );
    });

    it('should pass raw GeoGebra response value option to background export job', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'completed', progress: 100 }) as never);
      const mockBlob = new Blob(['csv data'], { type: 'text/csv' });
      exportServiceMock.downloadExportFile.mockReturnValue(of(mockBlob));

      global.URL.createObjectURL = jest.fn();
      global.URL.revokeObjectURL = jest.fn();

      await service.downloadCodingResults('v2', 'csv', 7, false, true, false, true);

      expect(exportServiceMock.startExportJob).toHaveBeenCalledWith(
        1,
        'results-by-version',
        'v2',
        'csv',
        false,
        undefined,
        true,
        false,
        true,
        7
      );
    });

    it('should cancel a running coding results download', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'processing', progress: 50 }) as never);
      exportServiceMock.cancelExportJob.mockReturnValue(of({ success: true, message: 'cancelled' }));

      const downloadPromise = service.downloadCodingResults('v2', 'csv', 7, false, true);
      await new Promise(resolve => { setTimeout(resolve, 20); });

      service.cancelCodingResultsDownload();
      await downloadPromise;

      expect(exportServiceMock.cancelExportJob).toHaveBeenCalledWith(1, 'job-1');
      expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();
    });

    it('should keep polling active when cancelling a running download fails', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'processing', progress: 50 }) as never);
      exportServiceMock.cancelExportJob.mockReturnValue(throwError(() => new Error('cancel failed')));

      const downloadPromise = service.downloadCodingResults('v2', 'csv', 7, false, true);
      await new Promise(resolve => { setTimeout(resolve, 20); });

      service.cancelCodingResultsDownload();
      await new Promise(resolve => { setTimeout(resolve, 20); });

      let progress: number | null = null;
      const progressSubscription = service.downloadProgress$.subscribe(value => {
        progress = value;
      });
      progressSubscription.unsubscribe();

      expect(exportServiceMock.cancelExportJob).toHaveBeenCalledWith(1, 'job-1');
      expect(progress).toBe(50);
      expect(snackBarMock.open).toHaveBeenCalledWith(
        'coding-management.download-dialog.cancel-failed',
        'close',
        { duration: 5000, panelClass: ['error-snackbar'] }
      );
      expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();

      exportServiceMock.cancelExportJob.mockReturnValue(of({ success: true, message: 'cancelled' }));
      service.cancelCodingResultsDownload();
      await downloadPromise;
    });

    it('should treat server-side cancelled export jobs as cancelled downloads', async () => {
      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(of({ status: 'cancelled', progress: 50 }) as never);

      await service.downloadCodingResults('v2', 'csv', 7, false, true);

      expect(snackBarMock.open).toHaveBeenCalledWith(
        'coding-management.download-dialog.download-cancelled',
        'deferred-view.close',
        { duration: 3000 }
      );
      expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();
    });

    it('should not download a completed job while cancellation is still pending', async () => {
      const cancelResponse$ = new Subject<{ success: boolean; message: string }>();
      const mockBlob = new Blob(['csv data'], { type: 'text/csv' });

      exportServiceMock.startExportJob.mockReturnValue(of({ jobId: 'job-1', message: 'started' }));
      exportServiceMock.getExportJobStatus.mockReturnValue(new Observable(subscriber => {
        subscriber.next({ status: 'processing', progress: 50 });
        service.cancelCodingResultsDownload();
        subscriber.next({ status: 'completed', progress: 100 });
        subscriber.complete();
      }) as never);
      exportServiceMock.cancelExportJob.mockReturnValue(cancelResponse$);
      exportServiceMock.downloadExportFile.mockReturnValue(of(mockBlob));
      global.URL.createObjectURL = jest.fn();
      global.URL.revokeObjectURL = jest.fn();

      const downloadPromise = service.downloadCodingResults('v2', 'csv', 7, false, true);
      await new Promise(resolve => { setTimeout(resolve, 20); });

      expect(exportServiceMock.cancelExportJob).toHaveBeenCalledWith(1, 'job-1');
      expect(exportServiceMock.downloadExportFile).not.toHaveBeenCalled();

      cancelResponse$.next({ success: false, message: 'Job already completed' });
      cancelResponse$.complete();
      await downloadPromise;

      expect(exportServiceMock.downloadExportFile).toHaveBeenCalledWith(1, 'job-1');
    });
  });
});
