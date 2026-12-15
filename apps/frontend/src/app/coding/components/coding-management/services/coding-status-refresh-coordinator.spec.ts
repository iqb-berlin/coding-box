import { CodingStatusRefreshCoordinator } from './coding-status-refresh-coordinator';

describe('CodingStatusRefreshCoordinator', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('coalesces requests, rechecks running jobs at the deadline and retains the forced refresh', () => {
    let guarded = false;
    const refresh = jest.fn();
    const afterChange = jest.fn();
    const coordinator = new CodingStatusRefreshCoordinator(() => guarded, refresh, afterChange);
    coordinator.requestAutomatic();
    coordinator.requestAutomatic();
    guarded = true;
    jest.advanceTimersByTime(250);
    expect(refresh).not.toHaveBeenCalled();

    coordinator.deferIfGuarded(true);
    coordinator.requestAutomatic();
    guarded = false;
    const completion = { workspaceId: 1, kind: 'freshness-coding' as const, jobId: 'job-1' };
    coordinator.guardCleared(completion);
    coordinator.guardCleared(completion);
    expect(refresh.mock.calls).toEqual([[true]]);
    expect(afterChange).not.toHaveBeenCalled();
    expect(coordinator.consumeFreshnessCompletion('job-2')).toBe(false);
    expect(coordinator.consumeFreshnessCompletion('job-1')).toBe(true);
    expect(coordinator.consumeFreshnessCompletion('job-1')).toBe(false);
  });

  it('cancels a scheduled refresh when the view is destroyed', () => {
    const refresh = jest.fn();
    const coordinator = new CodingStatusRefreshCoordinator(() => false, refresh, jest.fn());
    coordinator.requestAutomatic();
    coordinator.cancelScheduledRefresh();
    jest.runAllTimers();
    expect(refresh).not.toHaveBeenCalled();
  });
});
