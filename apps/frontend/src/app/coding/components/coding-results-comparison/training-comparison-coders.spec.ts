import { TrainingComparisonCoders } from './training-comparison-coders';

describe('TrainingComparisonCoders', () => {
  const options = [
    {
      trainingId: 1, trainingLabel: 'A', coderId: 7, coderName: 'Ada'
    },
    {
      trainingId: 2, trainingLabel: 'B', coderId: 7, coderName: 'Ada'
    }
  ];
  const jobs = [{ jobId: 3, coderName: 'A' }, { jobId: 4, coderName: 'B' }];

  it('distinguishes defaults from an explicit empty filter across pages', () => {
    const selection = new TrainingComparisonCoders();
    expect(selection.query('between-trainings').selectedCoderKeys).toBeUndefined();
    selection.acceptBetween(options);
    expect(selection.between.value).toEqual(['1_7', '2_7']);
    selection.between.setValue([]);
    selection.acceptBetween(options);
    expect(selection.query('between-trainings')).toEqual({ selectedCoderKeys: [] });
    expect(selection.columns('between-trainings', false).dynamic).toEqual([]);
  });

  it('retains a partial selection and drops obsolete choices without reselecting a training', () => {
    const selection = new TrainingComparisonCoders();
    selection.acceptBetween(options);
    selection.between.setValue(['2_7', '3_9']);
    selection.acceptBetween(options);
    expect(selection.between.value).toEqual(['2_7']);
    expect(selection.columns('between-trainings', false).dynamic).toEqual(['coder_2_7']);
    selection.reset();
    selection.acceptBetween(options);
    expect(selection.between.value).toEqual(['1_7', '2_7']);
  });

  it('keeps within-training order while available jobs change and resets between sources', () => {
    const selection = new TrainingComparisonCoders();
    selection.acceptWithin(jobs);
    selection.within.setValue([4, 3]);
    selection.acceptWithin(jobs);
    expect(selection.columns('within-training', true).dynamic).toEqual(['coder_4', 'coder_3']);
    expect(selection.columns('within-training', false).dynamic).toEqual([]);
    selection.acceptWithin([jobs[0]]);
    expect(selection.query('within-training')).toEqual({ selectedJobIds: [3] });
    selection.within.setValue([]);
    selection.acceptWithin(jobs);
    expect(selection.query('within-training')).toEqual({ selectedJobIds: [] });
    selection.reset();
    expect(selection.query('within-training').selectedJobIds).toBeUndefined();
    expect(selection.withinOptions).toEqual([]);
  });
});
