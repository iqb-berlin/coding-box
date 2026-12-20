import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { provideHttpClient } from '@angular/common/http';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog } from '@angular/material/dialog';
import { OverlayContainer } from '@angular/cdk/overlay';
import { Subject, of, throwError } from 'rxjs';
import { CodingPermissionsService } from '../../services/coding-permissions.service';

import { CodingJobDefinitionsComponent } from './coding-job-definitions.component';
import { CodingJobBackendService, JobDefinition } from '../../services/coding-job-backend.service';
import { CoderService } from '../../services/coder.service';
import { DistributedCodingService } from '../../services/distributed-coding.service';
import { CodingJobService } from '../../services/coding-job.service';
import { AppService } from '../../../core/services/app.service';
import { SERVER_URL } from '../../../injection-tokens';
import { environment } from '../../../../environments/environment';
import { JobDefinitionRefreshPreviewDto } from '../../../../../../../api-dto/coding/job-refresh.dto';
import { JobDefinitionRefreshDialogComponent } from './job-definition-refresh-dialog.component';
import {
  JobDefinitionDistributionSummaryDialogComponent
} from './job-definition-distribution-summary-dialog.component';
import { SessionRecoveryService } from '../../../core/services/session-recovery.service';
import {
  CODING_JOB_DEFINITION_RECOVERY_KEY,
  CodingJobDefinitionDialogComponent
} from '../coding-job-definition-dialog/coding-job-definition-dialog.component';

