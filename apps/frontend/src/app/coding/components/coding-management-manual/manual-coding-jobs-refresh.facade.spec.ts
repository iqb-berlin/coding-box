import { Component, inject } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { CodingJobsReloadScope, ManualCodingJobsRefreshFacade } from './manual-coding-jobs-refresh.facade';
import type { ManualCodingTab } from './manual-coding-planning';

@Component({
  standalone: true,
  template: '',
  providers: [ManualCodingJobsRefreshFacade]
})
class JobsRefreshHost {
  readonly refresh = inject(ManualCodingJobsRefreshFacade);
}

describe('ManualCodingJobsRefreshFacade', () => {
  let fixture: ComponentFixture<JobsRefreshHost>;
  let refresh: ManualCodingJobsRefreshFacade;
  let activeTab: ManualCodingTab;
  let productive: { loadCodingJobs: jest.Mock } | undefined;
  let training: { loadCodingJobs: jest.Mock } | undefined;
  let coderTrainings: { loadCoderTrainings: jest.Mock } | undefined;
  let workspaceChanges: Subject<number>;

  beforeEach(() => {
    jest.useFakeTimers();
    workspaceChanges = new Subject<number>();
    TestBed.configureTestingModule({
      imports: [JobsRefreshHost],
      providers: [{
        provide: AppService,
        useValue: { selectedWorkspaceId: 5, selectedWorkspaceId$: workspaceChanges }
      }]
    });
    fixture = TestBed.createComponent(JobsRefreshHost);
    refresh = fixture.componentInstance.refresh;
    activeTab = 'preparation';
    productive = { loadCodingJobs: jest.fn() };
    training = { loadCodingJobs: jest.fn() };
    coderTrainings = { loadCoderTrainings: jest.fn() };
    refresh.connectViews({
      activeTab: () => activeTab,
      productive: () => productive,
      training: () => training,
      coderTrainings: () => coderTrainings
    });
  });

  afterEach(() => {
    fixture.destroy();
    jest.useRealTimers();
  });

  it('consumes a hidden change once even when opening the tab with an explicit refresh', () => {
    activeTab = 'training';
    refresh.refreshAfterDataChange('productive');
    activeTab = 'execution';
    refresh.loadForTab(activeTab, { reloadCodingJobs: true, codingJobsReloadScope: 'active' });
    refresh.loadForTab(activeTab, {});
    jest.runOnlyPendingTimers();
    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(training?.loadCodingJobs).not.toHaveBeenCalled();
  });

  it('reloads only the already mounted list when training views appear separately', () => {
    training = undefined;
    refresh.refreshAfterDataChange('training');
    activeTab = 'training';
    refresh.loadForTab(activeTab, {});
    expect(coderTrainings?.loadCoderTrainings).toHaveBeenCalledTimes(1);

    training = { loadCodingJobs: jest.fn() };
    refresh.loadForTab(activeTab, {});
    expect(training.loadCodingJobs).not.toHaveBeenCalled();
    expect(coderTrainings?.loadCoderTrainings).toHaveBeenCalledTimes(1);
  });

  it('reloads productive jobs without requesting training data', () => {
    refresh.reload('productive');

    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(training?.loadCodingJobs).not.toHaveBeenCalled();
    expect(coderTrainings?.loadCoderTrainings).not.toHaveBeenCalled();
  });

  it('reloads training jobs together with the training list', () => {
    refresh.reload('training');

    expect(productive?.loadCodingJobs).not.toHaveBeenCalled();
    expect(training?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(coderTrainings?.loadCoderTrainings).toHaveBeenCalledTimes(1);
  });

  it('resolves the active scope when the reload is requested', () => {
    activeTab = 'execution';
    refresh.reload();
    activeTab = 'training';
    refresh.reload();

    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(training?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(coderTrainings?.loadCoderTrainings).toHaveBeenCalledTimes(1);
  });

  it.each<ManualCodingTab>(['preparation', 'planning', 'completion'])('keeps lists idle on %s', tab => {
    activeTab = tab;
    refresh.reload();
    refresh.refreshAfterDataChange('active');

    expect(productive?.loadCodingJobs).not.toHaveBeenCalled();
    expect(training?.loadCodingJobs).not.toHaveBeenCalled();
    expect(coderTrainings?.loadCoderTrainings).not.toHaveBeenCalled();
  });

  it('explicitly reloads both rendered scopes, including the training list', () => {
    refresh.reload('rendered');

    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(training?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(coderTrainings?.loadCoderTrainings).toHaveBeenCalledTimes(1);
  });

  it('refreshes the active list immediately and coalesces changes for hidden lists', () => {
    activeTab = 'execution';
    refresh.refreshAfterDataChange('rendered');
    refresh.refreshAfterDataChange('training');
    refresh.refreshAfterDataChange('training');

    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(training?.loadCodingJobs).not.toHaveBeenCalled();
    expect(coderTrainings?.loadCoderTrainings).not.toHaveBeenCalled();

    activeTab = 'training';
    refresh.reloadPendingForTab(activeTab);
    refresh.reloadPendingForTab(activeTab);

    expect(training?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(coderTrainings?.loadCoderTrainings).toHaveBeenCalledTimes(1);
    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
  });

  it('retains each hidden scope until its tab is visited', () => {
    refresh.refreshAfterDataChange('rendered');
    refresh.reloadPendingForTab('planning');
    refresh.reloadPendingForTab('execution');

    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
    expect(training?.loadCodingJobs).not.toHaveBeenCalled();

    refresh.reloadPendingForTab('training');
    expect(training?.loadCodingJobs).toHaveBeenCalledTimes(1);
  });

  it('does not apply pending changes to a replacement view', () => {
    refresh.refreshAfterDataChange('productive');
    productive = { loadCodingJobs: jest.fn() };
    activeTab = 'execution';
    refresh.loadForTab(activeTab, {});
    expect(productive.loadCodingJobs).not.toHaveBeenCalled();
  });

  it('leaves initial loading to the deferred views even after an explicit refresh', () => {
    activeTab = 'training';
    training = undefined;
    coderTrainings = undefined;
    refresh.loadForTab(activeTab, { reloadCodingJobs: true });
    training = { loadCodingJobs: jest.fn() };
    coderTrainings = { loadCoderTrainings: jest.fn() };
    refresh.loadForTab(activeTab, {});
    expect(training.loadCodingJobs).not.toHaveBeenCalled();
    expect(coderTrainings.loadCoderTrainings).not.toHaveBeenCalled();
  });

  it('debounces definition changes and retains the most recent requested scope', () => {
    const changes: CodingJobsReloadScope[] = [];
    refresh.definitionChanges$.subscribe(scope => changes.push(scope));
    refresh.definitionChanged('productive');
    jest.advanceTimersByTime(400);
    refresh.definitionChanged('training');
    jest.advanceTimersByTime(499);
    expect(changes).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(changes).toEqual(['training']);

    refresh.definitionChanged();
    jest.advanceTimersByTime(500);
    expect(changes).toEqual(['training', 'active']);
  });

  it('discards queued work on a workspace change and accepts definition changes in the new workspace', () => {
    const changed = jest.fn();
    refresh.definitionChanges$.subscribe(changed);
    refresh.definitionChanged('rendered');
    refresh.refreshAfterDataChange('rendered');
    activeTab = 'execution';

    workspaceChanges.next(6);
    jest.runOnlyPendingTimers();
    activeTab = 'training';
    refresh.reloadPendingForTab(activeTab);

    expect(changed).not.toHaveBeenCalled();
    expect(productive?.loadCodingJobs).not.toHaveBeenCalled();
    expect(training?.loadCodingJobs).not.toHaveBeenCalled();
    expect(coderTrainings?.loadCoderTrainings).not.toHaveBeenCalled();

    refresh.definitionChanged('training');
    jest.advanceTimersByTime(500);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith('training');
  });

  it('cancels debounced notifications on host destruction', () => {
    const changed = jest.fn();
    refresh.definitionChanges$.subscribe(changed);
    refresh.definitionChanged('rendered');
    refresh.refreshAfterDataChange('rendered');

    fixture.destroy();
    jest.runOnlyPendingTimers();

    expect(changed).not.toHaveBeenCalled();
    expect(productive?.loadCodingJobs).not.toHaveBeenCalled();
    expect(training?.loadCodingJobs).not.toHaveBeenCalled();
  });

  it('keeps pending work local to its component instance', () => {
    refresh.refreshAfterDataChange('productive');
    const other = TestBed.createComponent(JobsRefreshHost);
    const otherJobs = { loadCodingJobs: jest.fn() };
    other.componentInstance.refresh.connectViews({
      activeTab: () => 'execution',
      productive: () => otherJobs,
      training: () => undefined,
      coderTrainings: () => undefined
    });
    other.componentInstance.refresh.reloadPendingForTab('execution');
    expect(otherJobs.loadCodingJobs).not.toHaveBeenCalled();

    refresh.reloadPendingForTab('execution');
    expect(productive?.loadCodingJobs).toHaveBeenCalledTimes(1);
    other.destroy();
  });
});
