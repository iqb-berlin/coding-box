import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Subject, debounceTime, startWith, switchMap
} from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import type { ManualCodingTab } from './manual-coding-planning';

type JobList = 'productive' | 'training' | 'coderTrainings';
type JobListView = NonNullable<ReturnType<ManualCodingJobViews[JobList]>>;
export type CodingJobsReloadScope = 'active' | 'productive' | 'training' | 'rendered';

export interface JobListLoadOptions {
  reloadCodingJobs?: boolean;
  codingJobsReloadScope?: CodingJobsReloadScope;
}

/** Read deferred views at reload time, without importing their component classes. */
export interface ManualCodingJobViews {
  activeTab: () => ManualCodingTab;
  productive: () => { loadCodingJobs(): void } | undefined;
  training: () => { loadCodingJobs(): void } | undefined;
  coderTrainings: () => { loadCoderTrainings(): void } | undefined;
}

/** Synchronizes job lists after changes while keeping hidden/deferred lists idle. */
@Injectable()
export class ManualCodingJobsRefreshFacade {
  private readonly destroyRef = inject(DestroyRef);
  private readonly appService = inject(AppService);
  private readonly definitionChanges = new Subject<CodingJobsReloadScope>();
  readonly definitionChanges$ = this.appService.selectedWorkspaceId$.pipe(
    startWith(this.appService.selectedWorkspaceId),
    switchMap(() => this.definitionChanges.pipe(debounceTime(500))),
    takeUntilDestroyed(this.destroyRef)
  );

  // New views load in ngOnInit. Only an existing hidden instance can have stale data.
  private pendingViews = new WeakSet<JobListView>();
  private views: ManualCodingJobViews = {
    activeTab: () => 'preparation',
    productive: () => undefined,
    training: () => undefined,
    coderTrainings: () => undefined
  };

  constructor() {
    this.appService.selectedWorkspaceId$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.pendingViews = new WeakSet<JobListView>();
    });
  }

  connectViews(views: ManualCodingJobViews): void {
    this.views = views;
  }

  definitionChanged(scope: CodingJobsReloadScope = 'active'): void {
    this.definitionChanges.next(scope);
  }

  reload(scope: CodingJobsReloadScope = 'active'): void {
    for (const list of this.listsForScope(scope)) {
      const view = this.views[list]();
      if (view) this.reloadView(view);
    }
  }

  private reloadView(view: JobListView): void {
    this.pendingViews.delete(view);
    if ('loadCodingJobs' in view) view.loadCodingJobs();
    else view.loadCoderTrainings();
  }

  refreshAfterDataChange(scope: CodingJobsReloadScope): void {
    const visible = this.listsForTab(this.views.activeTab());
    for (const list of this.listsForScope(scope)) {
      const view = this.views[list]();
      if (!view) continue;
      if (visible.includes(list)) this.reloadView(view);
      else this.pendingViews.add(view);
    }
  }

  loadForTab(tab: 'training' | 'execution', options: JobListLoadOptions): void {
    if (options.reloadCodingJobs) this.reload(options.codingJobsReloadScope);
    this.reloadPendingForTab(tab);
  }

  reloadPendingForTab(tab: ManualCodingTab): void {
    for (const list of this.listsForTab(tab)) {
      const view = this.views[list]();
      if (view && this.pendingViews.has(view)) this.reloadView(view);
    }
  }

  private listsForScope(scope: CodingJobsReloadScope): JobList[] {
    switch (scope) {
      case 'productive': return ['productive'];
      case 'training': return ['training', 'coderTrainings'];
      case 'rendered': return ['productive', 'training', 'coderTrainings'];
      default: return this.listsForTab(this.views.activeTab());
    }
  }

  private listsForTab(tab: ManualCodingTab): JobList[] {
    switch (tab) {
      case 'execution': return ['productive'];
      case 'training': return ['training', 'coderTrainings'];
      default: return [];
    }
  }
}
