import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import {
  BehaviorSubject, Observable, of, Subject, throwError
} from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { CodingJobBackendService } from '../../services/coding-job-backend.service';
import { CodingJob } from '../../models/coding-job.model';
import { MyCodingJobsComponent } from './my-coding-jobs.component';

describe('MyCodingJobsComponent', () => {
  let fixture: ComponentFixture<MyCodingJobsComponent>;
  let component: MyCodingJobsComponent;

  const completedJob: CodingJob = {
    id: 10,
    workspace_id: 1,
    name: 'Completed job',
    status: 'completed',
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    updated_at: new Date('2026-01-02T00:00:00.000Z'),
    assignedCoders: [7],
    progress: 100,
    codedUnits: 3,
    totalUnits: 3
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MyCodingJobsComponent, TranslateModule.forRoot()],
      providers: [
        {
          provide: AppService,
          useValue: {
            selectedWorkspaceId: 0,
            authData$: of({
              userId: 7,
              workspaces: []
            }),
            loggedUser: { sub: 'user-7' },
            createOwnToken: jest.fn().mockReturnValue(of('token')),
            refreshAuthData: jest.fn().mockReturnValue(of('invalidated'))
          }
        },
        {
          provide: CodingJobBackendService,
          useValue: {
            getCodingJobs: jest.fn().mockReturnValue(
              of({
                data: [],
                total: 0,
                page: 1,
                limit: 100
              })
            ),
            startCodingJob: jest.fn().mockReturnValue(
              of({
                total: 1,
                firstReplayUrl: 'https://example.test/replay'
              })
            ),
            prepareCodingJobReview: jest.fn().mockReturnValue(
              of({
                total: 1,
                firstReplayUrl: 'https://example.test/review'
              })
            ),
            submitCodingJobForReview: jest.fn().mockReturnValue(
              of({
                ...completedJob,
                status: 'review'
              })
            )
          }
        },
        {
          provide: MatSnackBar,
          useValue: {
            open: jest.fn().mockReturnValue({ dismiss: jest.fn(), onAction: () => of() })
          }
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({}),
              paramMap: convertToParamMap({})
            },
            parent: null
          }
        }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(MyCodingJobsComponent);
    component = fixture.componentInstance;
  });

  it('stops loading jobs from auth updates after the view is destroyed', () => {
    const authData = new BehaviorSubject({ userId: 7, workspaces: [] });
    const appService = TestBed.inject(AppService) as unknown as { authData$: Observable<unknown> };
    appService.authData$ = authData.asObservable();
    const loadJobs = jest.spyOn(component, 'loadMyCodingJobs').mockImplementation(() => {});
    fixture.detectChanges();
    expect(loadJobs).toHaveBeenCalledTimes(1);
    authData.next({ userId: 8, workspaces: [] });
    expect(loadJobs).toHaveBeenCalledTimes(2);

    fixture.destroy();
    authData.next({ userId: 9, workspaces: [] });
    expect(loadJobs).toHaveBeenCalledTimes(2);
    expect(component.currentUserId()).toBe(8);
  });

  it('renders completed coding jobs with start and submit-for-review actions', () => {
    fixture.detectChanges();
    component.isAuthorized.set(true);
    component.isLoading.set(false);
    component.dataSource.data = [completedJob];
    component.jobsTotal.set(1);
    fixture.changeDetectorRef.markForCheck();

    fixture.detectChanges();

    const actionCell: HTMLElement =
      fixture.nativeElement.querySelector('.actions-cell');
    const buttons = actionCell.querySelectorAll('button');

    expect(buttons).toHaveLength(2);
    expect(actionCell.textContent).toContain('play_arrow');
    expect(actionCell.textContent).toContain('send');
    expect(component.getStartCodingJobLabel(completedJob)).toBe(
      'coding.my-coding-jobs.restart-coding'
    );
  });

  it.each(['review', 'results_applied'])(
    'renders %s coding jobs with a single read-only review action',
    status => {
      const job = {
        ...completedJob,
        status
      };
      fixture.detectChanges();
      component.isAuthorized.set(true);
      component.isLoading.set(false);
      component.dataSource.data = [job];
      component.jobsTotal.set(1);
      fixture.changeDetectorRef.markForCheck();

      fixture.detectChanges();

      const actionCell: HTMLElement =
        fixture.nativeElement.querySelector('.actions-cell');
      const buttons = actionCell.querySelectorAll('button');

      expect(buttons).toHaveLength(1);
      expect(actionCell.textContent).toContain('visibility');
      expect(actionCell.textContent).not.toContain('send');
      expect(component.getStartCodingJobLabel(job)).toBe(
        'coding.my-coding-jobs.open-review'
      );
    }
  );

  it('submits completed coding jobs for review after confirmation', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      submitCodingJobForReview: jest.Mock;
    };
    const dialog = {
      open: jest.fn().mockReturnValue({ afterClosed: () => of(true) })
    };
    const snackBar = TestBed.inject(MatSnackBar) as unknown as {
      open: jest.Mock;
    };
    (component as unknown as { dialog: typeof dialog }).dialog = dialog;

    component.submitCodingJobForReview(completedJob);

    expect(dialog.open).toHaveBeenCalled();
    expect(codingJobBackendService.submitCodingJobForReview).toHaveBeenCalledWith(
      1,
      10
    );
    expect(snackBar.open).toHaveBeenCalledWith(
      'coding.my-coding-jobs.submit-for-review-success',
      'close',
      { duration: 3000 }
    );
  });

  it('loads only the selected workspace through the own-jobs backend filter', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };
    fixture.componentRef.setInput('workspaceId', 5);

    component.loadMyCodingJobs([
      { id: 1, name: 'Other workspace' },
      { id: 5, name: 'Target workspace' }
    ]);

    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledTimes(1);
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledWith(
      5,
      1,
      50,
      expect.objectContaining({
        assignedTo: 'me'
      })
    );
    expect(codingJobBackendService.getCodingJobs.mock.calls[0][3])
      .not.toHaveProperty('excludeStatus');
  });

  it('loads all matching jobs when multiple workspaces are selected', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };

    component.loadMyCodingJobs([
      { id: 1, name: 'Workspace 1' },
      { id: 2, name: 'Workspace 2' }
    ]);

    expect(component.serverPagingEnabled()).toBe(false);
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledWith(
      1,
      undefined,
      undefined,
      expect.objectContaining({
        assignedTo: 'me'
      })
    );
    expect(codingJobBackendService.getCodingJobs.mock.calls[0][3])
      .not.toHaveProperty('excludeStatus');
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledWith(
      2,
      undefined,
      undefined,
      expect.objectContaining({
        assignedTo: 'me'
      })
    );
    expect(codingJobBackendService.getCodingJobs.mock.calls[1][3])
      .not.toHaveProperty('excludeStatus');
  });

  it('uses the workspace-admin route workspace as the initial filter without hiding other workspaces', () => {
    TestBed.resetTestingModule();
    const codingJobBackendService = {
      getCodingJobs: jest.fn().mockReturnValue(
        of({
          data: [],
          total: 0,
          page: 1,
          limit: 100
        })
      ),
      startCodingJob: jest.fn(),
      prepareCodingJobReview: jest.fn(),
      submitCodingJobForReview: jest.fn()
    };

    TestBed.configureTestingModule({
      imports: [MyCodingJobsComponent, TranslateModule.forRoot()],
      providers: [
        {
          provide: AppService,
          useValue: {
            selectedWorkspaceId: 0,
            authData$: of({
              userId: 7,
              workspaces: [
                { id: 1, name: 'Workspace 1' },
                { id: 2, name: 'Workspace 2' }
              ]
            }),
            loggedUser: { sub: 'user-7' },
            createOwnToken: jest.fn().mockReturnValue(of('token'))
          }
        },
        {
          provide: CodingJobBackendService,
          useValue: codingJobBackendService
        },
        {
          provide: MatSnackBar,
          useValue: {
            open: jest.fn().mockReturnValue({ dismiss: jest.fn() })
          }
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({}),
              paramMap: convertToParamMap({})
            },
            parent: {
              snapshot: {
                paramMap: convertToParamMap({ ws: '2' })
              },
              parent: null
            }
          }
        }
      ]
    });
    const routeFixture = TestBed.createComponent(MyCodingJobsComponent);
    const routeComponent = routeFixture.componentInstance;

    routeFixture.detectChanges();

    expect(routeComponent.currentWorkspaces().map(workspace => workspace.id))
      .toEqual([1, 2]);
    expect(routeComponent.selectedWorkspaceIds()).toEqual([2]);
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledTimes(1);
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledWith(
      2,
      1,
      50,
      expect.objectContaining({
        assignedTo: 'me'
      })
    );
  });

  it('does not use stale selectedWorkspaceId as an initial filter on the top-level coding route', () => {
    TestBed.resetTestingModule();
    const codingJobBackendService = {
      getCodingJobs: jest.fn().mockReturnValue(
        of({
          data: [],
          total: 0,
          page: 1,
          limit: 100
        })
      ),
      startCodingJob: jest.fn(),
      prepareCodingJobReview: jest.fn(),
      submitCodingJobForReview: jest.fn()
    };

    TestBed.configureTestingModule({
      imports: [MyCodingJobsComponent, TranslateModule.forRoot()],
      providers: [
        {
          provide: AppService,
          useValue: {
            selectedWorkspaceId: 2,
            authData$: of({
              userId: 7,
              workspaces: [
                { id: 1, name: 'Workspace 1' },
                { id: 2, name: 'Workspace 2' }
              ]
            }),
            loggedUser: { sub: 'user-7' },
            createOwnToken: jest.fn().mockReturnValue(of('token'))
          }
        },
        {
          provide: CodingJobBackendService,
          useValue: codingJobBackendService
        },
        {
          provide: MatSnackBar,
          useValue: {
            open: jest.fn().mockReturnValue({ dismiss: jest.fn() })
          }
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({}),
              paramMap: convertToParamMap({})
            },
            parent: null
          }
        }
      ]
    });
    const topLevelFixture = TestBed.createComponent(MyCodingJobsComponent);
    const topLevelComponent = topLevelFixture.componentInstance;

    topLevelFixture.detectChanges();

    expect(topLevelComponent.selectedWorkspaceIds()).toEqual([1, 2]);
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledTimes(2);
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledWith(
      1,
      undefined,
      undefined,
      expect.objectContaining({
        assignedTo: 'me'
      })
    );
    expect(codingJobBackendService.getCodingJobs).toHaveBeenCalledWith(
      2,
      undefined,
      undefined,
      expect.objectContaining({
        assignedTo: 'me'
      })
    );
  });

  it('keeps the select-all action out of the closed workspace selection text', () => {
    component.currentWorkspaces.set([
      { id: 1, name: 'Workspace 1' },
      { id: 2, name: 'Workspace 2' }
    ]);
    component.selectedWorkspaceIds.set([1, 2, -1]);

    expect(component.getWorkspaceFilterTriggerText()).toBe(
      'coding.my-coding-jobs.all-workspaces-selected'
    );
  });

  it('uses the table paginator when multiple workspaces are selected', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };
    codingJobBackendService.getCodingJobs.mockReturnValue(
      of({
        data: [completedJob],
        total: 1,
        page: 1
      })
    );
    component.isAuthorized.set(true);
    fixture.detectChanges();

    component.loadMyCodingJobs([
      { id: 1, name: 'Workspace 1' },
      { id: 2, name: 'Workspace 2' }
    ]);
    fixture.detectChanges();

    expect(component.serverPagingEnabled()).toBe(false);
    expect(component.dataSource.paginator).toBeTruthy();
    expect(fixture.nativeElement.querySelector('mat-paginator')).toBeTruthy();
  });

  it('counts review jobs as completed without adding them to total progress', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };
    const activeJob: CodingJob = {
      ...completedJob,
      id: 11,
      status: 'active',
      progress: 50,
      codedUnits: 1,
      totalUnits: 2
    };
    const reviewJob: CodingJob = {
      ...completedJob,
      id: 12,
      status: 'review',
      progress: 100,
      codedUnits: 3,
      totalUnits: 3
    };
    codingJobBackendService.getCodingJobs.mockReturnValueOnce(
      of({
        data: [activeJob, reviewJob],
        total: 2,
        page: 1
      })
    );

    component.loadMyCodingJobs([{ id: 1, name: 'Workspace 1' }]);

    expect(component.dataSource.data).toEqual([activeJob, reviewJob]);
    expect(component.totalProgress()).toBe(50);
    expect(component.totalCodedUnits()).toBe(1);
    expect(component.totalUnits()).toBe(2);
    expect(component.incompleteJobs()).toBe(1);
    expect(component.completedJobs()).toBe(1);
  });

  it('keeps all workspaces deselected without reloading jobs', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };
    const workspaces = [
      { id: 1, name: 'Workspace 1' },
      { id: 2, name: 'Workspace 2' }
    ];
    (component as unknown as { authWorkspaces: typeof workspaces })
      .authWorkspaces = workspaces;

    component.loadMyCodingJobs(workspaces);
    codingJobBackendService.getCodingJobs.mockClear();

    component.toggleAllWorkspaces();

    expect(component.selectedWorkspaceIds()).toEqual([]);
    expect(component.dataSource.data).toEqual([]);
    expect(component.jobsTotal()).toBe(0);
    expect(codingJobBackendService.getCodingJobs).not.toHaveBeenCalled();
  });

  it('clears stale jobs when auth data loses the last workspace', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };
    codingJobBackendService.getCodingJobs.mockReturnValueOnce(
      of({
        data: [completedJob],
        total: 1,
        page: 1,
        limit: 100
      })
    );
    const authDataSubject = new BehaviorSubject({
      userId: 7,
      workspaces: [{ id: 1, name: 'Workspace 1' }]
    });
    const appService = TestBed.inject(AppService) as unknown as {
      authData$: Observable<{
        userId: number;
        workspaces: { id: number; name: string }[];
      }>;
    };
    appService.authData$ = authDataSubject.asObservable();
    fixture.detectChanges();

    expect(component.dataSource.data).toEqual([completedJob]);

    authDataSubject.next({
      userId: 7,
      workspaces: []
    });

    expect(component.currentWorkspaces()).toEqual([]);
    expect(component.dataSource.data).toEqual([]);
    expect(component.originalData()).toEqual([]);
    expect(component.selectedWorkspaceIds()).toEqual([]);
    expect(component.jobsTotal()).toBe(0);
  });

  it('ignores stale coding job loads after a newer workspace request starts', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };
    const firstLoad = new Subject<{
      data: CodingJob[];
      total: number;
      page: number;
    }>();
    const secondLoad = new Subject<{
      data: CodingJob[];
      total: number;
      page: number;
    }>();
    const oldJob = {
      ...completedJob,
      id: 1,
      workspace_id: 1,
      name: 'Old workspace job'
    };
    const newJob = {
      ...completedJob,
      id: 5,
      workspace_id: 5,
      name: 'New workspace job'
    };

    codingJobBackendService.getCodingJobs
      .mockReturnValueOnce(firstLoad.asObservable())
      .mockReturnValueOnce(secondLoad.asObservable());

    component.loadMyCodingJobs([{ id: 1, name: 'Old workspace' }]);
    component.loadMyCodingJobs([{ id: 5, name: 'New workspace' }]);

    firstLoad.next({ data: [oldJob], total: 1, page: 1 });
    firstLoad.complete();
    expect(component.dataSource.data).toEqual([]);

    secondLoad.next({ data: [newJob], total: 1, page: 1 });
    secondLoad.complete();
    expect(component.dataSource.data).toEqual([newJob]);
  });

  it('clears stale jobs when loading the current workspace fails', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      getCodingJobs: jest.Mock;
    };
    codingJobBackendService.getCodingJobs.mockReturnValueOnce(
      throwError(() => new Error('load failed'))
    );
    component.dataSource.data = [completedJob];
    component.originalData.set([completedJob]);
    component.selectedWorkspaceIds.set([1]);
    component.totalProgress.set(100);
    component.totalCodedUnits.set(3);
    component.totalUnits.set(3);
    component.incompleteJobs.set(1);
    component.completedJobs.set(1);

    component.loadMyCodingJobs([{ id: 5, name: 'Target workspace' }]);

    expect(component.dataSource.data).toEqual([]);
    expect(component.originalData()).toEqual([]);
    expect(component.selectedWorkspaceIds()).toEqual([]);
    expect(component.totalProgress()).toBe(0);
    expect(component.totalCodedUnits()).toBe(0);
    expect(component.totalUnits()).toBe(0);
    expect(component.incompleteJobs()).toBe(0);
    expect(component.completedJobs()).toBe(0);
    expect(component.isLoading()).toBe(false);
  });

  it('opens backend-generated replay URLs on the current frontend origin', () => {
    const codingJobBackendService = TestBed.inject(
      CodingJobBackendService
    ) as unknown as {
      startCodingJob: jest.Mock;
    };
    const prepared = new Subject();
    codingJobBackendService.startCodingJob.mockReturnValueOnce(prepared);
    const replayWindow = { location: { replace: jest.fn() }, close: jest.fn() };
    const open = jest.spyOn(window, 'open').mockReturnValueOnce(replayWindow as unknown as Window);

    component.startCodingJob(completedJob);

    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(replayWindow.location.replace).not.toHaveBeenCalled();
    prepared.next({ total: 1, firstReplayUrl: 'http://localhost:3333/#/replay/person/unit/0/var' });
    prepared.complete();
    expect(replayWindow.location.replace).toHaveBeenCalledWith(
      'http://localhost/#/replay/person/unit/0/var?mode=coding&codingJobId=10&workspaceId=1'
    );
    expect(replayWindow.close).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('offers same-tab replay when the browser rejects the new tab', () => {
    const open = jest.spyOn(window, 'open').mockReturnValueOnce(null);
    const snackBar = TestBed.inject(MatSnackBar);
    component.startCodingJob(completedJob);
    expect(snackBar.open).toHaveBeenCalledWith(
      'ui-text.my-coding-jobs.replay-blocked',
      'ui-text.my-coding-jobs.open-replay-in-current-tab'
    );
    expect(snackBar.open).not.toHaveBeenCalledWith('coding.my-coding-jobs.preparing-replay', expect.anything(), expect.anything());
    open.mockRestore();
  });
  it('renders the empty state after delayed authorization without workspaces', async () => {
    const auth = new Subject<{ userId: number; workspaces: [] }>();
    const appService = TestBed.inject(AppService) as unknown as { authData$: Observable<unknown> };
    appService.authData$ = auth;
    fixture.autoDetectChanges();
    await fixture.whenStable();
    auth.next({ userId: 7, workspaces: [] });
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('home.no-user-workspaces');
    expect(fixture.nativeElement.querySelector('.filter-row')).not.toBeNull();
  });

  it('ends the loading view after a delayed job-list error', async () => {
    const response = new Subject<{ data: CodingJob[]; total: number; page: number; limit: number }>();
    jest.spyOn(TestBed.inject(CodingJobBackendService), 'getCodingJobs').mockReturnValue(response);
    const appService = TestBed.inject(AppService) as unknown as { authData$: Observable<unknown> };
    appService.authData$ = of({ userId: 7, workspaces: [{ id: 1, name: 'Workspace' }] });
    fixture.autoDetectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.loading-container')).not.toBeNull();
    response.error(new Error('failed'));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.loading-container')).toBeNull();
    expect(fixture.nativeElement.querySelector('.filter-row')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('coding.my-coding-jobs.error-loading-jobs');
    expect(fixture.nativeElement.textContent).not.toContain('coding.my-coding-jobs.no-jobs-assigned');
  });

  it('keeps the filter controls and last loaded jobs during a failed background refresh', async () => {
    const auth = new BehaviorSubject({ userId: 7, workspaces: [{ id: 1, name: 'Workspace' }] });
    const appService = TestBed.inject(AppService) as unknown as { authData$: Observable<unknown> };
    appService.authData$ = auth;
    const backend = TestBed.inject(CodingJobBackendService);
    jest.spyOn(backend, 'getCodingJobs').mockReturnValue(of({
      data: [completedJob], total: 1, page: 1, limit: 100
    }));
    fixture.detectChanges();
    const filters = fixture.nativeElement.querySelector('.filter-row');
    const pending = new Subject<{ data: CodingJob[]; total: number; page: number; limit: number }>();
    (backend.getCodingJobs as jest.Mock).mockReturnValue(pending);
    auth.next({ userId: 7, workspaces: [{ id: 1, name: 'Workspace' }] });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.filter-row')).toBe(filters);
    expect(component.isLoading()).toBe(false);
    pending.error(new Error('offline'));
    await fixture.whenStable();
    expect(component.dataSource.data).toEqual([completedJob]);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('retains the selected job across automatic updates with new row objects', () => {
    const backend = TestBed.inject(CodingJobBackendService);
    jest.spyOn(backend, 'getCodingJobs').mockReturnValue(of({ data: [completedJob], total: 1 }));
    fixture.detectChanges();
    component.loadMyCodingJobs([{ id: 1, name: 'Workspace' }]);
    component.selectRow(component.dataSource.data[0]);
    const updated = { ...completedJob, name: 'Updated job' };
    (backend.getCodingJobs as jest.Mock).mockReturnValue(of({ data: [updated], total: 1 }));
    component.loadMyCodingJobs([{ id: 1, name: 'Workspace' }], true);
    const selection = (component as unknown as { selection: { selected: CodingJob[] } }).selection;
    expect(selection.selected).toEqual([updated]);
    expect(selection.selected[0]).toBe(updated);
  });

  it('adds newly assigned workspaces to the default all-workspaces selection', () => {
    const auth = new BehaviorSubject({ userId: 7, workspaces: [{ id: 1, name: 'First workspace' }] });
    const appService = TestBed.inject(AppService) as unknown as { authData$: Observable<unknown> };
    appService.authData$ = auth;
    const getJobs = jest.spyOn(TestBed.inject(CodingJobBackendService), 'getCodingJobs');
    fixture.detectChanges();

    getJobs.mockClear();
    auth.next({ userId: 7, workspaces: [...auth.value.workspaces, { id: 2, name: 'New workspace' }] });
    expect(component.selectedWorkspaceIds()).toEqual([1, 2]);
    expect(getJobs.mock.calls.map(([workspaceId]) => workspaceId)).toEqual([1, 2]);
  });

  it('preserves a manually selected workspace when more assignments arrive', () => {
    const auth = new BehaviorSubject({
      userId: 7,
      workspaces: [{ id: 1, name: 'First workspace' }, { id: 2, name: 'Second workspace' }]
    });
    const appService = TestBed.inject(AppService) as unknown as { authData$: Observable<unknown> };
    appService.authData$ = auth;
    const getJobs = jest.spyOn(TestBed.inject(CodingJobBackendService), 'getCodingJobs');
    fixture.detectChanges();

    component.selectedWorkspaceIds.set([2]);
    component.onWorkspaceFilterChange();
    getJobs.mockClear();
    auth.next({ userId: 7, workspaces: [...auth.value.workspaces, { id: 3, name: 'New workspace' }] });
    expect(component.selectedWorkspaceIds()).toEqual([2]);
    expect(getJobs.mock.calls.map(([workspaceId]) => workspaceId)).toEqual([2]);
  });

  it('shows a retry after failed assignment refresh and returns to the empty state after success', async () => {
    const auth = new BehaviorSubject({ userId: 7, workspaces: [] });
    const appService = TestBed.inject(AppService);
    (appService as unknown as { authData$: Observable<unknown> }).authData$ = auth;
    const refresh = jest.spyOn(appService, 'refreshAuthData').mockReturnValueOnce(of('failed'));
    fixture.autoDetectChanges();
    await fixture.whenStable();

    component.refreshAssignments();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('home.auth-data-load-error');
    const retryButton = fixture.nativeElement.querySelector('.no-data-message button');
    expect(retryButton).not.toBeNull();

    refresh.mockImplementationOnce(() => {
      auth.next(auth.value);
      return of('updated');
    });
    retryButton.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('home.no-user-workspaces');
  });
});
