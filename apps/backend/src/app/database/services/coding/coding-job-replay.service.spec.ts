import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobReplayService } from './coding-job-replay.service';

describe('CodingJobReplayService.getCodingJobStart', () => {
  const find = jest.fn();
  const bundles = jest.fn();
  const job = { id: 8, workspace_id: 3, case_ordering_mode: 'continuous' } as CodingJob;
  const service = new CodingJobReplayService(
    {} as never, { find: bundles } as never, { find } as never, {} as never, {} as never, {
      resolveExclusionsForQueries: async () => ({
        globalIgnoredUnits: ['IGNORE'], ignoredBooklets: ['HIDDEN'], testletIgnoredUnits: []
      })
    } as never, {} as never, {} as never
  );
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
      find.mockResolvedValue([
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
      expect(find).toHaveBeenCalledTimes(1);
      expect(find.mock.calls[0][0].where).toEqual({ coding_job_id: 8 });
    }
  );

  it('restricts open jobs at the database and handles an entirely excluded selection', async () => {
    find.mockResolvedValue([{ ...first, unit_name: 'ignore' }]);
    await expect(service.getCodingJobStart(job, true)).resolves.toEqual({ total: 0, first: null });
    expect(find.mock.calls[0][0].where).toEqual({ coding_job_id: 8, is_open: true });
  });
});
