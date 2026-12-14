import {
  createMutationSummary, hasResponseChanges, mergeMutationSummary, updateResponseFreshness
} from './response-import-mutations';

describe('Response import mutations', () => {
  it.each([
    { addedUnitIds: [9] }, { changedUnitIds: [7] }, { addedResponseIds: [2] },
    { addedResponseCount: 1 }, { changedResponseCount: 1 }, { savedResponseCount: 1 }, { deletedResponseCount: 1 }
  ])('invalidates results for %j even if other counters are absent', summary => {
    expect(hasResponseChanges(summary)).toBe(true);
  });

  it('does not invalidate for skipped rows but retains them across batches', () => {
    const total = createMutationSummary();
    mergeMutationSummary(total, { skippedExistingUnitIds: [4], skippedExistingResponseCount: 3 });
    mergeMutationSummary(total, null);
    expect(hasResponseChanges(total)).toBe(false);
    mergeMutationSummary(total, { deletedResponseCount: 2, changedUnitIds: [1] });
    mergeMutationSummary(total, { deletedResponseCount: 1, changedUnitIds: [3] });
    expect(total).toMatchObject({
      skippedExistingResponseCount: 3, skippedExistingUnitIds: [4], deletedResponseCount: 3, changedUnitIds: [1, 3]
    });
    expect(hasResponseChanges(total)).toBe(true);
  });

  it('separates new units, merged responses and replaced units', async () => {
    const freshness = {
      markUnitsPendingAfterImport: jest.fn(), markResponsesPendingAfterImport: jest.fn(), markUnitsStaleAfterResultChange: jest.fn()
    };
    await updateResponseFreshness(5, {
      addedUnitIds: [1], addedResponseCount: 4, changedUnitIds: [2], changedResponseCount: 3, addedResponseIds: [7]
    }, freshness);
    expect(freshness.markUnitsPendingAfterImport).toHaveBeenCalledWith(5, [1], 4);
    expect(freshness.markResponsesPendingAfterImport).toHaveBeenCalledWith(5, [7]);
    expect(freshness.markUnitsStaleAfterResultChange).toHaveBeenCalledWith(5, [2], 'RESULT_UPDATED');
  });
});
