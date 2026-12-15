import { By } from '@angular/platform-browser';
import { MAT_TABS_CONFIG } from '@angular/material/tabs';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatTabGroupHarness } from '@angular/material/tabs/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EventEmitter } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import {
  MAT_DIALOG_DATA, MatDialog, MatDialogRef, MatDialogModule
} from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService, TranslateModule } from '@ngx-translate/core';
import {
  Observable, of, Subject, throwError
} from 'rxjs';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { GermanTranslationsTestingModule, translateGerman } from '../../../../testing/german-translations';
import { JobDistributionPreviewComponent } from './job-distribution-preview.component';
import { JobCoderCapacityComponent } from './job-coder-capacity.component';
import { JobVariableFilters, JobVariableRow } from './job-variable-selection.component';
import { JobBundleRow } from './job-bundle-selection.component';
import { JobDistributionPreviewFacade } from './job-distribution-preview.facade';
import { CodingJobDefinitionDialogComponent, CodingJobDefinitionDialogData } from './coding-job-definition-dialog.component';
import { CodingJobBackendService } from '../../services/coding-job-backend.service';
import { DistributedCodingService, DistributionCalculationResponse } from '../../services/distributed-coding.service';
import { AppService } from '../../../core/services/app.service';
import { SERVER_URL } from '../../../injection-tokens';
import { CoderService } from '../../services/coder.service';
import { CodingJobService } from '../../services/coding-job.service';
import { MissingsProfileService } from '../../services/missings-profile.service';
import { WorkspaceSettingsService } from '../../../shared/services/workspace/workspace-settings.service';
import { CodingJob, Variable, VariableBundle } from '../../models/coding-job.model';
import { Coder } from '../../models/coder.model';
import { SessionRecoveryService } from '../../../core/services/session-recovery.service';

