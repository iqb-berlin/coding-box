import { stopVariableAnalysis } from './variable-analysis-queue';

describe('stopVariableAnalysis', () => {
  function jobIn(state: string) {
    return {
      data: { workspaceId: 7, variableId: 'v' },
      getState: jest.fn().mockResolvedValue(state),
      updateData: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined)
    };
  }

  it.each(['waiting', 'prioritized', 'delayed'])('removes a %s job on cancellation', async state => {
    const job = jobIn(state);
    await stopVariableAnalysis(job, false);
    expect(job.remove).toHaveBeenCalledTimes(1);
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it.each(['completed', 'failed'])('only removes a %s job on explicit deletion', async state => {
    const job = jobIn(state);
    await stopVariableAnalysis(job, false);
    expect(job.remove).not.toHaveBeenCalled();
    await stopVariableAnalysis(job, true);
    expect(job.remove).toHaveBeenCalledTimes(1);
  });

  it('disables retries before attempting to remove a locked active job', async () => {
    const job = jobIn('active');
    job.remove.mockRejectedValue(new Error('locked'));
    await stopVariableAnalysis(job, true);
    expect(job.updateData).toHaveBeenCalledWith({ ...job.data, skipRetries: true });
    expect(job.updateData.mock.invocationCallOrder[0]).toBeLessThan(job.remove.mock.invocationCallOrder[0]);
  });
});
