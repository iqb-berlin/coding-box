import { ManualCodingTabLoader } from './manual-coding-tab-loader';

function setup() {
  const actions = {
    markLoaded: jest.fn(),
    deferStatusChecks: jest.fn(() => false),
    restorePlanning: jest.fn(() => false),
    loadAnalysis: jest.fn(),
    loadPlanning: jest.fn(),
    loadExecutionStatistics: jest.fn(),
    loadCompletionStatistics: jest.fn(),
    loadJobs: jest.fn()
  };
  return { actions, loader: new ManualCodingTabLoader(actions) };
}

describe('ManualCodingTabLoader', () => {
  it('remembers only the last tab while workspace settings load', () => {
    const { loader, actions } = setup();
    loader.load('training', 4, null);
    loader.load('execution', 4, null);
    expect(actions.markLoaded).not.toHaveBeenCalled();
    expect(loader.tabToLoadAfterSettings(true, true, 'preparation')).toBe('execution');
    expect(loader.tabToLoadAfterSettings(true, true, 'preparation')).toBeNull();
    loader.load('execution', 4, true);
    expect(actions.loadJobs).toHaveBeenCalledWith('execution', {});
    expect(actions.loadExecutionStatistics).toHaveBeenCalledTimes(1);
  });

  it('discards deferred loads on workspace change or when refresh is disabled', () => {
    const { loader } = setup();
    loader.load('training', 4, null);
    loader.resetWorkspace();
    expect(loader.tabToLoadAfterSettings(true, false, 'execution')).toBe('execution');
    loader.load('training', 5, null);
    expect(loader.tabToLoadAfterSettings(false, true, 'execution')).toBeNull();
    expect(loader.tabToLoadAfterSettings(true, true, 'execution')).toBeNull();
  });

  it.each(['preparation', 'planning'] as const)('shows restored %s with automatic refresh disabled', tab => {
    const { loader, actions } = setup();
    loader.load(tab, 4, false);
    expect(actions.markLoaded).not.toHaveBeenCalled();
    actions.restorePlanning.mockReturnValue(true);
    loader.load(tab, 4, false);
    expect(actions.markLoaded).toHaveBeenCalledWith(tab);
    expect(actions.loadAnalysis).not.toHaveBeenCalled();
    expect(actions.loadPlanning).not.toHaveBeenCalled();
  });

  it.each(['planning', 'execution', 'completion'] as const)('defers %s status checks while leaving job lists accessible', tab => {
    const { loader, actions } = setup();
    actions.deferStatusChecks.mockReturnValue(true);
    loader.load(tab, 4, true);
    expect(actions.deferStatusChecks).toHaveBeenCalledWith(tab);
    expect(actions.loadPlanning).not.toHaveBeenCalled();
    expect(actions.loadExecutionStatistics).not.toHaveBeenCalled();
    expect(actions.loadCompletionStatistics).not.toHaveBeenCalled();
    expect(actions.loadJobs).toHaveBeenCalledTimes(tab === 'execution' ? 1 : 0);
  });

  it('forces a new plan and defers execution statistics while a guarded job is active', () => {
    const { loader, actions } = setup();
    loader.load('planning', 4, false, { forceRefresh: true });
    expect(actions.restorePlanning).not.toHaveBeenCalled();
    expect(actions.loadPlanning).toHaveBeenCalledWith(true);
    const options = { forceRefresh: true, reloadCodingJobs: true, deferStatusChecks: true };
    loader.load('execution', 4, false, options);
    expect(actions.loadExecutionStatistics).not.toHaveBeenCalled();
    expect(actions.loadJobs).toHaveBeenCalledWith('execution', options);
  });
});