describe('CodingJobDefinitionDialogComponent', () => {
  let component: CodingJobDefinitionDialogComponent;
  let fixture: ComponentFixture<CodingJobDefinitionDialogComponent>;
  let mockCodingJobBackendService: Partial<CodingJobBackendService>;
  let mockDistributedCodingService: Partial<DistributedCodingService>;
  let mockAppService: Partial<AppService>;
  let mockCoderService: Partial<CoderService>;
  let mockCodingJobService: Partial<CodingJobService>;
  let mockMissingsProfileService: Partial<MissingsProfileService>;
  let mockWorkspaceSettingsService: Partial<WorkspaceSettingsService>;
  let mockDialogRef: Partial<MatDialogRef<CodingJobDefinitionDialogComponent>>;
  let mockSnackBar: Partial<MatSnackBar>;
  let mockTranslateService: Partial<TranslateService>;
  let mockMatDialog: Partial<MatDialog>;

  const mockData: CodingJobDefinitionDialogData = {
    isEdit: false,
    mode: 'definition'
  };

  const mockVariables: Variable[] = [
    {
      unitName: 'Unit 1', variableId: 'Var 1', responseCount: 10, deriveErrorResponseCount: 2, availableCases: 10, uniqueCasesAfterAggregation: 10
    },
    {
      unitName: 'Unit 2', variableId: 'Var 2', responseCount: 5, availableCases: 5, uniqueCasesAfterAggregation: 5
    },
    {
      unitName: 'Unit 3', variableId: 'Var 3', responseCount: 8, availableCases: 8, uniqueCasesAfterAggregation: 8
    }
  ];

  const mockBundles: VariableBundle[] = [
    {
      id: 1,
      name: 'Bundle 1',
      createdAt: new Date(),
      updatedAt: new Date(),
      variables: [
        { unitName: 'Unit 1', variableId: 'Var 1' },
        { unitName: 'Unit 3', variableId: 'Var 3' }
      ]
    }
  ];

  const mockCoders: Coder[] = [
    { id: 1, name: 'Coder 1' },
    { id: 2, name: 'Coder 2' }
  ];

  const cloneVariables = () => mockVariables.map(variable => ({ ...variable }));
  const cloneBundles = () => mockBundles.map(bundle => ({
    ...bundle,
    variables: bundle.variables.map(variable => ({ ...variable }))
  }));
  const emptyDistributionPreview = {
    distribution: {},
    distributionByCoderId: {},
    doubleCodingInfo: {},
    aggregationInfo: {},
    matchingFlags: [],
    warnings: [],
    tasksPerCoder: {}
  };

  beforeEach(async () => {
    mockCodingJobBackendService = {
      getJobDefinitions: jest.fn().mockReturnValue(of([
        {
          id: 100,
          assignedVariables: [{ unitName: 'Unit 2', variableId: 'Var 2', responseCount: 5 }],
          maxCodingCases: 5,
          plannedVariableUsage: { 'Unit 2::Var 2': 5 }
        },
        {
          id: 101,
          assignedVariables: [{ unitName: 'Unit 3', variableId: 'Var 3', responseCount: 8 }],
          maxCodingCases: 4,
          plannedVariableUsage: { 'Unit 3::Var 3': 4 }
        }
      ])),
      getCodingIncompleteVariables: jest.fn().mockImplementation(() => of(cloneVariables())),
      getManualCodingScopeSummary: jest.fn().mockReturnValue(of({
        manualVariableCount: cloneVariables().length,
        manualResponseCount: 18,
        coveredSourceVariableCount: 0,
        coveredSourceResponseCount: 0,
        coveredSourceVariables: []
      })),
      getVariableBundles: jest.fn().mockImplementation(() => of(cloneBundles())),
      updateCodingJob: jest.fn(),
      createJobDefinition: jest.fn(),
      createCodingJob: jest.fn(),
      updateJobDefinition: jest.fn(),
      previewJobDefinitionUpdateRefresh: jest.fn(),
      applyJobDefinitionUpdateRefresh: jest.fn()
    } as unknown as Partial<CodingJobBackendService>;

    mockDistributedCodingService = {
      createDistributedCodingJobs: jest.fn(),
      calculateDistribution: jest.fn().mockReturnValue(of(emptyDistributionPreview))
    } as unknown as Partial<DistributedCodingService>;

    mockAppService = {
      selectedWorkspaceId: 1,
      selectedWorkspaceId$: new Subject<number>()
    };

    mockCoderService = {
      getCoders: jest.fn().mockReturnValue(of(mockCoders)),
      getCodersByJobId: jest.fn().mockReturnValue(of([]))
    };

    mockCodingJobService = {
      assignCoder: jest.fn().mockImplementation((jobId: number, coderId: number) => of({ id: jobId, assignedCoders: [coderId] })),
      jobsCreatedEvent: new EventEmitter<void>()
    } as Partial<CodingJobService>;

    mockMissingsProfileService = {
      getMissingsProfiles: jest.fn().mockReturnValue(of([
        { id: 7, label: 'IQB-Standard' },
        { id: 9, label: 'Custom' }
      ]))
    } as Partial<MissingsProfileService>;

    mockWorkspaceSettingsService = {
      getIncludeDeriveErrorInManualCoding: jest.fn().mockReturnValue(of(false))
    } as Partial<WorkspaceSettingsService>;

    mockDialogRef = {
      close: jest.fn()
    };

    mockSnackBar = {
      open: jest.fn()
    };

    mockTranslateService = {
      instant: jest.fn().mockImplementation((key: string, params?: Record<string, unknown>) => (key.startsWith('ui-text.') ? translateGerman(key, params) : key)),
      get: jest.fn().mockImplementation((key: string, params?: Record<string, unknown>) => of(key.startsWith('ui-text.') ? translateGerman(key, params) : key)),
      onLangChange: new EventEmitter<unknown>(),
      onTranslationChange: new EventEmitter<unknown>(),
      onDefaultLangChange: new EventEmitter<unknown>()
    } as Partial<TranslateService>;

    mockMatDialog = {
      open: jest.fn()
    };

    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule,
        CodingJobDefinitionDialogComponent,
        ReactiveFormsModule,
        TranslateModule.forRoot()
      ],
      providers: [
        FormBuilder,
        { provide: CodingJobBackendService, useValue: mockCodingJobBackendService },
        { provide: DistributedCodingService, useValue: mockDistributedCodingService },
        { provide: AppService, useValue: mockAppService },
        { provide: CoderService, useValue: mockCoderService },
        { provide: CodingJobService, useValue: mockCodingJobService },
        { provide: MissingsProfileService, useValue: mockMissingsProfileService },
        { provide: WorkspaceSettingsService, useValue: mockWorkspaceSettingsService },
        { provide: MatDialogRef, useValue: mockDialogRef },
        { provide: MAT_DIALOG_DATA, useValue: mockData },
        { provide: MatSnackBar, useValue: mockSnackBar },
        { provide: TranslateService, useValue: mockTranslateService },
        { provide: MatDialog, useValue: mockMatDialog },
        { provide: SERVER_URL, useValue: 'http://localhost:3333/' },
        provideHttpClient()
      ]
    }).overrideComponent(CodingJobDefinitionDialogComponent, {
      remove: {
        imports: [MatDialogModule]
      }
    }).compileComponents();
  });

  const createComponent = (
    dataOverride?: Partial<CodingJobDefinitionDialogData>,
    includeDeriveErrorInManualCoding = false,
    provideValidDefinitionName = true
  ) => {
    (mockWorkspaceSettingsService.getIncludeDeriveErrorInManualCoding as jest.Mock)
      .mockReturnValue(of(includeDeriveErrorInManualCoding));
    TestBed.overrideProvider(MAT_DIALOG_DATA, { useValue: { ...mockData, ...dataOverride } });
    fixture = TestBed.createComponent(CodingJobDefinitionDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    if (
      provideValidDefinitionName &&
      component.data.mode === 'definition' &&
      !component.codingJobForm.get('name')?.value
    ) {
      component.codingJobForm.get('name')?.setValue('Testdefinition', { emitEvent: false });
    }
  };

  afterEach(() => {
    TestBed.inject(SessionRecoveryService).clearAllDrafts();
  });

  it('keeps the latest filter rows and scope when earlier responses arrive last', async () => {
    createComponent();
    const older = new Subject<Variable[]>();
    const newer = new Subject<Variable[]>();
    const oldScope = new Subject<unknown>();
    const newScope = new Subject<unknown>();
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock)
      .mockReturnValueOnce(older).mockReturnValueOnce(newer);
    (mockCodingJobBackendService.getManualCodingScopeSummary as jest.Mock)
      .mockReturnValueOnce(oldScope).mockReturnValueOnce(newScope);

    component.unitNameFilter.set('Unit 1');
    component.applyFilter();
    component.unitNameFilter.set('Unit 2');
    component.applyFilter();
    newer.next([{ ...mockVariables[1] }]); newer.complete();
    const summary = (manualResponseCount: number) => ({
      manualVariableCount: 1,
      manualResponseCount,
      coveredSourceVariableCount: 0,
      coveredSourceResponseCount: 0,
      coveredSourceVariables: []
    });
    newScope.next(summary(5)); newScope.complete();
    older.next([{ ...mockVariables[0] }]); older.complete();
    oldScope.next(summary(10)); oldScope.complete();

    await fixture.whenStable();
    expect(component.dataSource.data.map(variable => variable.unitName)).toEqual(['Unit 2']);
    expect(Reflect.get(component, 'manualCodingScopeSummary')().manualResponseCount).toBe(5);
    expect(older.observed).toBe(false);
    expect(oldScope.observed).toBe(false);
  });

  it('retries failed filters and cancels both requests across a workspace round trip', () => {
    createComponent();
    const variables = new Subject<Variable[]>();
    const scope = new Subject<unknown>();
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockReturnValueOnce(variables);
    (mockCodingJobBackendService.getManualCodingScopeSummary as jest.Mock).mockReturnValueOnce(scope);
    component.loadCodingIncompleteVariables('Unit 1', true);
    variables.error(new Error('offline'));
    scope.error(new Error('offline'));
    expect(component.isLoadingVariableAnalysis()).toBe(false);

    const pendingVariables = new Subject<Variable[]>();
    const pendingScope = new Subject<unknown>();
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockReturnValueOnce(pendingVariables);
    (mockCodingJobBackendService.getManualCodingScopeSummary as jest.Mock).mockReturnValueOnce(pendingScope);
    component.loadCodingIncompleteVariables('Unit 2', true);
    expect(pendingVariables.observed).toBe(true);
    mockAppService.selectedWorkspaceId = 2;
    (mockAppService.selectedWorkspaceId$ as Subject<number>).next(2);
    mockAppService.selectedWorkspaceId = 1;
    (mockAppService.selectedWorkspaceId$ as Subject<number>).next(1);
    expect(pendingVariables.observed).toBe(false);
    expect(pendingScope.observed).toBe(false);
    expect(component.isLoadingVariableAnalysis()).toBe(false);

    component.loadCodingIncompleteVariables('Unit 2', true);
    expect(component.variables()).toHaveLength(mockVariables.length);
  });

  it('cancels a pending filter when returning to preloaded rows', () => {
    createComponent({ preloadedVariables: [{ ...mockVariables[1] }] });
    const pending = new Subject<Variable[]>();
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockReturnValueOnce(pending);
    component.loadCodingIncompleteVariables('Unit 1', true);
    expect(pending.observed).toBe(true);
    component.loadCodingIncompleteVariables();
    expect(pending.observed).toBe(false);
    pending.next([{ ...mockVariables[0] }]);
    expect(component.variables().map(variable => variable.unitName)).toEqual(['Unit 2']);
    expect(component.isLoadingVariableAnalysis()).toBe(false);
  });

  it('cancels both queries on destruction and ignores later responses', () => {
    createComponent();
    const variables = new Subject<Variable[]>();
    const scope = new Subject<unknown>();
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockReturnValueOnce(variables);
    (mockCodingJobBackendService.getManualCodingScopeSummary as jest.Mock).mockReturnValueOnce(scope);
    component.loadCodingIncompleteVariables('Unit 1', true);
    const before = component.variables();
    fixture.destroy();
    expect(variables.observed).toBe(false);
    expect(scope.observed).toBe(false);
    variables.next([{ ...mockVariables[0] }]);
    expect(component.variables()).toBe(before);
    expect(component.isLoadingVariableAnalysis()).toBe(false);
  });

  it('keeps a recovered filter loading after synchronous preloaded rows finish', () => {
    createComponent({ preloadedVariables: cloneVariables() });
    component.unitNameFilter.set('Unit 2');
    const recovery = TestBed.inject(SessionRecoveryService);
    recovery.captureRegisteredDrafts();
    fixture.destroy();

    // The setting arrives after the other recovery dependencies, then accepts
    // preloaded rows synchronously and immediately restores the saved filter.
    const setting = new Subject<boolean>();
    const filteredVariables = new Subject<Variable[]>();
    (mockWorkspaceSettingsService.getIncludeDeriveErrorInManualCoding as jest.Mock).mockReturnValueOnce(setting);
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockReturnValueOnce(filteredVariables);
    fixture = TestBed.createComponent(CodingJobDefinitionDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    setting.next(false);
    setting.complete();

    expect(component.unitNameFilter()).toBe('Unit 2');
    expect(filteredVariables.observed).toBe(true);
    expect(component.isLoadingVariableAnalysis()).toBe(true);
    filteredVariables.next([{ ...mockVariables[1] }]);
    filteredVariables.complete();
    expect(component.isLoadingVariableAnalysis()).toBe(false);
    expect(component.variables().map(variable => variable.unitName)).toEqual(['Unit 2']);
  });

  it('explains why existing job definitions are read-only', () => {
    createComponent({
      isEdit: true,
      mode: 'definition',
      readOnly: true
    });

    expect(fixture.nativeElement.querySelector('.readonly-definition-note')).toBeTruthy();
  });

  it('shows a guided refresh note for editable definitions with existing jobs', () => {
    createComponent({
      isEdit: true,
      mode: 'definition',
      jobDefinitionId: 55,
      createdJobsCount: 2,
      codingJob: {
        id: 55,
        status: 'approved',
        assignedCoders: [1],
        assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
        missingsProfileId: 7,
        maxCodingCases: 5,
        doubleCodingAbsolute: 0,
        doubleCodingPercentage: 0,
        caseOrderingMode: 'continuous'
      } as CodingJob
    });

    expect(component.hasExistingDefinitionJobs).toBe(true);
    expect(fixture.nativeElement.querySelector('.readonly-definition-note')).toBeTruthy();
    expect(component.codingJobForm.get('status')?.disabled).toBe(true);
  });

  it('should initialize form with default values', () => {
    createComponent(undefined, false, false);
    expect(component.codingJobForm).toBeDefined();
    expect(component.codingJobForm.get('name')?.value).toBe('');
    expect(component.codingJobForm.get('description')?.value).toBe('');
    expect(component.codingJobForm.get('name')?.hasError('required')).toBe(true);
    expect(component.codingJobForm.get('durationSeconds')?.value).toBe(1);
    expect(component.codingJobForm.get('caseOrderingMode')?.value).toBe('continuous');
    expect(component.codingJobForm.get('missingsProfileId')?.value).toBe(7);
    expect(component.codingJobForm.get('showScore')?.value).toBe(false);
    expect(component.codingJobForm.get('allowComments')?.value).toBe(true);
  });

  it('validates the definition name length', () => {
    createComponent(undefined, false, false);

    component.codingJobForm.get('name')?.setValue('   ');
    expect(component.codingJobForm.get('name')?.hasError('pattern')).toBe(true);

    component.codingJobForm.get('name')?.setValue('A'.repeat(256));

    expect(component.codingJobForm.get('name')?.hasError('maxlength')).toBe(true);
  });

  it('should initialize an edited definition with its camel-case missings profile id', () => {
    createComponent({
      mode: 'definition',
      isEdit: true,
      codingJob: {
        id: 555,
        missingsProfileId: 9
      } as CodingJob
    });

    expect(component.codingJobForm.get('missingsProfileId')?.value).toBe(9);
  });

  it('should load variables and coders on init', () => {
    createComponent();
    expect(mockCodingJobBackendService.getCodingIncompleteVariables).toHaveBeenCalledWith(
      1,
      undefined,
      undefined,
      undefined,
      undefined
    );
    expect(mockCoderService.getCoders).toHaveBeenCalled();
    expect(component.variables().length).toBe(3);
    expect(component.availableCoders().length).toBe(2);
  });

  it('loads edit availability excluding the current definition and keeps its variables editable', () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock)
      .mockReturnValue(of([
        {
          unitName: 'Unit 1',
          variableId: 'Var 1',
          responseCount: 10,
          availableCases: 0,
          uniqueCasesAfterAggregation: 10
        },
        {
          unitName: 'Unit 2',
          variableId: 'Var 2',
          responseCount: 5,
          availableCases: 0,
          uniqueCasesAfterAggregation: 5
        }
      ]));

    createComponent({
      isEdit: true,
      mode: 'definition',
      jobDefinitionId: 55,
      codingJob: {
        id: 55,
        assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }]
      } as CodingJob
    });

    expect(mockCodingJobBackendService.getCodingIncompleteVariables).toHaveBeenCalledWith(
      1,
      undefined,
      undefined,
      undefined,
      55
    );
    expect(component.isVariableDisabled(component.variables()[0])).toBe(false);
    expect(component.isVariableDisabled(component.variables()[1])).toBe(true);
  });

  it('should apply availability filters correctly', () => {
    createComponent();

    // Default 'all'
    expect(component.dataSource.data.length).toBe(3);

    // Filter 'full' (Unit 1: 10/10)
    // Filter 'full' (Unit 1: 10/10)
    component.availabilityFilter.set('full');
    component.applyAvailabilityFilter();
    expect(component.dataSource.data.length).toBe(1);
    expect(component.dataSource.data[0].unitName).toBe('Unit 1');

    // Filter 'none' (Unit 2: 0/5)
    // Filter 'none' (Unit 2: 0/5)
    component.availabilityFilter.set('none');
    component.applyAvailabilityFilter();
    expect(component.dataSource.data.length).toBe(1);
    expect(component.dataSource.data[0].unitName).toBe('Unit 2');

    // Filter 'partial' (Unit 3: 4/8)
    // Filter 'partial' (Unit 3: 4/8)
    component.availabilityFilter.set('partial');
    component.applyAvailabilityFilter();
    expect(component.dataSource.data.length).toBe(1);
    expect(component.dataSource.data[0].unitName).toBe('Unit 3');
  });

  it('should keep selected variables selected when filters reload variable rows', () => {
    const fullVariables: Variable[] = [
      {
        unitName: 'DLV003', variableId: 'Var A', responseCount: 10, availableCases: 10, uniqueCasesAfterAggregation: 10
      },
      {
        unitName: 'Other Unit', variableId: 'Var B', responseCount: 5, availableCases: 5, uniqueCasesAfterAggregation: 5
      }
    ];
    const filteredVariables = [fullVariables[0]];
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockImplementation(
      (_workspaceId: number, unitNameFilter?: string) => of(
        (unitNameFilter ? filteredVariables : fullVariables).map(variable => ({ ...variable }))
      )
    );
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockReturnValue(of([]));

    createComponent();

    component.unitNameFilter.set('DLV003');
    component.applyFilter();
    const selectedFilteredVariable = component.dataSource.data[0];
    component.selectedVariables().select(selectedFilteredVariable);

    component.clearFilters();

    const reloadedVariable = component.dataSource.data.find(variable => (
      variable.unitName === 'DLV003' && variable.variableId === 'Var A'
    ));

    expect(reloadedVariable).toBeDefined();
    expect(reloadedVariable).not.toBe(selectedFilteredVariable);
    expect(component.selectedVariables().isSelected(reloadedVariable!)).toBe(true);
    expect(component.selectedVariables().selected).toContain(reloadedVariable);
    expect(component.selectedVariables().selected).not.toContain(selectedFilteredVariable);
  });

  it('should subtract existing definition usage from backend availability without repeated subtraction', () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockImplementation(() => of([
      {
        unitName: 'Unit X',
        variableId: 'Var X',
        responseCount: 10,
        availableCases: 6,
        uniqueCasesAfterAggregation: 10
      }
    ]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockImplementation(() => of([]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockImplementation(() => of([
      {
        id: 200,
        assignedVariables: [{ unitName: 'Unit X', variableId: 'Var X', responseCount: 10 }],
        maxCodingCases: 4,
        plannedVariableUsage: { 'Unit X::Var X': 4 }
      }
    ]));

    createComponent();

    expect(component.variables()[0].availableCases).toBe(2);
    component.applyJobDefinitionUsage();
    expect(component.variables()[0].availableCases).toBe(2);
  });

  it('should not subtract DERIVE_ERROR-only planned usage from regular frontend availability', () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockImplementation(() => of([
      {
        unitName: 'Unit X',
        variableId: 'Var X',
        responseCount: 5,
        deriveErrorResponseCount: 3,
        availableCases: 5,
        uniqueCasesAfterAggregation: 5,
        availableCasesWithDeriveError: 8,
        uniqueCasesAfterAggregationWithDeriveError: 8
      }
    ]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockImplementation(() => of([]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockImplementation(() => of([
      {
        id: 200,
        assignedVariables: [{ unitName: 'Unit X', variableId: 'Var X', includeDeriveError: true }],
        maxCodingCases: 3,
        plannedVariableUsage: { 'Unit X::Var X': 3 },
        plannedVariableUsageByStatus: {
          'Unit X::Var X': { regular: 0, deriveError: 3, total: 3 }
        }
      }
    ]));

    createComponent(undefined, true);

    expect(component.variables()[0].availableCases).toBe(5);
    expect(component.variables()[0].availableCasesWithDeriveError).toBe(5);
  });

  it('should not subtract planned usage for definitions with already created jobs', () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockImplementation(() => of([
      {
        unitName: 'Unit X',
        variableId: 'Var X',
        responseCount: 10,
        availableCases: 6,
        uniqueCasesAfterAggregation: 10
      }
    ]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockImplementation(() => of([]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockImplementation(() => of([
      {
        id: 200,
        assignedVariables: [{ unitName: 'Unit X', variableId: 'Var X', responseCount: 10 }],
        maxCodingCases: 4,
        createdJobsCount: 1,
        plannedVariableUsage: { 'Unit X::Var X': 4 }
      }
    ]));

    createComponent();

    expect(component.variables()[0].availableCases).toBe(6);
    component.applyJobDefinitionUsage();
    expect(component.variables()[0].availableCases).toBe(6);
  });

  it('should deselect individual variables if they are covered by a newly selected bundle', () => {
    createComponent();
    // Select Unit 1 individually
    component.selectedVariables().select(mockVariables[0]);
    expect(component.selectedVariables().isSelected(mockVariables[0])).toBe(true);

    // Helper to find the bundle containing Unit 1
    const bundle = component.variableBundles().find(b => b.name === 'Bundle 1');
    expect(bundle).toBeDefined();

    // Toggle bundle selection
    if (bundle) component.toggleBundleSelection(bundle);

    // Should be deselected individually
    expect(component.selectedVariableBundles.isSelected(bundle!)).toBe(true);
    expect(component.selectedVariables().isSelected(mockVariables[0])).toBe(false);
  });

  it('should set double coding mode without toggling the selected value back', () => {
    createComponent();

    component.codingJobForm.patchValue({ doubleCodingAbsolute: 3, doubleCodingPercentage: 25 });
    component.setDoubleCodingMode('percentage');

    expect(component.doubleCodingMode()).toBe('percentage');
    expect(component.codingJobForm.get('doubleCodingAbsolute')?.value).toBe(0);
    expect(component.codingJobForm.get('doubleCodingPercentage')?.value).toBe(25);

    component.setDoubleCodingMode('absolute');

    expect(component.doubleCodingMode()).toBe('absolute');
    expect(component.codingJobForm.get('doubleCodingPercentage')?.value).toBe(0);
  });

  it('should validate double coding limits in the reactive form', () => {
    createComponent();

    component.codingJobForm.patchValue({ doubleCodingAbsolute: -1 });
    expect(component.codingJobForm.get('doubleCodingAbsolute')?.invalid).toBe(true);
    expect(component.codingJobForm.invalid).toBe(true);

    component.codingJobForm.patchValue({ doubleCodingAbsolute: 0 });
    component.setDoubleCodingMode('percentage');
    component.codingJobForm.patchValue({ doubleCodingPercentage: 101 });

    expect(component.codingJobForm.get('doubleCodingPercentage')?.invalid).toBe(true);
    expect(component.codingJobForm.invalid).toBe(true);
  });

  it('should mark invalid fields as touched instead of submitting', async () => {
    createComponent();

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(mockVariables[0]);
    component.codingJobForm.patchValue({ durationSeconds: 0 });

    await component.onSubmit();

    expect(component.codingJobForm.get('durationSeconds')?.touched).toBe(true);
    expect(mockCodingJobBackendService.createJobDefinition).not.toHaveBeenCalled();
  });

  it('should count planned coding jobs using selected items and coders', () => {
    createComponent();
    const bundle = component.variableBundles().find(b => b.name === 'Bundle 1');
    expect(bundle).toBeDefined();

    component.selectedCoders.select(mockCoders[0]);
    component.selectedCoders.select(mockCoders[1]);
    component.selectedVariableBundles.select(bundle!);

    expect(component.getCodingJobCount()).toBe(2);

    component.selectedVariables().select(mockVariables[0]);

    expect(component.getCodingJobCount()).toBe(4);
  });

  it('should distinguish selected effective cases from cases available for new jobs', () => {
    createComponent();

    const unit2 = component.variables().find(variable => variable.unitName === 'Unit 2');
    const unit3 = component.variables().find(variable => variable.unitName === 'Unit 3');
    expect(unit2).toBeDefined();
    expect(unit3).toBeDefined();

    component.selectedVariables().select(unit2!, unit3!);

    expect(component.getSelectedEffectiveCodingCases()).toBe(13);
    expect(component.getDistributableCodingCasesBeforeLimit()).toBe(4);
    expect(component.getUnavailableSelectedCodingCases()).toBe(9);
    expect(component.getTotalCodingCases()).toBe(4);

    component.codingJobForm.patchValue({ maxCodingCases: 3 });

    expect(component.getMaxCasesLimitReduction()).toBe(1);
    expect(component.getTotalCodingCases()).toBe(3);
  });

  it('should ignore duplicate definition submits while saving', () => {
    createComponent();
    const saveSubject = new Subject<unknown>();
    (mockCodingJobBackendService.createJobDefinition as jest.Mock).mockReturnValue(saveSubject.asObservable());

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(mockVariables[0]);

    component.onSubmit();
    component.onSubmit();

    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledTimes(1);
    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      distributionSeed: expect.stringMatching(/^job-definition:1:/),
      showScore: false,
      allowComments: true,
      suppressGeneralInstructions: false
    }));
  });

  it('should send selected coder capacity configs when creating a definition', async () => {
    createComponent();
    (mockCodingJobBackendService.createJobDefinition as jest.Mock).mockReturnValue(of({ id: 123 }));

    const coder = component.availableCoders()[0];
    component.selectedCoders.select(coder);
    component.updateCoderCapacityPercent(coder, 50);
    component.selectedVariables().select(mockVariables[0]);

    await component.onSubmit();

    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      assignedCoders: [1],
      assignedCoderConfigs: [{ coderId: 1, capacityPercent: 50 }]
    }));
  });

  it('saves display-only definition updates directly when coding jobs exist', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      createComponent({
        isEdit: true,
        mode: 'definition',
        jobDefinitionId: 55,
        createdJobsCount: 2,
        codingJob: {
          id: 55,
          status: 'approved',
          assignedCoders: [1],
          assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
          missingsProfileId: 7,
          maxCodingCases: 5,
          doubleCodingAbsolute: 0,
          doubleCodingPercentage: 0,
          caseOrderingMode: 'continuous',
          showScore: false,
          allowComments: true,
          suppressGeneralInstructions: false
        } as CodingJob
      });
      (mockCodingJobBackendService.updateJobDefinition as jest.Mock).mockReturnValue(of({ id: 55 }));

      component.codingJobForm.patchValue({
        name: '  Neuer Anzeigename  ',
        description: '   ',
        showScore: true
      });
      component.onSubmit();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockCodingJobBackendService.updateJobDefinition).toHaveBeenCalledWith(
        1,
        55,
        expect.objectContaining({
          name: 'Neuer Anzeigename',
          description: null,
          showScore: true
        })
      );
      expect(mockCodingJobBackendService.updateJobDefinition).toHaveBeenCalledWith(
        1,
        55,
        expect.not.objectContaining({
          maxCodingCases: expect.anything(),
          assignedVariables: expect.anything()
        })
      );
      expect(mockCodingJobBackendService.previewJobDefinitionUpdateRefresh).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('previews and applies distribution-relevant definition updates when coding jobs exist', async () => {
    const preview = {
      jobDefinitionId: 55,
      existingJobsCount: 2,
      staleJobsCount: 1,
      existingCases: 5,
      plannedCases: 4,
      retainedCases: 4,
      addedCases: 0,
      removedCases: 1,
      addedCodingTasks: 0,
      removedCodingTasks: 1,
      canApply: true
    };
    createComponent({
      isEdit: true,
      mode: 'definition',
      jobDefinitionId: 55,
      createdJobsCount: 2,
      codingJob: {
        id: 55,
        status: 'approved',
        assignedCoders: [1],
        assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
        missingsProfileId: 7,
        maxCodingCases: 5,
        doubleCodingAbsolute: 0,
        doubleCodingPercentage: 0,
        caseOrderingMode: 'continuous',
        showScore: false,
        allowComments: true,
        suppressGeneralInstructions: false
      } as CodingJob
    });
    (mockCodingJobBackendService.previewJobDefinitionUpdateRefresh as jest.Mock)
      .mockReturnValue(of(preview));
    (mockCodingJobBackendService.applyJobDefinitionUpdateRefresh as jest.Mock)
      .mockReturnValue(of({
        success: true,
        message: 'updated',
        preview,
        jobsCreated: 2
      }));
    (mockMatDialog.open as jest.Mock).mockReturnValue({
      afterClosed: () => of(true)
    });

    component.codingJobForm.patchValue({ maxCodingCases: 4 });
    await component.onSubmit();

    expect(mockCodingJobBackendService.previewJobDefinitionUpdateRefresh).toHaveBeenCalledWith(
      1,
      55,
      expect.objectContaining({
        maxCodingCases: 4
      })
    );
    expect(mockCodingJobBackendService.applyJobDefinitionUpdateRefresh).toHaveBeenCalledWith(
      1,
      55,
      expect.objectContaining({
        maxCodingCases: 4
      })
    );
    expect(mockCodingJobBackendService.updateJobDefinition).not.toHaveBeenCalled();
  });

  it('should include DERIVE_ERROR opt-in only for selected definition variables', async () => {
    createComponent(undefined, true);
    (mockCodingJobBackendService.createJobDefinition as jest.Mock).mockReturnValue(of({ id: 123 }));

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(mockVariables[0]);
    component.setDeriveErrorIncluded(mockVariables[0], true);

    await component.onSubmit();

    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      assignedVariables: [{
        unitName: 'Unit 1',
        variableId: 'Var 1',
        includeDeriveError: true
      }]
    }));
  });

  it('preserves the Space default of the nested DERIVE_ERROR checkbox', async () => {
    TestBed.overrideProvider(MAT_TABS_CONFIG, { useValue: { animationDuration: '0ms' } });
    createComponent(undefined, true);
    component.selectedVariables().select(mockVariables[0]);
    const tabs = await TestbedHarnessEnvironment.loader(fixture).getHarness(MatTabGroupHarness);
    await tabs.selectTab({ label: 'Einzelne Variablen' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const checkbox = fixture.nativeElement.querySelector('.derive-error-option input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    expect(checkbox.disabled).toBe(false);
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    checkbox.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(component.isVariableSelected(mockVariables[0])).toBe(true);
    checkbox.click();
    await fixture.whenStable();
    expect(component.isDeriveErrorIncluded(component.variables()[0])).toBe(true);
  });

  it('should show the DERIVE_ERROR opt-in only for variables with DERIVE_ERROR responses', () => {
    createComponent(undefined, true);

    expect(component.hasDeriveErrorResponses(component.variables()[0])).toBe(true);
    expect(component.hasDeriveErrorResponses(component.variables()[1])).toBe(false);
    expect(component.dataSource.data.filter(variable => component.hasDeriveErrorResponses(variable))).toHaveLength(1);
  });

  it('should not enable DERIVE_ERROR opt-in for variables without DERIVE_ERROR responses', () => {
    createComponent(undefined, true);

    component.setDeriveErrorIncluded(component.variables()[1], true);

    expect(component.variables()[1].includeDeriveError).toBe(false);
  });

  it('should allow DERIVE_ERROR-only variables when the workspace opt-in is enabled', async () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock)
      .mockReturnValue(of([
        {
          unitName: 'Unit D',
          variableId: 'Var D',
          responseCount: 0,
          deriveErrorResponseCount: 3,
          availableCases: 0,
          uniqueCasesAfterAggregation: 0,
          availableCasesWithDeriveError: 3,
          uniqueCasesAfterAggregationWithDeriveError: 3
        }
      ]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockReturnValue(of([]));
    (mockCodingJobBackendService.createJobDefinition as jest.Mock).mockReturnValue(of({ id: 123 }));

    createComponent(undefined, true);
    const variable = component.variables()[0];

    expect(component.isVariableDisabled(variable)).toBe(false);

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(variable);
    component.setDeriveErrorIncluded(variable, true);

    expect(component.getAvailabilityText(component.variables()[0])).toBe('3/3');
    expect(component.getTotalCodingCases()).toBe(3);

    await component.onSubmit();

    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      assignedVariables: [{
        unitName: 'Unit D',
        variableId: 'Var D',
        includeDeriveError: true
      }]
    }));
  });

  it('should not master-select DERIVE_ERROR-only variables before explicit opt-in', () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock)
      .mockReturnValue(of([
        {
          unitName: 'Unit R',
          variableId: 'Var R',
          responseCount: 4,
          deriveErrorResponseCount: 0,
          availableCases: 4,
          uniqueCasesAfterAggregation: 4
        },
        {
          unitName: 'Unit D',
          variableId: 'Var D',
          responseCount: 0,
          deriveErrorResponseCount: 3,
          availableCases: 0,
          uniqueCasesAfterAggregation: 0,
          availableCasesWithDeriveError: 3,
          uniqueCasesAfterAggregationWithDeriveError: 3
        }
      ]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockReturnValue(of([]));

    createComponent(undefined, true);

    const regularVariable = component.variables().find(variable => variable.unitName === 'Unit R');
    const deriveOnlyVariable = component.variables().find(variable => variable.unitName === 'Unit D');

    expect(regularVariable).toBeDefined();
    expect(deriveOnlyVariable).toBeDefined();
    expect(component.isVariableDisabled(deriveOnlyVariable!)).toBe(false);

    component.masterToggle();

    expect(component.selectedVariables().isSelected(regularVariable!)).toBe(true);
    expect(component.selectedVariables().isSelected(deriveOnlyVariable!)).toBe(false);
    expect(component.isAllSelected()).toBe(true);
  });

  it.each(['definition', 'job'] as const)('enables every %s action only with both required selections', mode => {
    createComponent({ mode });
    const disabled = () => {
      fixture.detectChanges();
      const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.dialog-actions button[color="primary"]');
      return Array.from(buttons, button => button.disabled);
    };
    const expected = (value: boolean) => (mode === 'definition' ? [value, value] : [value]);
    expect(disabled()).toEqual(expected(true));
    component.selectedCoders.select(mockCoders[0]);
    expect(disabled()).toEqual(expected(true));
    component.selectedVariables().select(mockVariables[0]);
    expect(disabled()).toEqual(expected(false));
    component.selectedCoders.clear();
    expect(disabled()).toEqual(expected(true));
  });

  it.each(['onSubmit', 'onSubmitForReview'] as const)('uses the same selection checks in %s', async action => {
    createComponent();
    await component[action]();
    expect(mockSnackBar.open).toHaveBeenLastCalledWith(
      'coding-job-definition-dialog.validation.coder-required', 'common.close', { duration: 5000 }
    );
    component.selectedCoders.select(mockCoders[0]);
    await component[action]();
    expect(mockSnackBar.open).toHaveBeenLastCalledWith(
      'coding-job-definition-dialog.validation.variable-or-bundle-required', 'common.close', { duration: 5000 }
    );
    expect(mockCodingJobBackendService.createJobDefinition).not.toHaveBeenCalled();
  });

  it('should not submit DERIVE_ERROR-only variables before explicit opt-in', async () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock)
      .mockReturnValue(of([
        {
          unitName: 'Unit D',
          variableId: 'Var D',
          responseCount: 0,
          deriveErrorResponseCount: 3,
          availableCases: 0,
          uniqueCasesAfterAggregation: 0,
          availableCasesWithDeriveError: 3,
          uniqueCasesAfterAggregationWithDeriveError: 3
        }
      ]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockReturnValue(of([]));

    createComponent(undefined, true);

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(component.variables()[0]);

    await component.onSubmit();

    expect(mockCodingJobBackendService.createJobDefinition).not.toHaveBeenCalled();
    expect(mockSnackBar.open).toHaveBeenCalledWith(
      'coding-job-definition-dialog.validation.derive-error-required',
      'common.close',
      { duration: 5000 }
    );
  });

  it('should not submit DERIVE_ERROR-only variables for review before explicit opt-in', () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock)
      .mockReturnValue(of([
        {
          unitName: 'Unit D',
          variableId: 'Var D',
          responseCount: 0,
          deriveErrorResponseCount: 3,
          availableCases: 0,
          uniqueCasesAfterAggregation: 0,
          availableCasesWithDeriveError: 3,
          uniqueCasesAfterAggregationWithDeriveError: 3
        }
      ]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockReturnValue(of([]));

    createComponent(undefined, true);

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(component.variables()[0]);

    component.onSubmitForReview();

    expect(mockCodingJobBackendService.createJobDefinition).not.toHaveBeenCalled();
    expect(mockSnackBar.open).toHaveBeenCalledWith(
      'coding-job-definition-dialog.validation.derive-error-required',
      'common.close',
      { duration: 5000 }
    );
  });

  it('should send the selected missings profile when creating a definition', async () => {
    createComponent();
    (mockCodingJobBackendService.createJobDefinition as jest.Mock).mockReturnValue(of({ id: 123 }));

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(mockVariables[0]);
    component.codingJobForm.patchValue({
      name: '  Lesen Klasse 4  ',
      description: '  Erste Erhebung  ',
      missingsProfileId: 9
    });

    await component.onSubmit();

    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      name: 'Lesen Klasse 4',
      description: 'Erste Erhebung',
      missingsProfileId: 9
    }));
  });

  describe('Mode: Job (Create/Edit)', () => {
    it('should create the coding job with its coder and retry key', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        createComponent({ mode: 'job', isEdit: false });

        component.selectedCoders.select(mockCoders[0]);
        component.selectedVariables().select(mockVariables[0]); // Only 1 variable

        const mockCreatedJob = { id: 101, name: 'New Job' };
        (mockCodingJobBackendService.createCodingJob as jest.Mock).mockReturnValue(of(mockCreatedJob));

        component.onSubmit();
        await jest.advanceTimersByTimeAsync(0);

        expect(mockCodingJobBackendService.createCodingJob).toHaveBeenCalledWith(1, expect.objectContaining({
          workspace_id: 1,
          name: '',
          status: 'pending',
          assignedCoders: [1],
          variables: [mockVariables[0]]
        }), expect.any(String));
        expect(mockCodingJobService.assignCoder).not.toHaveBeenCalled();
        expect(mockDialogRef.close).toHaveBeenCalledWith(expect.objectContaining({ id: 101 }));
      } finally {
        jest.useRealTimers();
      }
    });

    it('should submit edit calling updateCodingJob and assignCoder', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const existingJob: Partial<CodingJob> = {
          id: 202, name: 'Edit Job', variables: [], assignedCoders: []
        };
        createComponent({ mode: 'job', isEdit: true, codingJob: existingJob as CodingJob });

        component.selectedCoders.select(mockCoders[1]); // Change coder
        component.selectedVariables().select(mockVariables[0]);

        (mockCodingJobBackendService.updateCodingJob as jest.Mock).mockReturnValue(of(existingJob));

        component.onSubmit();
        await jest.advanceTimersByTimeAsync(0);

        expect(mockCodingJobBackendService.updateCodingJob).toHaveBeenCalledWith(
          1,
          202,
          expect.objectContaining({ assignedCoders: [2] })
        );
        expect(mockCodingJobService.assignCoder).toHaveBeenCalledWith(202, 2);
        expect(mockDialogRef.close).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('should allow editing a job when its assigned variables are not in the current incomplete list', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockReturnValue(of([]));
        (mockCoderService.getCodersByJobId as jest.Mock).mockReturnValue(of([mockCoders[0]]));
        const existingJob: Partial<CodingJob> = {
          id: 303,
          name: 'Existing Job',
          assignedCoders: [1],
          assignedVariables: [{ unitName: 'Finished Unit', variableId: 'Finished Var' }]
        };
        createComponent({ mode: 'job', isEdit: true, codingJob: existingJob as CodingJob });

        (mockCodingJobBackendService.updateCodingJob as jest.Mock).mockReturnValue(of(existingJob));

        component.onSubmit();
        await jest.advanceTimersByTimeAsync(0);

        expect(mockCodingJobBackendService.updateCodingJob).toHaveBeenCalledWith(
          1,
          303,
          expect.objectContaining({ assignedCoders: [1] })
        );
        expect(mockSnackBar.open).not.toHaveBeenCalledWith(
          'coding-job-definition-dialog.validation.variable-or-bundle-required',
          'common.close',
          expect.anything()
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('should update definition when in definition mode and editing', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        createComponent({ mode: 'definition', isEdit: true, jobDefinitionId: 555 });
        component.selectedCoders.select(mockCoders[0]);
        component.selectedVariables().select(mockVariables[0]);
        component.codingJobForm.patchValue({
          showScore: true,
          allowComments: false,
          suppressGeneralInstructions: true
        });

        (mockCodingJobBackendService.updateJobDefinition as jest.Mock).mockReturnValue(of({ id: 555 }));

        component.onSubmit();
        await jest.advanceTimersByTimeAsync(0);

        const updatePayload = (mockCodingJobBackendService.updateJobDefinition as jest.Mock).mock.calls[0][2];
        expect(mockCodingJobBackendService.updateJobDefinition).toHaveBeenCalledWith(1, 555, expect.objectContaining({
          showScore: true,
          allowComments: false,
          suppressGeneralInstructions: true,
          missingsProfileId: 7
        }));
        expect(updatePayload).not.toHaveProperty('distributionSeed');
        expect(mockDialogRef.close).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe.each([false, true])('job save feedback (edit: %s)', isEdit => {
    const existingJob: CodingJob = {
      id: 202,
      workspace_id: 1,
      name: 'Existing job',
      status: 'pending',
      created_at: new Date('2026-01-01'),
      updated_at: new Date('2026-01-02')
    };

    const prepareSave = () => {
      createComponent({ mode: 'job', isEdit, codingJob: isEdit ? existingJob : undefined });
      component.selectedVariables().select(mockVariables[0]);
      component.selectedCoders.select(mockCoders[0]);
      return (isEdit ? mockCodingJobBackendService.updateCodingJob : mockCodingJobBackendService.createCodingJob) as jest.Mock;
    };

    it('waits for assignments, prevents duplicate writes and retains success feedback', async () => {
      const write = prepareSave();
      const saved = new Subject<CodingJob>();
      const assigned = new Subject<CodingJob>();
      write.mockReturnValue(saved);
      (mockCodingJobService.assignCoder as jest.Mock).mockReturnValue(assigned);

      await component.onSubmit();
      await component.onSubmit();
      expect(write).toHaveBeenCalledTimes(1);
      expect(component.isSaving()).toBe(true);
      expect(mockCodingJobService.assignCoder).not.toHaveBeenCalled();
      const payload = write.mock.calls[0][isEdit ? 2 : 1];
      expect(payload).toEqual(expect.objectContaining({
        id: isEdit ? 202 : 0,
        assignedCoders: [1],
        assignedVariables: [mockVariables[0]],
        variables: [mockVariables[0]],
        showScore: true,
        allowComments: true,
        suppressGeneralInstructions: false
      }));
      if (isEdit) expect(payload.created_at).toBe(existingJob.created_at);

      const result = { ...existingJob, assignedCoders: [1] };
      saved.next(isEdit ? existingJob : result);
      saved.complete();
      if (isEdit) {
        expect(component.isSaving()).toBe(true);
        expect(mockDialogRef.close).not.toHaveBeenCalled();
        assigned.next(result);
        assigned.complete();
      } else {
        expect(mockCodingJobService.assignCoder).not.toHaveBeenCalled();
      }
      expect(component.isSaving()).toBe(false);
      expect(mockDialogRef.close).toHaveBeenCalledTimes(1);
      expect(mockDialogRef.close).toHaveBeenCalledWith(result);
      expect(mockSnackBar.open).toHaveBeenCalledWith(
        `coding-job-definition-dialog.snackbars.job-${isEdit ? 'updated' : 'created'}-success`,
        'common.close',
        { duration: 3000 }
      );
    });

    it('keeps a failed job write open for retry and retains the write-error feedback', async () => {
      const write = prepareSave();
      write.mockReturnValue(throwError(() => new Error('Write failed')));
      await component.onSubmit();
      expect(component.isSaving()).toBe(false);
      expect(mockDialogRef.close).not.toHaveBeenCalled();
      expect(mockCodingJobService.assignCoder).not.toHaveBeenCalled();
      expect(mockSnackBar.open).toHaveBeenCalledWith(
        `coding-job-definition-dialog.snackbars.error-${isEdit ? 'updating' : 'creating'}-job`,
        'common.close',
        { duration: 5000 }
      );
      expect(mockTranslateService.instant).toHaveBeenCalledWith(
        `coding-job-definition-dialog.snackbars.error-${isEdit ? 'updating' : 'creating'}-job`,
        { error: 'Write failed' }
      );

      write.mockReturnValue(of(existingJob));
      await component.onSubmit();
      expect(write).toHaveBeenCalledTimes(2);
      if (!isEdit) {
        expect(write.mock.calls[0][2]).toMatch(/^[a-f0-9-]{36}$/);
        expect(write.mock.calls[1][2]).toBe(write.mock.calls[0][2]);
      }
      expect(mockDialogRef.close).toHaveBeenCalledTimes(1);
    });

    if (!isEdit) {
      it.each([
        { status: 400 },
        { status: 409, error: { code: 'CODING_JOB_WORKSPACE_BUSY' } }
      ])('allows correcting inputs after a definitive first rejection (%j)', async rejection => {
        const write = prepareSave();
        write.mockReturnValueOnce(throwError(() => rejection)).mockReturnValue(of(existingJob));
        await component.onSubmit();
        component.codingJobForm.patchValue({ allowComments: false });
        await component.onSubmit();

        expect(write).toHaveBeenCalledTimes(2);
        expect(write.mock.calls[1][1].allowComments).toBe(false);
        expect(write.mock.calls[1][2]).not.toBe(write.mock.calls[0][2]);
        expect(mockDialogRef.close).toHaveBeenCalledWith(existingJob);
      });

      it('keeps the original attempt after a lost response is followed by a busy retry', async () => {
        const write = prepareSave();
        write.mockReturnValueOnce(throwError(() => new Error('HTTP response lost')))
          .mockReturnValueOnce(throwError(() => ({ status: 409, error: { code: 'CODING_JOB_WORKSPACE_BUSY' } })))
          .mockReturnValue(of(existingJob));
        await component.onSubmit();
        await component.onSubmit();
        component.codingJobForm.patchValue({ allowComments: false });
        await component.onSubmit();

        expect(write).toHaveBeenCalledTimes(2);
        expect(write.mock.calls[1][2]).toBe(write.mock.calls[0][2]);
        expect(component.isSaving()).toBe(false);
        expect(mockDialogRef.close).not.toHaveBeenCalled();
      });

      it.each(['maxCodingCases', 'showScore', 'coder', 'variable', 'additional coder', 'additional variable'] as const)(
        'rejects changed %s after a committed creation loses its HTTP response, then recovers the original job',
        async field => {
          const write = prepareSave();
          let committedJob: CodingJob | undefined;
          write.mockImplementation((_workspaceId: number, payload: CodingJob) => {
            committedJob ??= { ...payload, id: 202 };
            return throwError(() => new Error('HTTP response lost after commit'));
          });
          await component.onSubmit();
          const originalPayload = write.mock.calls[0][1] as CodingJob;
          const originalRequestId = write.mock.calls[0][2];
          expect(committedJob?.id).toBe(202);

          if (field === 'maxCodingCases') component.codingJobForm.patchValue({ maxCodingCases: 2 });
          if (field === 'showScore') component.codingJobForm.patchValue({ showScore: !originalPayload.showScore });
          if (field === 'coder') {
            component.selectedCoders.clear();
            component.selectedCoders.select(mockCoders[1]);
          }
          if (field === 'variable') {
            component.selectedVariables().clear();
            component.selectedVariables().select(mockVariables[1]);
          }
          if (field === 'additional coder') component.selectedCoders.select(mockCoders[1]);
          if (field === 'additional variable') component.selectedVariables().select(mockVariables[2]);
          write.mockReturnValue(of(committedJob));
          await component.onSubmit();

          expect(write).toHaveBeenCalledTimes(1);
          expect(mockMatDialog.open).not.toHaveBeenCalled();
          expect(mockDistributedCodingService.createDistributedCodingJobs).not.toHaveBeenCalled();
          expect(component.isSaving()).toBe(false);
          expect(mockDialogRef.close).not.toHaveBeenCalled();
          expect(mockSnackBar.open).toHaveBeenLastCalledWith(
            'coding-job-definition-dialog.snackbars.job-creation-inputs-changed',
            'common.close',
            { duration: 10000 }
          );
          expect(mockCodingJobService.assignCoder).not.toHaveBeenCalled();

          component.codingJobForm.patchValue({
            maxCodingCases: originalPayload.maxCodingCases ?? null, showScore: originalPayload.showScore
          });
          component.selectedCoders.clear();
          component.selectedCoders.select(mockCoders[0]);
          component.selectedVariables().clear();
          component.selectedVariables().select(mockVariables[0]);
          await component.onSubmit();

          expect(write).toHaveBeenCalledTimes(2);
          expect(write.mock.calls[1][2]).toBe(originalRequestId);
          expect(mockDialogRef.close).toHaveBeenCalledWith(committedJob);
        }
      );
    }

    if (isEdit) {
      it('retains the saved job and partial-failure feedback if coder assignment fails', async () => {
        prepareSave().mockReturnValue(of(existingJob));
        (mockCodingJobService.assignCoder as jest.Mock).mockReturnValue(throwError(() => new Error('Assignment failed')));
        await component.onSubmit();
        expect(component.isSaving()).toBe(false);
        expect(mockDialogRef.close).toHaveBeenCalledWith({ ...existingJob, assignedCoders: [1] });
        expect(mockSnackBar.open).toHaveBeenCalledWith(
          `coding-job-definition-dialog.snackbars.job-${isEdit ? 'updated' : 'created'}-coder-failed`,
          'common.close',
          { duration: 5000 }
        );
      });
    }

    it.each(isEdit ? ['write', 'assignment'] : ['write'])('cancels a pending %s when the dialog is destroyed', async phase => {
      const write = prepareSave();
      const pending = new Subject<CodingJob>();
      write.mockReturnValue(phase === 'write' ? pending : of(existingJob));
      (mockCodingJobService.assignCoder as jest.Mock).mockReturnValue(pending);
      await component.onSubmit();
      expect(pending.observed).toBe(true);
      fixture.destroy();
      expect(pending.observed).toBe(false);
      pending.next(existingJob);
      pending.complete();
      expect(mockDialogRef.close).not.toHaveBeenCalled();
      expect(mockSnackBar.open).not.toHaveBeenCalled();
      if (phase === 'write') expect(mockCodingJobService.assignCoder).not.toHaveBeenCalled();
    });
  });

  it('should not load coders by job id when editing a definition and should keep assigned coder selection', () => {
    const definitionAsCodingJob = {
      id: 555,
      assignedCoders: [1],
      assignedCoderConfigs: [{ coderId: 1, capacityPercent: 50 }]
    } as Partial<CodingJob>;

    createComponent({
      mode: 'definition',
      isEdit: true,
      jobDefinitionId: 555,
      codingJob: definitionAsCodingJob as CodingJob
    }, true);

    expect(mockCoderService.getCodersByJobId).not.toHaveBeenCalled();
    expect(component.selectedCoders.selected.map(coder => coder.id)).toEqual([1]);
    expect(component.selectedCoders.selected[0].capacityPercent).toBe(50);
  });

  it('should preserve edited coder capacity configs when updating a definition', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      const definitionAsCodingJob = {
        id: 555,
        assignedCoders: [1],
        assignedCoderConfigs: [{ coderId: 1, capacityPercent: 50 }]
      } as Partial<CodingJob>;

      createComponent({
        mode: 'definition',
        isEdit: true,
        jobDefinitionId: 555,
        codingJob: definitionAsCodingJob as CodingJob
      }, true);

      component.selectedVariables().select(mockVariables[0]);
      component.updateCoderCapacityPercent(component.selectedCoders.selected[0], 150);
      (mockCodingJobBackendService.updateJobDefinition as jest.Mock).mockReturnValue(of({ id: 555 }));

      component.onSubmit();
      await jest.advanceTimersByTimeAsync(0);

      expect(mockCodingJobBackendService.updateJobDefinition).toHaveBeenCalledWith(1, 555, expect.objectContaining({
        assignedCoders: [1],
        assignedCoderConfigs: [{ coderId: 1, capacityPercent: 150 }]
      }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('should restore the DERIVE_ERROR opt-in when editing a definition', () => {
    const definitionAsCodingJob = {
      id: 555,
      assignedVariables: [{
        unitName: 'Unit 1',
        variableId: 'Var 1',
        includeDeriveError: true
      }]
    } as Partial<CodingJob>;

    createComponent({
      mode: 'definition',
      isEdit: true,
      jobDefinitionId: 555,
      codingJob: definitionAsCodingJob as CodingJob
    }, true);

    const restoredVariable = component.variables().find(variable => variable.unitName === 'Unit 1' && variable.variableId === 'Var 1');

    expect(restoredVariable).toBeDefined();
    expect(component.selectedVariables().selected).toContain(restoredVariable);
    expect(restoredVariable?.includeDeriveError).toBe(true);
  });

  it('should restore DERIVE_ERROR opt-ins for selected bundle variables when editing a definition', () => {
    const definitionAsCodingJob = {
      id: 555,
      assignedVariableBundles: [{
        id: 1,
        name: 'Bundle 1',
        variables: [{
          unitName: 'Unit 1',
          variableId: 'Var 1',
          includeDeriveError: true
        }]
      }]
    } as Partial<CodingJob>;

    createComponent({
      mode: 'definition',
      isEdit: true,
      jobDefinitionId: 555,
      codingJob: definitionAsCodingJob as CodingJob
    }, true);

    const restoredBundle = component.selectedVariableBundles.selected.find(bundle => bundle.id === 1);
    const restoredVariable = restoredBundle?.variables.find(variable => (
      variable.unitName === 'Unit 1' &&
      variable.variableId === 'Var 1'
    ));

    expect(restoredBundle).toBeDefined();
    expect(restoredVariable?.includeDeriveError).toBe(true);
  });

  it('should not restore the DERIVE_ERROR opt-in when the workspace setting is disabled', () => {
    const definitionAsCodingJob = {
      id: 555,
      assignedVariables: [{
        unitName: 'Unit 1',
        variableId: 'Var 1',
        includeDeriveError: true
      }]
    } as Partial<CodingJob>;

    createComponent({
      mode: 'definition',
      isEdit: true,
      jobDefinitionId: 555,
      codingJob: definitionAsCodingJob as CodingJob
    });

    const restoredVariable = component.variables().find(variable => variable.unitName === 'Unit 1' && variable.variableId === 'Var 1');

    expect(restoredVariable).toBeDefined();
    expect(component.selectedVariables().selected).toContain(restoredVariable);
    expect(restoredVariable?.includeDeriveError).toBe(false);
  });

  it('should open locked definitions read-only without submitting changes', async () => {
    const definitionAsCodingJob = {
      id: 555,
      assignedCoders: [1],
      assignedVariables: [{
        unitName: 'Unit 1',
        variableId: 'Var 1',
        availableCases: 10
      }],
      durationSeconds: 60,
      maxCodingCases: 5,
      doubleCodingAbsolute: 2,
      status: 'approved'
    } as Partial<CodingJob>;

    createComponent({
      mode: 'definition',
      isEdit: true,
      jobDefinitionId: 555,
      readOnly: true,
      codingJob: definitionAsCodingJob as CodingJob
    });

    expect(component.isReadOnly).toBe(true);
    expect(component.codingJobForm.disabled).toBe(true);
    expect(component.getTotalCodingCases()).toBe(5);
    expect(component.selectedCoders.selected.map(coder => coder.id)).toEqual([1]);

    component.masterCoderToggle();
    component.setDoubleCodingMode('percentage');
    await component.onSubmit();

    expect(component.selectedCoders.selected.map(coder => coder.id)).toEqual([1]);
    expect(component.doubleCodingMode()).toBe('absolute');
    expect(mockCodingJobBackendService.updateJobDefinition).not.toHaveBeenCalled();
    expect(mockDialogRef.close).toHaveBeenCalled();
  });

  describe('Bulk Creation', () => {
    it('should open bulk creation dialog when mode=job and >1 variables selected', async () => {
      createComponent({ mode: 'job', isEdit: false });

      // Select 2 variables
      component.selectedCoders.select({ ...mockCoders[0], capacityPercent: 999 });
      component.selectedVariables().select(mockVariables[0]);
      component.selectedVariables().select(mockVariables[2]);
      component.codingJobForm.patchValue({
        caseOrderingMode: 'alternating',
        maxCodingCases: 3
      });

      const mockBulkResult = { confirmed: true, jobs: [] };
      const dialogRefMock = {
        afterClosed: () => of(mockBulkResult)
      };
      (mockMatDialog.open as jest.Mock).mockReturnValue(dialogRefMock);
      (mockDistributedCodingService.createDistributedCodingJobs as jest.Mock).mockReturnValue(of({ success: true, jobs: [] }));

      await component.onSubmit();

      expect(mockMatDialog.open).toHaveBeenCalled();
      expect((mockMatDialog.open as jest.Mock).mock.calls[0][1].data).toMatchObject({
        caseOrderingMode: 'alternating',
        maxCodingCases: 3,
        selectedCoders: [
          expect.objectContaining({ id: 1, capacityPercent: 300 })
        ]
      });
      expect(mockDistributedCodingService.createDistributedCodingJobs).toHaveBeenCalled();
      expect((mockDistributedCodingService.createDistributedCodingJobs as jest.Mock).mock.calls[0][2]).toEqual([
        expect.objectContaining({ id: 1, capacityPercent: 300 })
      ]);
      expect(mockDialogRef.close).toHaveBeenCalledWith(expect.objectContaining({ bulkJobCreation: true }));
    });

    it('should open bulk creation dialog when one variable has multiple coders selected', async () => {
      createComponent({ mode: 'job', isEdit: false });

      component.selectedCoders.select(mockCoders[0], mockCoders[1]);
      component.selectedVariables().select(mockVariables[0]);

      const dialogRefMock = {
        afterClosed: () => of({
          confirmed: true,
          showScore: false,
          allowComments: true,
          suppressGeneralInstructions: false
        })
      };
      (mockMatDialog.open as jest.Mock).mockReturnValue(dialogRefMock);
      (mockDistributedCodingService.createDistributedCodingJobs as jest.Mock).mockReturnValue(of({
        success: true,
        doubleCodingInfo: {},
        distributionByCoderId: {},
        jobs: []
      }));

      await component.onSubmit();

      expect(mockMatDialog.open).toHaveBeenCalled();
      expect(mockCodingJobBackendService.createCodingJob).not.toHaveBeenCalled();
      const createCall = (mockDistributedCodingService.createDistributedCodingJobs as jest.Mock).mock.calls[0];
      expect(createCall[0]).toBe(1);
      expect(createCall[1]).toEqual([mockVariables[0]]);
      expect(createCall[2]).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 1 }),
        expect.objectContaining({ id: 2 })
      ]));
      expect(createCall[5]).toEqual([]);
    });

    it('should open bulk creation dialog when a bundle has multiple coders selected', async () => {
      createComponent({ mode: 'job', isEdit: false });

      const bundle = component.variableBundles().find(b => b.name === 'Bundle 1');
      expect(bundle).toBeDefined();

      component.selectedCoders.select(mockCoders[0], mockCoders[1]);
      component.selectedVariableBundles.select(bundle!);

      const dialogRefMock = {
        afterClosed: () => of({
          confirmed: true,
          showScore: false,
          allowComments: true,
          suppressGeneralInstructions: false
        })
      };
      (mockMatDialog.open as jest.Mock).mockReturnValue(dialogRefMock);
      (mockDistributedCodingService.createDistributedCodingJobs as jest.Mock).mockReturnValue(of({
        success: true,
        doubleCodingInfo: {},
        distributionByCoderId: {},
        jobs: []
      }));

      await component.onSubmit();

      expect(mockMatDialog.open).toHaveBeenCalled();
      expect(mockCodingJobBackendService.createCodingJob).not.toHaveBeenCalled();
      const createCall = (mockDistributedCodingService.createDistributedCodingJobs as jest.Mock).mock.calls[0];
      expect(createCall[0]).toBe(1);
      expect(createCall[1]).toEqual([]);
      expect(createCall[2]).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 1 }),
        expect.objectContaining({ id: 2 })
      ]));
      expect(createCall[5]).toEqual([bundle]);
    });
  });

  it('should validate maxCodingCases against selected input', () => {
    createComponent();
    component.selectedVariables().select(component.variables()[0]); // 10 cases
    component.selectedVariables().select(component.variables()[2]); // 4 cases
    // Total 14

    // Set limit
    component.codingJobForm.patchValue({ maxCodingCases: 5 });

    expect(component.getTotalCodingCases()).toBe(5);

    component.codingJobForm.patchValue({ maxCodingCases: 100 });
    expect(component.getTotalCodingCases()).toBe(14);
  });

  it('should use synchronized availability for bundle variables in total case count', () => {
    createComponent();

    const bundle = component.variableBundles().find(b => b.name === 'Bundle 1');
    expect(bundle).toBeDefined();

    if (bundle) {
      component.selectedVariableBundles.select(bundle);
    }

    // Unit 1 -> 10 available, Unit 3 -> 4 available
    expect(component.getTotalCodingCases()).toBe(14);
  });

  it('should submit DERIVE_ERROR opt-ins for selected bundle variables', async () => {
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock)
      .mockReturnValue(of([
        {
          unitName: 'Unit 1',
          variableId: 'Var 1',
          responseCount: 0,
          deriveErrorResponseCount: 3,
          availableCases: 0,
          uniqueCasesAfterAggregation: 0,
          availableCasesWithDeriveError: 3,
          uniqueCasesAfterAggregationWithDeriveError: 3
        }
      ]));
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockReturnValue(of([
      {
        id: 77,
        name: 'DERIVE Bundle',
        createdAt: new Date(),
        updatedAt: new Date(),
        variables: [{ unitName: 'Unit 1', variableId: 'Var 1' }]
      }
    ]));
    (mockCodingJobBackendService.createJobDefinition as jest.Mock).mockReturnValue(of({ id: 123 }));

    createComponent(undefined, true);
    const bundle = component.variableBundles()[0];
    const bundleVariable = bundle.variables[0];

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariableBundles.select(bundle);

    await component.onSubmit();
    expect(mockCodingJobBackendService.createJobDefinition).not.toHaveBeenCalled();

    component.setBundleVariableDeriveErrorIncluded(bundle, bundleVariable, true);
    await component.onSubmit();

    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      assignedVariableBundles: [expect.objectContaining({
        id: 77,
        variables: [{
          unitName: 'Unit 1',
          variableId: 'Var 1',
          includeDeriveError: true
        }]
      })]
    }));
  });

  it('should treat bundle DERIVE_ERROR opt-in changes as refresh-relevant for existing definition jobs', async () => {
    const definitionAsCodingJob = {
      id: 555,
      assignedCoders: [1],
      assignedVariableBundles: [{
        id: 1,
        name: 'Bundle 1',
        variables: [{ unitName: 'Unit 1', variableId: 'Var 1' }]
      }],
      maxCodingCases: 5,
      doubleCodingAbsolute: 0,
      doubleCodingPercentage: 0,
      caseOrderingMode: 'continuous'
    } as Partial<CodingJob>;
    (mockCodingJobBackendService.previewJobDefinitionUpdateRefresh as jest.Mock).mockReturnValue(of({
      jobsToDelete: 0,
      jobsToCreate: 0,
      jobsToKeep: 0,
      impactedJobs: []
    }));
    (mockCodingJobBackendService.applyJobDefinitionUpdateRefresh as jest.Mock).mockReturnValue(of({
      jobsCreated: 0
    }));
    (mockMatDialog.open as jest.Mock).mockReturnValue({
      afterClosed: () => of(true)
    });

    createComponent({
      mode: 'definition',
      isEdit: true,
      jobDefinitionId: 555,
      codingJob: definitionAsCodingJob as CodingJob,
      createdJobsCount: 1
    }, true);

    component.selectedCoders.select(mockCoders[0]);
    const bundle = component.selectedVariableBundles.selected.find(selectedBundle => selectedBundle.id === 1);
    expect(bundle).toBeDefined();
    const bundleVariable = bundle!.variables.find(variable => variable.unitName === 'Unit 1' && variable.variableId === 'Var 1');
    expect(bundleVariable).toBeDefined();

    component.setBundleVariableDeriveErrorIncluded(bundle!, bundleVariable!, true);
    await component.onSubmit();

    expect(mockCodingJobBackendService.previewJobDefinitionUpdateRefresh).toHaveBeenCalled();
    expect(mockCodingJobBackendService.updateJobDefinition).not.toHaveBeenCalled();
  });

  it.each([false, true])('refreshes cached totals when selected bundle rows are reloaded (readOnly=%s)', readOnly => {
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    createComponent({ readOnly });
    const selectedBundle = component.variableBundles()[0];
    component.selectedVariableBundles.select(selectedBundle);
    expect(component.getTotalCodingCases()).toBe(18);

    (mockCodingJobBackendService.getVariableBundles as jest.Mock).mockReturnValueOnce(of([
      { ...selectedBundle, variables: [mockVariables[1]] }
    ]));
    component.loadVariableBundles();

    expect(component.selectedVariableBundles.selected[0].variables).toHaveLength(1);
    expect(component.getTotalCodingCases()).toBe(5);
    expect(component.getFormattedTotalTime()).toBe('0:05');
  });

  it('does not run or invalidate the fallback estimate when authoritative previews change', () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      const preview = new Subject<DistributionCalculationResponse>();
      (mockDistributedCodingService.calculateDistribution as jest.Mock).mockReturnValue(preview);
      createComponent();
      const estimate = jest.spyOn(component as unknown as {
        getSelectedDistributionVariableCaseCountsAfterLimit(): number[];
      }, 'getSelectedDistributionVariableCaseCountsAfterLimit');
      const variable = {
        unitName: 'Large unit', variableId: 'Large variable', responseCount: 100000, availableCases: 100000
      };
      component.selectedVariables().select(variable);
      component.selectedCoders.select(mockCoders[0]);
      jest.advanceTimersByTime(300);
      const callsBeforePreview = estimate.mock.calls.length;
      preview.next({
        ...emptyDistributionPreview,
        doubleCodingInfo: {
          item: {
            totalCases: 4, distinctCases: 4, doubleCodedCases: 1, codingTasksTotal: 5, singleCodedCasesAssigned: 3, doubleCodedCasesPerCoder: {}
          }
        }
      });
      expect(component.getTotalCodingTasks()).toBe(5);
      expect(estimate).toHaveBeenCalledTimes(callsBeforePreview);

      preview.error(new Error('offline'));
      expect(component.getTotalCodingTasks()).toBe(100000);
      expect(estimate).toHaveBeenCalledTimes(1);

      const retry = new Subject<DistributionCalculationResponse>();
      (mockDistributedCodingService.calculateDistribution as jest.Mock).mockReturnValue(retry);
      fixture.debugElement.injector.get(JobDistributionPreviewFacade).refresh(1, () => ({
        variables: [variable],
        coders: [{ id: 1, name: 'Coder 1', username: 'Coder 1' }],
        bundles: [],
        distributionSeed: 'stable'
      }));
      jest.advanceTimersByTime(300);
      retry.next({
        ...emptyDistributionPreview,
        doubleCodingInfo: {
          item: {
            totalCases: 7, distinctCases: 7, doubleCodedCases: 1, codingTasksTotal: 8, singleCodedCasesAssigned: 6, doubleCodedCasesPerCoder: {}
          }
        }
      });
      expect(component.getTotalCodingTasks()).toBe(8);
      retry.error(new Error('offline'));
      expect(component.getTotalCodingTasks()).toBe(100000);
      expect(estimate).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shares the fallback calculation across all summary bindings until inputs change', () => {
    createComponent();
    const estimate = jest.spyOn(component as unknown as {
      getSelectedDistributionVariableCaseCountsAfterLimit(): number[];
    }, 'getSelectedDistributionVariableCaseCountsAfterLimit');
    component.selectedVariables().select({
      unitName: 'Large unit', variableId: 'Large variable', responseCount: 100000, availableCases: 100000
    });
    component.selectedCoders.select(mockCoders[0], mockCoders[1]);
    component.codingJobForm.patchValue({ doubleCodingAbsolute: 2, durationSeconds: 60 });

    expect(component.getTotalCodingCases()).toBe(100000);
    expect(component.getTotalCodingTasks()).toBe(100002);
    expect(component.getTotalTimeInSeconds()).toBe(6000120);
    expect(component.getTimePerCoderInSeconds()).toBe(3000060);
    fixture.detectChanges();
    fixture.detectChanges();
    component.getFormattedTotalTime();
    component.getFormattedTimePerCoder();
    expect(estimate).toHaveBeenCalledTimes(1);

    component.codingJobForm.patchValue({ durationSeconds: 30, name: 'Renamed definition' });
    expect(component.getTotalTimeInSeconds()).toBe(3000060);
    expect(estimate).toHaveBeenCalledTimes(1);

    component.codingJobForm.controls.maxCodingCases.setValue(100);
    expect(component.getTotalCodingTasks()).toBe(102);
    expect(component.getMaxCasesLimitReduction()).toBe(99900);
    fixture.detectChanges();
    expect(estimate).toHaveBeenCalledTimes(2);

    component.selectedVariables().clear();
    expect(component.getTotalCodingTasks()).toBe(0);
    expect(component.getFormattedTotalTime()).toBe('0:00');
  });

  it('should calculate double coding totals per selected variable', () => {
    createComponent();

    component.selectedVariables().select(component.variables()[0]);
    component.selectedVariables().select(component.variables()[2]);

    component.doubleCodingMode.set('absolute');
    component.codingJobForm.patchValue({ doubleCodingAbsolute: 2 });

    expect(component.getTotalCodingCases()).toBe(14);
    expect(component.getTotalDoubleCodedCases()).toBe(4);
    expect(component.getTotalCodingTasks()).toBe(18);

    component.doubleCodingMode.set('percentage');
    component.codingJobForm.patchValue({ doubleCodingPercentage: 10 });

    expect(component.getTotalDoubleCodedCases()).toBe(2);
    expect(component.getTotalCodingTasks()).toBe(16);
  });

  it('should apply max coding cases by distribution item before estimating per-variable double coding', () => {
    (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
    createComponent();

    const bundle = component.variableBundles().find(b => b.name === 'Bundle 1');
    expect(bundle).toBeDefined();

    component.selectedVariableBundles.select(bundle!);
    component.selectedVariables().select(component.variables()[1]);
    component.doubleCodingMode.set('absolute');
    component.codingJobForm.patchValue({
      maxCodingCases: 6,
      doubleCodingAbsolute: 2
    });

    expect(component.getTotalCodingCases()).toBe(6);
    expect(component.getTotalDoubleCodedCases()).toBe(5);
    expect(component.getTotalCodingTasks()).toBe(11);
  });

  it('should use the backend distribution preview for definition estimates', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      (mockCodingJobBackendService.getJobDefinitions as jest.Mock).mockReturnValue(of([]));
      (mockDistributedCodingService.calculateDistribution as jest.Mock).mockReturnValue(of({
        ...emptyDistributionPreview,
        doubleCodingInfo: {
          'bundle:1': {
            totalCases: 10,
            distinctCases: 6,
            doubleCodedCases: 4,
            singleCodedCasesAssigned: 2,
            codingTasksTotal: 10,
            doubleCodedCasesPerCoder: {}
          }
        },
        tasksPerCoder: {
          1: 7,
          2: 3
        }
      }));
      createComponent();
      (mockDistributedCodingService.calculateDistribution as jest.Mock).mockClear();

      const bundle = component.variableBundles().find(b => b.name === 'Bundle 1');
      expect(bundle).toBeDefined();

      component.selectedCoders.select(component.availableCoders()[0], component.availableCoders()[1]);
      component.selectedVariableBundles.select(bundle!);
      component.codingJobForm.patchValue({
        maxCodingCases: 6,
        doubleCodingAbsolute: 2,
        durationSeconds: 60
      });

      await jest.advanceTimersByTimeAsync(300);

      expect(mockDistributedCodingService.calculateDistribution).toHaveBeenCalledWith(
        1,
        [],
        [
          expect.objectContaining({ id: 1, capacityPercent: 100 }),
          expect.objectContaining({ id: 2, capacityPercent: 100 })
        ],
        2,
        0,
        [expect.objectContaining({ id: 1, name: 'Bundle 1' })],
        'continuous',
        6,
        expect.stringMatching(/^job-definition:1:/)
      );
      expect(component.getTotalCodingCases()).toBe(6);
      expect(component.getTotalDoubleCodedCases()).toBe(4);
      expect(component.getTotalCodingTasks()).toBe(10);
      expect(component.getTimePerCoderInSeconds()).toBe(420);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should cancel an outdated distribution preview before starting the next one', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      const firstPreviewCancelled = jest.fn();
      const firstPreview = new Observable(() => firstPreviewCancelled);
      (mockDistributedCodingService.calculateDistribution as jest.Mock)
        .mockReturnValueOnce(firstPreview)
        .mockReturnValue(of(emptyDistributionPreview));
      createComponent();
      (mockDistributedCodingService.calculateDistribution as jest.Mock).mockClear();

      component.selectedCoders.select(component.availableCoders()[0]);
      component.selectedVariables().select(component.variables()[0]);
      await jest.advanceTimersByTimeAsync(300);

      expect(mockDistributedCodingService.calculateDistribution).toHaveBeenCalledTimes(1);
      expect(firstPreviewCancelled).not.toHaveBeenCalled();

      component.codingJobForm.patchValue({ maxCodingCases: 5 });

      expect(firstPreviewCancelled).toHaveBeenCalledTimes(1);
      expect(mockDistributedCodingService.calculateDistribution).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(300);

      expect(mockDistributedCodingService.calculateDistribution).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not recalculate distribution for unrelated definition fields', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      createComponent();
      component.selectedCoders.select(component.availableCoders()[0]);
      component.selectedVariables().select(component.variables()[0]);
      await jest.advanceTimersByTimeAsync(300);
      (mockDistributedCodingService.calculateDistribution as jest.Mock).mockClear();

      component.codingJobForm.patchValue({
        name: 'Neuer Name',
        description: 'Neue Beschreibung',
        durationSeconds: 60,
        showScore: true
      });
      await jest.advanceTimersByTimeAsync(300);

      expect(mockDistributedCodingService.calculateDistribution).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('should calculate distribution while the unrelated required name is empty', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    try {
      createComponent(undefined, false, false);
      (mockDistributedCodingService.calculateDistribution as jest.Mock).mockClear();

      expect(component.codingJobForm.get('name')?.invalid).toBe(true);

      component.selectedCoders.select(component.availableCoders()[0]);
      component.selectedVariables().select(component.variables()[0]);
      await jest.advanceTimersByTimeAsync(300);

      expect(mockDistributedCodingService.calculateDistribution).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should send a stable distribution seed when submitting a new definition for review', () => {
    createComponent();
    (mockCodingJobBackendService.createJobDefinition as jest.Mock).mockReturnValue(of({ id: 123 }));

    component.selectedCoders.select(mockCoders[0]);
    component.selectedVariables().select(mockVariables[0]);

    component.onSubmitForReview();

    expect(mockCodingJobBackendService.createJobDefinition).toHaveBeenCalledWith(1, expect.objectContaining({
      status: 'pending_review',
      distributionSeed: expect.stringMatching(/^job-definition:1:/)
    }));
  });

  it('should calculate "Time per coder" correctly with double coding', () => {
    createComponent();

    // Select 2 coders
    component.selectedCoders.select(mockCoders[0]);
    component.selectedCoders.select(mockCoders[1]);

    // Select Unit 1 (10 cases)
    component.selectedVariables().select(mockVariables[0]);

    // Set duration to 60 seconds (1 minute per case)
    component.codingJobForm.patchValue({ durationSeconds: 60 });

    // Total cases: 10
    // Total time: 10 * 60 = 600s (10 min)
    // Time per coder: 600 / 2 = 300s (5 min)
    expect(component.getTotalTimeInSeconds()).toBe(600);
    expect(component.getFormattedTotalTime()).toBe('10:00');
    expect(component.getFormattedTimePerCoder()).toBe('5:00');

    // Add double coding (absolute: 2)
    // Add double coding (absolute: 2)
    component.doubleCodingMode.set('absolute');
    component.codingJobForm.patchValue({ doubleCodingAbsolute: 2 });

    // Total tasks: 10 (unique) + 2 (double) = 12
    // Total time: 12 * 60 = 720s (12 min)
    // Time per coder: 720 / 2 = 360s (6 min)
    expect(component.getTotalCodingTasks()).toBe(12);
    expect(component.getTotalTimeInSeconds()).toBe(720);
    expect(component.getFormattedTotalTime()).toBe('12:00');
    expect(component.getFormattedTimePerCoder()).toBe('6:00');

    // Switch to percentage (50%)
    // Switch to percentage (50%)
    component.doubleCodingMode.set('percentage');
    component.codingJobForm.patchValue({ doubleCodingPercentage: 50 });

    // Total tasks: 10 + ceil(0.5 * 10) = 15
    // Total time: 15 * 60 = 900s (15 min)
    // Time per coder: 900 / 2 = 450s (7 min 30 sec)
    expect(component.getTotalCodingTasks()).toBe(15);
    expect(component.getFormattedTotalTime()).toBe('15:00');
    expect(component.getFormattedTimePerCoder()).toBe('7:30');
  });

  it('should include coder capacity in the time-per-coder estimate', () => {
    createComponent();

    component.selectedVariables().select(mockVariables[0]);
    component.codingJobForm.patchValue({ durationSeconds: 60 });

    component.selectedCoders.select(
      { ...mockCoders[0], capacityPercent: 100 },
      { ...mockCoders[1], capacityPercent: 100 }
    );
    expect(component.getFormattedTimePerCoder()).toBe('5:00');

    component.selectedCoders.clear();
    component.selectedCoders.select(
      { ...mockCoders[0], capacityPercent: 50 },
      { ...mockCoders[1], capacityPercent: 150 }
    );
    expect(component.getFormattedTimePerCoder()).toBe('7:30');
  });

  it('restores an active job definition draft after reauthentication', () => {
    createComponent(undefined, true);
    const sessionRecoveryService = TestBed.inject(SessionRecoveryService);
    sessionRecoveryService.clearAllDrafts();

    const selectedCoder = component.availableCoders()[0];
    const selectedVariable = component.variables()[1];
    const selectedBundle = component.variableBundles()[0];

    component.codingJobForm.patchValue({
      name: 'Lesen Klasse 4',
      description: 'Erste Erhebung',
      durationSeconds: 90,
      maxCodingCases: 4,
      doubleCodingAbsolute: 2,
      caseOrderingMode: 'alternating',
      showScore: true,
      allowComments: false,
      suppressGeneralInstructions: true,
      missingsProfileId: 9
    });
    component.updateCoderCapacityPercent(selectedCoder, 150);
    component.selectedCoders.select(component.availableCoders()[0]);
    component.selectedVariables().select(selectedVariable);
    component.toggleBundleSelection(selectedBundle);
    component.setBundleOrderingMode(selectedBundle, 'alternating');
    component.unitNameFilter.set('Unit');
    component.variableIdFilter.set('Var');
    component.bundleNameFilter.set('Bundle');
    component.availabilityFilter.set('partial');
    component.trainingRequiredFilter.set('false');

    sessionRecoveryService.captureRegisteredDrafts();
    expect(sessionRecoveryService.peekDraft('coding-job-definition-active-state')).toEqual(expect.objectContaining({
      workspaceId: 1,
      mode: 'definition',
      isEdit: false,
      formValue: expect.objectContaining({
        name: 'Lesen Klasse 4',
        description: 'Erste Erhebung'
      }),
      selectedCoderConfigs: [{ coderId: 1, capacityPercent: 150 }],
      unitNameFilter: 'Unit',
      variableIdFilter: 'Var',
      bundleNameFilter: 'Bundle',
      availabilityFilter: 'partial',
      trainingRequiredFilter: 'false'
    }));

    fixture.destroy();
    (mockCodingJobBackendService.getCodingIncompleteVariables as jest.Mock).mockClear();
    fixture = TestBed.createComponent(CodingJobDefinitionDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    expect(component.codingJobForm.get('name')?.value).toBe('Lesen Klasse 4');
    expect(component.codingJobForm.get('description')?.value).toBe('Erste Erhebung');
    expect(component.codingJobForm.get('durationSeconds')?.value).toBe(90);
    expect(component.codingJobForm.get('maxCodingCases')?.value).toBe(4);
    expect(component.codingJobForm.get('doubleCodingAbsolute')?.value).toBe(2);
    expect(component.codingJobForm.get('caseOrderingMode')?.value).toBe('alternating');
    expect(component.codingJobForm.get('showScore')?.value).toBe(true);
    expect(component.codingJobForm.get('allowComments')?.value).toBe(false);
    expect(component.codingJobForm.get('suppressGeneralInstructions')?.value).toBe(true);
    expect(component.codingJobForm.get('missingsProfileId')?.value).toBe(9);
    expect(component.selectedCoders.selected).toEqual([
      expect.objectContaining({ id: 1, capacityPercent: 150 })
    ]);
    // The restored backend filter reload reapplies availability and prunes unavailable variables.
    expect(component.selectedVariables().selected).toEqual([]);
    expect(component.selectedVariableBundles.selected).toEqual([
      expect.objectContaining({ id: 1, caseOrderingMode: 'alternating' })
    ]);
    expect(component.unitNameFilter()).toBe('Unit');
    expect(component.variableIdFilter()).toBe('Var');
    expect(component.bundleNameFilter()).toBe('Bundle');
    expect(component.availabilityFilter()).toBe('partial');
    expect(component.trainingRequiredFilter()).toBe('false');
    expect(mockCodingJobBackendService.getCodingIncompleteVariables).toHaveBeenCalledWith(
      1,
      'Unit',
      false,
      true,
      undefined
    );
  });

  it('retains selection view references until their data, filters or selections change', () => {
    createComponent();
    const view = component as unknown as {
      variableSelectionRows(): JobVariableRow[];
      bundleSelectionRows(): JobBundleRow[];
      variableSelectionFilters(): JobVariableFilters;
      applyBundleFilter(): void;
    };
    const variables = view.variableSelectionRows();
    const bundles = view.bundleSelectionRows();
    const filters = view.variableSelectionFilters();
    component.isLoading.set(true);
    component.codingJobForm.controls.durationSeconds.setValue(60);
    expect(view.variableSelectionRows()).toBe(variables);
    expect(view.bundleSelectionRows()).toBe(bundles);
    expect(view.variableSelectionFilters()).toBe(filters);

    component.selectedVariables().select(component.variables()[0]);
    expect(view.variableSelectionRows()[0].selected).toBe(true);
    expect(view.variableSelectionRows()).not.toBe(variables);
    component.selectedVariableBundles.select(component.variableBundles()[0]);
    expect(view.bundleSelectionRows()[0].selected).toBe(true);
    expect(view.bundleSelectionRows()).not.toBe(bundles);

    component.bundleNameFilter.set('missing');
    view.applyBundleFilter();
    expect(view.bundleSelectionRows()).toEqual([]);
    component.unitNameFilter.set('Unit 3');
    component.applyAvailabilityFilter();
    expect(view.variableSelectionFilters().unitName).toBe('Unit 3');
    expect(view.variableSelectionRows().map(row => row.variable.unitName)).toEqual(['Unit 3']);
  });

  it('routes capacity changes through the owner and renders its shared workload snapshot', () => {
    createComponent();
    const capacity = fixture.debugElement.query(By.directive(JobCoderCapacityComponent)).componentInstance as JobCoderCapacityComponent;
    const coder = component.availableCoders()[0];
    capacity.coderToggled.emit(coder);
    capacity.capacityChanged.emit({ coder, value: '150' });
    component.selectedVariables().select(component.variables()[0]);
    fixture.detectChanges();

    const preview = fixture.debugElement.query(By.directive(JobDistributionPreviewComponent)).componentInstance as JobDistributionPreviewComponent;
    expect(component.selectedCoders.isSelected(coder)).toBe(true);
    expect(component.availableCoders()[0].capacityPercent).toBe(150);
    expect(capacity.coders()[0].capacityPercent).toBe(150);
    expect(component.getSelectedCoderConfigs()).toEqual([{ coderId: coder.id, capacityPercent: 150 }]);
    expect(preview.variables()).toEqual(component.selectedVariableValues());
    expect(preview.coderCount()).toBe(component.selectedCoders.selected.length);
    expect(preview.summary().jobCount).toBe(component.getCodingJobCount());
    expect(preview.summary()).toBe((component as unknown as { workloadSummary(): unknown }).workloadSummary());
  });
});
