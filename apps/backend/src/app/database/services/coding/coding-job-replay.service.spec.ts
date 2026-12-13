import type { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobReplayService } from './coding-job-replay.service';

describe('CodingJobReplayService.getCodingJobStart', () => {
  const find = jest.fn();
  const query = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    getRawMany: jest.fn()
  };
  const bundles = jest.fn();
  const job = { id: 8, workspace_id: 3, case_ordering_mode: 'continuous' } as CodingJob;
  const createService = (currentJob: CodingJob) => new CodingJobReplayService(
    { findOne: async () => currentJob } as never,
    { find: bundles } as never,
    { find, createQueryBuilder: () => query } as never,
    {} as never,
    {} as never,
    {
      resolveExclusionsForQueries: async () => ({
        globalIgnoredUnits: ['IGNORE'], ignoredBooklets: ['HIDDEN'], testletIgnoredUnits: []
      })
    } as never,
    {
      applyCodingIssueReviewOverlays: async (_job: CodingJob, units: CodingJobUnit[]) => units,
      getCodingJobUnitProgressKey: (unit: CodingJobUnit) => String(unit.response_id),
      codingJobUnitRequiresIssueReview: () => false
    } as never,
    {
      getVariablePageMapsForUnits: async () => new Map(),
      getVariableAnchorMapsForUnits: async () => new Map(),
      getCodingSchemesForUnits: async () => new Map()
    } as never
  );
  const service = createService(job);
  const first = {
    response_id: 1,
    variable_bundle_id: 12,
    unit_name: 'UNIT',
    variable_id: 'b',
    person_login: 'a',
    booklet_name: 'BOOK',
    variable_anchor: 'anchor'
  };

  beforeEach(() => {
    jest.clearAllMocks();
    bundles.mockResolvedValue([{ variable_bundle_id: 10 }, { variable_bundle_id: 12 }]);
  });

  it.each([['continuous', 2], ['alternating', 1]])(
    'respects bundle order, exclusions and the %s comparator', async (mode, expected) => {
      bundles.mockResolvedValue([{ variable_bundle_id: 10 }, { variable_bundle_id: 12, case_ordering_mode: mode }]);
      query.getRawMany.mockResolvedValue([
        { ...first, response_id: 3, variable_bundle_id: null },
        {
          ...first, response_id: 4, variable_bundle_id: 10, unit_name: 'IGNORE'
        },
        {
          ...first, response_id: 5, variable_bundle_id: 10, booklet_name: 'HIDDEN'
        },
        first,
        {
          ...first, response_id: 2, variable_id: 'a', person_login: 'b'
        }
      ]);
      await expect(service.getCodingJobStart(job, false)).resolves.toMatchObject({
        total: 3, first: { responseId: expected, variableAnchor: 'anchor' }
      });
      expect(query.getRawMany).toHaveBeenCalledTimes(1);
      expect(query.select.mock.calls[0][0]).not.toContain('unit.notes AS notes');
      expect(query.where).toHaveBeenCalledWith({ coding_job_id: 8 });
    }
  );

  it.each(['continuous', 'alternating'])('breaks %s ties by job unit id across independent reads', async mode => {
    const earlier = {
      ...first, id: 11, response_id: 42, is_open: true, code: null, variable_bundle_id: null, person_group: 'B'
    };
    const later = {
      ...earlier, id: 12, response_id: 41, person_group: mode === 'continuous' ? 'A' : 'B'
    };
    const tiedJob = { ...job, case_ordering_mode: mode } as CodingJob;
    const replay = createService(tiedJob);
    query.getRawMany.mockResolvedValueOnce([later, earlier]).mockResolvedValueOnce([earlier, later]);
    find.mockResolvedValueOnce([later, earlier]).mockResolvedValueOnce([]);

    const start = await replay.getCodingJobStart(tiedJob, true);
    const session = await replay.getCodingJobReplaySession(job.id, job.workspace_id, true);
    const legacy = await replay.getCodingJobUnits(job.id, true);

    expect(start.first?.responseId).toBe(42);
    expect(session.units.map(unit => unit.responseId)).toEqual([42, 41]);
    expect(legacy.map(unit => unit.responseId)).toEqual([42, 41]);
    expect(query.select.mock.calls[0][0]).toContain('unit.id AS id');
    expect(query.where).toHaveBeenNthCalledWith(2, { coding_job_id: job.id });
    expect(find.mock.calls[0][0].select.id).toBe(true);
  });

  it('restricts open jobs at the database and handles an entirely excluded selection', async () => {
    query.getRawMany.mockResolvedValue([{ ...first, unit_name: 'ignore' }]);
    await expect(service.getCodingJobStart(job, true)).resolves.toEqual({ total: 0, first: null });
    expect(query.where).toHaveBeenCalledWith({ coding_job_id: 8, is_open: true });
  });
});
