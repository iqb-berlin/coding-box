import { createCodingJobFixture } from './coding-job-test.factory';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { JobDefinition } from '../../entities/job-definition.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import FileUpload from '../../entities/file_upload.entity';
import { Setting } from '../../entities/setting.entity';
import { CodingAggregationPeerService } from './coding-aggregation-peer.service';
import { JournalService } from '../shared/journal.service';

// Domain fixtures isolate ownership, which is exercised with the real policy in coding-ownership-mutations.spec.ts.
jest.mock('../shared/coding-ownership.policy', () => ({
  ...jest.requireActual('../shared/coding-ownership.policy'),
  assertCodingResourceCreation: jest.fn().mockResolvedValue(7),
  assertCodingResourceMutation: jest.fn(async (_manager, workspaceId, _kind, id) => ({ id, workspace_id: workspaceId, creatorUserId: 7 })),
  assertCodingReviewMutation: jest.fn().mockResolvedValue(undefined),
  getCodingReviewCapabilities: jest.fn(async (_manager, _workspaceId, responseIds) => ({
    canApplyResults: true, canEditDraft: new Map(responseIds.map(id => [id, true]))
  }))
}));

jest.mock('../workspace/workspace-files.service', () => ({
  WorkspaceFilesService: class {}
}));

export const createRepo = () => ({
  count: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn(value => value),
  insert: jest.fn().mockResolvedValue({}),
  save: jest.fn(value => Promise.resolve(value)),
  delete: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
  createQueryBuilder: jest.fn()
});

export const createQueryBuilder = (result: unknown = []) => {
  const qb: Record<string, jest.Mock> = {};
  [
    'select',
    'addSelect',
    'leftJoin',
    'leftJoinAndSelect',
    'innerJoin',
    'innerJoinAndSelect',
    'where',
    'andWhere',
    'distinct',
    'groupBy',
    'addGroupBy',
    'orderBy',
    'setLock',
    'update',
    'set',
    'whereInIds'
  ].forEach(method => {
    qb[method] = jest.fn().mockReturnValue(qb);
  });
  qb.getMany = jest.fn().mockResolvedValue(result);
  qb.getRawMany = jest.fn().mockResolvedValue(result);
  qb.getRawOne = jest.fn().mockResolvedValue(result);
  qb.getCount = jest
    .fn()
    .mockResolvedValue(typeof result === 'number' ? result : 0);
  qb.execute = jest.fn().mockResolvedValue(result);
  return qb;
};

