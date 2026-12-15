import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { of, Subject, throwError } from 'rxjs';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { VariableAnalysisJobsDialogComponent, VariableAnalysisJobsDialogData } from './variable-analysis-jobs-dialog.component';
import { VariableAnalysisService, JobCancelResult } from '../../../shared/services/response/variable-analysis.service';
import { VariableAnalysisJobDto } from '../../../models/variable-analysis-job.dto';

describe('VariableAnalysisJobsDialogComponent', () => {
  let component: VariableAnalysisJobsDialogComponent;
  let fixture: ComponentFixture<VariableAnalysisJobsDialogComponent>;
  let dialogRef: jest.Mocked<MatDialogRef<VariableAnalysisJobsDialogComponent>>;
  let variableAnalysisService: jest.Mocked<VariableAnalysisService>;
  let snackBar: jest.Mocked<MatSnackBar>;

  const mockJobs: VariableAnalysisJobDto[] = [
    {
      id: 1,
      workspace_id: 1,
      type: 'variable-analysis',
      status: 'pending',
      created_at: new Date('2024-01-01'),
      updated_at: new Date('2024-01-01'),
      unit_id: 100,
      variable_id: 'var1'
    },
    {
      id: 2,
      workspace_id: 1,
      type: 'variable-analysis',
      status: 'processing',
      created_at: new Date('2024-01-02'),
      updated_at: new Date('2024-01-02'),
      unit_id: 101,
      variable_id: 'var2'
    },
    {
      id: 3,
      workspace_id: 1,
      type: 'other-type',
      status: 'completed',
      created_at: new Date('2024-01-03'),
      updated_at: new Date('2024-01-03'),
      unit_id: 102,
      variable_id: 'var3'
    }
  ];

  const mockDialogData: VariableAnalysisJobsDialogData = {
    jobs: [mockJobs[0]],
    workspaceId: 1
  };

  beforeEach(async () => {
    const dialogRefMock = {
      close: jest.fn()
    };

    const variableAnalysisServiceMock = {
      getAllJobs: jest.fn(),
      cancelJob: jest.fn()
    };

    const snackBarMock = {
      open: jest.fn()
    };

    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, VariableAnalysisJobsDialogComponent],
      providers: [
        { provide: MatDialogRef, useValue: dialogRefMock },
        { provide: MAT_DIALOG_DATA, useValue: mockDialogData },
        { provide: VariableAnalysisService, useValue: variableAnalysisServiceMock },
        { provide: MatSnackBar, useValue: snackBarMock }
      ]
    }).compileComponents();

    dialogRef = TestBed.inject(MatDialogRef) as jest.Mocked<MatDialogRef<VariableAnalysisJobsDialogComponent>>;
    variableAnalysisService = TestBed.inject(VariableAnalysisService) as jest.Mocked<VariableAnalysisService>;
    snackBar = TestBed.inject(MatSnackBar) as jest.Mocked<MatSnackBar>;

    fixture = TestBed.createComponent(VariableAnalysisJobsDialogComponent);
    component = fixture.componentInstance;
  });

  describe('loading jobs', () => {
    it('shows the initial jobs until the filtered list arrives', () => {
      const jobs = new Subject<VariableAnalysisJobDto[]>();
      variableAnalysisService.getAllJobs.mockReturnValue(jobs);

      component.ngOnInit();
      expect(variableAnalysisService.getAllJobs).toHaveBeenCalledWith(1);
      expect(component.isLoading()).toBe(true);
      expect(component.jobs()).toEqual(mockDialogData.jobs);

      jobs.next(mockJobs);
      expect(component.isLoading()).toBe(false);
      expect(component.jobs()).toEqual([mockJobs[0], mockJobs[1]]);
    });

    it('should handle error when loading jobs', () => {
      variableAnalysisService.getAllJobs.mockReturnValue(throwError(() => new Error('Load error')));

      component.refreshJobs();

      expect(component.isLoading()).toBe(false);
      expect(snackBar.open).toHaveBeenCalledWith(
        'Fehler beim Laden der Analyse-Aufträge',
        'Fehler',
        { duration: 3000 }
      );
    });
  });

  describe('cancelJob', () => {
    it('should cancel job successfully and refresh jobs', () => {
      const cancellation = new Subject<JobCancelResult>();
      variableAnalysisService.cancelJob.mockReturnValue(cancellation);
      variableAnalysisService.getAllJobs.mockReturnValue(of(mockJobs));

      component.cancelJob(1);
      expect(variableAnalysisService.cancelJob).toHaveBeenCalledWith(1, 1);
      expect(component.isLoading()).toBe(true);

      cancellation.next({ success: true, message: 'Job cancelled successfully' });
      expect(variableAnalysisService.getAllJobs).toHaveBeenCalledWith(1);
      expect(component.isLoading()).toBe(false);
      expect(snackBar.open).toHaveBeenCalledWith(
        'Job cancelled successfully',
        'OK',
        { duration: 3000 }
      );
    });

    it('should use default success message if none provided', () => {
      const successResult: JobCancelResult = {
        success: true,
        message: ''
      };
      variableAnalysisService.cancelJob.mockReturnValue(of(successResult));
      variableAnalysisService.getAllJobs.mockReturnValue(of(mockJobs));

      component.cancelJob(1);

      expect(snackBar.open).toHaveBeenCalledWith(
        'Analyse-Auftrag erfolgreich abgebrochen',
        'OK',
        { duration: 3000 }
      );
    });

    it('should handle unsuccessful cancellation', () => {
      const failureResult: JobCancelResult = {
        success: false,
        message: 'Cannot cancel running job'
      };
      variableAnalysisService.cancelJob.mockReturnValue(of(failureResult));

      component.cancelJob(1);

      expect(snackBar.open).toHaveBeenCalledWith(
        'Cannot cancel running job',
        'Fehler',
        { duration: 3000 }
      );
      expect(component.isLoading()).toBe(false);
    });

    it('should use default error message for unsuccessful cancellation', () => {
      const failureResult: JobCancelResult = {
        success: false,
        message: ''
      };
      variableAnalysisService.cancelJob.mockReturnValue(of(failureResult));

      component.cancelJob(1);

      expect(snackBar.open).toHaveBeenCalledWith(
        'Fehler beim Abbrechen des Analyse-Auftrags',
        'Fehler',
        { duration: 3000 }
      );
    });

    it('should handle error when cancelling job', () => {
      variableAnalysisService.cancelJob.mockReturnValue(throwError(() => new Error('Cancel error')));

      component.cancelJob(1);

      expect(component.isLoading()).toBe(false);
      expect(snackBar.open).toHaveBeenCalledWith(
        'Fehler beim Abbrechen des Analyse-Auftrags',
        'Fehler',
        { duration: 3000 }
      );
    });
  });

  describe('viewResults', () => {
    it('should close dialog with jobId', () => {
      component.viewResults(123);

      expect(dialogRef.close).toHaveBeenCalledWith({ jobId: 123 });
    });
  });

  describe('onClose', () => {
    it('should close dialog without data', () => {
      component.onClose();

      expect(dialogRef.close).toHaveBeenCalledWith();
    });
  });

  describe('formatDate', () => {
    it('should format date correctly', () => {
      const testDate = new Date('2024-01-15T10:30:00');
      const formatted = component.formatDate(testDate);

      expect(formatted).toBeTruthy();
      expect(typeof formatted).toBe('string');
    });

    it('should return empty string for null date', () => {
      const result = component.formatDate(null as unknown as Date);

      expect(result).toBe('');
    });

    it('should return empty string for undefined date', () => {
      const result = component.formatDate(undefined as unknown as Date);

      expect(result).toBe('');
    });
  });

  describe('displayedColumns', () => {
    it('should have correct column definitions', () => {
      expect(component.displayedColumns).toEqual([
        'id',
        'status',
        'createdAt',
        'unitId',
        'variableId',
        'actions'
      ]);
    });
  });
});
