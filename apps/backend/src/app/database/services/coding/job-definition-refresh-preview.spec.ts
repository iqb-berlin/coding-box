import { buildJobDefinitionRefreshPreview } from './job-definition-refresh-preview';

describe('buildJobDefinitionRefreshPreview', () => {
  const itemKey = 'UNIT::V1';
  const planned = [{
    item: { itemKey, itemLabel: 'Variable 1' },
    response: { id: 17 },
    assignedCoderIds: [2]
  }];
  const existing = [{
    itemKey, responseId: 17, coderId: 1, taskCount: 1
  }];
  const counts = { existingJobsCount: 1, staleJobsCount: 0 };

  it('retains the response and transfers one task when the coder changes', () => {
    const preview = buildJobDefinitionRefreshPreview(3, planned, existing, counts, false);

    const codingTasksByCoderId = {
      1: {
        coderId: 1,
        existingCodingTasks: 1,
        plannedCodingTasks: 0,
        retainedCodingTasks: 0,
        addedCodingTasks: 0,
        removedCodingTasks: 1
      },
      2: {
        coderId: 2,
        existingCodingTasks: 0,
        plannedCodingTasks: 1,
        retainedCodingTasks: 0,
        addedCodingTasks: 1,
        removedCodingTasks: 0
      }
    };
    const differences = {
      existingCases: 1,
      plannedCases: 1,
      retainedCases: 1,
      addedCases: 0,
      removedCases: 0,
      addedCodingTasks: 1,
      removedCodingTasks: 1,
      codingTasksByCoderId
    };
    expect(preview).toEqual({
      jobDefinitionId: 3,
      ...counts,
      ...differences,
      canApply: true,
      itemDeltas: [{
        itemKey,
        itemLabel: 'Variable 1',
        ...differences,
        existingCodingTasks: 1,
        plannedCodingTasks: 1,
        retainedCodingTasks: 0
      }]
    });
  });

  it('blocks redistribution when existing jobs contain coding work', () => {
    const preview = buildJobDefinitionRefreshPreview(3, planned, existing, counts, true);
    expect(preview.canApply).toBe(false);
    expect(preview.blockingReason).toBeTruthy();
  });
});