export function createJobFixture() {
  jest.spyOn(JournalService, 'recordEventInTransaction').mockResolvedValue({} as never);
  const codingJobRepository = createRepo();
  const codingJobCoderRepository = createRepo();
  codingJobCoderRepository.count.mockResolvedValue(1);
  const codingJobVariableRepository = createRepo();
  const codingJobVariableBundleRepository = createRepo();
  const codingJobUnitRepository = createRepo();
  const jobDefinitionRepository = createRepo();
  const variableBundleRepository = createRepo();
  const responseRepository = createRepo();
  const fileUploadRepository = createRepo();
  const settingRepository = createRepo();
  const coderTrainingDiscussionResultRepository = createRepo();
  const connection: { transaction: jest.Mock } = {
    transaction: jest.fn(callback => callback({
      find: jest.fn().mockResolvedValue([]),
      query: jest.fn().mockResolvedValue([{ locked: true }]),
      transaction: jest.fn(async nestedCallback => nestedCallback({ getRepository: entity => (entity === CodingJob ? codingJobRepository : codingJobCoderRepository) })),
      getRepository: (entity: unknown) => {
        if (entity === CodingJob) return codingJobRepository;
        if (entity === CodingJobCoder) return codingJobCoderRepository;
        if (entity === CodingJobVariable) return codingJobVariableRepository;
        if (entity === CodingJobVariableBundle) return codingJobVariableBundleRepository;
        if (entity === CodingJobUnit) return codingJobUnitRepository;
        if (entity === JobDefinition) return jobDefinitionRepository;
        if (entity === VariableBundle) return variableBundleRepository;
        if (entity === ResponseEntity) return responseRepository;
        if (entity === FileUpload) return fileUploadRepository;
        if (entity === Setting) return settingRepository;
        if (entity === CoderTrainingDiscussionResult) return coderTrainingDiscussionResultRepository;
        return createRepo();
      }
    })
    )
  };
  const cacheService = {
    delete: jest.fn().mockResolvedValue(undefined),
    incr: jest.fn().mockResolvedValue(1)
  };
  jobDefinitionRepository.createQueryBuilder.mockReturnValue({
    setLock: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'approved'
    })
  });
  const workspaceExclusionService = {
    resolveForWorkspaces: jest.fn(async (ids: number[]) => new Map(ids.map(id => [id, {
      globalIgnoredUnits: [], ignoredBooklets: [], testletIgnoredUnits: []
    }]))),
    resolveExclusionsForQueries: jest.fn().mockResolvedValue({
      globalIgnoredUnits: [],
      ignoredBooklets: [],
      testletIgnoredUnits: []
    })
  };
  const workspaceFilesService = {
    getDerivedVariableMap: jest.fn().mockResolvedValue(new Map())
  };
  const usersService = {
    getUserIsAdmin: jest.fn().mockResolvedValue(false),
    getUserAccessLevel: jest.fn().mockResolvedValue(1),
    assertUsersCanCodeInWorkspace: jest.fn().mockResolvedValue(undefined),
    canUserCodeInWorkspace: jest.fn().mockResolvedValue(true)
  };
  const codingFreshnessService = {
    reconcileAppliedManualCodingJobs: jest.fn().mockResolvedValue(0)
  };
  const codingFileCacheService = {
    getVariablePageMap: jest.fn().mockResolvedValue(new Map())
  };
  const missingsProfilesService = {
    resolveMissingsProfileId: jest.fn(async (_workspaceId: number, profileId?: number | null) => profileId || 55),
    getMissingByIdForProfileOrDefault: jest.fn().mockResolvedValue({ code: 99 })
  };
  coderTrainingDiscussionResultRepository.count.mockResolvedValue(0);

  const fixture = createCodingJobFixture(
    codingJobRepository as never,
    codingJobCoderRepository as never,
    codingJobVariableRepository as never,
    codingJobVariableBundleRepository as never,
    codingJobUnitRepository as never,
    variableBundleRepository as never,
    responseRepository as never,
    fileUploadRepository as never,
    settingRepository as never,
    connection as never,
    cacheService as never,
    workspaceFilesService as never,
    workspaceExclusionService as never,
    usersService as never,
    new CodingAggregationPeerService(responseRepository as never),
    codingFreshnessService as never,
    codingFileCacheService as never,
    missingsProfilesService as never,
    coderTrainingDiscussionResultRepository as never
  );
  const service = fixture.facade;

  const mockCodingScheme = ({
    unitFileId = 'ALIAS',
    schemeRef = 'SCHEME',
    fileId = schemeRef,
    variableId = 'VAR',
    variableAlias,
    codeId = 7,
    score = 2,
    manualInstruction = '<p>Manual instruction</p>'
  }: {
    unitFileId?: string;
    schemeRef?: string;
    fileId?: string;
    variableId?: string;
    variableAlias?: string;
    codeId?: number;
    score?: number | null;
    manualInstruction?: string | null;
  } = {}) => {
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: unitFileId,
          data: `<Unit><CodingSchemeRef>${schemeRef}</CodingSchemeRef></Unit>`
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: fileId,
          data: {
            variableCodings: [
              {
                id: variableId,
                ...(variableAlias !== undefined ?
                  { alias: variableAlias } :
                  {}),
                codes: [
                  {
                    id: codeId,
                    code: String(codeId),
                    label: `Code ${codeId}`,
                    score,
                    manualInstruction
                  }
                ]
              }
            ]
          }
        }
      ]);
  };

  return {
    fixture,
    service,
    codingJobRepository,
    codingJobCoderRepository,
    codingJobVariableRepository,
    codingJobVariableBundleRepository,
    codingJobUnitRepository,
    jobDefinitionRepository,
    variableBundleRepository,
    responseRepository,
    fileUploadRepository,
    settingRepository,
    connection,
    cacheService,
    codingFreshnessService,
    codingFileCacheService,
    missingsProfilesService,
    coderTrainingDiscussionResultRepository,
    workspaceFilesService,
    usersService,
    mockCodingScheme
  };
}
