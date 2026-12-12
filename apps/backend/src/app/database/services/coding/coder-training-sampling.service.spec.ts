import { CoderTrainingSamplingService } from './coder-training-sampling.service';
import { CoderTrainingResponse, TrainingBundleConfig } from './coder-training.types';

describe('CoderTrainingSamplingService', () => {
  const service = new CoderTrainingSamplingService();
  const response = (responseId: number, overrides: Partial<CoderTrainingResponse> = {}): CoderTrainingResponse => ({
    responseId,
    unitAlias: 'U',
    unitName: 'U',
    variableId: 'v',
    variable: 'v',
    value: null,
    personLogin: `person-${responseId}`,
    personCode: 'code',
    personGroup: 'A',
    bookletName: 'booklet',
    ...overrides
  });

  afterEach(() => jest.restoreAllMocks());

  it('orders samples by chunk timestamp, falling back to response ID and breaking ties by ID', () => {
    const responses = [response(3, { chunkTs: 1 }), response(2, { chunkTs: 1 }), response(4), response(1, { chunkTs: 9 })];
    expect(service.sampleResponses(responses, 2, 'oldest_first').map(r => r.responseId)).toEqual([2, 3]);
    expect(service.sampleResponses(responses, 2, 'newest_first').map(r => r.responseId)).toEqual([1, 4]);
    expect(responses.map(r => r.responseId)).toEqual([3, 2, 4, 1]);
  });

  it('balances random-per-group sampling until smaller groups are exhausted', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.999);
    const responses = [response(1), response(2), response(3), response(4, { personGroup: 'B' }), response(5, { personGroup: '' })];
    expect(service.sampleResponses(responses, 4, 'random_per_testgroup').map(r => r.responseId)).toEqual([1, 4, 5, 2]);
    expect(responses).toHaveLength(5);
  });

  it('keeps all selected variables of a bundle in the same person/booklet case', () => {
    const first = response(1, { personLogin: 'first', chunkTs: 1 });
    const second = response(2, { personLogin: 'second', chunkTs: 2 });
    const firstOther = response(3, { personLogin: 'first', variableId: 'w', chunkTs: 3 });
    const secondOther = response(4, { personLogin: 'second', variableId: 'w', chunkTs: 4 });
    const bundle: TrainingBundleConfig = {
      id: 9,
      name: 'bundle',
      sampleCount: 1,
      variables: [{ unitId: 'U', variableId: 'v', sampleCount: 1 }, { unitId: 'U', variableId: 'w', sampleCount: 1 }]
    };
    const selected = service.sampleBundleResponses(bundle, new Map([['U:v', [first, second]], ['U:w', [firstOther, secondOther]]]), 'oldest_first');
    expect(selected.get('U:v')).toEqual([first]);
    expect(selected.get('U:w')).toEqual([firstOther]);
  });

  it('applies same/different references independently for each variable', () => {
    const responses = [response(1), response(2)];
    expect(service.applyReferenceFilter(responses, 'same', { 'U:v': [2] }, 'U:v')).toEqual([responses[1]]);
    expect(service.applyReferenceFilter(responses, 'different', { 'U:v': [2] }, 'U:v')).toEqual([responses[0]]);
    expect(service.applyReferenceFilter(responses, 'same', {}, 'U:v')).toEqual([]);
    expect(service.applyReferenceFilter(responses, 'different', {}, 'U:v')).toEqual(responses);
  });

  it('sorts continuous cases by variable and alternating cases by person without changing the source', () => {
    const responses = [response(1, { personLogin: 'b', variableId: 'a' }), response(2, { personLogin: 'a', variableId: 'b' })];
    expect(service.sortTrainingResponses(responses, 'continuous').map(r => r.responseId)).toEqual([1, 2]);
    expect(service.sortTrainingResponses(responses, 'alternating').map(r => r.responseId)).toEqual([2, 1]);
    expect(responses.map(r => r.responseId)).toEqual([1, 2]);
  });

  describe('sampleResponses', () => {
    const makeResponse = (id: number, chunkTs?: number, personGroup = '') => response(id, { chunkTs, personGroup });

    it('should select oldest responses by chunk timestamp for oldest_first', () => {
      const responses = [
        makeResponse(4, 90),
        makeResponse(2, 90),
        makeResponse(3, 100)
      ];

      const result = service.sampleResponses(responses, 2, 'oldest_first');

      expect(result.map(r => r.responseId)).toEqual([2, 4]);
    });

    it('should select newest responses by chunk timestamp for newest_first', () => {
      const responses = [
        makeResponse(4, 90),
        makeResponse(2, 90),
        makeResponse(3, 100)
      ];

      const result = service.sampleResponses(responses, 2, 'newest_first');

      expect(result.map(r => r.responseId)).toEqual([3, 4]);
    });

    it('should sample one response per group for random_per_testgroup when sampleCount matches groups', () => {
      const responses = [
        makeResponse(1, 10, 'A'),
        makeResponse(2, 20, 'A'),
        makeResponse(3, 10, 'B'),
        makeResponse(4, 20, 'B')
      ];

      const result = service.sampleResponses(responses, 2, 'random_per_testgroup');

      expect(result).toHaveLength(2);
      const groups = Array.from(new Set(result.map(r => r.personGroup))).sort();
      expect(groups).toEqual(['A', 'B']);
    });

    it('should fill the requested count for random_per_testgroup with uneven large groups', () => {
      const responses = [
        ...Array.from({ length: 90 }, (_, index) => makeResponse(1000 + index, index, 'A')),
        ...Array.from({ length: 9 }, (_, index) => makeResponse(2000 + index, index, 'B')),
        makeResponse(3000, 1, 'C')
      ];
      jest.spyOn(Math, 'random').mockReturnValue(0.999);

      const result = service.sampleResponses(responses, 10, 'random_per_testgroup');
      const groupCounts = result.reduce<Record<string, number>>((acc, item) => {
        acc[item.personGroup] = (acc[item.personGroup] || 0) + 1;
        return acc;
      }, {});

      expect(result).toHaveLength(10);
      expect(new Set(result.map(item => item.responseId)).size).toBe(10);
      expect(groupCounts).toEqual({ A: 5, B: 4, C: 1 });
    });

    it('should take cases from a randomly chosen test group before moving to the next for random_testgroups', () => {
      const responses = [
        makeResponse(1, 10, 'A'),
        makeResponse(2, 20, 'A'),
        makeResponse(3, 10, 'B'),
        makeResponse(4, 20, 'B')
      ];
      jest.spyOn(Math, 'random').mockReturnValue(0.999);

      const result = service.sampleResponses(responses, 3, 'random_testgroups');

      expect(result.map(r => r.responseId)).toEqual([1, 2, 3]);
      expect(result.map(r => r.personGroup)).toEqual(['A', 'A', 'B']);
    });

    it('should take all requested random_testgroups cases from the first group when it has enough cases', () => {
      const responses = [
        ...Array.from({ length: 90 }, (_, index) => makeResponse(1000 + index, index, 'A')),
        ...Array.from({ length: 9 }, (_, index) => makeResponse(2000 + index, index, 'B')),
        makeResponse(3000, 1, 'C')
      ];
      jest.spyOn(Math, 'random').mockReturnValue(0.999);

      const result = service.sampleResponses(responses, 10, 'random_testgroups');

      expect(result).toHaveLength(10);
      expect(new Set(result.map(item => item.personGroup))).toEqual(new Set(['A']));
      expect(result.map(item => item.responseId)).toEqual([1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009]);
    });

    it('should return all cases when sampleCount is larger than the available pool', () => {
      const responses = [
        makeResponse(1, 10, 'A'),
        makeResponse(2, 20, 'B'),
        makeResponse(3, 30, 'C')
      ];

      const result = service.sampleResponses(responses, 10, 'random_per_testgroup');

      expect(result).toEqual(responses);
    });
  });

  describe('applyReferenceFilter', () => {
    const responses = [response(1), response(2)];

    it('should keep only referenced cases for same mode', () => {
      const result = service.applyReferenceFilter(responses, 'same', { 'unit:var': [2] }, 'unit:var');

      expect(result.map(r => r.responseId)).toEqual([2]);
    });

    it('should return no cases for same mode when the reference has no matching variable', () => {
      const result = service.applyReferenceFilter(responses, 'same', { 'other:var': [2] }, 'unit:var');

      expect(result).toEqual([]);
    });

    it('should keep all cases for different mode when the reference has no matching variable', () => {
      const result = service.applyReferenceFilter(responses, 'different', { 'other:var': [2] }, 'unit:var');

      expect(result).toEqual(responses);
    });
  });
});
