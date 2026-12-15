import {
  BadRequestException,
  ForbiddenException,
  NotFoundException
} from '@nestjs/common';
import { Brackets, EntityManager } from 'typeorm';
import { createCodingJobFixture } from './coding-job-test.factory';
import { loadJobProgress } from './coding-job-list-progress';
import { CodingJobService, ResponseMatchingFlag } from './coding-job.service';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { JobDefinition } from '../../entities/job-definition.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import WorkspaceUser from '../../entities/workspace_user.entity';
import Workspace from '../../entities/workspace.entity';
import FileUpload from '../../entities/file_upload.entity';
import { Setting } from '../../entities/setting.entity';
import { MissingsProfile } from '../../entities/missings-profile.entity';
import { UsersService } from '../users/users.service';
import { MissingsProfilesService } from './missings-profiles.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { statusStringToNumber } from '../../utils/response-status-converter';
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

const createRepo = () => ({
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

const createQueryBuilder = (result: unknown = []) => {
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

const expectManualCodingCandidateStatusFilter = (
  qb: Record<string, jest.Mock>
) => {
  const statusFilterCall = qb.andWhere.mock.calls.find(
    ([condition]) => condition === 'response.status_v1 IN (:...statuses)'
  );
  const statuses = statusFilterCall?.[1]?.statuses;

  expect(statuses).toEqual([
    statusStringToNumber('CODING_INCOMPLETE'),
    statusStringToNumber('INTENDED_INCOMPLETE')
  ]);
  expect(statuses).not.toContain(statusStringToNumber('DERIVE_ERROR'));
};

const expectCompletedV2Filter = (
  qb: Record<string, jest.Mock>
) => {
  expect(qb.andWhere).toHaveBeenCalledWith(
    '(response.status_v2 IS NULL OR response.status_v2 != :completedV2Status)',
    { completedV2Status: statusStringToNumber('CODING_COMPLETE') }
  );
};

describe('CodingJobService', () => {
  let fixture: ReturnType<typeof createCodingJobFixture>;
  let service: CodingJobService;
  let codingJobRepository: ReturnType<typeof createRepo>;
  let codingJobCoderRepository: ReturnType<typeof createRepo>;
  let codingJobVariableRepository: ReturnType<typeof createRepo>;
  let codingJobVariableBundleRepository: ReturnType<typeof createRepo>;
  let codingJobUnitRepository: ReturnType<typeof createRepo>;
  let jobDefinitionRepository: ReturnType<typeof createRepo>;
  let variableBundleRepository: ReturnType<typeof createRepo>;
  let responseRepository: ReturnType<typeof createRepo>;
  let fileUploadRepository: ReturnType<typeof createRepo>;
  let settingRepository: ReturnType<typeof createRepo>;
  let connection: { transaction: jest.Mock };
  let cacheService: { delete: jest.Mock; incr: jest.Mock };
  let codingFreshnessService: { reconcileAppliedManualCodingJobs: jest.Mock };
  let codingFileCacheService: { getVariablePageMap: jest.Mock };
  let missingsProfilesService: {
    resolveMissingsProfileId: jest.Mock;
    getMissingByIdForProfileOrDefault: jest.Mock;
  };
  let coderTrainingDiscussionResultRepository: ReturnType<typeof createRepo>;
  let workspaceFilesService: {
    getDerivedVariableMap: jest.Mock;
  };
  let usersService: {
    getUserIsAdmin: jest.Mock;
    getUserAccessLevel: jest.Mock;
    assertUsersCanCodeInWorkspace: jest.Mock;
    canUserCodeInWorkspace: jest.Mock;
  };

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

  beforeEach(() => {
    jest.spyOn(JournalService, 'recordEventInTransaction').mockResolvedValue({} as never);
    codingJobRepository = createRepo();
    codingJobCoderRepository = createRepo();
    codingJobCoderRepository.count.mockResolvedValue(1);
    codingJobVariableRepository = createRepo();
    codingJobVariableBundleRepository = createRepo();
    codingJobUnitRepository = createRepo();
    jobDefinitionRepository = createRepo();
    variableBundleRepository = createRepo();
    responseRepository = createRepo();
    fileUploadRepository = createRepo();
    settingRepository = createRepo();
    coderTrainingDiscussionResultRepository = createRepo();
    connection = {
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
    cacheService = {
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
    workspaceFilesService = {
      getDerivedVariableMap: jest.fn().mockResolvedValue(new Map())
    };
    usersService = {
      getUserIsAdmin: jest.fn().mockResolvedValue(false),
      getUserAccessLevel: jest.fn().mockResolvedValue(1),
      assertUsersCanCodeInWorkspace: jest.fn().mockResolvedValue(undefined),
      canUserCodeInWorkspace: jest.fn().mockResolvedValue(true)
    };
    codingFreshnessService = {
      reconcileAppliedManualCodingJobs: jest.fn().mockResolvedValue(0)
    };
    codingFileCacheService = {
      getVariablePageMap: jest.fn().mockResolvedValue(new Map())
    };
    missingsProfilesService = {
      resolveMissingsProfileId: jest.fn(async (_workspaceId: number, profileId?: number | null) => profileId || 55),
      getMissingByIdForProfileOrDefault: jest.fn().mockResolvedValue({ code: 99 })
    };
    coderTrainingDiscussionResultRepository.count.mockResolvedValue(0);

    fixture = createCodingJobFixture(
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
    service = fixture.facade;
  });

  it('allows assigned coder access only when coding capability is active', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    codingJobCoderRepository.count.mockResolvedValue(1);

    await expect(
      service.assertUserCanAccessCodingJob(12, 7, 5)
    ).resolves.toBeUndefined();

    expect(usersService.canUserCodeInWorkspace).toHaveBeenCalledWith(5, 7);
    expect(codingJobCoderRepository.count).toHaveBeenCalledWith({
      where: {
        coding_job_id: 12,
        user_id: 5
      }
    });
  });

  it('does not materialize open job assignments as v2 coding results', async () => {
    await (
      fixture.mutation as unknown as {
        saveCodingJobUnitsSubset: (
          codingJobId: number,
          workspaceId: number,
          responses: Array<{
            id: number;
            variableid: string;
            unitName: string;
            unitAlias: string | null;
            bookletName: string;
            personLogin: string;
            personCode: string;
            personGroup: string;
            variableBundleId?: number;
          }>
        ) => Promise<void>;
      }
    ).saveCodingJobUnitsSubset(44, 7, [
      {
        id: 123,
        variableid: 'VAR',
        unitName: 'UNIT',
        unitAlias: 'ALIAS',
        bookletName: 'BOOKLET',
        personLogin: 'coder-login',
        personCode: 'P001',
        personGroup: 'G1'
      }
    ]);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith([
      expect.objectContaining({
        coding_job_id: 44,
        workspace_id: 7,
        response_id: 123,
        unit_name: 'UNIT',
        variable_id: 'VAR'
      })
    ]);
    expect(responseRepository.update).not.toHaveBeenCalled();
  });

  it('rejects duplicate assigned coder ids before saving assignments', async () => {
    await expect(
      service.assignCoders(12, [5, 5], undefined, 7)
    ).rejects.toThrow(BadRequestException);

    expect(usersService.assertUsersCanCodeInWorkspace).not.toHaveBeenCalled();
    expect(codingJobCoderRepository.delete).not.toHaveBeenCalled();
    expect(codingJobCoderRepository.save).not.toHaveBeenCalled();
  });

  it('rejects DERIVE_ERROR manual coding opt-ins when the workspace setting is disabled', async () => {
    settingRepository.findOne.mockResolvedValue(null);

    await expect(
      service.assertDeriveErrorManualCodingEnabled(3, {
        selectedVariables: [
          { unitName: 'UNIT', variableId: 'VAR', includeDeriveError: true }
        ]
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows DERIVE_ERROR manual coding opt-ins when the workspace setting is enabled', async () => {
    settingRepository.findOne.mockResolvedValue({
      key: 'workspace-3-include-derive-error-in-manual-coding',
      content: JSON.stringify({ enabled: true })
    });

    await expect(
      service.assertDeriveErrorManualCodingEnabled(3, {
        selectedVariables: [
          { unitName: 'UNIT', variableId: 'VAR', includeDeriveError: true }
        ]
      })
    ).resolves.toBeUndefined();

    expect(settingRepository.findOne).toHaveBeenCalledWith({
      where: { key: 'workspace-3-include-derive-error-in-manual-coding' }
    });
  });

  it('does not block usage calculations for existing DERIVE_ERROR opt-ins', async () => {
    settingRepository.findOne.mockResolvedValue(null);
    jest
      .spyOn(
        fixture.distribution as unknown as {
          createDistributionVariableUsageContext: () => Promise<unknown>;
        },
        'createDistributionVariableUsageContext'
      )
      .mockResolvedValue({
        matchingFlags: [],
        aggregationThreshold: null,
        derivedVariableSets: new Map(),
        allResponses: [],
        assignedResponseIds: new Set()
      });

    await expect(
      service.calculateDistributionVariableUsageBatch(3, [
        {
          key: 'existing-definition',
          selectedVariables: [
            { unitName: 'UNIT', variableId: 'VAR', includeDeriveError: true }
          ],
          selectedVariableBundles: []
        }
      ])
    ).resolves.toEqual(new Map([['existing-definition', new Map()]]));

    expect(settingRepository.findOne).not.toHaveBeenCalled();
  });

  it('rejects missings profile changes after coding work exists', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 12,
      workspace_id: 7,
      status: 'active',
      missings_profile_id: 55
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilder(1)
    );

    await expect(
      service.updateCodingJob(12, 7, { missingsProfileId: 77 })
    ).rejects.toThrow('coding work already exists');

    expect(
      missingsProfilesService.resolveMissingsProfileId
    ).toHaveBeenCalledWith(7, 55, expect.any(Object));
    expect(
      missingsProfilesService.resolveMissingsProfileId
    ).toHaveBeenCalledWith(7, 77, expect.any(Object));
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('rejects missings profile changes after training discussion results exist', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 12,
      workspace_id: 7,
      training_id: 5,
      status: 'active',
      missings_profile_id: 55
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilder(0)
    );
    coderTrainingDiscussionResultRepository.count.mockResolvedValueOnce(1);

    await expect(
      service.updateCodingJob(12, 7, { missingsProfileId: 77 })
    ).rejects.toThrow('training discussions already exist');

    expect(coderTrainingDiscussionResultRepository.count).toHaveBeenCalledWith({
      where: {
        workspace_id: 7,
        training_id: 5
      }
    });
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('sets variable bundle ids on distributed bundle job units', async () => {
    codingJobRepository.save.mockImplementation(value => Promise.resolve({ ...value, id: 44 })
    );
    jest
      .spyOn(fixture.aggregation, 'getCurrentAggregationSettingsSnapshot')
      .mockResolvedValue({
        aggregationEnabled: false,
        aggregationThreshold: null,
        responseMatchingFlags: [ResponseMatchingFlag.NO_AGGREGATION],
        aggregationSettingsVersion: 1,
        fromJobSnapshot: false
      });
    variableBundleRepository.find.mockResolvedValue([
      {
        id: 9,
        variables: [{ unitName: 'UNIT', variableId: 'VAR' }]
      }
    ]);

    await (
      fixture.mutation as unknown as {
        createCodingJobWithUnitSubsetInManager: (
          workspaceId: number,
          createCodingJobDto: {
            name: string;
            assignedCoders: number[];
            jobDefinitionId: number;
            variableBundleIds: number[];
          },
          unitSubset: Array<{
            id: number;
            variableid: string;
            unitName: string;
            unitAlias: string | null;
            bookletName: string;
            personLogin: string;
            personCode: string;
            personGroup: string;
            aggregatedBundleResponseIds?: number[];
          }>,
          manager: {
            getRepository: (entity: unknown) => unknown; find?: jest.Mock;
          }
        ) => Promise<CodingJob>;
      }
    ).createCodingJobWithUnitSubsetInManager(
      7,
      {
        name: 'Bundle job',
        assignedCoders: [5],
        jobDefinitionId: 42,
        variableBundleIds: [9]
      },
      [
        {
          id: 123,
          aggregatedBundleResponseIds: [234],
          variableid: 'VAR',
          unitName: 'unit',
          unitAlias: 'ALIAS',
          bookletName: 'BOOKLET',
          personLogin: 'coder-login',
          personCode: 'P001',
          personGroup: 'G1'
        }
      ],
      {
        find: jest.fn().mockResolvedValue([]),
        getRepository: (entity: unknown) => {
          if (entity === CodingJob) return codingJobRepository;
          if (entity === CodingJobCoder) return codingJobCoderRepository;
          if (entity === CodingJobVariableBundle) return codingJobVariableBundleRepository;
          if (entity === CodingJobUnit) return codingJobUnitRepository;
          if (entity === VariableBundle) return variableBundleRepository;
          return createRepo();
        }
      }
    );

    expect(codingJobRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        job_definition_id: 42
      })
    );
    expect(codingJobVariableBundleRepository.save).toHaveBeenCalledWith([
      expect.objectContaining({
        coding_job_id: 44,
        variable_bundle_id: 9
      })
    ]);
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith([
      expect.objectContaining({
        response_id: 123,
        aggregated_bundle_response_ids: [234],
        variable_bundle_id: 9
      })
    ]);
  });

  it('passes job-definition missings profiles to distributed coding jobs', async () => {
    codingJobRepository.save.mockImplementation(value => Promise.resolve({ ...value, id: 45 })
    );
    jest
      .spyOn(fixture.aggregation, 'getCurrentAggregationSettingsSnapshot')
      .mockResolvedValue({
        aggregationEnabled: false,
        aggregationThreshold: null,
        responseMatchingFlags: [ResponseMatchingFlag.NO_AGGREGATION],
        aggregationSettingsVersion: 1,
        fromJobSnapshot: false
      });

    await (
      fixture.distribution as unknown as {
        createDistributedCodingJobsFromPlanInManager: (
          workspaceId: number,
          request: {
            selectedVariables: Array<{ unitName: string; variableId: string }>;
            selectedCoders: Array<{ id: number; name: string }>;
            jobDefinitionId: number;
            missingsProfileId: number;
          },
          plan: {
            jobsToCreate: Array<{
              coder: { id: number; name: string };
              item: {
                type: 'variable';
                item: { unitName: string; variableId: string };
                itemKey: string;
                itemLabel: string;
                itemVariables: Array<{ unitName: string; variableId: string }>;
                itemCaseOrderingMode: 'continuous' | 'alternating';
              };
              unitSubset: Array<{
                id: number;
                variableid: string;
                unitName: string;
                unitAlias: string | null;
                bookletName: string;
                personLogin: string;
                personCode: string;
                personGroup: string;
              }>;
            }>;
          },
          manager: {
            getRepository: (entity: unknown) => unknown; find?: jest.Mock;
          }
        ) => Promise<unknown[]>;
      }
    ).createDistributedCodingJobsFromPlanInManager(
      7,
      {
        selectedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
        selectedCoders: [{ id: 5, name: 'Coder 5' }],
        jobDefinitionId: 42,
        missingsProfileId: 77
      },
      {
        jobsToCreate: [
          {
            coder: { id: 5, name: 'Coder 5' },
            item: {
              type: 'variable',
              item: { unitName: 'UNIT', variableId: 'VAR' },
              itemKey: 'UNIT::VAR',
              itemLabel: 'UNIT - VAR',
              itemVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
              itemCaseOrderingMode: 'continuous'
            },
            unitSubset: [
              {
                id: 123,
                variableid: 'VAR',
                unitName: 'UNIT',
                unitAlias: 'ALIAS',
                bookletName: 'BOOKLET',
                personLogin: 'coder-login',
                personCode: 'P001',
                personGroup: 'G1'
              }
            ]
          }
        ]
      },
      {
        find: jest.fn().mockResolvedValue([]),
        getRepository: (entity: unknown) => {
          if (entity === CodingJob) return codingJobRepository;
          if (entity === CodingJobCoder) return codingJobCoderRepository;
          if (entity === CodingJobVariable) return codingJobVariableRepository;
          if (entity === CodingJobUnit) return codingJobUnitRepository;
          return createRepo();
        }
      }
    );

    expect(codingJobRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        job_definition_id: 42,
        missings_profile_id: 77
      })
    );
  });

  it('rejects assigned coder access when coding capability was revoked', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    usersService.canUserCodeInWorkspace.mockResolvedValueOnce(false);

    await expect(
      service.assertUserCanAccessCodingJob(12, 7, 5)
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(usersService.canUserCodeInWorkspace).toHaveBeenCalledWith(5, 7);
    expect(codingJobCoderRepository.count).not.toHaveBeenCalled();
  });

  it('keeps manager access independent from coding capability for management actions', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    usersService.getUserAccessLevel.mockResolvedValueOnce(2);

    await expect(
      service.assertUserCanAccessCodingJob(12, 7, 5)
    ).resolves.toBeUndefined();

    expect(usersService.canUserCodeInWorkspace).not.toHaveBeenCalled();
    expect(codingJobCoderRepository.count).not.toHaveBeenCalled();
  });

  it('requires coding capability for coding actions even when the user has manager access', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    usersService.getUserAccessLevel.mockResolvedValueOnce(2);
    usersService.canUserCodeInWorkspace.mockResolvedValueOnce(false);

    await expect(
      service.assertUserCanCodeCodingJob(12, 7, 5)
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(usersService.getUserAccessLevel).not.toHaveBeenCalled();
    expect(usersService.canUserCodeInWorkspace).toHaveBeenCalledWith(5, 7, undefined);
    expect(codingJobCoderRepository.count).not.toHaveBeenCalled();
  });

  it('allows coding actions for assigned users with active coding capability', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    codingJobCoderRepository.count.mockResolvedValue(1);

    await expect(
      service.assertUserCanCodeCodingJob(12, 7, 5)
    ).resolves.toBeUndefined();

    expect(usersService.canUserCodeInWorkspace).toHaveBeenCalledWith(5, 7, undefined);
    expect(codingJobCoderRepository.count).toHaveBeenCalledWith({
      where: {
        coding_job_id: 12,
        user_id: 5
      }
    });
  });

  it('reports coding job progress with totals and open units', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 7, workspace_id: 3 });
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder(10))
      .mockReturnValueOnce(createQueryBuilder(6))
      .mockReturnValueOnce(createQueryBuilder(2));

    await expect(service.getCodingJobProgress(7)).resolves.toEqual({
      progress: 60,
      coded: 6,
      total: 10,
      open: 2
    });
  });

  it('returns empty progress when the job has no units', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 7, workspace_id: 3 });
    codingJobUnitRepository.createQueryBuilder.mockReturnValueOnce(
      createQueryBuilder(0)
    );

    await expect(service.getCodingJobProgress(7)).resolves.toEqual({
      progress: 0,
      coded: 0,
      total: 0,
      open: 0
    });
  });

  it('marks a coding job open when every unit is coded or flagged open', async () => {
    (
      fixture.query as unknown as { getCodingJobProgress: jest.Mock }
    ).getCodingJobProgress = jest.fn().mockResolvedValue({
      progress: 50,
      coded: 5,
      total: 10,
      open: 5
    });

    await (
      fixture.progress as unknown as {
        checkAndUpdateCodingJobCompletion: (
          codingJobId: number
        ) => Promise<void>;
      }
    ).checkAndUpdateCodingJobCompletion(7);

    expect(codingJobRepository.update).toHaveBeenCalledWith(7, { status: 'open' });
  });

  it.each([
    [{ scope: 'training' }, 0],
    [{ trainingId: 12 }, 0],
    [{ scope: 'training', trainingId: 'none' }, 1],
    [{ scope: 'productive' }, 1]
  ] as const)('reconciles productive jobs only for lists that include them (%j)', async (filters, calls) => {
    codingJobRepository.count.mockResolvedValue(0);
    codingJobRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(createQueryBuilder(0));
    await service.getCodingJobs(3, 1, 25, undefined, filters);
    expect(codingFreshnessService.reconcileAppliedManualCodingJobs).toHaveBeenCalledTimes(calls);
  });

  it('loads coding jobs with assignments, bundles and progress', async () => {
    const job = {
      id: 11,
      workspace_id: 3,
      name: 'Job',
      comment: '[coding-issue-review-source-job:user-comment]',
      job_type: 'regular'
    };
    codingJobRepository.count.mockResolvedValue(1);
    codingJobRepository.find
      .mockResolvedValueOnce([job])
      .mockResolvedValueOnce([]);
    codingJobCoderRepository.find.mockResolvedValue([
      { coding_job_id: 11, user_id: 5 }
    ]);
    codingJobVariableRepository.find.mockResolvedValue([
      { coding_job_id: 11, unit_name: 'UNIT', variable_id: 'VAR' }
    ]);
    codingJobVariableBundleRepository.find.mockResolvedValue([
      {
        coding_job_id: 11,
        variable_bundle: {
          name: 'Bundle',
          variables: [{ unitName: 'UNIT', variableId: 'VAR2' }]
        }
      }
    ]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(
        createQueryBuilder([
          {
            jobId: '11',
            total: '4',
            coded: '2',
            open: '1'
          }
        ])
      )
      .mockReturnValueOnce(
        createQueryBuilder([
          {
            coding_job_id: 11,
            is_open: true,
            code: null,
            coding_issue_option: null,
            person_login: 'login',
            person_code: 'code',
            person_group: null,
            booklet_name: 'BOOKLET',
            unit_name: 'UNIT',
            variable_id: 'OPEN'
          },
          {
            coding_job_id: 11,
            is_open: false,
            code: -1,
            coding_issue_option: null,
            person_login: 'login',
            person_code: 'code',
            person_group: null,
            booklet_name: 'BOOKLET',
            unit_name: 'UNIT',
            variable_id: 'VAR'
          },
          {
            coding_job_id: 11,
            is_open: false,
            code: -2,
            coding_issue_option: null,
            person_login: 'login',
            person_code: 'code',
            person_group: null,
            booklet_name: 'BOOKLET',
            unit_name: 'UNIT',
            variable_id: 'VAR2'
          }
        ])
      )
      .mockReturnValueOnce(createQueryBuilder(9));
    const getCodingProgressSpy = jest
      .spyOn(fixture.replay, 'getCodingProgress')
      .mockRejectedValue(new Error('getCodingProgress must stay batched'));

    let result!: Awaited<ReturnType<CodingJobService['getCodingJobs']>>;
    try {
      result = await service.getCodingJobs(3, 0, 25, undefined, {
        includeIssueSummary: true,
        excludeStatus: 'review',
        jobName: 'Job',
        sortBy: 'updatedAt',
        sortDirection: 'asc'
      });
      expect(getCodingProgressSpy).not.toHaveBeenCalled();
    } finally {
      getCodingProgressSpy.mockRestore();
    }

    expect(
      codingFreshnessService.reconcileAppliedManualCodingJobs
    ).toHaveBeenCalledWith(3, 'RESET', 'current');
    expect(codingJobRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.any(Array),
        order: { updated_at: 'ASC' }
      })
    );
    expect(codingJobRepository.find.mock.calls[0][0].where).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workspace_id: 3,
          status: expect.any(Object),
          name: expect.any(Object),
          job_type: expect.any(Object)
        })
      ])
    );
    expect(
      codingJobRepository.find.mock.calls[0][0].where.some(
        (where: Record<string, unknown>) => (
          Object.prototype.hasOwnProperty.call(where, 'comment')
        )
      )
    ).toBe(false);
    expect(result.page).toBe(1);
    expect(result.total).toBe(1);
    expect(result.totalOpenUnits).toBe(9);
    expect(result.data[0]).toMatchObject({
      id: 11,
      assignedCoders: [5],
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedVariableBundles: [
        {
          name: 'Bundle',
          variables: [{ unitName: 'UNIT', variableId: 'VAR2' }]
        }
      ],
      progress: 50,
      codedUnits: 2,
      totalUnits: 4,
      openUnits: 1,
      hasIssues: true,
      issueSummary: {
        total: 2,
        open: 1,
        codeAssignmentUncertain: 1,
        newCodeNeeded: 1
      }
    });
  });

  it('applies review overlays to coding job issue summaries in batch', async () => {
    const sourceCodeAssignmentUncertainUnit = {
      coding_job_id: 11,
      is_open: false,
      code: -1,
      coding_issue_option: null,
      person_login: 'login',
      person_code: 'code',
      person_group: null,
      booklet_name: 'BOOKLET',
      unit_name: 'UNIT',
      variable_id: 'VAR1'
    } as CodingJobUnit;
    const sourceNewCodeNeededUnit = {
      coding_job_id: 11,
      is_open: false,
      code: -2,
      coding_issue_option: null,
      person_login: 'login',
      person_code: 'code',
      person_group: null,
      booklet_name: 'BOOKLET',
      unit_name: 'UNIT',
      variable_id: 'VAR2'
    } as CodingJobUnit;
    const sourceOpenReviewUnit = {
      coding_job_id: 11,
      is_open: false,
      code: -1,
      coding_issue_option: null,
      person_login: 'login',
      person_code: 'code',
      person_group: null,
      booklet_name: 'BOOKLET',
      unit_name: 'UNIT',
      variable_id: 'VAR3'
    } as CodingJobUnit;
    const reviewResolvedUnit = {
      coding_job_id: 77,
      is_open: false,
      code: 3,
      coding_issue_option: null,
      person_login: 'login',
      person_code: 'code',
      person_group: null,
      booklet_name: 'BOOKLET',
      unit_name: 'UNIT',
      variable_id: 'VAR2'
    } as CodingJobUnit;
    const reviewOpenUnit = {
      coding_job_id: 77,
      is_open: true,
      code: null,
      coding_issue_option: null,
      person_login: 'login',
      person_code: 'code',
      person_group: null,
      booklet_name: 'BOOKLET',
      unit_name: 'UNIT',
      variable_id: 'VAR3'
    } as CodingJobUnit;
    codingJobUnitRepository.createQueryBuilder.mockReturnValueOnce(
      createQueryBuilder([
        sourceCodeAssignmentUncertainUnit,
        sourceNewCodeNeededUnit,
        sourceOpenReviewUnit
      ])
    );
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        job_type: 'coding_issue_review',
        source_coding_job_id: 11
      }
    ]);
    codingJobUnitRepository.find.mockResolvedValueOnce([
      reviewResolvedUnit,
      reviewOpenUnit
    ]);
    const getCodingProgressSpy = jest
      .spyOn(fixture.replay, 'getCodingProgress')
      .mockRejectedValue(new Error('getCodingProgress must stay batched'));

    try {
      const summaries = await (
        fixture.query as unknown as {
          getCodingJobIssueSummariesByJobIds: (
            jobIds: number[],
            workspaceId: number
          ) => Promise<Map<number, {
            total: number;
            open: number;
            codeAssignmentUncertain: number;
            newCodeNeeded: number;
          }>>;
        }
      ).getCodingJobIssueSummariesByJobIds([11], 3);

      expect(summaries.get(11)).toEqual({
        total: 2,
        open: 1,
        codeAssignmentUncertain: 2,
        newCodeNeeded: 0
      });
      expect(getCodingProgressSpy).not.toHaveBeenCalled();
    } finally {
      getCodingProgressSpy.mockRestore();
    }
  });

  it('keeps job progress exclusions paired with the right workspace in each array', async () => {
    const query = createQueryBuilder();
    await loadJobProgress(query as never, [3, 5].map(workspaceId => ({
      workspaceId,
      jobIds: [workspaceId * 10],
      exclusions: {
        globalIgnoredUnits: workspaceId === 3 ? ['A', 'B'] : [],
        ignoredBooklets: workspaceId === 5 ? ['BOOK'] : [],
        testletIgnoredUnits: [{ bookletId: 'SHARED', unitId: `U${workspaceId}` }]
      }
    })));

    expect(query.where).toHaveBeenCalledWith(expect.any(String), { jobIds: [30, 50] });
    expect(query.andWhere).toHaveBeenCalledTimes(3);
    for (const [condition] of query.andWhere.mock.calls) {
      expect(condition).toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM unnest/i);
    }
    const params = Object.assign({}, ...query.andWhere.mock.calls.map(([, values]) => values));
    expect(params).toEqual({
      unitWorkspaces: [3, 3],
      ignoredUnits: ['A', 'B'],
      bookletWorkspaces: [5],
      ignoredBooklets: ['BOOK'],
      pairWorkspaces: [3, 5],
      pairBooklets: ['SHARED', 'SHARED'],
      pairUnits: ['U3', 'U5']
    });
  });

  it('paginates personal jobs in workspace order with totals across pages and no review units', async () => {
    const transaction = jest.fn((_isolation, callback) => connection.transaction(callback));
    Object.assign(codingJobRepository, { manager: { transaction } });
    const active = { id: 11, workspace_id: 3, status: 'pending' };
    const review = { id: 12, workspace_id: 4, status: 'review' };
    const complete = { id: 13, workspace_id: 3, status: 'completed' };
    codingJobRepository.find.mockResolvedValueOnce([{ workspace_id: 3 }, { workspace_id: 4 }, { workspace_id: 3 }])
      .mockResolvedValueOnce([active, complete, review]).mockResolvedValueOnce([active]);
    codingJobCoderRepository.find.mockResolvedValueOnce([{ coding_job_id: 11, user_id: 5 }]);
    codingJobVariableRepository.find.mockResolvedValueOnce([]);
    codingJobVariableBundleRepository.find.mockResolvedValueOnce([]);
    const progressQuery = createQueryBuilder([
      { jobId: 11, total: 4, coded: 1 }, { jobId: 13, total: 2, coded: 2 },
      { jobId: 12, total: 7, coded: 7 }
    ]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValueOnce(progressQuery);

    const result = await service.getPersonalCodingJobs([4, 3, 5], 5, 2, 1, { jobName: ' Sample ' });

    expect(result).toMatchObject({
      data: [{ id: 11, progress: 25, assignedCoders: [5] }],
      total: 3,
      page: 2,
      limit: 1,
      summary: {
        codedUnits: 3, totalUnits: 6, completedJobs: 2, incompleteJobs: 1
      }
    });
    expect(transaction).toHaveBeenCalledWith('REPEATABLE READ', expect.any(Function));
    expect(codingFreshnessService.reconcileAppliedManualCodingJobs).toHaveBeenCalledTimes(1);
    expect(codingFreshnessService.reconcileAppliedManualCodingJobs).toHaveBeenCalledWith([3, 4], 'RESET', 'current');
    expect(codingJobUnitRepository.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(progressQuery.innerJoin).not.toHaveBeenCalled();
    expect(codingJobRepository.find.mock.calls[2][0].where[0]).toMatchObject({
      codingJobCoders: { user_id: 5 },
      name: { value: '%Sample%' },
      id: { value: [11] }
    });
  });

  it('filters coding jobs by assigned coder before loading assignments and progress', async () => {
    const job = { id: 11, workspace_id: 3, name: 'Assigned job' };
    const assignedJobsQueryBuilder = createQueryBuilder([{ codingJobId: 11 }]);
    codingJobCoderRepository.createQueryBuilder.mockReturnValueOnce(
      assignedJobsQueryBuilder
    );
    codingJobCoderRepository.find.mockResolvedValueOnce([
      { coding_job_id: 11, user_id: 5 }
    ]);
    codingJobRepository.count.mockResolvedValue(1);
    codingJobRepository.find.mockResolvedValue([job]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(
        createQueryBuilder([
          {
            jobId: 11,
            total: 2,
            coded: 1,
            open: 0
          }
        ])
      )
      .mockReturnValueOnce(createQueryBuilder(0));

    const result = await service.getCodingJobs(3, 1, 25, 5);

    expect(codingJobCoderRepository.createQueryBuilder).toHaveBeenCalledWith(
      'coder'
    );
    expect(assignedJobsQueryBuilder.innerJoin).toHaveBeenCalledWith(
      'coder.coding_job',
      'coding_job'
    );
    expect(assignedJobsQueryBuilder.where).toHaveBeenCalledWith(
      'coder.user_id = :userId',
      { userId: 5 }
    );
    expect(assignedJobsQueryBuilder.andWhere).toHaveBeenCalledWith(
      'coding_job.workspace_id = :workspaceId',
      { workspaceId: 3 }
    );
    expect(codingJobRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.arrayContaining([
          expect.objectContaining({ workspace_id: 3 })
        ]),
        relations: { training: true }
      })
    );
    expect(result.total).toBe(1);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      id: 11,
      assignedCoders: [5],
      progress: 50,
      codedUnits: 1,
      totalUnits: 2
    });
  });

  it('returns an empty coding job page when assigned coder has no jobs', async () => {
    codingJobCoderRepository.createQueryBuilder.mockReturnValueOnce(
      createQueryBuilder([])
    );

    const result = await service.getCodingJobs(3, 1, 25, 5);

    expect(result).toEqual({
      data: [],
      total: 0,
      totalOpenUnits: 0,
      page: 1,
      limit: 25
    });
    expect(codingJobRepository.count).not.toHaveBeenCalled();
    expect(codingJobRepository.find).not.toHaveBeenCalled();
  });

  it('counts coding jobs by job definition id', async () => {
    const queryBuilder = createQueryBuilder([
      { jobDefinitionId: '3', jobsCount: '2' },
      { jobDefinitionId: 5, jobsCount: 1 }
    ]);
    codingJobRepository.createQueryBuilder.mockReturnValue(queryBuilder);

    await expect(
      service.getCodingJobCountsByDefinitionIds(7, [3, 3, 5])
    ).resolves.toEqual(
      new Map([
        [3, 2],
        [5, 1]
      ])
    );

    expect(codingJobRepository.createQueryBuilder).toHaveBeenCalledWith(
      'coding_job'
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'coding_job.job_definition_id IN (:...definitionIds)',
      { definitionIds: [3, 5] }
    );
  });

  it('does not query coding job counts without definition ids', async () => {
    await expect(
      service.getCodingJobCountsByDefinitionIds(7, [])
    ).resolves.toEqual(new Map());

    expect(codingJobRepository.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('counts coding jobs that still block job definition deletion by job definition id', async () => {
    const queryBuilder = createQueryBuilder([
      { jobDefinitionId: '3', jobsCount: '1' }
    ]);
    codingJobRepository.createQueryBuilder.mockReturnValue(queryBuilder);

    await expect(
      service.getBlockingCodingJobCountsByDefinitionIds(7, [3, 3, 5])
    ).resolves.toEqual(new Map([[3, 1]]));

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'coding_job.status NOT IN (:...deleteReadyStatuses)',
      { deleteReadyStatuses: ['results_applied', 'review'] }
    );
  });

  it('counts task deltas for retained cases in job definition refresh previews', async () => {
    jest
      .spyOn(
        fixture.distribution as unknown as { buildDistributionPlan: jest.Mock },
        'buildDistributionPlan'
      )
      .mockResolvedValue({
        plannedCases: [
          {
            item: { itemKey: 'Unit 1::Var 1', itemLabel: 'Unit 1::Var 1' },
            response: { id: 10 },
            assignedCoderIds: [1, 2]
          },
          {
            item: { itemKey: 'Unit 1::Var 1', itemLabel: 'Unit 1::Var 1' },
            response: { id: 20 },
            assignedCoderIds: [1]
          }
        ],
        jobsToCreate: [],
        distribution: {},
        distributionByCoderId: {},
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        warnings: [],
        pairDistribution: {},
        tasksPerCoder: {},
        coderWeights: {}
      });

    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(
        createQueryBuilder([
          {
            responseId: 10,
            itemKey: 'Unit 1::Var 1',
            coderId: 1,
            taskCount: '1'
          },
          {
            responseId: 30,
            itemKey: 'Unit 1::Var 1',
            coderId: 2,
            taskCount: '2'
          }
        ])
      )
      .mockReturnValueOnce(createQueryBuilder(0));
    codingJobRepository.createQueryBuilder.mockReturnValueOnce(
      createQueryBuilder({
        existingJobsCount: '2',
        staleJobsCount: '1'
      })
    );

    await expect(
      service.previewJobDefinitionRefresh(3, {
        jobDefinitionId: 9,
        selectedVariables: [],
        selectedCoders: []
      })
    ).resolves.toMatchObject({
      retainedCases: 1,
      addedCases: 1,
      removedCases: 1,
      addedCodingTasks: 2,
      removedCodingTasks: 2,
      itemDeltas: [
        expect.objectContaining({
          itemKey: 'Unit 1::Var 1',
          retainedCases: 1,
          addedCases: 1,
          removedCases: 1,
          addedCodingTasks: 2,
          removedCodingTasks: 2,
          codingTasksByCoderId: {
            1: expect.objectContaining({ addedCodingTasks: 1 }),
            2: expect.objectContaining({
              addedCodingTasks: 1,
              removedCodingTasks: 2
            })
          }
        })
      ],
      canApply: true
    });
  });

  it('groups existing refresh tasks by the item key expression instead of the select alias', async () => {
    const queryBuilder = createQueryBuilder([
      {
        responseId: '10',
        itemKey: 'Unit 1::Var 1',
        coderId: '3',
        taskCount: '1'
      }
    ]);
    const itemKeyExpression =
      "CASE WHEN cju.variable_bundle_id IS NOT NULL THEN CONCAT('bundle:', cju.variable_bundle_id) ELSE CONCAT(cju.unit_name, '::', cju.variable_id) END";
    jest
      .spyOn(
        fixture.query as unknown as {
          applyCodingJobUnitExclusions: (...args: unknown[]) => Promise<void>;
        },
        'applyCodingJobUnitExclusions'
      )
      .mockResolvedValueOnce(undefined);
    codingJobUnitRepository.createQueryBuilder.mockReturnValueOnce(
      queryBuilder
    );

    await expect(
      (
        fixture.distribution as unknown as {
          getJobDefinitionExistingTaskRows: (
            workspaceId: number,
            jobDefinitionId: number
          ) => Promise<unknown[]>;
        }
      ).getJobDefinitionExistingTaskRows(3, 9)
    ).resolves.toEqual([
      {
        responseId: 10,
        itemKey: 'Unit 1::Var 1',
        coderId: 3,
        taskCount: 1
      }
    ]);

    expect(queryBuilder.addSelect).toHaveBeenCalledWith(
      itemKeyExpression,
      'itemKey'
    );
    expect(queryBuilder.addGroupBy).toHaveBeenCalledWith(itemKeyExpression);
    expect(queryBuilder.addGroupBy).not.toHaveBeenCalledWith('itemKey');
  });

  it('rejects DERIVE_ERROR opt-ins in job definition refresh previews when the setting is disabled', async () => {
    const buildDistributionPlanSpy = jest.spyOn(
      fixture.distribution as unknown as { buildDistributionPlan: jest.Mock },
      'buildDistributionPlan'
    );
    settingRepository.findOne.mockResolvedValue(null);

    await expect(
      service.previewJobDefinitionRefresh(3, {
        jobDefinitionId: 9,
        selectedVariables: [
          { unitName: 'UNIT', variableId: 'VAR', includeDeriveError: true }
        ],
        selectedCoders: []
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(buildDistributionPlanSpy).not.toHaveBeenCalled();
  });

  it('counts task deltas when retained cases are reassigned to another coder', async () => {
    jest
      .spyOn(
        fixture.distribution as unknown as { buildDistributionPlan: jest.Mock },
        'buildDistributionPlan'
      )
      .mockResolvedValue({
        plannedCases: [
          {
            item: { itemKey: 'Unit 1::Var 1', itemLabel: 'Unit 1::Var 1' },
            response: { id: 10 },
            assignedCoderIds: [2]
          }
        ],
        jobsToCreate: [],
        distribution: {},
        distributionByCoderId: {},
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        warnings: [],
        pairDistribution: {},
        tasksPerCoder: {},
        coderWeights: {}
      });

    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(
        createQueryBuilder([
          {
            responseId: 10,
            itemKey: 'Unit 1::Var 1',
            coderId: 1,
            taskCount: '1'
          }
        ])
      )
      .mockReturnValueOnce(createQueryBuilder(0));
    codingJobRepository.createQueryBuilder.mockReturnValueOnce(
      createQueryBuilder({
        existingJobsCount: '1',
        staleJobsCount: '0'
      })
    );

    await expect(
      service.previewJobDefinitionRefresh(3, {
        jobDefinitionId: 9,
        selectedVariables: [],
        selectedCoders: []
      })
    ).resolves.toMatchObject({
      retainedCases: 1,
      addedCases: 0,
      removedCases: 0,
      addedCodingTasks: 1,
      removedCodingTasks: 1,
      codingTasksByCoderId: {
        1: expect.objectContaining({ removedCodingTasks: 1 }),
        2: expect.objectContaining({ addedCodingTasks: 1 })
      },
      itemDeltas: [
        expect.objectContaining({
          itemKey: 'Unit 1::Var 1',
          retainedCases: 1,
          addedCases: 0,
          removedCases: 0,
          addedCodingTasks: 1,
          removedCodingTasks: 1
        })
      ],
      canApply: true
    });
  });

  it('blocks job definition refresh when any coding work exists, including excluded units', async () => {
    jest
      .spyOn(
        fixture.distribution as unknown as { buildDistributionPlan: jest.Mock },
        'buildDistributionPlan'
      )
      .mockResolvedValue({
        plannedCases: [
          {
            item: { itemKey: 'Unit 1::Var 1', itemLabel: 'Unit 1::Var 1' },
            response: { id: 10 },
            assignedCoderIds: [1]
          }
        ],
        jobsToCreate: [],
        distribution: {},
        distributionByCoderId: {},
        doubleCodingInfo: {},
        aggregationInfo: {},
        matchingFlags: [],
        warnings: [],
        pairDistribution: {},
        tasksPerCoder: {},
        coderWeights: {}
      });
    const applyExclusionsSpy = jest.spyOn(
      fixture.query as unknown as {
        applyCodingJobUnitExclusions: (...args: unknown[]) => Promise<void>;
      },
      'applyCodingJobUnitExclusions'
    );

    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(
        createQueryBuilder([
          {
            responseId: 10,
            itemKey: 'Unit 1::Var 1',
            coderId: 1,
            taskCount: '1'
          }
        ])
      )
      .mockReturnValueOnce(createQueryBuilder(1));
    codingJobRepository.createQueryBuilder.mockReturnValueOnce(
      createQueryBuilder({
        existingJobsCount: '1',
        staleJobsCount: '1'
      })
    );

    await expect(
      service.previewJobDefinitionRefresh(3, {
        jobDefinitionId: 9,
        selectedVariables: [],
        selectedCoders: []
      })
    ).resolves.toMatchObject({
      canApply: false,
      blockingReason: expect.stringContaining('Kodierarbeit')
    });
    expect(
      applyExclusionsSpy.mock.calls.some(
        call => call[2] === 'jobDefinitionCodingWork'
      )
    ).toBe(false);
  });

  it('builds the refresh distribution plan inside the locked transaction context', async () => {
    const callOrder: string[] = [];
    const transactionManager = {
      find: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn().mockReturnValue({ find: jest.fn().mockResolvedValue([]) }),
      query: jest.fn().mockImplementation(async () => {
        callOrder.push('advisory-lock');
      })
    };
    const plan = {
      plannedCases: [],
      jobsToCreate: [],
      distribution: {},
      distributionByCoderId: {},
      doubleCodingInfo: {},
      aggregationInfo: {},
      matchingFlags: [],
      warnings: [],
      pairDistribution: {},
      tasksPerCoder: {},
      coderWeights: {}
    };

    connection.transaction.mockImplementationOnce(callback => callback(transactionManager)
    );
    jest
      .spyOn(
        fixture.distribution as unknown as {
          assertApprovedJobDefinitionCanBeUsed: (
            ...args: unknown[]
          ) => Promise<number>;
        },
        'assertApprovedJobDefinitionCanBeUsed'
      )
      .mockImplementation(async () => {
        callOrder.push('assert');
        return 9;
      });
    jest
      .spyOn(
        fixture.distribution as unknown as {
          lockCodingJobUnitsForDefinition: (
            ...args: unknown[]
          ) => Promise<void>;
        },
        'lockCodingJobUnitsForDefinition'
      )
      .mockImplementation(async () => {
        callOrder.push('lock');
      });
    jest
      .spyOn(
        fixture.distribution as unknown as {
          getJobDefinitionExistingTaskRows: (...args: unknown[]) => Promise<[]>;
        },
        'getJobDefinitionExistingTaskRows'
      )
      .mockImplementation(async (_workspaceId, _jobDefinitionId, manager) => {
        callOrder.push('existing');
        expect(manager).toBe(transactionManager);
        return [];
      });
    jest
      .spyOn(
        fixture.distribution as unknown as {
          getJobDefinitionJobCounts: (
            ...args: unknown[]
          ) => Promise<{ existingJobsCount: number; staleJobsCount: number }>;
        },
        'getJobDefinitionJobCounts'
      )
      .mockImplementation(async (_workspaceId, _jobDefinitionId, manager) => {
        callOrder.push('counts');
        expect(manager).toBe(transactionManager);
        return { existingJobsCount: 1, staleJobsCount: 1 };
      });
    jest
      .spyOn(
        fixture.distribution as unknown as {
          jobDefinitionHasAnyCodingWork: (
            ...args: unknown[]
          ) => Promise<boolean>;
        },
        'jobDefinitionHasAnyCodingWork'
      )
      .mockImplementation(async (_workspaceId, _jobDefinitionId, manager) => {
        callOrder.push('work');
        expect(manager).toBe(transactionManager);
        return false;
      });
    const buildPlanSpy = jest
      .spyOn(
        fixture.distribution as unknown as {
          buildDistributionPlan: (...args: unknown[]) => Promise<typeof plan>;
        },
        'buildDistributionPlan'
      )
      .mockImplementation(async (_workspaceId, _request, manager) => {
        callOrder.push('plan');
        expect(manager).toBe(transactionManager);
        return plan;
      });
    const deleteSpy = jest
      .spyOn(
        fixture.mutation as unknown as {
          deleteCodingJobsByDefinitionInManager: (
            ...args: unknown[]
          ) => Promise<number>;
        },
        'deleteCodingJobsByDefinitionInManager'
      )
      .mockImplementation(async manager => {
        callOrder.push('delete');
        expect(manager).toBe(transactionManager);
        return 1;
      });
    const createSpy = jest
      .spyOn(
        fixture.distribution as unknown as {
          createDistributedCodingJobsFromPlanInManager: (
            ...args: unknown[]
          ) => Promise<[]>;
        },
        'createDistributedCodingJobsFromPlanInManager'
      )
      .mockImplementation(async (_workspaceId, _request, _plan, manager) => {
        callOrder.push('create');
        expect(manager).toBe(transactionManager);
        return [];
      });

    await expect(
      service.refreshDistributedCodingJobs(3, {
        jobDefinitionId: 9,
        selectedVariables: [],
        selectedCoders: []
      })
    ).resolves.toMatchObject({
      success: true,
      preview: {
        canApply: true,
        existingJobsCount: 1
      }
    });

    expect(buildPlanSpy).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ jobDefinitionId: 9 }),
      transactionManager
    );
    expect(callOrder).toEqual([
      'advisory-lock',
      'assert',
      'lock',
      'existing',
      'counts',
      'work',
      'plan',
      'delete',
      'create'
    ]);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it('does not delete or recreate refresh jobs when the locked recheck finds coding work', async () => {
    const transactionManager = {
      find: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn(),
      query: jest.fn().mockResolvedValue([])
    };
    const plan = {
      plannedCases: [],
      jobsToCreate: [],
      distribution: {},
      distributionByCoderId: {},
      doubleCodingInfo: {},
      aggregationInfo: {},
      matchingFlags: [],
      warnings: [],
      pairDistribution: {},
      tasksPerCoder: {},
      coderWeights: {}
    };

    connection.transaction.mockImplementationOnce(callback => callback(transactionManager)
    );
    jest
      .spyOn(
        fixture.distribution as unknown as {
          assertApprovedJobDefinitionCanBeUsed: (
            ...args: unknown[]
          ) => Promise<number>;
        },
        'assertApprovedJobDefinitionCanBeUsed'
      )
      .mockResolvedValue(9);
    jest
      .spyOn(
        fixture.distribution as unknown as {
          lockCodingJobUnitsForDefinition: (
            ...args: unknown[]
          ) => Promise<void>;
        },
        'lockCodingJobUnitsForDefinition'
      )
      .mockResolvedValue();
    jest
      .spyOn(
        fixture.distribution as unknown as {
          getJobDefinitionExistingTaskRows: (...args: unknown[]) => Promise<[]>;
        },
        'getJobDefinitionExistingTaskRows'
      )
      .mockResolvedValue([]);
    jest
      .spyOn(
        fixture.distribution as unknown as {
          getJobDefinitionJobCounts: (
            ...args: unknown[]
          ) => Promise<{ existingJobsCount: number; staleJobsCount: number }>;
        },
        'getJobDefinitionJobCounts'
      )
      .mockResolvedValue({ existingJobsCount: 1, staleJobsCount: 1 });
    jest
      .spyOn(
        fixture.distribution as unknown as {
          jobDefinitionHasAnyCodingWork: (
            ...args: unknown[]
          ) => Promise<boolean>;
        },
        'jobDefinitionHasAnyCodingWork'
      )
      .mockResolvedValue(true);
    jest
      .spyOn(
        fixture.distribution as unknown as {
          buildDistributionPlan: (...args: unknown[]) => Promise<typeof plan>;
        },
        'buildDistributionPlan'
      )
      .mockResolvedValue(plan);
    const deleteSpy = jest
      .spyOn(
        fixture.mutation as unknown as {
          deleteCodingJobsByDefinitionInManager: (
            ...args: unknown[]
          ) => Promise<number>;
        },
        'deleteCodingJobsByDefinitionInManager'
      )
      .mockResolvedValue(1);
    const createSpy = jest
      .spyOn(
        fixture.distribution as unknown as {
          createDistributedCodingJobsFromPlanInManager: (
            ...args: unknown[]
          ) => Promise<[]>;
        },
        'createDistributedCodingJobsFromPlanInManager'
      )
      .mockResolvedValue([]);

    await expect(
      service.refreshDistributedCodingJobs(3, {
        jobDefinitionId: 9,
        selectedVariables: [],
        selectedCoders: []
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('does not persist jobDefinitionId from direct coding job creates', async () => {
    await service.createCodingJob(7, {
      name: 'Direct job',
      jobDefinitionId: 42,
      creatorUserId: 99
    } as never, 7);

    expect(codingJobRepository.create).toHaveBeenCalledWith(expect.objectContaining({ creatorUserId: 7 }));

    expect(codingJobRepository.create).toHaveBeenCalledWith(
      expect.not.objectContaining({
        job_definition_id: 42
      })
    );
    expect(codingJobRepository.create.mock.calls[0][0]).not.toHaveProperty(
      'job_definition_id'
    );
    expect(cacheService.incr).toHaveBeenCalledWith(
      'coding_incomplete_variables_version:7'
    );
    expect(cacheService.delete).toHaveBeenCalledWith(
      'coding_incomplete_variables_v9:7'
    );
    expect(cacheService.delete).toHaveBeenCalledWith(
      'coding_incomplete_variables_scope_v2:7'
    );
  });

  it('locks workspace test-result mutations before selecting direct coding-job units', async () => {
    const transactionManager = {
      find: jest.fn().mockResolvedValue([]),
      query: jest.fn().mockResolvedValue([{ locked: true }]),
      getRepository: (entity: unknown) => {
        if (entity === CodingJob) return codingJobRepository;
        if (entity === CodingJobCoder) return codingJobCoderRepository;
        if (entity === CodingJobVariable) return codingJobVariableRepository;
        if (entity === CodingJobVariableBundle) return codingJobVariableBundleRepository;
        if (entity === CodingJobUnit) return codingJobUnitRepository;
        if (entity === JobDefinition) return jobDefinitionRepository;
        if (entity === VariableBundle) return variableBundleRepository;
        if (entity === ResponseEntity) return responseRepository;
        return createRepo();
      }
    };
    connection.transaction.mockImplementationOnce(callback => (
      callback(transactionManager)
    ));
    const qb = createQueryBuilder([]);
    responseRepository.createQueryBuilder.mockReturnValue(qb);
    codingJobRepository.save.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobVariableRepository.find.mockResolvedValue([
      { unit_name: 'UNIT', variable_id: 'VAR' }
    ]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);

    await service.createCodingJob(3, {
      name: 'Direct job',
      variables: [{ unitName: 'UNIT', variableId: 'VAR' }]
    } as never);

    expect(missingsProfilesService.getMissingByIdForProfileOrDefault)
      .toHaveBeenCalledWith(3, null, 'mir', transactionManager);
    expect(transactionManager.query).toHaveBeenCalledWith(
      'SELECT pg_try_advisory_xact_lock($1::int, $2::int) AS locked',
      [expect.any(Number), 3]
    );
    expect(
      transactionManager.query.mock.invocationCallOrder[0]
    ).toBeLessThan(
      responseRepository.createQueryBuilder.mock.invocationCallOrder[0]
    );
  });

  it('loads one coding job and expands bundle variables', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 3 });
    codingJobCoderRepository.find.mockResolvedValue([{ user_id: 4 }]);
    codingJobVariableRepository.find.mockResolvedValue([
      { unit_name: 'UNIT', variable_id: 'VAR' }
    ]);
    codingJobVariableBundleRepository.find.mockResolvedValue([
      { variable_bundle_id: 9 }
    ]);
    variableBundleRepository.find.mockResolvedValue([
      {
        id: 9,
        name: 'Bundle',
        variables: [{ unitName: 'UNIT2', variableId: 'VAR2' }]
      }
    ]);

    const result = await service.getCodingJob(12, 3);

    expect(result.assignedCoders).toEqual([4]);
    expect(result.variables).toEqual([
      { unitName: 'UNIT', variableId: 'VAR' },
      { unitName: 'UNIT2', variableId: 'VAR2' }
    ]);
    expect(result.variableBundles).toHaveLength(1);
  });

  it('throws when a coding job cannot be found', async () => {
    codingJobRepository.findOne.mockResolvedValue(null);

    await expect(service.getCodingJob(99, 3)).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('creates, updates and deletes direct assignments', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    codingJobCoderRepository.save.mockImplementation(value => Promise.resolve(value)
    );

    const result = await service.assignCoders(12, [1, 2]);

    expect(codingJobRepository.findOne).toHaveBeenCalledWith({
      where: { id: 12 },
      select: { id: true, workspace_id: true }
    });
    expect(codingJobCoderRepository.delete).toHaveBeenCalledWith({
      coding_job_id: 12
    });
    expect(result).toEqual([
      { coding_job_id: 12, user_id: 1 },
      { coding_job_id: 12, user_id: 2 }
    ]);
  });

  it('transfers coding cases and removes duplicate target assignments', async () => {
    const sourceAssignments = [
      { id: 1, coding_job_id: 10 },
      { id: 2, coding_job_id: 20 }
    ];
    codingJobCoderRepository.createQueryBuilder
      .mockReturnValueOnce({
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(sourceAssignments)
      })
      .mockReturnValueOnce(createQueryBuilder());
    codingJobCoderRepository.find.mockResolvedValue([{ coding_job_id: 20 }]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilder(8)
    );

    const result = await service.transferCodingCases(3, 1, 2);

    expect(usersService.assertUsersCanCodeInWorkspace).toHaveBeenCalledWith(
      [2],
      3,
      undefined
    );
    expect(result).toEqual({
      sourceCoderId: 1,
      targetCoderId: 2,
      affectedJobs: 2,
      updatedAssignments: 1,
      removedDuplicateAssignments: 1,
      transferredCases: 8
    });
    expect(codingJobCoderRepository.delete).toHaveBeenCalledWith([2]);
  });

  it('rejects transfer to the same coder', async () => {
    await expect(service.transferCodingCases(3, 1, 1)).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('rejects transfer when target user is not enabled as coder', async () => {
    usersService.assertUsersCanCodeInWorkspace.mockRejectedValueOnce(
      new BadRequestException('User is not enabled as coder')
    );

    await expect(service.transferCodingCases(3, 1, 2)).rejects.toBeInstanceOf(
      BadRequestException
    );

    expect(usersService.assertUsersCanCodeInWorkspace).toHaveBeenCalledWith(
      [2],
      3,
      undefined
    );
    expect(connection.transaction).not.toHaveBeenCalled();
  });

  it('returns assigned coding jobs and coder ids', async () => {
    codingJobCoderRepository.find
      .mockResolvedValueOnce([
        { coding_job: { id: 1 } },
        { coding_job: { id: 2 } }
      ])
      .mockResolvedValueOnce([{ user_id: 4 }, { user_id: 5 }]);

    await expect(service.getCodingJobsByCoder(4)).resolves.toEqual([
      { id: 1 },
      { id: 2 }
    ]);
    await expect(service.getCodersByJobId(1)).resolves.toEqual([4, 5]);
  });

  it('returns coding job details by id with assigned bundles', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, name: 'Job' });
    codingJobCoderRepository.find.mockResolvedValue([{ user_id: 4 }]);
    codingJobVariableRepository.find.mockResolvedValue([
      { unit_name: 'UNIT', variable_id: 'VAR' }
    ]);
    codingJobVariableBundleRepository.find.mockResolvedValue([
      {
        variable_bundle: {
          name: 'Bundle',
          variables: [{ unitName: 'U2', variableId: 'V2' }]
        }
      }
    ]);

    await expect(service.getCodingJobById(1)).resolves.toMatchObject({
      id: 1,
      assignedCoders: [4],
      assignedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
      assignedVariableBundles: [
        { name: 'Bundle', variables: [{ unitName: 'U2', variableId: 'V2' }] }
      ]
    });
  });

  it('rejects unsupported status changes away from completed coding jobs', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'completed'
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);

    await expect(
      service.updateCodingJob(1, 3, { status: 'paused' })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it.each(['active', 'review'])(
    'allows completed coding jobs to change to %s',
    async status => {
      codingJobRepository.findOne.mockResolvedValue({
        id: 1,
        workspace_id: 3,
        status: 'completed'
      });
      codingJobCoderRepository.find.mockResolvedValue([]);
      codingJobVariableRepository.find.mockResolvedValue([]);
      codingJobVariableBundleRepository.find.mockResolvedValue([]);
      variableBundleRepository.find.mockResolvedValue([]);

      await expect(
        service.updateCodingJob(1, 3, { status })
      ).resolves.toMatchObject({ status });
      expect(codingJobRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ status })
      );
    }
  );

  it('starts an assigned pending job under its row lock while the workspace can be importing', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1, workspace_id: 3, status: 'pending', freshness_status: 'stale_source'
    });

    await expect(service.startCodingJob(1, 3, 7))
      .resolves.toMatchObject({ status: 'active', freshness_status: 'stale_source' });

    const manager = jest.mocked(JournalService.recordEventInTransaction).mock.lastCall?.[0];
    expect(manager?.query).toHaveBeenCalledTimes(1);
    expect(manager?.query).toHaveBeenCalledWith('SELECT id FROM public.workspace WHERE id = $1 FOR KEY SHARE', [3]);
    expect(connection.transaction).toHaveBeenCalledTimes(1);
    expect(codingJobRepository.findOne).toHaveBeenCalledWith({
      where: { id: 1, workspace_id: 3 }, lock: { mode: 'pessimistic_write' }
    });
    expect(codingJobCoderRepository.count).toHaveBeenCalledWith({ where: { coding_job_id: 1, user_id: 7 } });
    expect(JournalService.recordEventInTransaction).toHaveBeenCalledWith(manager, expect.objectContaining({
      workspaceId: 3,
      actorUserId: 7,
      eventType: 'CODING_JOB_UPDATED',
      details: { changedFields: ['status'], status: 'active' }
    }));
  });

  it('rejects starting a pending job by an unassigned coder', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'pending' });
    codingJobCoderRepository.count.mockResolvedValueOnce(0);
    jest.mocked(JournalService.recordEventInTransaction).mockClear();

    await expect(service.startCodingJob(1, 3, 7)).rejects.toBeInstanceOf(ForbiddenException);

    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(JournalService.recordEventInTransaction).not.toHaveBeenCalled();
  });

  it('takes the workspace mutation lock before reopening a completed job', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'completed' });

    await expect(service.startCodingJob(1, 3, 7)).resolves.toMatchObject({ status: 'active' });

    const manager = jest.mocked(JournalService.recordEventInTransaction).mock.lastCall?.[0];
    expect(manager?.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock($1::int, $2::int)', [expect.any(Number), 3]);
  });

  it('pauses active coding jobs through the coder action', async () => {
    const codingJob = {
      id: 1,
      workspace_id: 3,
      status: 'active'
    };
    codingJobRepository.findOne.mockResolvedValue(codingJob);

    await expect(service.pauseCodingJob(1, 3, 7)).resolves.toMatchObject({
      status: 'paused'
    });

    expect(codingJobRepository.findOne).toHaveBeenCalledWith({
      where: { id: 1, workspace_id: 3 },
      lock: { mode: 'pessimistic_write' }
    });
    expect(codingJobRepository.save).toHaveBeenCalledWith({
      ...codingJob,
      status: 'paused'
    });
    expect(JournalService.recordEventInTransaction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      workspaceId: 3,
      actorUserId: 7,
      eventType: 'CODING_JOB_UPDATED',
      details: { changedFields: ['status'], previousStatus: 'active', status: 'paused' }
    }));
  });

  it('aborts a status transaction when the audit write fails', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'active' });
    jest.mocked(JournalService.recordEventInTransaction).mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(service.pauseCodingJob(1, 3, 7)).rejects.toThrow('audit unavailable');
  });

  it('leaves completed coding jobs unchanged when a pause arrives late', async () => {
    const codingJob = {
      id: 1,
      workspace_id: 3,
      status: 'completed'
    };
    codingJobRepository.findOne.mockResolvedValue(codingJob);

    await expect(service.pauseCodingJob(1, 3, 7)).resolves.toBe(codingJob);

    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('resumes paused coding jobs through the coder action', async () => {
    const codingJob = {
      id: 1,
      workspace_id: 3,
      status: 'paused'
    };
    codingJobRepository.findOne.mockResolvedValue(codingJob);

    await expect(service.resumeCodingJob(1, 3, 7)).resolves.toMatchObject({
      status: 'active'
    });

    expect(codingJobRepository.save).toHaveBeenCalledWith({
      ...codingJob,
      status: 'active'
    });
  });

  it('rejects coder status actions for unknown coding jobs', async () => {
    codingJobRepository.findOne.mockResolvedValue(null);

    await expect(service.pauseCodingJob(1, 3, 7)).rejects.toBeInstanceOf(
      NotFoundException
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it.each(['review', 'results_applied'])('does not restart a protected %s job', async status => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status });
    const progress = jest.spyOn(fixture.query, 'getCodingJobProgress');
    await expect(service.restartCodingJobWithOpenUnits(1, 3)).rejects.toBeInstanceOf(BadRequestException);
    expect(progress).not.toHaveBeenCalled();
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobRepository.findOne).toHaveBeenCalledWith({
      where: { id: 1, workspace_id: 3 }, lock: { mode: 'pessimistic_write' }
    });
  });

  it('does not restart a job without open units', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'active' });
    jest.spyOn(fixture.query, 'getCodingJobProgress').mockResolvedValue({ total: 1, coded: 1, open: 0 } as never);
    await expect(service.restartCodingJobWithOpenUnits(1, 3)).rejects.toThrow('without open units');
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('restarts an active job with open units using the same transaction', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'active' });
    const progress = jest.spyOn(fixture.query, 'getCodingJobProgress')
      .mockResolvedValue({ total: 1, coded: 0, open: 1 } as never);
    await expect(service.restartCodingJobWithOpenUnits(1, 3)).resolves.toMatchObject({ status: 'open' });
    expect(progress).toHaveBeenCalledWith(1, expect.any(Object));
  });

  it.each(['review', 'results_applied'])('preserves a %s status when a pause arrives late', async status => {
    const job = { id: 1, workspace_id: 3, status };
    codingJobRepository.findOne.mockResolvedValue(job);
    await expect(service.pauseCodingJob(1, 3, 7)).resolves.toBe(job);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobRepository.findOne).toHaveBeenCalledWith({
      where: { id: 1, workspace_id: 3 }, lock: { mode: 'pessimistic_write' }
    });
  });

  it('validates updated coders before saving job fields or deleting existing assignments', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'active'
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);
    usersService.assertUsersCanCodeInWorkspace.mockRejectedValueOnce(
      new BadRequestException('User is not enabled as coder')
    );

    await expect(
      service.updateCodingJob(1, 3, {
        name: 'Changed',
        assignedCoders: [99]
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(usersService.assertUsersCanCodeInWorkspace).toHaveBeenCalledWith(
      [99],
      3,
      expect.any(Object)
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobCoderRepository.delete).not.toHaveBeenCalled();
  });

  it('rejects unsupported coding job statuses', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'active'
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);

    await expect(
      service.updateCodingJob(1, 3, { status: 'archived' })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('rejects review submission before the coding job is completed', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'active'
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);

    await expect(
      service.updateCodingJob(1, 3, { status: 'review' })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('rejects changes away from coding jobs submitted for review', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'review'
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);

    await expect(
      service.updateCodingJob(1, 3, { status: 'active' })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('rejects public updates that try to mark completed coding jobs as results applied', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'completed'
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);

    await expect(
      service.updateCodingJob(1, 3, { status: 'results_applied' })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it.each(['completed', 'review'])(
    'allows the internal apply flow to mark %s coding jobs as results applied',
    async status => {
      codingJobRepository.findOne.mockResolvedValue({
        id: 1,
        workspace_id: 3,
        status
      });
      codingJobCoderRepository.find.mockResolvedValue([]);
      codingJobVariableRepository.find.mockResolvedValue([]);
      codingJobVariableBundleRepository.find.mockResolvedValue([]);
      variableBundleRepository.find.mockResolvedValue([]);

      await expect(
        service.markCodingJobResultsApplied(1, 3)
      ).resolves.toMatchObject({ status: 'results_applied' });
      expect(codingJobRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 1,
          status: 'results_applied'
        })
      );
    }
  );

  it('uses the provided transaction manager when marking coding job results applied', async () => {
    const transactionalCodingJobRepository = createRepo();
    transactionalCodingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'completed'
    });
    const manager = {
      find: jest.fn().mockResolvedValue([]),
      query: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn().mockReturnValue(transactionalCodingJobRepository)
    };

    await expect(
      service.markCodingJobResultsApplied(1, 3, manager as never)
    ).resolves.toMatchObject({ status: 'results_applied' });

    expect(manager.getRepository).toHaveBeenCalledWith(CodingJob);
    expect(transactionalCodingJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 1,
        status: 'results_applied'
      })
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('rejects applying results for coding jobs that are not completed', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      status: 'active'
    });
    codingJobCoderRepository.find.mockResolvedValue([]);
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    variableBundleRepository.find.mockResolvedValue([]);

    await expect(
      service.markCodingJobResultsApplied(1, 3)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('updates concurrent jobs while reserving a pool connection for legacy callbacks', async () => {
    const poolCapacity = 10;
    const jobIds = Array.from({ length: poolCapacity }, (_, index) => index + 1);
    let leasedConnections = 0;
    let peakLeasedConnections = 0;
    let releaseAllTransactions: () => void = () => undefined;
    const allTransactionsStarted = new Promise<void>(resolve => { releaseAllTransactions = resolve; });
    let workspaceLockTail = Promise.resolve();
    const borrowExtraConnection = jest.fn(async () => {
      if (leasedConnections >= poolCapacity) {
        throw new Error('Pool exhausted: transaction requested another connection');
      }
      return [];
    });
    const globalCoderRepository = { find: borrowExtraConnection };
    const globalMissingRepository = { findOne: borrowExtraConnection, save: borrowExtraConnection };
    const globalWorkspaceService = { findOne: borrowExtraConnection };
    const sharedCache = { get: jest.fn(), set: jest.fn() };
    Object.assign(service, {
      usersService: new UsersService(createRepo() as never, globalCoderRepository as never),
      missingsProfilesService: new MissingsProfilesService(
        globalMissingRepository as never, createRepo() as never, createRepo() as never, sharedCache as never
      ),
      workspaceExclusionService: new WorkspaceExclusionService(
        globalWorkspaceService as never,
        { find: borrowExtraConnection } as never,
        sharedCache as never
      )
    });
    const jobs = new Map(jobIds.map(id => [id, {
      id,
      workspace_id: 3,
      status: 'active',
      missings_profile_id: 7
    }]));
    connection.transaction.mockImplementation(async (callback: (manager: EntityManager) => Promise<unknown>) => {
      leasedConnections += 1;
      peakLeasedConnections = Math.max(peakLeasedConnections, leasedConnections);
      if (leasedConnections === poolCapacity - 1) releaseAllTransactions();
      await allTransactionsStarted;
      let releaseWorkspaceLock: (() => void) | undefined;
      const jobRepo = createRepo();
      jobRepo.findOne.mockImplementation(async options => ({ ...jobs.get(options.where.id) }));
      const unitRepo = createRepo();
      unitRepo.createQueryBuilder.mockImplementation(() => {
        const query = createQueryBuilder(1);
        query.andWhere.mockImplementation((condition: string) => {
          if (condition.includes('is_open')) query.getCount.mockResolvedValue(0);
          return query;
        });
        return query;
      });
      const transactionCoderRepository = { find: jest.fn().mockResolvedValue([{ userId: 4 }]) };
      const transactionMissingRepository = {
        findOne: jest.fn().mockResolvedValue({
          id: 7,
          workspace_id: 3,
          label: 'Custom',
          missings: '[]'
        })
      };
      const transactionWorkspaceRepository = { findOne: jest.fn().mockResolvedValue({ settings: {} }) };
      const repositories = new Map<unknown, unknown>([
        [CodingJob, jobRepo],
        [CodingJobUnit, unitRepo],
        [CodingJobCoder, createRepo()],
        [WorkspaceUser, transactionCoderRepository],
        [MissingsProfile, transactionMissingRepository],
        [Workspace, transactionWorkspaceRepository]
      ]);
      const manager = {
        find: jest.fn().mockResolvedValue([]),
        query: async () => {
          const previousLock = workspaceLockTail;
          workspaceLockTail = new Promise<void>(resolve => { releaseWorkspaceLock = resolve; });
          await previousLock;
        },
        getRepository: (entity: unknown) => repositories.get(entity)
      } as unknown as EntityManager;
      try {
        return await callback(manager);
      } finally {
        releaseWorkspaceLock?.();
        leasedConnections -= 1;
      }
    });

    const result = await Promise.all(jobIds.map(id => service.updateCodingJob(id, 3, {
      name: `Updated ${id}`,
      status: 'completed',
      assignedCoders: [4],
      missingsProfileId: 7
    })));

    expect(result).toEqual(jobIds.map(id => expect.objectContaining({ id, status: 'completed' })));
    expect(connection.transaction).toHaveBeenCalledTimes(poolCapacity);
    expect(peakLeasedConnections).toBe(poolCapacity - 1);
    expect(borrowExtraConnection).not.toHaveBeenCalled();
    expect(sharedCache.get).not.toHaveBeenCalled();
    expect(sharedCache.set).not.toHaveBeenCalled();
    expect(leasedConnections).toBe(0);
  });

  it('builds response queries for coding job variables and bundles', async () => {
    const qb = createQueryBuilder([{ id: 1 }]);
    responseRepository.createQueryBuilder.mockReturnValue(qb);
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobVariableRepository.find.mockResolvedValue([
      { unit_name: 'UNIT', variable_id: 'VAR' }
    ]);
    codingJobVariableBundleRepository.find.mockResolvedValue([
      {
        variable_bundle: {
          variables: [{ unitName: 'UNIT2', variableId: 'VAR2' }]
        }
      }
    ]);

    await expect(service.getResponsesForCodingJob(1)).resolves.toEqual([
      { id: 1 }
    ]);
    expect(qb.where).toHaveBeenCalled();
    expect(qb.andWhere).toHaveBeenCalledWith(
      '(response.code_v2 IS NULL OR response.code_v2 != -111)'
    );
    expectCompletedV2Filter(qb);
  });

  it('does not include DERIVE_ERROR responses in coding-job variable selection', async () => {
    const qb = createQueryBuilder([]);
    responseRepository.createQueryBuilder.mockReturnValue(qb);

    await expect(
      service.getResponsesForVariables(3, [
        { unitName: 'UNIT', variableId: 'VAR' }
      ])
    ).resolves.toEqual([]);

    expectManualCodingCandidateStatusFilter(qb);
  });

  it('does not include DERIVE_ERROR responses in slim variable selection', async () => {
    const qb = createQueryBuilder([]);
    responseRepository.createQueryBuilder.mockReturnValue(qb);

    await expect(
      service.getSlimResponsesForVariables(3, [
        { unitName: 'UNIT', variableId: 'VAR' }
      ])
    ).resolves.toEqual([]);

    expectManualCodingCandidateStatusFilter(qb);
    expect(qb.addSelect).toHaveBeenCalledWith(
      'response.status_v2',
      'statusV2'
    );
    expect(qb.andWhere).toHaveBeenCalledWith(
      '((UPPER(unit.name) = UPPER(:slimUnitName0) AND response.variableid = :slimVariableId0))',
      {
        slimUnitName0: 'UNIT',
        slimVariableId0: 'VAR'
      }
    );
  });

  it('matches assigned responses across unit-name case variants', async () => {
    const qb = createQueryBuilder([{ responseId: '42' }]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(qb);

    const result = await (
      fixture.responses as unknown as {
        getAssignedResponseIdsForVariables: (
          workspaceId: number,
          variables: Array<{ unitName: string; variableId: string }>
        ) => Promise<Set<number>>;
      }
    ).getAssignedResponseIdsForVariables(3, [
      { unitName: 'Unit', variableId: 'VAR' }
    ]);

    expect(result).toEqual(new Set([42]));
    expect(qb.andWhere).toHaveBeenCalledWith(
      '((UPPER(cju.unit_name) = UPPER(:assignedUnitName0) AND cju.variable_id = :assignedVariableId0))',
      {
        assignedUnitName0: 'Unit',
        assignedVariableId0: 'VAR'
      }
    );
  });

  it('loads completed aggregation peers only for normalized active response values', async () => {
    const activeQuery = createQueryBuilder([
      {
        id: '2',
        variableid: 'VAR',
        value: 'Same\u00a0answer',
        statusV1: statusStringToNumber('CODING_INCOMPLETE'),
        statusV2: null,
        unitName: 'UNIT',
        unitAlias: null,
        bookletName: 'BOOKLET',
        personLogin: 'person-2',
        personCode: 'code-2',
        personGroup: 'group'
      }
    ]);
    const peerQuery = createQueryBuilder([
      {
        id: '1',
        variableid: 'VAR',
        value: ' sameanswer ',
        statusV1: statusStringToNumber('CODING_INCOMPLETE'),
        statusV2: statusStringToNumber('CODING_COMPLETE'),
        unitName: 'UNIT',
        unitAlias: null,
        bookletName: 'BOOKLET',
        personLogin: 'person-1',
        personCode: 'code-1',
        personGroup: 'group'
      },
      {
        id: '3',
        variableid: 'VAR',
        value: 'Different answer',
        statusV1: statusStringToNumber('CODING_INCOMPLETE'),
        statusV2: statusStringToNumber('CODING_COMPLETE'),
        unitName: 'UNIT',
        unitAlias: null,
        bookletName: 'BOOKLET',
        personLogin: 'person-3',
        personCode: 'code-3',
        personGroup: 'group'
      }
    ]);
    const peerValueQuery = createQueryBuilder([
      { unitName: 'UNIT', variableId: 'VAR', value: ' sameanswer ' },
      { unitName: 'Unit', variableId: 'VAR', value: 'Same answer' }
    ]);
    responseRepository.createQueryBuilder
      .mockReturnValueOnce(activeQuery)
      .mockReturnValueOnce(peerValueQuery)
      .mockReturnValueOnce(peerQuery);

    const result = await service.getSlimResponsesForVariableCoverage(
      3,
      [{ unitName: 'UNIT', variableId: 'VAR' }],
      [ResponseMatchingFlag.IGNORE_CASE, ResponseMatchingFlag.IGNORE_WHITESPACE],
      2,
      new Map()
    );

    expect(result.map(response => response.id)).toEqual([2, 1]);
    expect(peerQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('jsonb_to_recordset'),
      expect.objectContaining({
        aggregationPeerKeys: expect.stringContaining('sameanswer')
      })
    );
    expect(peerValueQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('aggregation_peer_variable'),
      {
        aggregationPeerVariables: JSON.stringify([
          { unitName: 'UNIT', variableId: 'VAR' }
        ])
      }
    );
    expect(peerQuery.andWhere).toHaveBeenCalledWith(
      'response.status_v2 = :completedV2Status',
      { completedV2Status: statusStringToNumber('CODING_COMPLETE') }
    );
    expect(peerQuery.andWhere).toHaveBeenCalledWith(
      '(response.code_v2 IS NULL OR (response.code_v2 != :aggregatedCode AND response.code_v2 != :defaultMirCode))',
      { aggregatedCode: -111, defaultMirCode: 99 }
    );
    const peerLookupCondition = peerQuery.andWhere.mock.calls.find(
      ([condition]) => typeof condition === 'string' &&
        condition.includes('jsonb_to_recordset')
    )?.[0] as string;
    expect(peerLookupCondition).toContain(
      'aggregation_peer."value" = response.value'
    );
    expect(peerLookupCondition).not.toContain('UPPER(unit.name)');
    expect(peerLookupCondition).toContain(
      'aggregation_peer."unitName" = unit.name'
    );
    expect(peerQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('jsonb_to_recordset'),
      expect.objectContaining({
        aggregationPeerKeys: expect.stringContaining('"unitName":"Unit"')
      })
    );
  });

  it('filters completed aggregation peers by value in SQL for exact matching', async () => {
    const activeQuery = createQueryBuilder([{
      id: '2',
      variableid: 'VAR',
      value: 'exact answer',
      statusV1: statusStringToNumber('CODING_INCOMPLETE'),
      statusV2: null,
      unitName: 'UNIT',
      unitAlias: null,
      bookletName: 'BOOKLET',
      personLogin: 'person-2',
      personCode: 'code-2',
      personGroup: 'group'
    }]);
    const peerValueQuery = createQueryBuilder([
      { unitName: 'UNIT', variableId: 'VAR', value: 'exact answer' }
    ]);
    const peerQuery = createQueryBuilder([]);
    responseRepository.createQueryBuilder
      .mockReturnValueOnce(activeQuery)
      .mockReturnValueOnce(peerValueQuery)
      .mockReturnValueOnce(peerQuery);

    await service.getSlimResponsesForVariableCoverage(
      3,
      [{ unitName: 'UNIT', variableId: 'VAR' }],
      [],
      2,
      new Map()
    );

    const peerLookupCondition = peerQuery.andWhere.mock.calls.find(
      ([condition]) => typeof condition === 'string' &&
        condition.includes('jsonb_to_recordset')
    )?.[0] as string;
    expect(peerLookupCondition).toContain(
      'aggregation_peer."value" = response.value'
    );
    const peerValueCondition = peerValueQuery.andWhere.mock.calls.find(
      ([condition]) => typeof condition === 'string' &&
        condition.includes('aggregation_peer_value')
    )?.[0] as string;
    expect(peerValueCondition).toContain(
      'aggregation_peer_value."normalizedValue" = response.value'
    );
  });

  it('includes DERIVE_ERROR responses for job-definition variables that opt into manual coding', async () => {
    const qb = createQueryBuilder([]);
    responseRepository.createQueryBuilder.mockReturnValue(qb);

    await expect(
      service.getResponsesForVariables(3, [
        {
          unitName: 'Unit',
          variableId: 'VAR',
          includeDeriveError: true
        }
      ])
    ).resolves.toEqual([]);

    const bracketCall = qb.andWhere.mock.calls.find(
      ([condition]) => condition instanceof Brackets
    );
    expect(bracketCall).toBeDefined();

    const bracketBuilder: Record<string, jest.Mock> = {
      where: jest.fn().mockReturnThis(),
      orWhere: jest.fn().mockReturnThis()
    };
    (bracketCall?.[0] as Brackets).whereFactory(bracketBuilder as never);

    expect(bracketBuilder.where).toHaveBeenCalledWith(
      'response.status_v1 IN (:...statuses)',
      {
        statuses: [
          statusStringToNumber('CODING_INCOMPLETE'),
          statusStringToNumber('INTENDED_INCOMPLETE')
        ]
      }
    );
    expect(bracketBuilder.orWhere).toHaveBeenCalledWith(
      expect.stringContaining('CONCAT(UPPER(unit.name), CHR(31), response.variableid)'),
      {
        deriveErrorStatus: statusStringToNumber('DERIVE_ERROR'),
        deriveErrorManualCodingPairKeys: ['UNIT\u001FVAR']
      }
    );
  });

  it('does not include DERIVE_ERROR responses when saving coding-job units', async () => {
    const qb = createQueryBuilder([]);
    responseRepository.createQueryBuilder.mockReturnValue(qb);
    codingJobRepository.save.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobVariableRepository.find.mockResolvedValue([
      { unit_name: 'UNIT', variable_id: 'VAR' }
    ]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);

    await service.createCodingJob(3, {
      name: 'Direct job',
      variables: [{ unitName: 'UNIT', variableId: 'VAR' }]
    } as never);

    expectManualCodingCandidateStatusFilter(qb);
    expectCompletedV2Filter(qb);
  });

  it('inserts a large direct job in bounded batches within the job transaction', async () => {
    const responses = Array.from({ length: 5001 }, (_, index) => ({
      id: index + 1,
      unitName: 'UNIT',
      variableid: 'VAR',
      value: String(index + 1)
    }));
    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder(responses));
    codingJobRepository.save.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobVariableRepository.find.mockResolvedValue([{ unit_name: 'UNIT', variable_id: 'VAR' }]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);

    const random = jest.spyOn(Math, 'random').mockReturnValue(0.9999);
    random.mockReturnValueOnce(0);
    try {
      await service.createCodingJob(3, {
        name: 'Large direct job',
        variables: [{ unitName: 'UNIT', variableId: 'VAR' }],
        maxCodingCases: 5000
      });
    } finally {
      random.mockRestore();
    }

    const batches = codingJobUnitRepository.insert.mock.calls.map(([batch]) => batch);
    expect(batches.map(batch => batch.length)).toEqual([2000, 2000, 1000]);
    expect(batches.flatMap(batch => batch.map(row => row.response_id))).toEqual([5001, ...Array.from({ length: 4999 }, (_, i) => i + 2)]);
    expect(batches[0][0]).toMatchObject({
      coding_job_id: 1, workspace_id: 3, variable_id: 'VAR', variable_anchor: 'VAR'
    });
  });

  it('counts DERIVE_ERROR distribution cases only for variables with job-definition opt-in', () => {
    const calculateFromContext = (
      fixture.distribution as unknown as {
        calculateDistributionVariableUsageByStatusFromContext: (
          workspaceId: number,
          request: {
            selectedVariables: {
              unitName: string;
              variableId: string;
              includeDeriveError?: boolean;
            }[];
            selectedVariableBundles?: [];
          },
          context: unknown
        ) => Map<string, { regular: number; deriveError: number; total: number }>;
      }
    ).calculateDistributionVariableUsageByStatusFromContext.bind(fixture.distribution);
    const context = {
      matchingFlags: [ResponseMatchingFlag.NO_AGGREGATION],
      aggregationThreshold: null,
      derivedVariableSets: new Map(),
      assignedResponseIds: new Set(),
      allResponses: [
        {
          id: 1,
          variableid: 'VAR',
          value: 'A',
          statusV1: statusStringToNumber('CODING_INCOMPLETE'),
          unitName: 'UNIT',
          unitAlias: null,
          bookletName: 'BOOKLET',
          personLogin: 'LOGIN',
          personCode: 'CODE',
          personGroup: 'GROUP'
        },
        {
          id: 2,
          variableid: 'VAR',
          value: 'B',
          statusV1: statusStringToNumber('DERIVE_ERROR'),
          unitName: 'UNIT',
          unitAlias: null,
          bookletName: 'BOOKLET',
          personLogin: 'LOGIN2',
          personCode: 'CODE2',
          personGroup: 'GROUP'
        }
      ]
    };

    expect(
      calculateFromContext(
        3,
        {
          selectedVariables: [{ unitName: 'UNIT', variableId: 'VAR' }],
          selectedVariableBundles: []
        },
        context
      ).get('UNIT::VAR')
    ).toEqual({ regular: 1, deriveError: 0, total: 1 });
    expect(
      calculateFromContext(
        3,
        {
          selectedVariables: [
            { unitName: 'UNIT', variableId: 'VAR', includeDeriveError: true }
          ],
          selectedVariableBundles: []
        },
        context
      ).get('UNIT::VAR')
    ).toEqual({ regular: 1, deriveError: 1, total: 2 });
  });

  it('returns no coding-job responses when no variables are assigned', async () => {
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);

    await expect(service.getResponsesForCodingJob(1)).resolves.toEqual([]);
  });

  it('saves progress for coded and reopened units', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 2, codingIssueOption: -1 },
      notes: 'note'
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        coding_issue_option: -1,
        notes: 'note',
        is_open: false
      })
    );

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 },
      isOpen: true
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        code: null,
        score: null,
        coding_issue_option: null,
        is_open: true
      })
    );
  });

  it.each(['review', 'results_applied'])(
    'rejects saving progress for %s coding jobs',
    async status => {
      codingJobRepository.findOne.mockResolvedValue({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(
        service.saveCodingProgress(1, {
          testPerson: 'login@code@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          selectedCode: { id: 7 }
        } as never, 7)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('stores coding issue review progress as the manager coder without changing the source unit', async () => {
    const sourceJob = {
      id: 1,
      workspace_id: 3,
      name: 'Original job',
      description: 'description',
      showScore: true,
      allowComments: true,
      suppressGeneralInstructions: false,
      training_id: null,
      missings_profile_id: 55,
      job_definition_id: 9,
      case_ordering_mode: 'continuous',
      aggregation_enabled: true,
      aggregation_threshold: 2,
      response_matching_flags: null,
      aggregation_settings_version: 1,
      freshness_status: 'current',
      freshness_reason: null,
      status: 'review'
    };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      variable_anchor: 'VAR',
      variable_bundle_id: null,
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2,
      notes: 'source note'
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne
      .mockResolvedValueOnce(sourceUnit)
      .mockResolvedValueOnce(null);
    codingJobRepository.find.mockResolvedValueOnce([]);
    codingJobRepository.save.mockImplementation(value => Promise.resolve({
      ...value,
      id: 77
    }));
    mockCodingScheme();

    await service.saveCodingIssueReviewProgress(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 },
      notes: 'manager note'
    } as never);

    expect(codingJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        comment: null,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        reviewer_user_id: 42,
        job_definition_id: 9,
        status: 'completed'
      })
    );
    expect(codingJobCoderRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        user_id: 42
      })
    );
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        response_id: 99,
        code: 7,
        score: 2,
        coding_issue_option: null,
        notes: 'manager note'
      })
    );
    expect(sourceUnit.code).toBe(-2);
    expect(sourceUnit.coding_issue_option).toBe(-2);
  });

  it('reuses a concurrently created coding issue review job', async () => {
    const sourceJob = {
      id: 1,
      workspace_id: 3,
      name: 'Original job',
      description: null,
      showScore: true,
      allowComments: true,
      suppressGeneralInstructions: false,
      training_id: null,
      missings_profile_id: 55,
      job_definition_id: 9,
      case_ordering_mode: 'continuous',
      aggregation_enabled: true,
      aggregation_threshold: 2,
      response_matching_flags: null,
      aggregation_settings_version: 1,
      freshness_status: 'current',
      freshness_reason: null,
      status: 'review'
    };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      variable_anchor: 'VAR',
      variable_bundle_id: null,
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne
      .mockResolvedValueOnce(sourceUnit)
      .mockResolvedValueOnce(null);
    codingJobRepository.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 77,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          reviewer_user_id: 42,
          codingJobCoders: []
        }
      ]);
    codingJobRepository.save.mockRejectedValueOnce({ code: '23505' });
    mockCodingScheme();

    await service.saveCodingIssueReviewProgress(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 }
    } as never);

    expect(codingJobCoderRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        response_id: 99,
        code: 7,
        score: 2,
        coding_issue_option: null
      })
    );
  });

  it.each(['active', 'completed', 'open', 'paused'])(
    'rejects coding issue review progress for %s source jobs',
    async status => {
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(service.saveCodingIssueReviewProgress(1, 42, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: 7 }
      } as never)).rejects.toThrow(
        'Coding issue review can only be saved for coding jobs submitted for review'
      );
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it.each(['active', 'completed', 'open', 'paused'])(
    'rejects coding issue review notes for %s source jobs',
    async status => {
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(service.saveCodingIssueReviewNotes(1, 42, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        notes: 'note'
      })).rejects.toThrow(
        'Coding issue review can only be saved for coding jobs submitted for review'
      );
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('rejects coding issue review progress for units that do not require review', async () => {
    const sourceJob = { id: 1, workspace_id: 3, status: 'review' };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 2,
      coding_issue_option: null
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne.mockResolvedValueOnce(sourceUnit);

    await expect(service.saveCodingIssueReviewProgress(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: null
    } as never)).rejects.toThrow(
      'Coding issue review can only be saved for units that require review'
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects coding issue review notes for units that do not require review', async () => {
    const sourceJob = { id: 1, workspace_id: 3, status: 'review' };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 2,
      coding_issue_option: null
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne.mockResolvedValueOnce(sourceUnit);

    await expect(service.saveCodingIssueReviewNotes(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: 'note'
    })).rejects.toThrow(
      'Coding issue review can only be saved for units that require review'
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('does not create a blank coding issue review unit for notes-only saves', async () => {
    const sourceJob = { id: 1, workspace_id: 3, status: 'review' };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne.mockResolvedValueOnce(sourceUnit);
    codingJobRepository.find.mockResolvedValueOnce([]);

    await service.saveCodingIssueReviewNotes(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: 'note'
    });

    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('creates a coding issue review from the source code when saving notes only', async () => {
    const sourceJob = {
      id: 1,
      workspace_id: 3,
      creatorUserId: 7,
      name: 'Original job',
      description: 'description',
      showScore: true,
      allowComments: true,
      suppressGeneralInstructions: false,
      training_id: null,
      missings_profile_id: 55,
      job_definition_id: 9,
      case_ordering_mode: 'continuous',
      aggregation_enabled: true,
      aggregation_threshold: 2,
      response_matching_flags: null,
      aggregation_settings_version: 1,
      freshness_status: 'current',
      freshness_reason: null,
      status: 'review'
    };
    const sourceUnit = {
      coding_job_id: 1,
      workspace_id: 3,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      variable_anchor: 'VAR',
      variable_bundle_id: null,
      person_login: 'login',
      person_code: 'code',
      person_group: '',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 2,
      coding_issue_option: -2,
      notes: 'source note'
    };
    codingJobRepository.findOne.mockResolvedValueOnce(sourceJob).mockResolvedValueOnce(sourceJob);
    codingJobUnitRepository.findOne
      .mockResolvedValueOnce(sourceUnit)
      .mockResolvedValueOnce(null);
    codingJobRepository.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    codingJobRepository.save.mockImplementation(value => Promise.resolve({
      ...value,
      id: 77
    }));

    await service.saveCodingIssueReviewNotes(1, 42, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: ' manager note '
    });

    expect(codingJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        comment: null,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        reviewer_user_id: 42,
        job_definition_id: 9,
        creatorUserId: 7,
        status: 'completed'
      })
    );
    expect(codingJobCoderRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        user_id: 42
      })
    );
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        coding_job_id: 77,
        response_id: 99,
        code: 7,
        score: 2,
        is_open: false,
        coding_issue_option: null,
        notes: 'manager note'
      })
    );
  });

  it('saves a selected code when clients explicitly send isOpen false', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 2 },
      isOpen: false
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        is_open: false
      })
    );
  });

  it('clears saved progress when selectedCode is null', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: 7,
      score: 2,
      coding_issue_option: -1,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: null
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: null,
        score: null,
        coding_issue_option: null,
        is_open: false
      })
    );
  });

  it.each([
    { id: -2, codingIssueOption: -2 },
    { id: 7, codingIssueOption: -1 }
  ])(
    'rejects comment-bound coding issue options when comments are disabled',
    async selectedCode => {
      const job = { id: 1, workspace_id: 3, allowComments: false };
      const unit = {
        coding_job_id: 1,
        unit_name: 'UNIT',
        variable_id: 'VAR',
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        is_open: false,
        code: null,
        score: null,
        coding_issue_option: null,
        notes: null
      };
      codingJobRepository.findOne.mockResolvedValue(job);
      codingJobUnitRepository.findOne.mockResolvedValue(unit);

      await expect(
        service.saveCodingProgress(1, {
          testPerson: 'login@code@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          selectedCode
        } as never, 7)
      ).rejects.toThrow(
        'Coding issue options requiring comments are disabled for this coding job'
      );

      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('rejects code-assignment-uncertain without a regular code', async () => {
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -1, codingIssueOption: -1 }
      } as never, 7)
    ).rejects.toThrow('Code assignment uncertain requires a regular code');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects code-assignment-uncertain attached to a non-regular code', async () => {
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -2, codingIssueOption: -1 }
      } as never, 7)
    ).rejects.toThrow('Code assignment uncertain requires a regular code');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects new-code-needed without coder notes', async () => {
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -2, codingIssueOption: -2 }
      } as never, 7)
    ).rejects.toThrow('New code needed requires coder notes');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('accepts new-code-needed when coder notes already exist', async () => {
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: -2, codingIssueOption: -2 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: -2,
        score: null,
        coding_issue_option: -2,
        notes: 'needs a new code'
      })
    );
  });

  it('rejects new-code-needed when progress explicitly clears existing coder notes', async () => {
    const job = { id: 1, workspace_id: 3, allowComments: true };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: 'old note'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -2, codingIssueOption: -2 },
        notes: null
      } as never, 7)
    ).rejects.toThrow('New code needed requires coder notes');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects unsupported negative coding issue codes', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: -99 }
      } as never, 7)
    ).rejects.toThrow('Unsupported coding issue code');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it('rejects unknown positive code ids for the coding scheme variable', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({ codeId: 7, score: 2 });

    await expect(
      service.saveCodingProgress(1, {
        testPerson: 'login@code@booklet',
        unitId: 'UNIT',
        variableId: 'VAR',
        selectedCode: { id: 999 }
      } as never, 7)
    ).rejects.toThrow('Unsupported code for variable VAR: 999');

    expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
  });

  it.each([
    { manualInstruction: '', label: 'empty' },
    { manualInstruction: '   ', label: 'whitespace-only' },
    {
      manualInstruction: '<p style="margin-top: 0; min-height: 1em"></p>',
      label: 'visually empty HTML'
    },
    { manualInstruction: null, label: 'missing' }
  ])(
    'rejects positive selected codes with $label manual instructions',
    async ({ manualInstruction }) => {
      const job = { id: 1, workspace_id: 3 };
      const unit = {
        coding_job_id: 1,
        unit_name: 'UNIT',
        unit_alias: 'ALIAS',
        variable_id: 'VAR',
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        is_open: false,
        code: null,
        score: null,
        coding_issue_option: null,
        notes: null
      };
      codingJobRepository.findOne.mockResolvedValue(job);
      codingJobUnitRepository.findOne.mockResolvedValue(unit);
      mockCodingScheme({ codeId: 7, score: 2, manualInstruction });

      await expect(
        service.saveCodingProgress(1, {
          testPerson: 'login@code@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          selectedCode: { id: 7 }
        } as never, 7)
      ).rejects.toThrow('Code is not available for manual coding: 7');

      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('rejects review codes without visible manual instructions', async () => {
    const unit = {
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR'
    };
    mockCodingScheme({
      codeId: 7,
      score: 2,
      manualInstruction: '<p style="min-height: 1em"></p>'
    });

    await expect(
      service.getSelectableReviewCodeForUnit(unit as CodingJobUnit, 3, 7)
    ).rejects.toThrow('Code is not available for manual review: 7');
  });

  it('returns the server-derived score for a manually selectable review code', async () => {
    const unit = {
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR'
    };
    mockCodingScheme({ codeId: 7, score: 2, manualInstruction: '<p>Review</p>' });

    await expect(
      service.getSelectableReviewCodeForUnit(unit as CodingJobUnit, 3, 7)
    ).resolves.toEqual({ code: 7, label: 'Code 7', score: 2 });
  });

  it.each([
    ['text', '<p>Manual instruction</p>'],
    ['image only', '<img src="data:image/png;base64,AAAA" alt="Bildinstruktion">'],
    ['URL-encoded SVG', '<img src="data:image/svg+xml,%3Csvg%2F%3E">'],
    ['folded PNG', '<img src="data:image/png;base64,AA\nAA">'],
    ['formula only', '<span class="iqb-math-formula" data-latex="x^2"></span>']
  ])('uses the coding scheme score when saving a code with a %s instruction', async (_label, manualInstruction) => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({ codeId: 7, score: 2, manualInstruction });
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        is_open: false
      })
    );
  });

  it('validates selected codes through the unit CodingSchemeRef instead of unit_alias', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'UNIT_FILE',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({
      unitFileId: 'UNIT_FILE',
      schemeRef: 'SEPARATE_SCHEME',
      fileId: 'SEPARATE_SCHEME.VOCS',
      codeId: 7,
      score: 3
    });
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 3,
        is_open: false
      })
    );
  });

  it('validates selected codes through coding scheme variable aliases', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'UNIT_FILE',
      variable_id: 'VAR_ALIAS',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme({
      unitFileId: 'UNIT_FILE',
      schemeRef: 'SEPARATE_SCHEME',
      fileId: 'SEPARATE_SCHEME.VOCS',
      variableId: 'SCHEME_VAR',
      variableAlias: 'VAR_ALIAS',
      codeId: 7,
      score: 5
    });
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR_ALIAS',
      selectedCode: { id: 7, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 5,
        is_open: false
      })
    );
  });

  it('prefers coding scheme aliases over colliding technical ids when saving progress', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'DHB003',
      unit_alias: 'DHB003',
      variable_id: '04',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'DHB003',
          data: '<Unit><CodingSchemeRef>DHB003</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'DHB003.VOCS',
          data: {
            variableCodings: [
              {
                id: '04',
                alias: '02',
                codes: [
                  {
                    id: 2,
                    code: '2',
                    label: 'Visible 02',
                    score: 2,
                    manualInstruction: '<p>Manual 02</p>'
                  }
                ]
              },
              {
                id: '07',
                alias: '04',
                codes: [
                  {
                    id: 4,
                    code: '4',
                    label: 'Visible 04',
                    score: 4,
                    manualInstruction: '<p>Manual 04</p>'
                  }
                ]
              }
            ]
          }
        }
      ]);
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'DHB003',
      variableId: '04',
      selectedCode: { id: 4, score: 999 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 4,
        score: 4,
        is_open: false
      })
    );
  });

  it('uses the group segment when saving grouped test person progress', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7 }
    } as never, 7);

    expect(codingJobUnitRepository.findOne).toHaveBeenCalledWith({
      lock: { mode: 'pessimistic_write' },
      where: expect.objectContaining({
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet'
      })
    });
  });

  it('saves notes without changing code progress', async () => {
    const job = { id: 1, workspace_id: 3 };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await service.saveCodingNotes(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: ' remember '
    }, 7);

    expect(codingJobUnitRepository.findOne).toHaveBeenCalledWith({
      lock: { mode: 'pessimistic_write' },
      where: expect.objectContaining({
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet'
      })
    });
    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: 'remember',
        code: null,
        score: null,
        coding_issue_option: null
      })
    );
    expect(codingJobRepository.update).not.toHaveBeenCalled();
  });

  it('clears new-code-needed progress and reopens a completed job when required notes are deleted', async () => {
    const job = { id: 1, workspace_id: 3, status: 'completed' };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: -2,
      score: null,
      coding_issue_option: -2,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await service.saveCodingNotes(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: '   '
    }, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: null,
        code: null,
        score: null,
        coding_issue_option: null,
        is_open: false
      })
    );
    expect(codingJobRepository.update).toHaveBeenCalledWith(1, { status: 'active' });
  });

  it('keeps regular progress and clears only new-code-needed marker when required notes are deleted', async () => {
    const job = { id: 1, workspace_id: 3, status: 'completed' };
    const unit = {
      coding_job_id: 1,
      unit_name: 'UNIT',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      booklet_name: 'booklet',
      is_open: false,
      code: 7,
      score: 1,
      coding_issue_option: -2,
      notes: 'needs a new code'
    };
    codingJobRepository.findOne.mockResolvedValue(job);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);

    await service.saveCodingNotes(1, {
      testPerson: 'login@code@group@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      notes: '   '
    }, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: null,
        code: 7,
        score: 1,
        coding_issue_option: null,
        is_open: false
      })
    );
    expect(codingJobRepository.update).not.toHaveBeenCalled();
  });

  it.each(['review', 'results_applied'])(
    'rejects saving notes for %s coding jobs',
    async status => {
      codingJobRepository.findOne.mockResolvedValue({
        id: 1,
        workspace_id: 3,
        status
      });

      await expect(
        service.saveCodingNotes(1, {
          testPerson: 'login@code@group@booklet',
          unitId: 'UNIT',
          variableId: 'VAR',
          notes: 'remember'
        }, 7)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(codingJobUnitRepository.findOne).not.toHaveBeenCalled();
      expect(codingJobUnitRepository.save).not.toHaveBeenCalled();
    }
  );

  it('does not create a discussion result when saving progress for a training job', async () => {
    const trainingJob = { id: 1, workspace_id: 3, training_id: 42 };
    const unit = {
      coding_job_id: 1,
      response_id: 99,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      person_login: 'login',
      person_code: 'code',
      booklet_name: 'booklet',
      is_open: true,
      code: null,
      score: null,
      coding_issue_option: null,
      notes: null
    };
    codingJobRepository.findOne.mockResolvedValue(trainingJob);
    codingJobUnitRepository.findOne.mockResolvedValue(unit);
    mockCodingScheme();
    (
      fixture.progress as unknown as { checkAndUpdateCodingJobCompletion: jest.Mock }
    ).checkAndUpdateCodingJobCompletion = jest.fn();

    await service.saveCodingProgress(1, {
      testPerson: 'login@code@booklet',
      unitId: 'UNIT',
      variableId: 'VAR',
      selectedCode: { id: 7, score: 2 }
    } as never, 7);

    expect(codingJobUnitRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 7,
        score: 2,
        is_open: false
      })
    );
    expect(service).not.toHaveProperty('discussionResultRepository');
  });

  it('maps saved coding progress and notes by composite key', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        unit_alias: 'ALIAS',
        is_open: false,
        code: 1,
        score: 4,
        coding_issue_option: -2
      },
      {
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'GROUPED',
        unit_alias: null,
        is_open: false,
        code: 2,
        score: 1,
        coding_issue_option: null
      },
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'OPEN',
        unit_alias: null,
        is_open: true,
        code: null,
        score: null,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'ALIAS',
          data: '<Unit><CodingSchemeRef>SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SCHEME',
          data: {
            variableCodings: [
              { id: 'VAR', codes: [{ id: 1, code: 'A', label: 'Alpha' }] }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR']).toEqual({
      id: 1,
      code: 'A',
      label: 'Alpha',
      score: 4,
      codingIssueOption: -2
    });
    expect(progress['login@code@booklet::booklet::UNIT::OPEN:open']).toEqual({
      id: -1,
      code: '',
      label: 'OPEN'
    });
    expect(
      progress['login@code@group@booklet::booklet::UNIT::GROUPED']
    ).toEqual({
      id: 2,
      code: undefined,
      label: undefined,
      score: 1
    });

    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        person_group: 'group',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        notes: 'remember'
      }
    ]);

    await expect(service.getCodingNotes(1)).resolves.toEqual({
      'login@code@group@booklet::booklet::UNIT::VAR': 'remember'
    });
  });

  it('overlays resolved coding issue review progress on the source coding job', async () => {
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    }).mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: -2,
          score: null,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 7,
          score: 2,
          coding_issue_option: null
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      }
    ]);
    mockCodingScheme({ codeId: 7, score: 2 });

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR': {
        id: 7,
        code: '7',
        label: 'Code 7',
        score: 2
      }
    });
  });

  it('uses the latest coding issue review progress when multiple managers reviewed the same unit', async () => {
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    }).mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: -2,
          score: null,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          id: 101,
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 7,
          score: 2,
          coding_issue_option: null,
          updated_at: new Date('2026-01-01T00:00:00Z')
        },
        {
          id: 102,
          coding_job_id: 78,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 9,
          score: 3,
          coding_issue_option: null,
          updated_at: new Date('2026-01-02T00:00:00Z')
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      },
      {
        id: 78,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 43 }]
      }
    ]);
    mockCodingScheme({ codeId: 9, score: 3 });

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR': {
        id: 9,
        code: '9',
        label: 'Code 9',
        score: 3
      }
    });
    expect(codingJobUnitRepository.find).toHaveBeenLastCalledWith(
      expect.objectContaining({
        order: {
          updated_at: 'ASC',
          id: 'ASC'
        }
      })
    );
  });

  it('ignores older open coding issue review units when the latest review unit resolves the issue', async () => {
    const arrangeReviewUnits = () => {
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      });
      codingJobUnitRepository.find
        .mockResolvedValueOnce([
          {
            coding_job_id: 1,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: -2,
            score: null,
            coding_issue_option: -2
          }
        ])
        .mockResolvedValueOnce([
          {
            id: 101,
            coding_job_id: 77,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: true,
            code: null,
            score: null,
            coding_issue_option: null,
            updated_at: new Date('2026-01-01T00:00:00Z')
          },
          {
            id: 102,
            coding_job_id: 78,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: 7,
            score: 2,
            coding_issue_option: null,
            updated_at: new Date('2026-01-02T00:00:00Z')
          }
        ]);
      codingJobRepository.find.mockResolvedValueOnce([
        {
          id: 77,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 42 }]
        },
        {
          id: 78,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 43 }]
        }
      ]);
    };

    arrangeReviewUnits();
    await expect(service.getOpenCodingIssueReviewResponseIds(1))
      .resolves.toEqual([]);

    arrangeReviewUnits();
    await expect(service.getResolvedCodingIssueReviewResponseIds(1))
      .resolves.toEqual([99]);
  });

  it('uses the latest open coding issue review unit for response id lookups', async () => {
    const arrangeReviewUnits = () => {
      codingJobRepository.findOne.mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      }).mockResolvedValueOnce({
        id: 1,
        workspace_id: 3,
        job_type: 'regular'
      });
      codingJobUnitRepository.find
        .mockResolvedValueOnce([
          {
            coding_job_id: 1,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: -2,
            score: null,
            coding_issue_option: -2
          }
        ])
        .mockResolvedValueOnce([
          {
            id: 101,
            coding_job_id: 77,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: false,
            code: 7,
            score: 2,
            coding_issue_option: null,
            updated_at: new Date('2026-01-01T00:00:00Z')
          },
          {
            id: 102,
            coding_job_id: 78,
            workspace_id: 3,
            response_id: 99,
            person_login: 'login',
            person_code: 'code',
            person_group: '',
            booklet_name: 'booklet',
            unit_name: 'UNIT',
            unit_alias: 'ALIAS',
            variable_id: 'VAR',
            variable_anchor: 'VAR',
            is_open: true,
            code: null,
            score: null,
            coding_issue_option: null,
            updated_at: new Date('2026-01-02T00:00:00Z')
          }
        ]);
      codingJobRepository.find.mockResolvedValueOnce([
        {
          id: 77,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 42 }]
        },
        {
          id: 78,
          workspace_id: 3,
          job_type: 'coding_issue_review',
          source_coding_job_id: 1,
          codingJobCoders: [{ user_id: 43 }]
        }
      ]);
    };

    arrangeReviewUnits();
    await expect(service.getResolvedCodingIssueReviewResponseIds(1))
      .resolves.toEqual([]);

    arrangeReviewUnits();
    await expect(service.getOpenCodingIssueReviewResponseIds(1))
      .resolves.toEqual([99]);
  });

  it('keeps the source coding issue visible when a review unit has no progress', async () => {
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    }).mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: -2,
          score: null,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: null,
          score: null,
          coding_issue_option: null,
          notes: 'review note'
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      }
    ]);

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR': {
        id: -2,
        code: undefined,
        label: undefined,
        codingIssueOption: -2
      }
    });
  });

  it('keeps an open coding issue review visible as the source issue', async () => {
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      job_type: 'regular'
    });
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          coding_job_id: 1,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: false,
          code: 7,
          score: 2,
          coding_issue_option: -2
        }
      ])
      .mockResolvedValueOnce([
        {
          coding_job_id: 77,
          workspace_id: 3,
          response_id: 99,
          person_login: 'login',
          person_code: 'code',
          person_group: '',
          booklet_name: 'booklet',
          unit_name: 'UNIT',
          unit_alias: 'ALIAS',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          is_open: true,
          code: null,
          score: null,
          coding_issue_option: null
        }
      ]);
    codingJobRepository.find.mockResolvedValueOnce([
      {
        id: 77,
        workspace_id: 3,
        job_type: 'coding_issue_review',
        source_coding_job_id: 1,
        codingJobCoders: [{ user_id: 42 }]
      }
    ]);
    mockCodingScheme({ codeId: 7, score: 2 });

    await expect(service.getCodingProgress(1)).resolves.toEqual({
      'login@code@booklet::booklet::UNIT::VAR:open': {
        id: -1,
        code: '',
        label: 'OPEN'
      },
      'login@code@booklet::booklet::UNIT::VAR': {
        id: 7,
        code: '7',
        label: 'Code 7',
        score: 2,
        codingIssueOption: -2
      }
    });
  });

  it('enriches saved progress through the unit CodingSchemeRef instead of unit_alias', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        unit_alias: 'UNIT_FILE',
        is_open: false,
        code: 7,
        score: 3,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'UNIT_FILE',
          data: '<Unit><CodingSchemeRef>SEPARATE_SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SEPARATE_SCHEME.VOCS',
          data: {
            variableCodings: [
              { id: 'VAR', codes: [{ id: '7', code: 'S7', label: 'Scheme 7' }] }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR']).toEqual({
      id: 7,
      code: 'S7',
      label: 'Scheme 7',
      score: 3
    });
  });

  it('enriches saved progress through coding scheme variable aliases', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR_ALIAS',
        unit_alias: 'UNIT_FILE',
        is_open: false,
        code: 7,
        score: 5,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'UNIT_FILE',
          data: '<Unit><CodingSchemeRef>SEPARATE_SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SEPARATE_SCHEME.VOCS',
          data: {
            variableCodings: [
              {
                id: 'SCHEME_VAR',
                alias: 'VAR_ALIAS',
                codes: [{ id: '7', code: 'S7', label: 'Scheme Alias 7' }]
              }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR_ALIAS']).toEqual({
      id: 7,
      code: 'S7',
      label: 'Scheme Alias 7',
      score: 5
    });
  });

  it('enriches saved progress for regular code id zero', async () => {
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3 });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      {
        person_login: 'login',
        person_code: 'code',
        booklet_name: 'booklet',
        unit_name: 'UNIT',
        variable_id: 'VAR',
        unit_alias: 'UNIT_FILE',
        is_open: false,
        code: 0,
        score: 0,
        coding_issue_option: null
      }
    ]);
    fileUploadRepository.find
      .mockResolvedValueOnce([
        {
          file_id: 'UNIT_FILE',
          data: '<Unit><CodingSchemeRef>SEPARATE_SCHEME</CodingSchemeRef></Unit>'
        }
      ])
      .mockResolvedValueOnce([
        {
          file_id: 'SEPARATE_SCHEME.VOCS',
          data: {
            variableCodings: [
              { id: 'VAR', codes: [{ id: 0, code: 'S0', label: 'Scheme 0' }] }
            ]
          }
        }
      ]);

    const progress = await service.getCodingProgress(1);

    expect(progress['login@code@booklet::booklet::UNIT::VAR']).toEqual({
      id: 0,
      code: 'S0',
      label: 'Scheme 0',
      score: 0
    });
  });

  it('normalizes and aggregates response values according to matching flags', () => {
    expect(
      service.normalizeValue(' A B ', [
        ResponseMatchingFlag.IGNORE_CASE,
        ResponseMatchingFlag.IGNORE_WHITESPACE
      ])
    ).toBe('ab');
    expect(service.normalizeValue(null, [])).toBe('');

    const responses = [
      { id: 1, value: 'AB' },
      { id: 2, value: 'a b' },
      { id: 3, value: 'CD' }
    ] as never[];

    expect(
      service.aggregateResponsesByValue(responses, [
        ResponseMatchingFlag.IGNORE_CASE,
        ResponseMatchingFlag.IGNORE_WHITESPACE
      ])
    ).toMatchObject([
      { normalizedValue: 'ab', totalResponses: 2 },
      { normalizedValue: 'cd', totalResponses: 1 }
    ]);
    expect(
      service.aggregateResponsesByValue(responses, [
        ResponseMatchingFlag.NO_AGGREGATION
      ])
    ).toHaveLength(3);
  });

  it('loads matching mode and aggregation threshold settings', async () => {
    settingRepository.findOne
      .mockResolvedValueOnce({
        content: JSON.stringify({ flags: [ResponseMatchingFlag.IGNORE_CASE] })
      })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ content: 'not-json' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ content: 'disabled' })
      .mockResolvedValueOnce({ content: '5' });

    await expect(service.getResponseMatchingMode(3)).resolves.toEqual([
      ResponseMatchingFlag.IGNORE_CASE
    ]);
    await expect(service.getResponseMatchingMode(3)).resolves.toEqual([]);
    await expect(service.getAggregationThreshold(3)).resolves.toBe(2);
    await expect(service.getAggregationThreshold(3)).resolves.toBeNull();
    await expect(service.getAggregationThreshold(3)).resolves.toBe(5);

    await service.setAggregationThreshold(3, null);
    await service.setAggregationThreshold(3, 4);
    await service.setResponseMatchingMode(3, [
      ResponseMatchingFlag.IGNORE_CASE,
      ResponseMatchingFlag.IGNORE_CASE,
      'UNKNOWN' as ResponseMatchingFlag
    ]);

    expect(settingRepository.save).toHaveBeenNthCalledWith(1, {
      key: 'workspace-3-duplicate-aggregation-threshold',
      content: 'disabled'
    });
    expect(settingRepository.save).toHaveBeenNthCalledWith(2, {
      key: 'workspace-3-duplicate-aggregation-threshold',
      content: '4'
    });
    expect(settingRepository.save).toHaveBeenNthCalledWith(3, {
      key: 'workspace-3-response-matching-mode',
      content: JSON.stringify({ flags: [ResponseMatchingFlag.IGNORE_CASE] })
    });
  });

  it('treats legacy disabled thresholds as no aggregation matching mode', async () => {
    settingRepository.findOne
      .mockResolvedValueOnce({
        content: JSON.stringify({ flags: [ResponseMatchingFlag.IGNORE_CASE] })
      })
      .mockResolvedValueOnce({ content: 'disabled' });

    await expect(service.getResponseMatchingMode(3)).resolves.toEqual([
      ResponseMatchingFlag.NO_AGGREGATION
    ]);
  });

  it('detects coding issues and builds bulk progress', async () => {
    codingJobRepository.findOne.mockResolvedValueOnce({
      id: 1,
      workspace_id: 3,
      comment: null
    });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      { code: 1, coding_issue_option: null },
      { code: -2, coding_issue_option: null }
    ]);
    await expect(service.hasCodingIssues(1)).resolves.toBe(true);

    codingJobRepository.find.mockResolvedValue([
      { id: 1, workspace_id: 3 },
      { id: 2, workspace_id: 3 }
    ]);
    const bulkProgressSpy = jest
      .spyOn(fixture.replay, 'getCodingProgress')
      .mockResolvedValueOnce({ a: { id: 1 } } as never)
      .mockResolvedValueOnce({ b: { id: 2 } } as never);

    try {
      await expect(service.getBulkCodingProgress([1, 2], 3)).resolves.toEqual({
        1: { a: { id: 1 } },
        2: { b: { id: 2 } }
      });
    } finally {
      bulkProgressSpy.mockRestore();
    }
  });

  it('builds a replay session from one visible-unit scan without peer lookup', async () => {
    const createUnit = (
      responseId: number,
      personLogin: string,
      isOpen: boolean,
      code: number | null,
      notes: string | null
    ) => ({
      response_id: responseId,
      coding_job_id: 10,
      unit_name: 'UNIT',
      unit_alias: 'ALIAS',
      variable_id: 'VAR',
      variable_anchor: 'VAR',
      booklet_name: 'BOOKLET',
      person_login: personLogin,
      person_code: 'code',
      person_group: 'group',
      notes,
      variable_bundle_id: null,
      code,
      score: code === null ? null : 2,
      is_open: isOpen,
      coding_issue_option: null
    });
    codingJobRepository.findOne.mockResolvedValue({
      id: 10,
      workspace_id: 3,
      status: 'active',
      comment: 'Training',
      showScore: true,
      allowComments: false,
      suppressGeneralInstructions: true,
      job_type: 'regular',
      case_ordering_mode: 'continuous'
    });
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    const unitsQuery = createQueryBuilder([
      createUnit(1, 'open', true, null, null),
      createUnit(2, 'coded-a', false, 7, 'First note'),
      createUnit(3, 'coded-b', false, 7, 'Second note')
    ]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValueOnce(unitsQuery);
    codingFileCacheService.getVariablePageMap.mockResolvedValue(
      new Map([['VAR', '0']])
    );
    mockCodingScheme();
    const extractCodingSchemeRefSpy = jest.spyOn(
      fixture.scheme as unknown as {
        extractCodingSchemeRef: (
          unitFile: { file_id: string; data: unknown }
        ) => string | null;
      },
      'extractCodingSchemeRef'
    );

    const result = await service.getCodingJobReplaySession(10, 3, true);

    expect(unitsQuery.getRawMany).toHaveBeenCalledTimes(1);
    expect(unitsQuery.where).toHaveBeenCalledWith({ coding_job_id: 10 });
    expect(unitsQuery.select).toHaveBeenCalledWith(expect.arrayContaining([
      'unit.notes AS notes', 'unit.is_open AS is_open', 'unit.code AS code',
      'unit.score AS score', 'unit.coding_issue_option AS coding_issue_option'
    ]));
    expect(result.units).toHaveLength(1);
    expect(result.units[0]).toMatchObject({
      responseId: 1,
      personLogin: 'open',
      variablePage: '0'
    });
    expect(result.units[0]).not.toHaveProperty('otherCoders');
    expect(result.units[0]).not.toHaveProperty('isDoubleCoded');
    expect(Object.values(result.progress).filter(entry => entry?.id === 7))
      .toHaveLength(2);
    expect(Object.values(result.notes)).toEqual([
      'First note',
      'Second note'
    ]);
    expect(result.job).toEqual({
      status: 'active',
      comment: 'Training',
      showScore: true,
      allowComments: false,
      suppressGeneralInstructions: true
    });
    expect(extractCodingSchemeRefSpy).toHaveBeenCalledTimes(1);
    expect(fileUploadRepository.find).toHaveBeenCalledTimes(2);
    expect(result.serverTimings.totalMs).toEqual(expect.any(Number));
  });

  it('filters current coder and unrelated scopes from double-coding markers', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 10,
      workspace_id: 3,
      job_definition_id: 5,
      training_id: null,
      case_ordering_mode: 'continuous',
      codingJobCoders: [{ user_id: 2, user: { username: 'coder2' } }]
    });
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          response_id: 99,
          unit_name: 'UNIT',
          unit_alias: 'UNIT',
          variable_id: 'VAR',
          variable_anchor: 'VAR',
          booklet_name: 'BOOKLET',
          person_login: 'login',
          person_code: '',
          person_group: 'group',
          notes: null,
          variable_bundle_id: null
        }
      ])
      .mockResolvedValueOnce([
        {
          response_id: 99,
          coding_job: {
            id: 11,
            workspace_id: 3,
            job_definition_id: 5,
            training_id: null,
            codingJobCoders: [{ user_id: 1, user: { username: 'coder1' } }]
          }
        },
        {
          response_id: 99,
          coding_job: {
            id: 12,
            workspace_id: 3,
            job_definition_id: 5,
            training_id: null,
            codingJobCoders: [{ user_id: 2, user: { username: 'coder2' } }]
          }
        },
        {
          response_id: 99,
          coding_job: {
            id: 13,
            workspace_id: 3,
            job_definition_id: 6,
            training_id: null,
            codingJobCoders: [{ user_id: 3, user: { username: 'coder3' } }]
          }
        }
      ]);
    codingFileCacheService.getVariablePageMap.mockResolvedValue(
      new Map([['VAR', '0']])
    );

    const result = await service.getCodingJobUnits(10);

    expect(result[0].variablePage).toBe('0');
    expect(result[0].isDoubleCoded).toBe(true);
    expect(result[0].otherCoders).toEqual(['coder1']);
  });

  it('returns resolved page overrides for coding job units', async () => {
    codingJobRepository.findOne.mockResolvedValue({
      id: 10,
      workspace_id: 3,
      job_definition_id: 5,
      training_id: null,
      case_ordering_mode: 'continuous',
      codingJobCoders: []
    });
    codingJobVariableBundleRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        {
          response_id: 99,
          unit_name: 'UNIT',
          unit_alias: 'UNIT',
          variable_id: 'VAR_WITH_OVERRIDE',
          variable_anchor: 'VAR_WITH_OVERRIDE',
          booklet_name: 'BOOKLET',
          person_login: 'login',
          person_code: '',
          person_group: 'group',
          notes: null,
          variable_bundle_id: null
        }
      ])
      .mockResolvedValueOnce([]);
    codingFileCacheService.getVariablePageMap.mockResolvedValue(
      new Map([['VAR_WITH_OVERRIDE', '1']])
    );

    const result = await service.getCodingJobUnits(10);

    expect(codingFileCacheService.getVariablePageMap).toHaveBeenCalledWith(
      'UNIT',
      3
    );
    expect(result[0]).toMatchObject({
      variableId: 'VAR_WITH_OVERRIDE',
      variablePage: '1'
    });
  });

  it('prefers a prepared response result over an open bundle job unit', () => {
    const resolveStatus = (
      fixture.replay as unknown as {
        getCodingJobBundleVariableStatus: (
          response: ResponseEntity,
          manualUnit: CodingJobUnit
        ) => {
          status: string;
          code: number | null;
          score: number | null;
          source: string;
        };
      }
    ).getCodingJobBundleVariableStatus.bind(fixture.replay);
    const response = {
      code_v1: null,
      score_v1: null,
      code_v2: -98,
      score_v2: 0,
      code_v3: null,
      score_v3: null,
      is_autocoder_generated: false
    } as ResponseEntity;

    expect(resolveStatus(response, {
      code: null,
      score: null,
      is_open: true
    } as CodingJobUnit)).toEqual({
      status: 'auto-coded',
      code: -98,
      score: 0,
      source: 'auto'
    });
  });

  it('keeps a manual bundle decision authoritative over a response result', () => {
    const resolveStatus = (
      fixture.replay as unknown as {
        getCodingJobBundleVariableStatus: (
          response: ResponseEntity,
          manualUnit: CodingJobUnit
        ) => {
          status: string;
          code: number | null;
          score: number | null;
          source: string;
        };
      }
    ).getCodingJobBundleVariableStatus.bind(fixture.replay);
    const response = {
      code_v1: null,
      score_v1: null,
      code_v2: -98,
      score_v2: 0,
      code_v3: null,
      score_v3: null,
      is_autocoder_generated: false
    } as ResponseEntity;

    expect(resolveStatus(response, {
      code: 7,
      score: 2,
      is_open: false
    } as CodingJobUnit)).toEqual({
      status: 'manual-coded',
      code: 7,
      score: 2,
      source: 'manual'
    });
  });

  it('builds response targets only from the bundle assigned to each case', () => {
    const buildTargets = (
      fixture.replay as unknown as {
        getCodingJobBundleTargets: (
          units: CodingJobUnit[],
          variableBundles: Map<number, VariableBundle>
        ) => Array<{
          login: string;
          code: string;
          person_group: string;
          booklet_name: string;
          unit_name: string;
          variable_id: string;
        }>;
      }
    ).getCodingJobBundleTargets.bind(fixture.replay);
    const firstCase = {
      person_login: 'login-a',
      person_code: 'code-a',
      person_group: 'group-a',
      booklet_name: 'booklet-a',
      variable_bundle_id: 9
    } as CodingJobUnit;
    const secondCase = {
      person_login: 'login-b',
      person_code: 'code-b',
      person_group: 'group-b',
      booklet_name: 'booklet-b',
      variable_bundle_id: 10
    } as CodingJobUnit;
    const firstBundleVariables = [{
      unitName: 'unit-a',
      variableId: 'VAR_A'
    }];
    const firstBundleVariablesGetter = jest.fn(() => firstBundleVariables);
    const variableBundles = new Map<number, VariableBundle>([
      [9, {
        id: 9,
        get variables() {
          return firstBundleVariablesGetter();
        }
      } as VariableBundle],
      [10, {
        id: 10,
        variables: [{ unitName: 'unit-b', variableId: 'VAR_B' }]
      } as VariableBundle]
    ]);

    expect(buildTargets(
      [firstCase, firstCase, secondCase],
      variableBundles
    )).toEqual([
      {
        login: 'login-a',
        code: 'code-a',
        person_group: 'group-a',
        booklet_name: 'booklet-a',
        unit_name: 'UNIT-A',
        variable_id: 'VAR_A'
      },
      {
        login: 'login-b',
        code: 'code-b',
        person_group: 'group-b',
        booklet_name: 'booklet-b',
        unit_name: 'UNIT-B',
        variable_id: 'VAR_B'
      }
    ]);
    expect(firstBundleVariablesGetter).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ status: 2, status_v1: null, value: '' }, 'empty'],
    [{
      status: 2, status_v1: null, value: '', code_v1: '0', score_v1: '0'
    }, 'empty'],
    [{ status_v1: 5, code_v1: '0', score_v1: '0' }, 'auto-coded'],
    [{
      status_v1: 8, code_v1: 0, score_v1: 0, code_v2: 0
    }, 'auto-coded'],
    [{ status_v1: 2, value: '  ' }, 'empty'],
    [{ status_v1: 2, value: '[]' }, 'empty'],
    [{ status_v1: 2, value: 'answer' }, 'not-coded'],
    [{ status_v1: 8, value: null }, 'not-coded'],
    [{ status_v1: 2, value: '', code_v2: -98 }, 'auto-coded'],
    [{ code_v2: '-111' }, 'aggregated'],
    [{ code_v2: -111, code_v3: 1 }, 'auto-coded'],
    [{ id: 4, value: 'A' }, 'aggregated'],
    [{ id: 4, value: 'A', code_v2: 3 }, 'auto-coded'],
    [{ id: 5, value: 'A' }, 'not-coded']
  ] as const)('reports the reason for an unassigned bundle variable %j', (row, status) => {
    const replay = fixture.replay as unknown as {
      getCodingJobBundleVariableStatus: (response: unknown, unit: undefined, ids: number[]) => { status: string };
    };
    expect(replay.getCodingJobBundleVariableStatus(row, undefined, [4]).status).toBe(status);
  });

  it('uses all visible bundle units and prepared results for bundle context', async () => {
    const openUnit = {
      response_id: 99,
      aggregated_bundle_response_ids: [103],
      unit_name: 'UNIT_A',
      unit_alias: 'Unit A',
      variable_id: 'VAR_A',
      variable_anchor: 'VAR_A',
      booklet_name: 'BOOKLET',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      notes: null,
      variable_bundle_id: 9,
      code: null,
      score: null,
      is_open: true
    };
    const closedBundleUnit = {
      response_id: 100,
      unit_name: 'UNIT_B',
      unit_alias: 'Unit B',
      variable_id: 'VAR_B',
      variable_anchor: 'VAR_B',
      booklet_name: 'BOOKLET',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      notes: null,
      variable_bundle_id: 9,
      code: 7,
      score: 2,
      is_open: false
    };
    const preparedBundleUnit = {
      response_id: 102,
      unit_name: 'UNIT_C',
      unit_alias: 'Unit C',
      variable_id: 'VAR_C',
      variable_anchor: 'VAR_C',
      booklet_name: 'BOOKLET',
      person_login: 'login',
      person_code: 'code',
      person_group: 'group',
      notes: null,
      variable_bundle_id: 9,
      code: null,
      score: null,
      is_open: true
    };
    const responseQueryBuilder: Record<string, jest.Mock> = {};
    [
      'leftJoinAndSelect',
      'where',
      'andWhere'
    ].forEach(method => {
      responseQueryBuilder[method] = jest.fn().mockReturnValue(responseQueryBuilder);
    });
    responseQueryBuilder.getMany = jest.fn().mockResolvedValue([
      ...['AGG', 'EMPTY', 'OTHER'].map((variableid, index) => ({
        id: 103 + index,
        variableid,
        value: index === 1 ? '' : 'identical',
        status_v1: index === 1 ? 2 : 8,
        unit: {
          name: 'UNIT_A',
          booklet: {
            bookletinfo: { name: 'BOOKLET' },
            person: { login: 'login', code: 'code', group: 'group' }
          }
        }
      })),
      {
        id: 99,
        variableid: 'VAR_A',
        is_autocoder_generated: false,
        status_v1: null,
        code_v1: null,
        score_v1: null,
        code_v2: null,
        score_v2: null,
        code_v3: null,
        score_v3: null,
        unit: {
          name: 'UNIT_A',
          booklet: {
            bookletinfo: { name: 'BOOKLET' },
            person: { login: 'login', code: 'code', group: 'group' }
          }
        }
      },
      {
        id: 100,
        variableid: 'VAR_B',
        is_autocoder_generated: false,
        status_v1: null,
        code_v1: null,
        score_v1: null,
        code_v2: null,
        score_v2: null,
        code_v3: null,
        score_v3: null,
        unit: {
          name: 'UNIT_B',
          booklet: {
            bookletinfo: { name: 'BOOKLET' },
            person: { login: 'login', code: 'code', group: 'group' }
          }
        }
      },
      {
        id: 101,
        variableid: 'VAR_A',
        is_autocoder_generated: false,
        status_v1: null,
        code_v1: null,
        score_v1: null,
        code_v2: null,
        score_v2: null,
        code_v3: null,
        score_v3: null,
        unit: {
          name: 'unit_a',
          booklet: {
            bookletinfo: { name: 'BOOKLET' },
            person: { login: 'login', code: 'code', group: 'group' }
          }
        }
      },
      {
        id: 102,
        variableid: 'VAR_C',
        is_autocoder_generated: false,
        status_v1: 3,
        code_v1: null,
        score_v1: null,
        status_v2: 5,
        code_v2: -98,
        score_v2: 0,
        code_v3: null,
        score_v3: null,
        unit: {
          name: 'UNIT_C',
          booklet: {
            bookletinfo: { name: 'BOOKLET' },
            person: { login: 'login', code: 'code', group: 'group' }
          }
        }
      }
    ]);

    codingJobRepository.findOne.mockResolvedValue({
      id: 10,
      workspace_id: 3,
      job_definition_id: 5,
      training_id: null,
      case_ordering_mode: 'continuous',
      codingJobCoders: []
    });
    codingJobVariableBundleRepository.find.mockResolvedValue([
      {
        variable_bundle_id: 9,
        case_ordering_mode: 'alternating'
      }
    ]);
    variableBundleRepository.find.mockResolvedValue([
      {
        id: 9,
        workspace_id: 3,
        name: 'Bundle',
        variables: [
          { unitName: 'unit_a', variableId: 'VAR_A' },
          { unitName: 'UNIT_B', variableId: 'VAR_B' },
          { unitName: 'UNIT_C', variableId: 'VAR_C' },
          ...['AGG', 'EMPTY', 'OTHER'].map(variableId => ({ unitName: 'UNIT_A', variableId }))
        ]
      }
    ]);
    codingJobUnitRepository.find
      .mockResolvedValueOnce([
        openUnit,
        closedBundleUnit,
        preparedBundleUnit
      ])
      .mockResolvedValueOnce([]);
    responseRepository.createQueryBuilder.mockReturnValue(responseQueryBuilder);
    codingFileCacheService.getVariablePageMap.mockImplementation(async (unitName: string) => {
      const variableId = unitName.replace('UNIT_', 'VAR_');
      const pageByUnit: Record<string, string> = {
        UNIT_A: '0',
        UNIT_B: '1',
        UNIT_C: '2'
      };
      return new Map([[variableId, pageByUnit[unitName]]]);
    });

    const result = await service.getCodingJobUnits(10, true);

    expect(result).toHaveLength(2);
    expect(codingJobUnitRepository.find).toHaveBeenCalledTimes(2);
    expect(codingJobUnitRepository.find).toHaveBeenNthCalledWith(1, {
      where: { coding_job_id: 10 },
      select: expect.objectContaining({
        response_id: true, variable_bundle_id: true, aggregated_bundle_response_ids: true, code: true
      })
    });
    expect(result[0].bundleContext?.caseKey).toBe('login\u0000code\u0000group\u0000BOOKLET');
    expect(result[0].bundleContext?.variables).toEqual([
      expect.objectContaining({
        responseId: 99,
        unitName: 'UNIT_A',
        variableId: 'VAR_A',
        status: 'manual-open',
        source: 'manual'
      }),
      expect.objectContaining({
        responseId: 100,
        unitName: 'UNIT_B',
        variableId: 'VAR_B',
        status: 'manual-coded',
        code: 7,
        score: 2,
        source: 'manual',
        variablePage: '1'
      }),
      expect.objectContaining({
        responseId: 102,
        unitName: 'UNIT_C',
        variableId: 'VAR_C',
        status: 'auto-coded',
        code: -98,
        score: 0,
        source: 'auto',
        variablePage: '2'
      }),
      expect.objectContaining({
        responseId: 103, status: 'aggregated', code: null, source: 'none'
      }),
      expect.objectContaining({
        responseId: 104, status: 'empty', code: null, source: 'none'
      }),
      expect.objectContaining({
        responseId: 105, status: 'not-coded', code: null, source: 'none'
      })
    ]);
  });
});
