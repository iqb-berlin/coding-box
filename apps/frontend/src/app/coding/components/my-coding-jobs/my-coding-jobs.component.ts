import {
  Component, OnInit, OnDestroy, inject, DestroyRef, OnChanges, signal, input, viewChild, effect, ChangeDetectionStrategy
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  MatPaginator,
  MatPaginatorModule,
  MatPaginatorIntl,
  PageEvent
} from '@angular/material/paginator';
import {
  MatCell,
  MatCellDef,
  MatColumnDef,
  MatHeaderCell,
  MatHeaderCellDef,
  MatHeaderRow,
  MatHeaderRowDef,
  MatRow,
  MatRowDef,
  MatTable,
  MatTableDataSource
} from '@angular/material/table';
import {
  MatFormField,
  MatLabel,
  MatOption,
  MatSelect,
  MatSelectTrigger
} from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { SelectionModel } from '@angular/cdk/collections';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatButton, MatIconButton } from '@angular/material/button';
import { DatePipe } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import {
  debounceTime, distinctUntilChanged, forkJoin, Subject, Subscription
} from 'rxjs';
import { finalize, map } from 'rxjs/operators';
import { GermanPaginatorIntl } from '../../../shared/services/german-paginator-intl.service';
import { AppService } from '../../../core/services/app.service';
import { CodingJobBackendService } from '../../services/coding-job-backend.service';
import { CodingJob, Variable } from '../../models/coding-job.model';
import { WorkspaceFullDto } from '../../../../../../../api-dto/workspaces/workspace-full-dto';
import { ConfirmDialogComponent } from '../../../shared/confirm-dialog/confirm-dialog.component';
import {
  appendReplayUrlParams,
  normalizeReplayUrlToCurrentOrigin
} from '../../utils/replay-url.util';
import { viewRefreshEvents } from '../../../shared/utils/view-refresh';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'coding-box-my-coding-jobs',
  templateUrl: './my-coding-jobs.component.html',
  styleUrls: ['./my-coding-jobs.component.scss'],
  standalone: true,
  imports: [
    TranslateModule,
    FormsModule,
    DatePipe,
    MatIcon,
    MatHeaderCell,
    MatCell,
    MatHeaderRow,
    MatRow,
    MatProgressSpinner,
    MatTable,
    MatHeaderCellDef,
    MatCellDef,
    MatHeaderRowDef,
    MatRowDef,
    MatColumnDef,
    MatPaginatorModule,
    MatIconButton,
    MatButton,
    MatTooltipModule,
    MatFormField,
    MatLabel,
    MatInputModule,
    MatSelect,
    MatSelectTrigger,
    MatOption,
    MatDialogModule
  ],
  providers: [{ provide: MatPaginatorIntl, useClass: GermanPaginatorIntl }]
})
export class MyCodingJobsComponent
implements OnInit, OnDestroy, OnChanges {
  appService = inject(AppService);
  codingJobBackendService = inject(CodingJobBackendService);
  private snackBar = inject(MatSnackBar);
  private dialog = inject(MatDialog);

  private readonly destroyRef = inject(DestroyRef);
  private translateService = inject(TranslateService);
  private route = inject(ActivatedRoute);

  protected displayedColumns: string[] = [
    'actions',
    'name',
    'description',
    'status',
    'variables',
    'variableBundles',
    'progress',
    'created_at',
    'updated_at'
  ];

  dataSource = new MatTableDataSource<CodingJob>([]);
  protected selection = new SelectionModel<CodingJob>(true, []);
  readonly isLoading = signal(false);
  readonly currentUserId = signal(0);
  readonly isAuthorized = signal(false);

  readonly totalProgress = signal(0);
  readonly totalCodedUnits = signal(0);
  readonly totalUnits = signal(0);
  readonly incompleteJobs = signal(0);
  readonly completedJobs = signal(0);

  protected readonly selectedStatus = signal<string | null>(null);
  protected readonly selectedJobName = signal<string | null>(null);
  readonly selectedWorkspaceIds = signal<number[]>([]);
  readonly originalData = signal<CodingJob[]>([]);
  readonly currentWorkspaces = signal<WorkspaceFullDto[]>([]);
  readonly jobsTotal = signal(0);
  protected readonly pageSize = signal(50);
  protected readonly pageIndex = signal(0);
  readonly serverPagingEnabled = signal(false);
  private authWorkspaces: WorkspaceFullDto[] = [];
  private loadJobsSubscription?: Subscription;
  private jobNameFilterSubscription?: Subscription;
  private workspaceToggleInProgress = false;
  private workspaceSelectionInitialized = false;
  private allWorkspacesSelected = false;
  private initialWorkspaceFilterId: number | null = null;
  private readonly jobNameFilterChanges = new Subject<string>();
  private readonly windowFocusReloadThrottleMs = 10000;
  private lastWindowFocusReloadAt = 0;
  readonly jobsLoadFailed = signal(false);
  readonly assignmentsLoadFailed = signal(false);
  readonly assignmentsRefreshing = signal(false);
  private loadingJobs = false;

  readonly workspaceId = input<number | null>(null);

  readonly paginatorRef = viewChild(MatPaginator);
  private readonly synchronizePaginator = effect(() => this.configureClientPaginator());

  private handleWindowFocus = () => {
    if (!this.isAuthorized() || this.isLoading()) {
      return;
    }
    const now = Date.now();
    if (now - this.lastWindowFocusReloadAt < this.windowFocusReloadThrottleMs) {
      return;
    }
    this.lastWindowFocusReloadAt = now;
    this.refreshAssignments();
  };

  ngOnInit(): void {
    this.initialWorkspaceFilterId = this.getInitialWorkspaceFilterIdFromRoute();

    this.jobNameFilterSubscription = this.jobNameFilterChanges
      .pipe(debounceTime(300), distinctUntilChanged())
      .subscribe(() => this.reloadFirstPage());

    this.appService.authData$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(authData => {
      const background = this.isAuthorized() && this.currentUserId() === authData.userId;
      if (!background) this.workspaceSelectionInitialized = false;
      this.assignmentsLoadFailed.set(false);
      this.currentUserId.set(authData.userId);
      this.isAuthorized.set(true);
      const workspaces = authData.workspaces || [];
      this.authWorkspaces = workspaces;
      this.loadMyCodingJobs(workspaces, background);
    });
    viewRefreshEvents().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(this.handleWindowFocus);
  }

  ngOnChanges(): void {
    if (this.authWorkspaces.length > 0) {
      this.workspaceSelectionInitialized = false;
      this.reloadFirstPage();
    }
  }

  ngOnDestroy(): void {
    this.loadJobsSubscription?.unsubscribe();
    this.jobNameFilterSubscription?.unsubscribe();
  }

  loadMyCodingJobs(workspaces: [] | WorkspaceFullDto[], background = false): void {
    const targetWorkspaces = this.getTargetWorkspaces(workspaces || []);
    this.currentWorkspaces.set(targetWorkspaces);
    this.loadingJobs = true;
    this.isLoading.set(!background);
    if (!background) this.jobsLoadFailed.set(false);

    this.loadJobsSubscription?.unsubscribe();

    if (targetWorkspaces.length > 0) {
      this.updateWorkspaceSelection(targetWorkspaces);
      const selectedWorkspaces = this.getSelectedWorkspaces();
      if (selectedWorkspaces.length === 0) {
        this.clearLoadedJobData();
        this.jobsLoadFailed.set(false);
        this.loadingJobs = false;
        this.isLoading.set(false);
        return;
      }

      this.serverPagingEnabled.set(selectedWorkspaces.length === 1);
      this.configureClientPaginator();
      const workspaceJobsObservables = selectedWorkspaces.map(workspace => this.codingJobBackendService
        .getCodingJobs(
          workspace.id,
          this.serverPagingEnabled() ? this.pageIndex() + 1 : undefined,
          this.serverPagingEnabled() ? this.pageSize() : undefined,
          {
            assignedTo: 'me',
            ...(background ? { background: true } : {}),
            status: this.selectedStatus() || undefined,
            jobName: this.normalizeJobNameFilter()
          }
        )
        .pipe(map(response => ({
          data: response.data,
          total: response.total ?? response.data.length
        })))
      );

      this.loadJobsSubscription = forkJoin(workspaceJobsObservables).subscribe({
        next: workspaceJobResponses => {
          this.jobsLoadFailed.set(false);
          this.loadingJobs = false;
          const assignedJobs = workspaceJobResponses.flatMap(
            response => response.data
          );
          const selectedIds = new Set(this.selection.selected.map(job => job.id));
          this.selection.clear();
          this.selection.select(...assignedJobs.filter(job => selectedIds.has(job.id)));
          this.originalData.set([...assignedJobs]);
          this.dataSource.data = assignedJobs;
          this.jobsTotal.set(workspaceJobResponses.reduce((sum, response) => sum + response.total, 0));
          this.calculateTotalProgress(assignedJobs);
          this.isLoading.set(false);

          this.configureClientPaginator();
        },
        error: () => {
          this.jobsLoadFailed.set(true);
          this.loadingJobs = false;
          const errorMessage = this.translateService.instant(
            'coding.my-coding-jobs.error-loading-jobs'
          );
          if (!background) {
            this.snackBar.open(
              errorMessage,
              this.translateService.instant('close'),
              { duration: 3000 }
            );
          }
          if (!background) this.clearLoadedJobs();
          this.isLoading.set(false);
        }
      });
    } else {
      this.clearLoadedJobData();
      this.selectedWorkspaceIds.set([]);
      this.jobsLoadFailed.set(false);
      this.loadingJobs = false;
      this.isLoading.set(false);
    }
  }

  refreshAssignments(): void {
    if (this.assignmentsRefreshing() || this.loadingJobs) return;
    this.assignmentsRefreshing.set(true);
    this.appService.refreshAuthData().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: outcome => {
        if (outcome === 'failed') this.assignmentsLoadFailed.set(true);
      },
      error: () => { this.assignmentsRefreshing.set(false); this.assignmentsLoadFailed.set(true); },
      complete: () => { this.assignmentsRefreshing.set(false); }
    });
  }

  protected get emptyMessageKey(): string {
    if (this.assignmentsLoadFailed()) return 'home.auth-data-load-error';
    if (this.jobsLoadFailed()) return 'coding.my-coding-jobs.error-loading-jobs';
    if (this.authWorkspaces.length === 0) return 'home.no-user-workspaces';
    if (this.selectedStatus() || this.selectedJobName()?.trim() || this.selectedWorkspaceIds().length === 0) {
      return 'ui-text.assignment-status.no-matching-jobs';
    }
    return 'coding.my-coding-jobs.no-jobs-assigned';
  }

  private clearLoadedJobData(): void {
    this.selection.clear();
    this.dataSource.data = [];
    this.originalData.set([]);
    this.jobsTotal.set(0);
    this.serverPagingEnabled.set(false);
    this.totalProgress.set(0);
    this.totalCodedUnits.set(0);
    this.totalUnits.set(0);
    this.incompleteJobs.set(0);
    this.completedJobs.set(0);
    this.configureClientPaginator();
  }

  private clearLoadedJobs(): void {
    this.clearLoadedJobData();
    this.selectedWorkspaceIds.set([]);
    this.workspaceSelectionInitialized = false;
  }

  private configureClientPaginator(): void {
    this.dataSource.paginator = !this.serverPagingEnabled() ?
      this.paginatorRef() ?? null :
      null;
  }

  private getTargetWorkspaces(
    workspaces: WorkspaceFullDto[]
  ): WorkspaceFullDto[] {
    if (!this.workspaceId()) {
      return workspaces;
    }

    return workspaces.filter(workspace => workspace.id === this.workspaceId());
  }

  private getSelectedWorkspaces(): WorkspaceFullDto[] {
    const selectedWorkspaceIds = this.selectedWorkspaceIds().filter(
      id => id !== -1
    );
    return this.currentWorkspaces().filter(workspace => selectedWorkspaceIds.includes(workspace.id)
    );
  }

  private updateWorkspaceSelection(workspaces: WorkspaceFullDto[]): void {
    const availableIds = workspaces.map(workspace => workspace.id);
    if (!this.workspaceSelectionInitialized) {
      const requestedId = this.workspaceId() || this.initialWorkspaceFilterId;
      const requestedWorkspace = workspaces.find(workspace => workspace.id === requestedId);
      this.allWorkspacesSelected = !requestedWorkspace;
      this.selectedWorkspaceIds.set(requestedWorkspace ? [requestedWorkspace.id] : availableIds);
      this.workspaceSelectionInitialized = true;
    } else if (this.allWorkspacesSelected) {
      this.selectedWorkspaceIds.set(availableIds);
    } else {
      this.selectedWorkspaceIds.update(ids => ids.filter(id => availableIds.includes(id)));
    }
  }

  private normalizeJobNameFilter(): string | undefined {
    const normalized = this.selectedJobName()?.trim();
    return normalized || undefined;
  }

  private getInitialWorkspaceFilterIdFromRoute(): number | null {
    const queryWorkspaceId = this.toValidWorkspaceId(
      this.route.snapshot.queryParamMap.get('workspaceId')
    );
    if (queryWorkspaceId) {
      return queryWorkspaceId;
    }

    let currentRoute: ActivatedRoute | null = this.route;
    while (currentRoute) {
      const routeWorkspaceId = this.toValidWorkspaceId(
        currentRoute.snapshot.paramMap.get('ws')
      );
      if (routeWorkspaceId) {
        return routeWorkspaceId;
      }
      currentRoute = currentRoute.parent;
    }

    return null;
  }

  private toValidWorkspaceId(value: number | string | null | undefined): number | null {
    const workspaceId = Number(value);
    return Number.isInteger(workspaceId) && workspaceId > 0 ? workspaceId : null;
  }

  protected onStatusFilterChange(): void {
    this.reloadFirstPage();
  }

  protected onJobNameFilterChange(): void {
    this.jobNameFilterChanges.next(this.selectedJobName() ?? '');
  }

  protected onWorkspaceFilterChange(): void {
    if (this.workspaceToggleInProgress) {
      return;
    }
    this.selectedWorkspaceIds.set(this.selectedWorkspaceIds().filter(id => id !== -1));
    this.allWorkspacesSelected = this.isAllWorkspacesSelected();
    this.reloadFirstPage();
  }

  protected isAllWorkspacesSelected(): boolean {
    if (this.currentWorkspaces().length === 0) return false;
    return this.currentWorkspaces().every(ws => this.selectedWorkspaceIds().includes(ws.id)
    );
  }

  toggleAllWorkspaces(): void {
    this.workspaceToggleInProgress = true;
    this.allWorkspacesSelected = !this.isAllWorkspacesSelected();
    if (!this.allWorkspacesSelected) {
      this.selectedWorkspaceIds.set([]);
    } else {
      this.selectedWorkspaceIds.set(this.currentWorkspaces().map(ws => ws.id));
    }
    this.reloadFirstPage();
    queueMicrotask(() => {
      this.workspaceToggleInProgress = false;
    });
  }

  getWorkspaceFilterTriggerText(): string {
    const selectedWorkspaces = this.getSelectedWorkspaces();
    if (selectedWorkspaces.length === 0) {
      return '';
    }

    if (selectedWorkspaces.length === this.currentWorkspaces().length) {
      return this.translateService.instant(
        'coding.my-coding-jobs.all-workspaces-selected'
      );
    }

    const [firstWorkspace] = selectedWorkspaces;
    const additionalWorkspacesCount = selectedWorkspaces.length - 1;
    if (additionalWorkspacesCount === 0) {
      return firstWorkspace.name || '';
    }

    return this.translateService.instant(
      'coding.my-coding-jobs.workspaces-selected-summary',
      {
        first: firstWorkspace.name || '',
        count: additionalWorkspacesCount
      }
    );
  }

  protected onPageChange(event: PageEvent): void {
    this.pageIndex.set(event.pageIndex);
    this.pageSize.set(event.pageSize);
    this.selection.clear();
    if (this.serverPagingEnabled()) {
      this.loadMyCodingJobs(this.authWorkspaces);
    }
  }

  private reloadFirstPage(): void {
    this.pageIndex.set(0);
    this.selection.clear();
    this.loadMyCodingJobs(this.authWorkspaces);
  }

  protected selectRow(row: CodingJob): void {
    this.selection.toggle(row);
  }

  startCodingJob(job: CodingJob): void {
    const replayWindow = window.open('about:blank', '_blank');
    if (replayWindow) replayWindow.opener = null;
    let replayOpened = false;
    const startingMessage = this.translateService.instant(
      'coding.my-coding-jobs.starting-job',
      { name: job.name }
    );
    const loadingSnack = this.snackBar.open(startingMessage, '', {
      duration: 3000
    });

    const openAsReview = this.isReadOnlyReviewJob(job);
    const replayRequest = openAsReview ?
      this.codingJobBackendService.prepareCodingJobReview(
        job.workspace_id,
        job.id
      ) :
      this.codingJobBackendService.startCodingJob(job.workspace_id, job.id);

    replayRequest.pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        loadingSnack.dismiss();
        if (!replayOpened && replayWindow && !replayWindow.closed) replayWindow.close();
      })
    )
      .subscribe({
        next: result => {
          if (!result || result.total === 0) {
            const noResponsesMessage = this.translateService.instant(
              'coding.my-coding-jobs.no-matching-responses'
            );
            this.snackBar.open(noResponsesMessage, 'Info', { duration: 3000 });
            return;
          }

          if (!result.firstReplayUrl) {
            const errorMessage = this.translateService.instant(
              'coding.my-coding-jobs.error-starting-job'
            );
            this.snackBar.open(
              errorMessage,
              this.translateService.instant('close'),
              { duration: 3000 }
            );
            return;
          }

          const replayUrl = appendReplayUrlParams(
            normalizeReplayUrlToCurrentOrigin(result.firstReplayUrl),
            {
              mode: openAsReview ? 'coding-review' : 'coding',
              codingJobId: job.id,
              workspaceId: job.workspace_id
            }
          );

          if (!replayWindow || replayWindow.closed) {
            this.offerReplayInCurrentTab(replayUrl);
            return;
          }
          replayWindow.location.replace(replayUrl);
          replayOpened = true;
          const preparedMessage = this.translateService.instant(
            'coding.my-coding-jobs.preparing-replay',
            { count: result.total }
          );
          this.snackBar.open(
            preparedMessage,
            this.translateService.instant('close'),
            { duration: 3000 }
          );
        },
        error: () => {
          const errorMessage = this.translateService.instant(
            'coding.my-coding-jobs.error-starting-job'
          );
          this.snackBar.open(
            errorMessage,
            this.translateService.instant('close'),
            { duration: 3000 }
          );
        }
      });
  }

  private offerReplayInCurrentTab(replayUrl: string): void {
    this.snackBar.open(
      this.translateService.instant('ui-text.my-coding-jobs.replay-blocked'),
      this.translateService.instant('ui-text.my-coding-jobs.open-replay-in-current-tab')
    ).onAction().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => window.location.assign(replayUrl));
  }

  getStartCodingJobLabel(job: CodingJob): string {
    if (this.isReadOnlyReviewJob(job)) {
      return this.translateService.instant(
        'coding.my-coding-jobs.open-review'
      );
    }

    if (job.status === 'completed') {
      return this.translateService.instant(
        'coding.my-coding-jobs.restart-coding'
      );
    }

    return this.translateService.instant('coding.my-coding-jobs.start-coding');
  }

  protected getStartCodingJobIcon(job: CodingJob): string {
    if (this.isReadOnlyReviewJob(job)) {
      return 'visibility';
    }

    return 'play_arrow';
  }

  protected canSubmitForReview(job: CodingJob): boolean {
    return job.status === 'completed';
  }

  protected getSubmitForReviewLabel(): string {
    return this.translateService.instant(
      'coding.my-coding-jobs.submit-for-review'
    );
  }

  submitCodingJobForReview(job: CodingJob): void {
    if (!this.canSubmitForReview(job)) {
      return;
    }

    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '440px',
      data: {
        title: this.translateService.instant(
          'coding.my-coding-jobs.submit-for-review-title'
        ),
        message: this.translateService.instant(
          'coding.my-coding-jobs.submit-for-review-message'
        ),
        confirmButtonText: this.translateService.instant(
          'coding.my-coding-jobs.submit-for-review-confirm'
        ),
        cancelButtonText: this.translateService.instant('common.cancel')
      }
    });

    dialogRef.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(confirmed => {
      if (!confirmed) {
        return;
      }

      this.codingJobBackendService
        .submitCodingJobForReview(job.workspace_id, job.id).pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: () => {
            this.snackBar.open(
              this.translateService.instant(
                'coding.my-coding-jobs.submit-for-review-success',
                { name: job.name }
              ),
              this.translateService.instant('close'),
              { duration: 3000 }
            );
            this.reloadFirstPage();
          },
          error: () => {
            this.snackBar.open(
              this.translateService.instant(
                'coding.my-coding-jobs.submit-for-review-error'
              ),
              this.translateService.instant('close'),
              { duration: 3000 }
            );
          }
        });
    });
  }

  protected getStatusClass(status: string): string {
    switch (status) {
      case 'active':
        return 'status-active';
      case 'completed':
        return 'status-completed';
      case 'results_applied':
        return 'status-results-applied';
      case 'pending':
        return 'status-pending';
      case 'paused':
        return 'status-paused';
      case 'open':
        return 'status-open';
      case 'review':
        return 'status-review';
      default:
        return '';
    }
  }

  protected getStatusText(status: string): string {
    switch (status) {
      case 'active':
        return this.translateService.instant(
          'coding.my-coding-jobs.job-status-active'
        );
      case 'completed':
        return this.translateService.instant(
          'coding.my-coding-jobs.job-status-completed'
        );
      case 'results_applied':
        return this.translateService.instant(
          'coding.my-coding-jobs.job-status-results-applied'
        );
      case 'pending':
        return this.translateService.instant(
          'coding.my-coding-jobs.job-status-pending'
        );
      case 'paused':
        return this.translateService.instant(
          'coding.my-coding-jobs.job-status-paused'
        );
      case 'open':
        return this.translateService.instant(
          'coding.my-coding-jobs.job-status-open'
        );
      case 'review':
        return this.translateService.instant(
          'coding.my-coding-jobs.job-status-review'
        );
      default:
        return status;
    }
  }

  protected getVariables(job: CodingJob): string {
    if (job.assignedVariables && job.assignedVariables.length > 0) {
      return this.formatAssignedVariables(job.assignedVariables);
    }
    if (job.variables && job.variables.length > 0) {
      return this.formatAssignedVariables(job.variables);
    }
    return this.translateService.instant('coding.my-coding-jobs.no-variables');
  }

  protected getVariableBundles(job: CodingJob): string {
    if (job.assignedVariableBundles && job.assignedVariableBundles.length > 0) {
      const count = job.assignedVariableBundles.length;
      const maxToShow = 2;
      const bundleNames = job.assignedVariableBundles.map(
        b => b.name || this.translateService.instant('unknown')
      );

      if (bundleNames.length <= maxToShow) {
        return `${count} (${bundleNames.join(', ')})`;
      }

      const preview = bundleNames.slice(0, maxToShow).join(', ');
      return `${count} (${preview}, +${count - maxToShow} weitere)`;
    }

    return this.translateService.instant(
      'coding.my-coding-jobs.no-variable-bundles'
    );
  }

  protected getProgress(job: CodingJob): string {
    if (!job.totalUnits || job.totalUnits === 0) {
      return this.translateService.instant('coding.my-coding-jobs.no-tasks');
    }
    const progress = job.progress || 0;
    const coded = job.codedUnits || 0;
    const total = job.totalUnits;

    return `${progress}% (${coded}/${total})`;
  }

  private calculateTotalProgress(assignedJobs: CodingJob[]): void {
    const activeJobs = assignedJobs.filter(job => job.status !== 'review');
    this.totalCodedUnits.set(activeJobs.reduce((sum, job) => sum + (job.codedUnits || 0), 0));
    this.totalUnits.set(activeJobs.reduce((sum, job) => sum + (job.totalUnits || 0), 0));
    this.totalProgress.set(this.totalUnits() > 0 ?
      Math.round((this.totalCodedUnits() / this.totalUnits()) * 100) :
      0);
    this.incompleteJobs.set(assignedJobs.filter(job => !this.isFinishedJob(job)).length);
    this.completedJobs.set(assignedJobs.filter(job => this.isFinishedJob(job)).length);
  }

  private isFinishedJob(job: CodingJob): boolean {
    return ['completed', 'review', 'results_applied'].includes(job.status);
  }

  private isReadOnlyReviewJob(job: CodingJob): boolean {
    return job.status === 'review' || job.status === 'results_applied';
  }

  private formatAssignedVariables(assignedVariables: Variable[]): string {
    if (!assignedVariables || assignedVariables.length === 0) {
      return this.translateService.instant(
        'coding.my-coding-jobs.no-variables'
      );
    }

    const maxToShow = 3;
    const variableNames = assignedVariables.map(v => {
      const unitName = v.unitName || this.translateService.instant('unknown');
      const variableId =
        v.variableId || this.translateService.instant('unknown');
      return `${unitName}_${variableId}`;
    });

    if (variableNames.length <= maxToShow) {
      return variableNames.join(', ');
    }

    return `${variableNames.slice(0, maxToShow).join(', ')} +${variableNames.length - maxToShow} weitere`;
  }
}