describe('CodingJobDefinitionsComponent', () => {
  let component: CodingJobDefinitionsComponent;
  let fixture: ComponentFixture<CodingJobDefinitionsComponent>;
  let overlayContainer: OverlayContainer;

  beforeEach(async () => {
    sessionStorage.clear();

    await TestBed.configureTestingModule({
      providers: [
        {
          provide: CodingPermissionsService,
          useValue: {
            load: jest.fn(), canCreate: true, canApply: true, canEdit: jest.fn(() => true)
          }
        },
        { provide: SERVER_URL, useValue: environment.backendUrl },
        { provide: MatSnackBar, useValue: { open: jest.fn() } },
        {
          provide: CodingJobBackendService,
          useValue: {
            getJobDefinitions: jest.fn().mockReturnValue(of([])),
            updateJobDefinition: jest.fn().mockReturnValue(of({})),
            approveJobDefinition: jest.fn().mockReturnValue(of({})),
            deleteJobDefinition: jest.fn().mockReturnValue(of({})),
            createCodingJobFromDefinition: jest.fn().mockReturnValue(of({ success: true, jobsCreated: 1, jobs: [] })),
            previewCodingJobFromDefinition: jest.fn().mockReturnValue(of({
              distribution: {},
              distributionByCoderId: {},
              doubleCodingInfo: {},
              aggregationInfo: {},
              matchingFlags: [],
              warnings: [],
              pairDistribution: {},
              tasksPerCoder: {},
              coderWeights: {},
              selectedVariables: [],
              selectedVariableBundles: [],
              selectedCoders: []
            })),
            exportJobDefinitionDistributionCsv: jest.fn().mockReturnValue(of(new Blob(['csv'], { type: 'text/csv' }))),
            previewJobDefinitionRefresh: jest.fn().mockReturnValue(of({
              jobDefinitionId: 42,
              existingJobsCount: 1,
              staleJobsCount: 1,
              existingCases: 5,
              plannedCases: 5,
              retainedCases: 5,
              addedCases: 0,
              removedCases: 0,
              addedCodingTasks: 0,
              removedCodingTasks: 0,
              canApply: true
            })),
            applyJobDefinitionRefresh: jest.fn().mockReturnValue(of({ success: true, jobsCreated: 1 })),
            updateCodingJob: jest.fn().mockReturnValue(of({}))
          }
        },
        {
          provide: CoderService,
          useValue: { getCoders: jest.fn().mockReturnValue(of([])) }
        },
        {
          provide: DistributedCodingService,
          useValue: { createDistributedCodingJobs: jest.fn().mockReturnValue(of({ success: true, jobs: [] })) }
        },
        {
          provide: CodingJobService,
          useValue: { jobsCreatedEvent: { emit: jest.fn() } }
        },
        { provide: AppService, useValue: { selectedWorkspaceId: 1, selectedWorkspaceId$: new Subject<number>() } },
        provideHttpClient()
      ],
      imports: [CodingJobDefinitionsComponent, TranslateModule.forRoot()]
    }).compileComponents();

    fixture = TestBed.createComponent(CodingJobDefinitionsComponent);
    component = fixture.componentInstance;
    overlayContainer = TestBed.inject(OverlayContainer);
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.inject(SessionRecoveryService).clearAllDrafts();
    overlayContainer.ngOnDestroy();
  });

  it('shows explicit loading and empty states', () => {
    component.isLoading.set(true);
    component.jobDefinitions.set([]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.loading-container')).toBeTruthy();

    component.isLoading.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.empty-state')).toBeTruthy();
  });

  it('discards definitions, coders and pending actions across an A-B-A workspace change', () => {
    const app = TestBed.inject(AppService);
    const selectWorkspace = (id: number) => {
      app.selectedWorkspaceId = id;
      (app.selectedWorkspaceId$ as Subject<number>).next(id);
    };
    const pending = new Subject<JobDefinition[]>();
    const nextWorkspace = new Subject<JobDefinition[]>();
    const coders = new Subject<{ id: number; name: string }[]>();
    const load = jest.spyOn(TestBed.inject(CodingJobBackendService), 'getJobDefinitions')
      .mockReturnValueOnce(pending)
      .mockReturnValueOnce(nextWorkspace)
      .mockReturnValueOnce(of([{ id: 3 }]));
    jest.spyOn(TestBed.inject(CoderService), 'getCoders')
      .mockReturnValueOnce(coders)
      .mockReturnValueOnce(of([{ id: 3, name: 'Current' }]));
    const onLoaded = jest.fn();
    component.jobDefinitions.set([{ id: 1 }]);
    component.coders.set([{ id: 1, name: 'Old' }]);
    component.refresh(onLoaded);

    selectWorkspace(2);
    expect(component.jobDefinitions()).toEqual([]);
    expect(component.coders()).toEqual([]);
    expect(component.isLoading()).toBe(true);
    expect(load).toHaveBeenLastCalledWith(2);
    expect(TestBed.inject(CodingPermissionsService).load).toHaveBeenLastCalledWith(2);

    selectWorkspace(1);
    pending.next([{ id: 1 }]);
    nextWorkspace.error(new Error('late error'));
    coders.next([{ id: 2, name: 'Late' }]);
    expect(load).toHaveBeenLastCalledWith(1);
    expect(component.jobDefinitions()).toEqual([{ id: 3 }]);
    expect(component.coders()).toEqual([{ id: 3, name: 'Current' }]);
    expect(component.isLoading()).toBe(false);
    expect(component.loadFailed()).toBe(false);
    expect(onLoaded).not.toHaveBeenCalled();
  });

  it('retries a failure without treating it as an empty list or resuming a superseded request', () => {
    const superseded = new Subject<JobDefinition[]>();
    jest.spyOn(TestBed.inject(CodingJobBackendService), 'getJobDefinitions')
      .mockReturnValueOnce(throwError(() => new Error('unavailable')))
      .mockReturnValueOnce(superseded)
      .mockReturnValueOnce(of([]));
    const onLoaded = jest.fn();
    component.jobDefinitions.set([{ id: 1 }]);
    component.refresh(onLoaded);
    fixture.detectChanges();
    expect(component.jobDefinitions()).toEqual([]);
    expect(component.loadFailed()).toBe(true);
    expect(fixture.nativeElement.querySelector('[role="alert"] button')).toBeTruthy();
    expect(fixture.nativeElement.textContent).not.toContain('coding-job-definitions.empty.title');
    expect(onLoaded).not.toHaveBeenCalled();

    component.refresh(onLoaded);
    expect(component.isLoading()).toBe(true);
    component.refresh(onLoaded);
    superseded.next([{ id: 2 }]);
    fixture.detectChanges();
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(onLoaded).toHaveBeenCalledWith([]);
    expect(component.loadFailed()).toBe(false);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('coding-job-definitions.empty.title');
  });

  it('keeps existing definitions visible while refreshing', () => {
    component.isLoading.set(true);
    component.jobDefinitions.set([
      {
        id: 1,
        status: 'approved',
        assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
        assignedVariableBundles: [],
        assignedCoders: [],
        createdJobsCount: 0
      }
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.loading-container')).toBeNull();
    expect(fixture.nativeElement.querySelector('.definition-summary')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.job-definitions-table-wrapper')).toBeTruthy();
  });

  it('renders a definition name with its id and description', () => {
    component.isLoading.set(false);
    component.jobDefinitions.set([{
      id: 42,
      name: 'Lesen Klasse 4',
      description: 'Erste Erhebung',
      status: 'draft',
      assignedVariables: [],
      assignedVariableBundles: [],
      assignedCoders: []
    }]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.definition-name').textContent.trim())
      .toBe('Lesen Klasse 4 (#42)');
    expect(fixture.nativeElement.querySelector('.definition-description').textContent.trim())
      .toBe('Erste Erhebung');
  });

  it('keeps the create action only in the empty state when no definitions exist', () => {
    component.isLoading.set(false);
    component.jobDefinitions.set([]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.header-actions > button')).toBeNull();
    expect(fixture.nativeElement.querySelector('.empty-state button')).toBeTruthy();

    component.jobDefinitions.set([
      {
        id: 1,
        status: 'draft',
        assignedVariables: [],
        assignedVariableBundles: [],
        assignedCoders: []
      }
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.header-actions > button')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.empty-state')).toBeNull();
  });

  it('separates delete from regular definition actions', async () => {
    component.isLoading.set(false);
    fixture.componentRef.setInput('selectionMode', false);
    component.jobDefinitions.set([{
      id: 6,
      status: 'approved',
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedCoders: [1],
      createdJobsCount: 0,
      blockingCreatedJobsCount: 0
    }]);
    fixture.detectChanges();
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector(
      '.more-actions-button'
    ) as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const overlayElement = overlayContainer.getContainerElement();

    expect(overlayElement.querySelector('.menu-section-divider')).toBeTruthy();
    expect(overlayElement.querySelector('.danger-menu-item')).toBeTruthy();
  });

  it.each([7, 8, null])('renders menu actions for a level 2 user with definition owner %s', async creatorUserId => {
    const permissions = TestBed.inject(CodingPermissionsService);
    jest.mocked(permissions.canEdit).mockImplementation(definition => definition.creatorUserId === 7);
    component.jobDefinitions.set([{
      id: 42,
      status: 'approved',
      creatorUserId,
      createdJobsCount: 1,
      blockingCreatedJobsCount: 0
    }]);
    fixture.detectChanges();

    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('.more-actions-button');
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const menu = overlayContainer.getContainerElement();
    const action = (name: string) => menu.querySelector<HTMLButtonElement>(
      `button[aria-label^="coding-job-definitions.actions.${name}:"]`
    );
    expect(action('refresh')?.disabled).toBe(creatorUserId !== 7);
    expect(action('delete')?.disabled).toBe(creatorUserId !== 7);
    expect(action('distribution-summary')?.disabled).toBe(false);
  });

  describe.each([
    {
      role: 'level 2 owner',
      owner: 7,
      level: 2,
      isAdmin: false,
      allowed: true
    },
    {
      role: 'level 2 foreign owner',
      owner: 8,
      level: 2,
      isAdmin: false,
      allowed: false
    },
    {
      role: 'level 2 legacy definition',
      owner: null,
      level: 2,
      isAdmin: false,
      allowed: false
    },
    {
      role: 'level 3 legacy definition',
      owner: null,
      level: 3,
      isAdmin: false,
      allowed: true
    },
    {
      role: 'admin foreign owner',
      owner: 8,
      level: 0,
      isAdmin: true,
      allowed: true
    }
  ])('approval actions for $role', ({
    owner, level, isAdmin, allowed
  }) => {
    it.each(['submit-for-review', 'approve', 'reject'])('renders %s with matching permissions', async action => {
      const permissions = TestBed.inject(CodingPermissionsService);
      jest.mocked(permissions.canEdit).mockImplementation(definition => (
        isAdmin || level >= 3 || (level === 2 && definition.creatorUserId === 7)
      ));
      component.jobDefinitions.set([{
        id: 42,
        creatorUserId: owner,
        status: action === 'submit-for-review' ? 'draft' : 'pending_review',
        assignedVariables: [],
        assignedVariableBundles: [],
        assignedCoders: []
      }]);
      fixture.detectChanges();
      await fixture.whenStable();

      let actionContainer = fixture.nativeElement as HTMLElement;
      if (action === 'reject') {
        (actionContainer.querySelector('.more-actions-button') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        actionContainer = overlayContainer.getContainerElement();
      }
      const button = actionContainer.querySelector(
        `[aria-label^="coding-job-definitions.actions.${action}:"]`
      ) as HTMLButtonElement;
      expect(button).toBeTruthy();
      expect(button.disabled).toBe(!allowed);
      button.click();
      fixture.detectChanges();

      const backend = TestBed.inject(CodingJobBackendService);
      if (!allowed) {
        expect(backend.updateJobDefinition).not.toHaveBeenCalled();
        expect(backend.approveJobDefinition).not.toHaveBeenCalled();
      } else if (action === 'approve') {
        expect(backend.approveJobDefinition).toHaveBeenCalledWith(1, 42, 'approved');
      } else {
        expect(backend.updateJobDefinition).toHaveBeenCalledWith(1, 42, {
          status: action === 'submit-for-review' ? 'pending_review' : 'draft'
        });
      }
    });
  });

  it('updates approval button state when edit permissions change', async () => {
    const permissions = TestBed.inject(CodingPermissionsService);
    const editable = signal(false);
    jest.mocked(permissions.canEdit).mockImplementation(() => editable());
    component.jobDefinitions.set([{
      id: 42,
      creatorUserId: 7,
      status: 'draft',
      assignedVariables: [],
      assignedVariableBundles: [],
      assignedCoders: []
    }]);
    fixture.detectChanges();

    const button = fixture.nativeElement.querySelector('.primary-row-action') as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    editable.set(true);
    await fixture.whenStable();
    expect(button.disabled).toBe(false);

    editable.set(false);
    await fixture.whenStable();
    expect(button.disabled).toBe(true);
  });

  it('does not offer job creation again once jobs exist for a definition', () => {
    component.isLoading.set(false);
    fixture.componentRef.setInput('selectionMode', false);
    component.jobDefinitions.set([{
      id: 6,
      status: 'approved',
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedCoders: [1],
      createdJobsCount: 2
    }]);
    fixture.detectChanges();

    const rowAction = fixture.nativeElement.querySelector('.primary-row-action') as HTMLButtonElement;

    expect(rowAction.disabled).toBe(true);
    expect(component.getCreatedJobsCount(component.jobDefinitions()[0])).toBe(2);
    expect(component.canCreateCodingJobs(component.jobDefinitions()[0])).toBe(false);
    expect(component.getDefinitionsReadyForJobsCount()).toBe(0);
  });

  it('opens definitions with known existing jobs editable and blocks delete while jobs still block deletion', async () => {
    component.isLoading.set(false);
    fixture.componentRef.setInput('selectionMode', false);
    const definition = {
      id: 6,
      status: 'approved' as const,
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedCoders: [1],
      createdJobsCount: 2,
      blockingCreatedJobsCount: 1
    };
    component.jobDefinitions.set([definition]);
    fixture.detectChanges();
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector(
      '.more-actions-button'
    ) as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const overlayElement = overlayContainer.getContainerElement();
    const menuButtons = Array.from(
      overlayElement.querySelectorAll('button')
    ) as HTMLButtonElement[];
    const deleteButton = overlayElement.querySelector('.danger-menu-item') as HTMLButtonElement;
    const matDialog = TestBed.inject(MatDialog);
    const dialogOpenSpy = jest.spyOn(matDialog, 'open');
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      deleteJobDefinition: jest.Mock;
    };

    expect(component.canModifyDefinition(definition)).toBe(true);
    expect(component.canDeleteDefinition(definition)).toBe(false);
    expect(menuButtons[0].disabled).toBe(false);
    expect(deleteButton.disabled).toBe(false);

    component.editDefinition(definition);
    component.deleteDefinition(definition);

    expect(dialogOpenSpy).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({
        readOnly: false,
        createdJobsCount: 2
      })
    }));
    expect(codingJobBackendService.deleteJobDefinition).not.toHaveBeenCalled();
  });

  it('allows deleting definitions once all created jobs no longer block deletion', () => {
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      deleteJobDefinition: jest.Mock;
    };
    const definition = {
      id: 6,
      status: 'approved' as const,
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedCoders: [1],
      createdJobsCount: 2,
      blockingCreatedJobsCount: 0
    };

    component.deleteDefinition(definition);

    expect(codingJobBackendService.deleteJobDefinition).toHaveBeenCalledWith(1, 6);
  });

  it('blocks job creation when the created jobs count is missing', () => {
    component.isLoading.set(false);
    fixture.componentRef.setInput('selectionMode', false);
    component.jobDefinitions.set([{
      id: 6,
      status: 'approved',
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedCoders: [1]
    }]);
    fixture.detectChanges();

    const rowAction = fixture.nativeElement.querySelector('.primary-row-action') as HTMLButtonElement;

    expect(rowAction.disabled).toBe(true);
    expect(component.getCreatedJobsCount(component.jobDefinitions()[0])).toBeUndefined();
    expect(component.canCreateCodingJobs(component.jobDefinitions()[0])).toBe(false);
    expect(component.getDefinitionsReadyForJobsCount()).toBe(0);
  });

  it('opens the latest stored distribution snapshot read-only', () => {
    const matDialog = TestBed.inject(MatDialog);
    const dialogRefMock = { afterClosed: () => of(false) };
    jest.spyOn(matDialog, 'open').mockReturnValue(dialogRefMock as never);
    component.coders.set([
      { id: 1, name: 'Ada' },
      { id: 2, name: 'Bea' }
    ]);
    const firstSnapshot = {
      version: 1 as const,
      source: 'initial_creation' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      distributionSeed: 'seed-1',
      selectedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
      selectedVariableBundles: [],
      selectedCoders: [{ coderId: 1, capacityPercent: 100 }],
      settings: { caseOrderingMode: 'continuous' as const },
      distributionByCoderId: { 'Unit 1::Var 1': { 1: 3 } },
      doubleCodingInfo: {
        'Unit 1::Var 1': {
          totalCases: 3,
          distinctCases: 3,
          codingTasksTotal: 3,
          doubleCodedCases: 0,
          singleCodedCasesAssigned: 3,
          doubleCodedCasesPerCoderId: { 1: 0 }
        }
      },
      aggregationInfo: {},
      matchingFlags: [],
      pairDistribution: {},
      tasksPerCoder: { 1: 3 },
      coderWeights: { 1: 1 },
      jobs: []
    };
    const latestSnapshot = {
      ...firstSnapshot,
      source: 'refresh' as const,
      createdAt: '2026-01-02T00:00:00.000Z',
      distributionByCoderId: { 'Unit 1::Var 1': { 1: 2, 2: 1 } },
      selectedCoders: [
        { coderId: 1, capacityPercent: 100 },
        { coderId: 2, capacityPercent: 100 }
      ]
    };

    component.viewDistributionSummary({
      id: 42,
      status: 'approved',
      assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
      assignedCoders: [1, 2],
      createdJobsCount: 2,
      distributionSnapshots: [firstSnapshot, latestSnapshot]
    });

    expect(matDialog.open).toHaveBeenCalledWith(
      JobDefinitionDistributionSummaryDialogComponent,
      expect.objectContaining({
        data: expect.objectContaining({
          definitionId: 42,
          definitionLabel: 'Definition #42',
          snapshot: latestSnapshot,
          coders: component.coders(),
          createdJobsCount: 2
        })
      })
    );
  });

  it('opens a clear missing-history dialog for old definitions without snapshots', () => {
    const matDialog = TestBed.inject(MatDialog);
    const dialogRefMock = { afterClosed: () => of(false) };
    jest.spyOn(matDialog, 'open').mockReturnValue(dialogRefMock as never);

    component.viewDistributionSummary({
      id: 43,
      status: 'approved',
      assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
      assignedCoders: [1],
      createdJobsCount: 1
    });

    expect(matDialog.open).toHaveBeenCalledWith(
      JobDefinitionDistributionSummaryDialogComponent,
      expect.objectContaining({
        data: expect.objectContaining({
          definitionId: 43,
          snapshot: undefined,
          createdJobsCount: 1
        })
      })
    );
  });

  it('exports the latest distribution snapshot as CSV', () => {
    const blob = new Blob(['csv'], { type: 'text/csv' });
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      exportJobDefinitionDistributionCsv: jest.Mock;
    };
    const createObjectUrl = jest.fn().mockReturnValue('blob:distribution');
    const revokeObjectUrl = jest.fn();
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation();

    Object.defineProperty(window.URL, 'createObjectURL', {
      value: createObjectUrl,
      configurable: true
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: revokeObjectUrl,
      configurable: true
    });
    codingJobBackendService.exportJobDefinitionDistributionCsv.mockReturnValue(of(blob));

    component.exportDistributionCsv({
      id: 42,
      status: 'approved',
      assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
      assignedCoders: [1],
      createdJobsCount: 2,
      distributionSnapshots: [{
        version: 1,
        source: 'initial_creation',
        createdAt: '2026-01-01T00:00:00.000Z',
        distributionSeed: 'seed',
        selectedVariables: [],
        selectedVariableBundles: [],
        selectedCoders: [{ coderId: 1, capacityPercent: 100 }],
        settings: {},
        distributionByCoderId: { 'Unit 1::Var 1': { 1: 2 } },
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        pairDistribution: {},
        tasksPerCoder: {},
        coderWeights: {},
        jobs: []
      }]
    });

    expect(codingJobBackendService.exportJobDefinitionDistributionCsv).toHaveBeenCalledWith(1, 42);
    expect(createObjectUrl).toHaveBeenCalledWith(blob);
    expect(click).toHaveBeenCalled();
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:distribution');

    click.mockRestore();
  });

  it('shows a clear message instead of exporting old definitions without snapshots', () => {
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      exportJobDefinitionDistributionCsv: jest.Mock;
    };
    const snackBar = TestBed.inject(MatSnackBar) as unknown as { open: jest.Mock };

    component.exportDistributionCsv({
      id: 43,
      status: 'approved',
      assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
      assignedCoders: [1],
      createdJobsCount: 1
    });

    expect(codingJobBackendService.exportJobDefinitionDistributionCsv).not.toHaveBeenCalled();
    expect(snackBar.open).toHaveBeenCalledWith(
      'coding-job-definitions.messages.snackbar.distribution-export-missing',
      'common.close',
      { duration: 5000 }
    );
  });

  it('opens a redistribution preview and applies it after confirmation', async () => {
    const preview: JobDefinitionRefreshPreviewDto = {
      jobDefinitionId: 42,
      existingJobsCount: 2,
      staleJobsCount: 1,
      existingCases: 5,
      plannedCases: 6,
      retainedCases: 5,
      addedCases: 1,
      removedCases: 0,
      addedCodingTasks: 1,
      removedCodingTasks: 2,
      canApply: true
    };
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      previewJobDefinitionRefresh: jest.Mock;
      applyJobDefinitionRefresh: jest.Mock;
    };
    const matDialog = TestBed.inject(MatDialog);
    const dialogRefMock = { afterClosed: () => of(true) };

    codingJobBackendService.previewJobDefinitionRefresh.mockReturnValue(of(preview));
    codingJobBackendService.applyJobDefinitionRefresh.mockReturnValue(of({
      success: true,
      message: 'ok',
      preview,
      jobsCreated: 2
    }));
    jest.spyOn(matDialog, 'open').mockReturnValue(dialogRefMock as never);

    await component.refreshDefinition({
      id: 42,
      status: 'approved',
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedCoders: [1],
      createdJobsCount: 2
    });

    expect(codingJobBackendService.previewJobDefinitionRefresh).toHaveBeenCalledWith(1, 42);
    expect(matDialog.open).toHaveBeenCalledWith(
      JobDefinitionRefreshDialogComponent,
      expect.objectContaining({
        data: {
          definitionId: 42,
          definitionLabel: 'Definition #42',
          preview
        }
      })
    );
    expect(codingJobBackendService.applyJobDefinitionRefresh).toHaveBeenCalledWith(1, 42);
  });

  it('does not apply redistribution when the preview is blocked', async () => {
    const preview: JobDefinitionRefreshPreviewDto = {
      jobDefinitionId: 42,
      existingJobsCount: 2,
      staleJobsCount: 0,
      existingCases: 5,
      plannedCases: 6,
      retainedCases: 5,
      addedCases: 1,
      removedCases: 0,
      addedCodingTasks: 1,
      removedCodingTasks: 0,
      canApply: false,
      blockingReason: 'Bereits bearbeitet'
    };
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      previewJobDefinitionRefresh: jest.Mock;
      applyJobDefinitionRefresh: jest.Mock;
    };
    const matDialog = TestBed.inject(MatDialog);
    const dialogRefMock = { afterClosed: () => of(false) };

    codingJobBackendService.previewJobDefinitionRefresh.mockReturnValue(of(preview));
    jest.spyOn(matDialog, 'open').mockReturnValue(dialogRefMock as never);

    await component.refreshDefinition({
      id: 42,
      status: 'approved',
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedCoders: [1],
      createdJobsCount: 2
    });

    expect(matDialog.open).toHaveBeenCalledWith(
      JobDefinitionRefreshDialogComponent,
      expect.objectContaining({
        data: {
          definitionId: 42,
          definitionLabel: 'Definition #42',
          preview
        }
      })
    );
    expect(codingJobBackendService.applyJobDefinitionRefresh).not.toHaveBeenCalled();
  });

  it('creates distributed jobs from an approved definition with all definition settings', async () => {
    const coderService = TestBed.inject(CoderService) as unknown as { getCoders: jest.Mock };
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      createCodingJobFromDefinition: jest.Mock;
      previewCodingJobFromDefinition: jest.Mock;
      updateCodingJob: jest.Mock;
    };
    const matDialog = TestBed.inject(MatDialog);
    const assignedVariables = [{ unitName: 'Unit 1', variableId: 'Var 1' }];
    const previewVariables = [{ unitName: 'Unit 1', variableId: 'Var 1', includeDeriveError: true }];
    const assignedVariableBundles = [{
      id: 9,
      name: 'Bundle A',
      caseOrderingMode: 'alternating' as const,
      variables: [{ unitName: 'Unit 2', variableId: 'Var 2' }],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z')
    }];

    coderService.getCoders.mockClear();
    coderService.getCoders.mockReturnValue(throwError(() => new Error('coder loading failed')));
    codingJobBackendService.createCodingJobFromDefinition.mockReturnValue(of({
      success: true,
      jobsCreated: 1,
      message: 'created',
      jobs: [{ jobId: 111 }]
    }));
    codingJobBackendService.previewCodingJobFromDefinition.mockReturnValue(of({
      distribution: { 'bundle:9': { Ada: 4, Bea: 3 } },
      distributionByCoderId: { 'bundle:9': { 1: 4, 2: 3 } },
      doubleCodingInfo: {
        'bundle:9': {
          totalCases: 7,
          distinctCases: 7,
          codingTasksTotal: 7,
          doubleCodedCases: 0,
          singleCodedCasesAssigned: 7,
          doubleCodedCasesPerCoder: { Ada: 0, Bea: 0 }
        }
      },
      aggregationInfo: {},
      matchingFlags: [],
      warnings: [],
      pairDistribution: {},
      tasksPerCoder: { 1: 4, 2: 3 },
      coderWeights: { 1: 1.5, 2: 0.5 },
      selectedVariables: previewVariables,
      selectedVariableBundles: [{
        id: 9,
        name: 'Bundle A',
        caseOrderingMode: 'alternating' as const,
        variables: [{ unitName: 'Unit 2', variableId: 'Var 2', includeDeriveError: true }]
      }],
      selectedCoders: [
        {
          id: 2,
          name: 'Bea',
          username: 'Bea',
          capacityPercent: 50
        },
        {
          id: 1,
          name: 'Ada',
          username: 'Ada',
          capacityPercent: 150
        }
      ]
    }));
    const dialogRefMock = {
      afterClosed: () => of({
        confirmed: true,
        showScore: false,
        allowComments: true,
        suppressGeneralInstructions: true
      })
    };
    jest.spyOn(matDialog, 'open').mockReturnValue(dialogRefMock as never);

    await component.createCodingJobFromDefinition({
      id: 42,
      status: 'approved',
      assignedVariables,
      assignedVariableBundles,
      assignedCoders: [2, 1],
      assignedCoderConfigs: [
        { coderId: 2, capacityPercent: 50 },
        { coderId: 1, capacityPercent: 150 }
      ],
      doubleCodingAbsolute: 1,
      caseOrderingMode: 'continuous',
      maxCodingCases: 7,
      distributionSeed: 'seed-42',
      showScore: false,
      allowComments: false,
      suppressGeneralInstructions: true,
      createdJobsCount: 0
    });

    expect(matDialog.open).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({
        selectedVariables: previewVariables,
        selectedVariableBundles: [{
          id: 9,
          name: 'Bundle A',
          caseOrderingMode: 'alternating',
          variables: [{ unitName: 'Unit 2', variableId: 'Var 2', includeDeriveError: true }]
        }],
        selectedCoders: [
          { id: 1, name: 'Ada', capacityPercent: 150 },
          { id: 2, name: 'Bea', capacityPercent: 50 }
        ],
        doubleCodingAbsolute: 1,
        caseOrderingMode: 'continuous',
        maxCodingCases: 7,
        distributionSeed: 'seed-42',
        distribution: { 'bundle:9': { Ada: 4, Bea: 3 } },
        distributionByCoderId: { 'bundle:9': { 1: 4, 2: 3 } },
        doubleCodingInfo: {
          'bundle:9': {
            totalCases: 7,
            distinctCases: 7,
            codingTasksTotal: 7,
            doubleCodedCases: 0,
            singleCodedCasesAssigned: 7,
            doubleCodedCasesPerCoder: { Ada: 0, Bea: 0 }
          }
        },
        warnings: [],
        displayOptions: {
          showScore: false,
          allowComments: false,
          suppressGeneralInstructions: true
        },
        displayOptionsLocked: true
      })
    }));
    expect(codingJobBackendService.previewCodingJobFromDefinition).toHaveBeenCalledWith(
      1,
      42
    );
    expect(coderService.getCoders).not.toHaveBeenCalled();
    expect(codingJobBackendService.createCodingJobFromDefinition).toHaveBeenCalledWith(
      1,
      42
    );
    expect(codingJobBackendService.updateCodingJob).not.toHaveBeenCalled();
  });

  it('shows a preview error without opening the bulk creation dialog', async () => {
    const coderService = TestBed.inject(CoderService) as unknown as { getCoders: jest.Mock };
    const codingJobBackendService = TestBed.inject(CodingJobBackendService) as unknown as {
      createCodingJobFromDefinition: jest.Mock;
      previewCodingJobFromDefinition: jest.Mock;
    };
    const matDialog = TestBed.inject(MatDialog);
    const snackBar = TestBed.inject(MatSnackBar) as unknown as { open: jest.Mock };
    jest.spyOn(matDialog, 'open');

    coderService.getCoders.mockReturnValue(of([{ id: 1, name: 'Ada' }]));
    codingJobBackendService.previewCodingJobFromDefinition.mockReturnValue(
      throwError(() => new Error('preview failed'))
    );

    await component.createCodingJobFromDefinition({
      id: 42,
      status: 'approved',
      assignedVariables: [{ unitName: 'Unit 1', variableId: 'Var 1' }],
      assignedCoders: [1],
      createdJobsCount: 0
    });

    expect(codingJobBackendService.previewCodingJobFromDefinition).toHaveBeenCalledWith(1, 42);
    expect(matDialog.open).not.toHaveBeenCalled();
    expect(codingJobBackendService.createCodingJobFromDefinition).not.toHaveBeenCalled();
    expect(snackBar.open).toHaveBeenCalledWith(
      'coding-job-definitions.messages.snackbar.create-preview-failed',
      'common.close',
      { duration: 5000 }
    );
  });

  it('passes saved display options into the edit dialog', () => {
    const matDialog = TestBed.inject(MatDialog);
    const dialogRefMock = { afterClosed: () => of(false) };
    jest.spyOn(matDialog, 'open').mockReturnValue(dialogRefMock as never);

    component.editDefinition({
      id: 24,
      name: 'Lesen Klasse 4',
      description: 'Erste Erhebung',
      status: 'draft',
      assignedVariables: [{ unitName: 'Unit', variableId: 'Var' }],
      assignedCoders: [1],
      assignedCoderConfigs: [{ coderId: 1, capacityPercent: 75 }],
      caseOrderingMode: 'continuous',
      showScore: false,
      allowComments: false,
      suppressGeneralInstructions: true,
      createdJobsCount: 0
    });

    expect(matDialog.open).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({
        codingJob: expect.objectContaining({
          name: 'Lesen Klasse 4',
          description: 'Erste Erhebung',
          showScore: false,
          allowComments: false,
          suppressGeneralInstructions: true,
          assignedCoderConfigs: [{ coderId: 1, capacityPercent: 75 }]
        })
      })
    }));
  });

  it('reopens a recovered job definition draft after reauthentication', () => {
    const sessionRecoveryService = TestBed.inject(SessionRecoveryService);
    const matDialog = TestBed.inject(MatDialog);
    const dialogRefMock = { afterClosed: () => of(false) };
    const dialogOpenSpy = jest.spyOn(matDialog, 'open').mockReturnValue(dialogRefMock as never);

    sessionRecoveryService.saveDraft(CODING_JOB_DEFINITION_RECOVERY_KEY, {
      workspaceId: 1,
      mode: 'definition',
      isEdit: false,
      formValue: {},
      doubleCodingMode: 'absolute',
      selectedVariables: [],
      selectedVariableBundles: [],
      selectedCoderConfigs: [],
      unitNameFilter: '',
      variableIdFilter: '',
      bundleNameFilter: '',
      availabilityFilter: 'all',
      trainingRequiredFilter: 'all'
    });

    sessionRecoveryService.notifyRestoredAuthentication();

    expect(dialogOpenSpy).toHaveBeenCalledWith(CodingJobDefinitionDialogComponent, expect.objectContaining({
      data: {
        isEdit: false,
        mode: 'definition',
        jobDefinitionId: undefined,
        codingJob: undefined,
        readOnly: undefined,
        createdJobsCount: undefined
      }
    }));
  });
});
