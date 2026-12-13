import { needsNewTrainingJobs, TrainingJobPlan } from './training-job-plan';

describe('training job changes', () => {
  const plan: TrainingJobPlan = {
    coderIds: [9, 1],
    variables: [{ unitName: 'U', variableId: 'v' }],
    bundles: [{ id: 2, name: 'Bundle' }],
    ordering: 'continuous',
    selection: 'oldest_first',
    referenceIds: [4, 3],
    referenceMode: 'different',
    profileId: 7
  };

  it('ignores selection order, bundle labels and explicit defaults without mutating input', () => {
    expect(needsNewTrainingJobs(plan, {
      ...plan,
      coderIds: [1, 9],
      variables: [{ ...plan.variables[0], sampleCount: 10, includeDeriveError: false }],
      bundles: [{
        id: 2, name: 'Renamed', caseOrderingMode: 'continuous', sampleCount: 10
      }],
      referenceIds: [3, 4]
    })).toBe(false);
    expect(plan.coderIds).toEqual([9, 1]);
    expect(plan.referenceIds).toEqual([4, 3]);
  });

  it.each<Partial<TrainingJobPlan>>([
    { coderIds: [9] },
    { variables: [{ ...plan.variables[0], includeDeriveError: true }] },
    { bundles: [{ ...plan.bundles[0], caseOrderingMode: 'alternating' }] },
    { ordering: 'alternating' },
    { selection: 'random' },
    { referenceIds: [] },
    { referenceMode: 'same' },
    { profileId: 8 }
  ])('rebuilds for changes to %j', change => {
    expect(needsNewTrainingJobs(plan, { ...plan, ...change })).toBe(true);
  });
});
