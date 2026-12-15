import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import FileUpload from '../../entities/file_upload.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import Workspace from '../../entities/workspace.entity';
import {
  CODING_COMPLETE_STATUS, CODING_INCOMPLETE_STATUS, DERIVE_ERROR_STATUS, INTENDED_INCOMPLETE_STATUS
} from '../../utils/manual-coding-candidate.util';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { CodingAggregationPeerService } from './coding-aggregation-peer.service';
import { CodingJobQueryService } from './coding-job-query.service';
import { CodingJobResponsesService } from './coding-job-responses.service';
import { KappaPostgresFixture } from './kappa-query.postgres.test.factory';

const serverUrl = process.env.KAPPA_QUERY_TEST_DATABASE_URL;
const describePostgres = serverUrl ? describe : describe.skip;

describePostgres('Coding job response selection in PostgreSQL', () => {
  const fixture = new KappaPostgresFixture();
  let workspaceId: number;
  let service: CodingJobResponsesService;
  let regular: number;
  let intended: number;
  let deriveError: number;
  let incompleteV2: number;

  beforeAll(async () => {
    await fixture.open(serverUrl!);
    const { db } = fixture;
    const workspace = await fixture.workspace('Case selection');
    workspaceId = workspace.workspaceId;
    const exclusions = new WorkspaceExclusionService(
      db.getRepository(Workspace),
      db.getRepository(FileUpload),
      { get: async () => null, set: async () => undefined } as never
    );
    const jobs = db.getRepository(CodingJob);
    const variables = db.getRepository(CodingJobVariable);
    const bundles = db.getRepository(CodingJobVariableBundle);
    const units = db.getRepository(CodingJobUnit);
    const responses = db.getRepository(ResponseEntity);
    const query = new CodingJobQueryService(
      jobs, db.getRepository(CodingJobCoder), variables, bundles, units, db.getRepository(VariableBundle), exclusions
    );
    service = new CodingJobResponsesService(
      jobs, variables, bundles, units, responses, exclusions, new CodingAggregationPeerService(responses), query
    );

    const insert = async (variable: string, login: string, status: number, statusV2: number | null = null) => {
      const id = await fixture.response(workspaceId, 'Unit', variable, login);
      await responses.update(id, {
        status_v1: status,
        status_v2: statusV2
      });
      return id;
    };
    regular = await insert('V1', 'regular', CODING_INCOMPLETE_STATUS);
    intended = await insert('V2', 'intended', INTENDED_INCOMPLETE_STATUS);
    deriveError = await insert('V1', 'derive-error', DERIVE_ERROR_STATUS);
    await insert('V2', 'other-error', DERIVE_ERROR_STATUS);
    await insert('V1', 'completed', CODING_INCOMPLETE_STATUS, CODING_COMPLETE_STATUS);
    incompleteV2 = await insert('V3', 'incomplete-v2', INTENDED_INCOMPLETE_STATUS, CODING_INCOMPLETE_STATUS);
    const job = await fixture.job(workspaceId, workspace.profileId, 1);
    await fixture.result(job, regular, 'UNIT', 'V1');
    await fixture.result(job, intended, 'UNIT', 'V2');
  }, 60000);

  afterAll(() => fixture.close());

  it.each([false, true])('selects the same IDs for full and slim responses with V1 opt-in %s', async includeDeriveError => {
    const variables = [
      { unitName: 'UNIT', variableId: 'V1', includeDeriveError },
      { unitName: 'unit', variableId: 'V2' }
    ];
    const expected = includeDeriveError ? [regular, intended, deriveError] : [regular, intended];
    const full = await service.getResponsesForVariables(workspaceId, variables);
    const slim = await service.getSlimResponsesForVariables(workspaceId, variables);
    expect(full.map(row => row.id)).toEqual(expected);
    expect(slim.map(row => row.id)).toEqual(expected);
    expect(slim.map(row => row.statusV2)).toEqual(expected.map(() => null));
  });

  it('preserves a non-null V2 status distinct from V1 in slim responses', async () => {
    const slim = await service.getSlimResponsesForVariables(workspaceId, [{ unitName: 'Unit', variableId: 'V3' }]);
    expect(slim).toMatchObject([{
      id: incompleteV2, statusV1: INTENDED_INCOMPLETE_STATUS, statusV2: CODING_INCOMPLETE_STATUS
    }]);
  });

  it('matches assignments across unit-name case variants and excludes the other variable', async () => {
    const ids = await service.getAssignedResponseIdsForVariables(workspaceId, [
      { unitName: 'Unit', variableId: 'V1' }
    ]);
    expect(ids).toEqual(new Set([regular]));
  });
});
