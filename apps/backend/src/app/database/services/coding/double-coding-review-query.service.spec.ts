import { ForbiddenException } from '@nestjs/common';
import { DoubleCodingReviewQueryService } from './double-coding-review-query.service';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { applyResolvedExclusionsToQuery } from '../workspace/workspace-exclusion.service';
import User from '../../entities/user.entity';
import WorkspaceUser from '../../entities/workspace_user.entity';
import { getCodingReviewCapabilities } from '../shared/coding-ownership.policy';
// Domain fixtures isolate ownership; the capability regression tests below use the real policy.
jest.mock('../shared/coding-ownership.policy', () => ({
  ...jest.requireActual('../shared/coding-ownership.policy'),
  assertCodingResourceCreation: jest.fn().mockResolvedValue(7),
  assertCodingResourceMutation: jest.fn(async (_manager, workspaceId, _kind, id) => ({ id, workspace_id: workspaceId, creatorUserId: 7 })),
  assertCodingReviewMutation: jest.fn().mockResolvedValue(undefined),
  getCodingReviewCapabilities: jest.fn(async (_manager, _workspaceId, responseIds) => ({
    canApplyResults: true, canEditDraft: new Map(responseIds.map(id => [id, true]))
  }))
}));

jest.mock('./coding-statistics.service', () => ({
  CodingStatisticsService: jest.fn()
}));

jest.mock('../workspace/workspace-exclusion.service', () => ({
  applyResolvedExclusionsToQuery: jest.fn(),
  isExcludedByResolvedExclusions: jest.fn().mockReturnValue(false),
  WorkspaceExclusionService: jest.fn()
}));

// Unit cases exercise grouping; real cursor/snapshot behavior is checked in orm-schema.postgres.spec.ts.
jest.mock('../shared/postgres-query-batches.util', () => ({
  readPostgresQueryBatches: async function* readBatches(query, batchSize, prepareSnapshot) {
    await prepareSnapshot?.({});
    yield await query.limit(batchSize).getRawMany();
  }
}));

describe('DoubleCodingReviewQueryService', () => {
  const workspaceId = 123;
  const emptyExclusions = {
    globalIgnoredUnits: [],
    ignoredBooklets: [],
    testletIgnoredUnits: []
  };

  let queryBuilder: {
    leftJoin: jest.Mock;
    innerJoin: jest.Mock;
    innerJoinAndSelect: jest.Mock;
    leftJoinAndSelect: jest.Mock;
    select: jest.Mock;
    addSelect: jest.Mock;
    where: jest.Mock;
    groupBy: jest.Mock;
    addGroupBy: jest.Mock;
    having: jest.Mock;
    andHaving: jest.Mock;
    andWhere: jest.Mock;
    setParameter: jest.Mock;
    orderBy: jest.Mock;
    addOrderBy: jest.Mock;
    offset: jest.Mock;
    limit: jest.Mock;
    getQueryAndParameters: jest.Mock;
    getRawMany: jest.Mock;
    getMany: jest.Mock;
  };
  let codingJobUnitRepository: {
    createQueryBuilder: jest.Mock;
    query: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    manager?: { findOne: jest.Mock; find: jest.Mock };
  };
  let jobDefinitionRepository: {
    find: jest.Mock;
  };
  let variableBundleRepository: {
    find: jest.Mock;
  };
  let codingJobService: {
    getCodingSchemeScoreForUnitCode: jest.Mock;
    getSelectableReviewCodeForUnit: jest.Mock;
  };
  let defaultMissingsProfilesService: {
    getMissingResolverForSnapshot: jest.Mock;
    getMissingByIdForProfileOrDefault: jest.Mock;
    getMissingByCodeForProfileOrDefault: jest.Mock;
  };
  let reviewDecisionRepository: { find: jest.Mock };
  let service: DoubleCodingReviewQueryService;

  const makeCodingJobUnit = (
    overrides: Record<string, unknown> = {}
  ): Record<string, unknown> => ({
    id: 1,
    response_id: 10,
    variable_id: 'VAR_1',
    coding_job_id: 100,
    code: 1,
    coding_issue_option: null,
    score: 1,
    notes: null,
    supervisor_comment: null,
    created_at: new Date('2026-05-18T00:00:00.000Z'),
    updated_at: new Date('2026-05-18T00:00:00.000Z'),
    booklet_name: 'BOOKLET_1',
    unit_name: 'UNIT_1',
    person_login: 'person-1',
    person_code: 'P001',
    person_group: 'GROUP_1',
    coding_job: {
      workspace_id: workspaceId,
      job_definition_id: 11,
      training_id: null,
      name: 'Job A',
      codingJobCoders: [{
        user_id: 1,
        user: { username: 'Coder 1' }
      }]
    },
    response: {
      value: 'answer',
      code_v2: null,
      score_v2: null,
      unit: {
        name: 'UNIT_1',
        booklet: {
          bookletinfo: { name: 'BOOKLET_1' },
          person: {
            login: 'person-1',
            code: 'P001'
          }
        }
      }
    },
    ...overrides
  });

  beforeEach(() => {
    jest.mocked(applyResolvedExclusionsToQuery).mockClear();
    queryBuilder = {
      leftJoin: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      addGroupBy: jest.fn().mockReturnThis(),
      having: jest.fn().mockReturnThis(),
      andHaving: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      offset: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getQueryAndParameters: jest.fn().mockReturnValue(['SELECT response ids', []]),
      getRawMany: jest.fn().mockResolvedValue([{ responseId: 10, responseStatus: null }]),
      getMany: jest.fn().mockResolvedValue([])
    };

    codingJobUnitRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
      query: jest.fn().mockResolvedValue([{ total: '1' }]),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([
        makeCodingJobUnit(),
        makeCodingJobUnit({
          coding_job_id: 101,
          code: 2,
          coding_job: {
            workspace_id: workspaceId,
            job_definition_id: 11,
            training_id: null,
            name: 'Job B',
            codingJobCoders: [{
              user_id: 2,
              user: { username: 'Coder 2' }
            }]
          }
        }),
        makeCodingJobUnit({
          coding_job_id: 102,
          coding_job: null
        }),
        makeCodingJobUnit({
          coding_job_id: 103,
          coding_job: {
            workspace_id: 999,
            job_definition_id: 11,
            training_id: null,
            name: 'Wrong workspace',
            codingJobCoders: [{
              user_id: 3,
              user: { username: 'Coder 3' }
            }]
          }
        }),
        makeCodingJobUnit({
          coding_job_id: 104,
          coding_job: {
            workspace_id: workspaceId,
            job_definition_id: 99,
            training_id: null,
            name: 'Out of scope',
            codingJobCoders: [{
              user_id: 4,
              user: { username: 'Coder 4' }
            }]
          }
        })
      ])
    };
    jobDefinitionRepository = {
      find: jest.fn().mockResolvedValue([])
    };
    variableBundleRepository = {
      find: jest.fn().mockResolvedValue([])
    };
    codingJobService = {
      getCodingSchemeScoreForUnitCode: jest.fn().mockResolvedValue(1),
      getSelectableReviewCodeForUnit: jest.fn().mockImplementation(
        async (_unit, _workspaceId, code: number) => ({
          code,
          label: `Code ${code}`,
          score: 1
        })
      )
    };
    defaultMissingsProfilesService = {
      getMissingResolverForSnapshot: jest.fn().mockResolvedValue((_profileId, selector) => ({
        id: selector.id ?? String(selector.code),
        label: 'Missing',
        code: selector.code ?? (selector.id === 'mir' ? -3 : -4),
        score: null
      })),
      getMissingByIdForProfileOrDefault: jest.fn().mockImplementation(
        async (_workspaceId: number, _profileId: number | null, missingId: string) => ({
          id: missingId,
          label: missingId,
          code: missingId === 'mir' ? -3 : -4,
          score: null
        })
      ),
      getMissingByCodeForProfileOrDefault: jest.fn().mockImplementation(
        async (_workspaceId: number, _profileId: number | null, code: number) => ({
          id: String(code), label: String(code), code, score: null
        })
      )
    };
    reviewDecisionRepository = {
      find: jest.fn().mockResolvedValue([])
    };

    service = new DoubleCodingReviewQueryService(
      codingJobUnitRepository as never,
      jobDefinitionRepository as never,
      variableBundleRepository as never,
      {} as never,
      {
        resolveExclusionsForQueries: jest.fn().mockResolvedValue(emptyExclusions)
      } as never,
      codingJobService as never,
      defaultMissingsProfilesService as never,
      reviewDecisionRepository as never
    );
  });

  it('applies conflict filters and keeps only scoped double-coded rows', async () => {
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        code: 1,
        coding_issue_option: -3,
        score: 0
      }),
      makeCodingJobUnit({
        coding_job_id: 101,
        code: 1,
        score: 1,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Job B',
          codingJobCoders: [{
            user_id: 2,
            user: { username: 'Coder 2' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 102,
        coding_job: null
      }),
      makeCodingJobUnit({
        coding_job_id: 103,
        coding_job: {
          workspace_id: 999,
          job_definition_id: 11,
          training_id: null,
          name: 'Wrong workspace',
          codingJobCoders: [{
            user_id: 3,
            user: { username: 'Coder 3' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 104,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 99,
          training_id: null,
          name: 'Out of scope',
          codingJobCoders: [{
            user_id: 4,
            user: { username: 'Coder 4' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(
      workspaceId,
      { agreementFilter: 'differ', jobDefinitionIds: [11] }
    );

    expect(queryBuilder.andHaving).toHaveBeenCalledWith(expect.stringContaining('deduped_review_results.code IS NOT NULL'));
    expect(queryBuilder.andHaving).toHaveBeenCalledWith(expect.stringContaining('COUNT(DISTINCT deduped_review_results.signature)'));
    expect(queryBuilder.andWhere).not.toHaveBeenCalledWith(
      '(resp.status_v2 IS NULL OR resp.status_v2 != :completeStatus)',
      { completeStatus: 5 }
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.job_definition_id IN (:...jobDefinitionIds))',
      { jobDefinitionIds: [11] }
    );
    expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
      expect.any(Function),
      'review_coder',
      'review_coder.coding_job_id = cj.id'
    );
    expect(queryBuilder.having).toHaveBeenCalledWith('COUNT(DISTINCT review_coder.user_id) > 1');
    expect(codingJobUnitRepository.find).toHaveBeenCalledWith({
      where: { response_id: expect.any(Object) },
      relations: {
        coding_job: { training: true, codingJobVariableBundles: true, codingJobCoders: { user: true } },
        response: { unit: { booklet: { person: true } } }
      }
    });
    expect(result).toMatchObject({
      total: 1,
      page: 1,
      limit: 50,
      data: [{
        responseId: 10,
        variableId: 'VAR_1',
        coderResults: [
          {
            coderId: 1, jobId: 100, code: -3, codingIssueOption: -3
          },
          {
            coderId: 2, jobId: 101, code: 1, score: 1
          }
        ]
      }]
    });
  });

  it('builds the review scope from jobs with one distinct coder', async () => {
    await service.getDoubleCodedVariablesForReview(workspaceId);
    const singleCoderJoinFactory = queryBuilder.innerJoin.mock.calls[0][0] as (subQuery: {
      select: jest.Mock;
      addSelect: jest.Mock;
      from: jest.Mock;
      groupBy: jest.Mock;
      having: jest.Mock;
    }) => unknown;
    const singleCoderSubQuery = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      having: jest.fn().mockReturnThis()
    };

    singleCoderJoinFactory(singleCoderSubQuery);

    expect(singleCoderSubQuery.having).toHaveBeenCalledWith('COUNT(DISTINCT single_cjc.user_id) = 1');
  });

  it('uses unit and variable ordering by default', async () => {
    await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(queryBuilder.orderBy).toHaveBeenCalledWith(
      "MIN(LOWER(COALESCE(cju.unit_name, u.name, '')))",
      'ASC'
    );
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith(
      "MIN(LOWER(COALESCE(cju.variable_id, resp.variableid, '')))",
      'ASC'
    );
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('cju.response_id', 'ASC');
  });

  it('sorts by person before pagination and preserves that order in details', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([
      { responseId: 11, responseStatus: null },
      { responseId: 10, responseStatus: null }
    ]);
    codingJobUnitRepository.query.mockResolvedValueOnce([{ total: '2' }]);
    const makeJob = (name: string, coderId: number) => ({
      workspace_id: workspaceId,
      job_definition_id: 11,
      training_id: null,
      name,
      codingJobCoders: [{
        user_id: coderId,
        user: { username: `Coder ${coderId}` }
      }]
    });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        response_id: 10,
        coding_job_id: 100,
        coding_job: makeJob('Job 10 A', 1)
      }),
      makeCodingJobUnit({
        response_id: 10,
        coding_job_id: 101,
        coding_job: makeJob('Job 10 B', 2)
      }),
      makeCodingJobUnit({
        response_id: 11,
        coding_job_id: 110,
        person_login: 'person-2',
        coding_job: makeJob('Job 11 A', 3)
      }),
      makeCodingJobUnit({
        response_id: 11,
        coding_job_id: 111,
        person_login: 'person-2',
        coding_job: makeJob('Job 11 B', 4)
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId, {
      sortBy: 'personInfo',
      sortDirection: 'desc'
    });

    expect(queryBuilder.orderBy).toHaveBeenCalledWith(
      "MIN(LOWER(COALESCE(cju.person_login, p.login, '')))",
      'DESC'
    );
    expect(queryBuilder.offset).toHaveBeenCalledWith(0);
    expect(queryBuilder.limit).toHaveBeenCalledWith(50);
    expect(result.data.map(item => item.responseId)).toEqual([11, 10]);
  });

  it('resolves manual missing issue codes through the coding job profile for review results', async () => {
    const missingsProfilesService = {
      getMissingByIdForProfileOrDefault: jest.fn()
        .mockImplementation(async (_workspaceId: number, _profileId: number | null, missingId: string) => (
          missingId === 'mir' ?
            {
              id: 'mir', label: 'Missing interpreted response', code: -123, score: 0
            } :
            {
              id: 'mci', label: 'Missing coding impossible', code: -124, score: 0
            }
        ))
    };
    service = new DoubleCodingReviewQueryService(
      codingJobUnitRepository as never,
      jobDefinitionRepository as never,
      variableBundleRepository as never,
      {} as never,
      {
        resolveExclusionsForQueries: jest.fn().mockResolvedValue(emptyExclusions)
      } as never,
      codingJobService as never,
      missingsProfilesService as never,
      reviewDecisionRepository as never
    );

    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        code: -3,
        score: null,
        coding_job: {
          workspace_id: workspaceId,
          missings_profile_id: 77,
          job_definition_id: 11,
          training_id: null,
          name: 'Job A',
          codingJobCoders: [{
            user_id: 1,
            user: { username: 'Coder 1' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 101,
        code: -4,
        score: null,
        coding_job: {
          workspace_id: workspaceId,
          missings_profile_id: 77,
          job_definition_id: 11,
          training_id: null,
          name: 'Job B',
          codingJobCoders: [{
            user_id: 2,
            user: { username: 'Coder 2' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(missingsProfilesService.getMissingByIdForProfileOrDefault).toHaveBeenCalledWith(workspaceId, 77, 'mir');
    expect(missingsProfilesService.getMissingByIdForProfileOrDefault).toHaveBeenCalledWith(workspaceId, 77, 'mci');
    expect(missingsProfilesService.getMissingByIdForProfileOrDefault).toHaveBeenCalledTimes(2);
    expect(result.data[0].coderResults).toMatchObject([
      { coderId: 1, code: -123, score: 0 },
      { coderId: 2, code: -124, score: 0 }
    ]);
    expect(result.data[0].availableCodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: -3, score: 0, source: 'general' }),
      expect.objectContaining({ code: -4, score: 0, source: 'general' })
    ]));
  });

  it('deduplicates concurrent missing lookups for review rows sharing a profile', async () => {
    const missingsProfilesService = {
      getMissingByIdForProfileOrDefault: jest.fn()
        .mockImplementation(async (_workspaceId: number, _profileId: number | null, missingId: string) => ({
          id: missingId,
          label: missingId,
          code: missingId === 'mir' ? -98 : -99,
          score: 0
        }))
    };
    const localService = new DoubleCodingReviewQueryService(
      codingJobUnitRepository as never,
      jobDefinitionRepository as never,
      variableBundleRepository as never,
      {} as never,
      {} as never,
      codingJobService as never,
      missingsProfilesService as never,
      reviewDecisionRepository as never
    );
    const unit = makeCodingJobUnit({
      coding_job: {
        workspace_id: workspaceId,
        missings_profile_id: 77
      }
    });
    const harness = localService as unknown as {
      getGeneralReviewCodes: (
        selectedWorkspaceId: number,
        sourceUnit: unknown,
        cache: Map<string, Promise<unknown>>
      ) => Promise<unknown>;
    };
    const cache = new Map<string, Promise<unknown>>();

    await Promise.all(Array.from({ length: 20 }, () => (
      harness.getGeneralReviewCodes(workspaceId, unit, cache)
    )));

    expect(missingsProfilesService.getMissingByIdForProfileOrDefault).toHaveBeenCalledTimes(2);
  });

  it('uses the oldest scoped coding job as the authoritative review source', async () => {
    const newerUnit = makeCodingJobUnit({
      id: 20,
      coding_job_id: 100,
      coding_job: {
        workspace_id: workspaceId,
        missings_profile_id: 88,
        job_definition_id: 11,
        training_id: null,
        name: 'Newer job',
        codingJobCoders: [{ user_id: 1, user: { username: 'Coder 1' } }]
      }
    });
    const olderUnit = makeCodingJobUnit({
      id: 10,
      coding_job_id: 101,
      coding_job: {
        workspace_id: workspaceId,
        missings_profile_id: 77,
        job_definition_id: 11,
        training_id: null,
        name: 'Older job',
        codingJobCoders: [{ user_id: 2, user: { username: 'Coder 2' } }]
      }
    });
    const olderOutOfScopeUnit = makeCodingJobUnit({
      id: 5,
      coding_job_id: 102,
      coding_job: {
        workspace_id: workspaceId,
        missings_profile_id: 66,
        job_definition_id: 99,
        training_id: null,
        name: 'Older out-of-scope job',
        codingJobCoders: [{ user_id: 3, user: { username: 'Coder 3' } }]
      }
    });
    codingJobUnitRepository.find.mockResolvedValueOnce([
      newerUnit,
      olderUnit,
      olderOutOfScopeUnit
    ]);
    const selectableCodesSpy = jest.fn(async (units: unknown[]) => new Map(units.map(unit => [unit, []])));
    (codingJobService as unknown as { getSelectableReviewCodesForUnits: jest.Mock })
      .getSelectableReviewCodesForUnits = selectableCodesSpy;

    const result = await service.getDoubleCodedVariablesForReview(
      workspaceId,
      { jobDefinitionIds: [11] }
    );

    expect(selectableCodesSpy).toHaveBeenCalledWith([olderUnit], workspaceId);
    expect(result.data[0].sourceUnitId).toBe(10);
  });

  it('applies the match agreement filter', async () => {
    await service.getDoubleCodedVariablesForReview(
      workspaceId,
      { agreementFilter: 'match' }
    );

    expect(queryBuilder.andHaving).toHaveBeenCalledWith(expect.stringContaining('COUNT(DISTINCT deduped_review_results.signature)'));
    expect(queryBuilder.andHaving.mock.calls[0][0]).toContain('<= 1');
    expect(queryBuilder.andHaving.mock.calls[0][0]).not.toContain('COUNT(DISTINCT CASE WHEN cju.code IS NOT NULL THEN cjc.user_id END)');
  });

  it('keeps legacy only-conflicts behavior for older clients', async () => {
    await service.getDoubleCodedVariablesForReview(
      workspaceId,
      { onlyConflicts: true }
    );

    expect(queryBuilder.andHaving).toHaveBeenCalledWith(expect.stringContaining('deduped_review_results.code IS NOT NULL'));
    expect(queryBuilder.andHaving).toHaveBeenCalledWith(expect.stringContaining('COUNT(DISTINCT deduped_review_results.signature)'));
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(resp.status_v2 IS NULL OR resp.status_v2 != :completeStatus)',
      { completeStatus: 5 }
    );
  });

  it('returns matching and differing double-coded rows when agreement is unfiltered', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([
      { responseId: 10, responseStatus: null },
      { responseId: 11, responseStatus: 5 }
    ]);
    codingJobUnitRepository.query.mockResolvedValueOnce([{ total: '2' }]);
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        response_id: 10,
        coding_job_id: 100,
        code: 1,
        score: 0,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Conflict Job A',
          codingJobCoders: [{
            user_id: 1,
            user: { username: 'Coder 1' }
          }]
        }
      }),
      makeCodingJobUnit({
        response_id: 10,
        coding_job_id: 101,
        code: 2,
        score: 1,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Conflict Job B',
          codingJobCoders: [{
            user_id: 2,
            user: { username: 'Coder 2' }
          }]
        }
      }),
      makeCodingJobUnit({
        response_id: 11,
        coding_job_id: 110,
        code: 3,
        score: 1,
        supervisor_comment: 'Reviewed by manager',
        variable_id: 'VAR_2',
        response: {
          value: 'matching answer',
          code_v2: 3,
          score_v2: 1,
          unit: {
            name: 'UNIT_2',
            booklet: {
              bookletinfo: { name: 'BOOKLET_2' },
              person: {
                login: 'person-2',
                code: 'P002'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Match Job A',
          codingJobCoders: [{
            user_id: 3,
            user: { username: 'Coder 3' }
          }]
        }
      }),
      makeCodingJobUnit({
        response_id: 11,
        coding_job_id: 111,
        code: 3,
        score: 1,
        variable_id: 'VAR_2',
        response: {
          value: 'matching answer',
          code_v2: 3,
          score_v2: 1,
          unit: {
            name: 'UNIT_2',
            booklet: {
              bookletinfo: { name: 'BOOKLET_2' },
              person: {
                login: 'person-2',
                code: 'P002'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Match Job B',
          codingJobCoders: [{
            user_id: 4,
            user: { username: 'Coder 4' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(result.total).toBe(2);
    expect(result.data).toHaveLength(2);
    expect(result.data[0].coderResults[0].codedAt).toBe(
      '2026-05-18T00:00:00.000Z'
    );
    expect(result.data[0]).toMatchObject({
      responseId: 10,
      isResolved: false,
      coderResults: [
        { coderId: 1, code: 1, score: 0 },
        { coderId: 2, code: 2, score: 1 }
      ]
    });
    expect(result.data[1]).toMatchObject({
      responseId: 11,
      variableId: 'VAR_2',
      isResolved: true,
      appliedCode: 3,
      appliedScore: 1,
      appliedComment: 'Reviewed by manager',
      coderResults: [
        { coderId: 3, code: 3, score: 1 },
        { coderId: 4, code: 3, score: 1 }
      ]
    });
    expect(result.data[1].coderResults.every(
      coderResult => coderResult.supervisorComment === null
    )).toBe(true);
  });

  it('uses the applied manager decision as the canonical applied result', async () => {
    reviewDecisionRepository.find.mockResolvedValueOnce([{
      id: 91,
      workspace_id: workspaceId,
      response_id: 11,
      manager_user_id: 7,
      manager_key: '7',
      manager_name: 'Study Manager',
      state: 'applied',
      selected_code: 0,
      effective_code: 0,
      score: 0,
      comment: 'Manager-owned comment',
      created_at: new Date('2026-08-12T10:00:00.000Z'),
      updated_at: new Date('2026-08-12T10:00:00.000Z'),
      finalized_at: new Date('2026-08-12T10:00:00.000Z')
    }]);
    const group = {
      responseId: 11,
      isResolved: true,
      appliedCode: -98,
      appliedScore: 0,
      appliedComment: 'Legacy coder-row copy',
      managerDrafts: [],
      managerHistory: []
    };
    const harness = service as unknown as {
      attachManagerDecisions: (
        selectedWorkspaceId: number,
        groups: Array<typeof group>
      ) => Promise<void>;
    };

    await harness.attachManagerDecisions(workspaceId, [group]);

    expect(group).toMatchObject({
      appliedCode: 0,
      appliedScore: 0,
      appliedComment: 'Manager-owned comment',
      managerHistory: [expect.objectContaining({
        managerUserId: 7,
        state: 'applied',
        comment: 'Manager-owned comment'
      })]
    });
  });

  it('uses matching coding issue review notes as the applied comment', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([
      { responseId: 11, responseStatus: 5 }
    ]);
    codingJobUnitRepository.query.mockResolvedValueOnce([{ total: '1' }]);
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        response_id: 11,
        coding_job_id: 110,
        code: -2,
        score: null,
        variable_id: 'VAR_2',
        response: {
          value: 'answer requiring review',
          code_v2: 7,
          score_v2: 2,
          unit: {
            name: 'UNIT_2',
            booklet: {
              bookletinfo: { name: 'BOOKLET_2' },
              person: {
                login: 'person-2',
                code: 'P002'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Issue Source Job',
          codingJobCoders: [{
            user_id: 3,
            user: { username: 'Coder 3' }
          }]
        }
      }),
      makeCodingJobUnit({
        response_id: 11,
        coding_job_id: 111,
        code: 7,
        score: 2,
        variable_id: 'VAR_2',
        response: {
          value: 'answer requiring review',
          code_v2: 7,
          score_v2: 2,
          unit: {
            name: 'UNIT_2',
            booklet: {
              bookletinfo: { name: 'BOOKLET_2' },
              person: {
                login: 'person-2',
                code: 'P002'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Second Job',
          codingJobCoders: [{
            user_id: 4,
            user: { username: 'Coder 4' }
          }]
        }
      }),
      makeCodingJobUnit({
        response_id: 11,
        coding_job_id: 112,
        code: 7,
        score: 2,
        notes: 'Manager review note',
        variable_id: 'VAR_2',
        response: {
          value: 'answer requiring review',
          code_v2: 7,
          score_v2: 2,
          unit: {
            name: 'UNIT_2',
            booklet: {
              bookletinfo: { name: 'BOOKLET_2' },
              person: {
                login: 'person-2',
                code: 'P002'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          job_type: 'coding_issue_review',
          name: 'Issue Review Job',
          codingJobCoders: [{
            user_id: 5,
            user: { username: 'Manager' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      responseId: 11,
      isResolved: true,
      appliedCode: 7,
      appliedScore: 2,
      appliedComment: 'Manager review note',
      coderResults: [
        { coderId: 3, code: -2, score: null },
        { coderId: 4, code: 7, score: 2 }
      ]
    });
    expect(result.data[0].coderResults).toHaveLength(2);
  });

  it('applies resolved and coding-status filters independently', async () => {
    await service.getDoubleCodedVariablesForReview(
      workspaceId,
      { statusFilter: 'done', resolvedFilter: 'resolved' }
    );

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'resp.status_v2 = :completeStatus',
      { completeStatus: 5 }
    );
    expect(queryBuilder.andHaving).toHaveBeenCalledWith(expect.stringContaining('deduped_review_results.code IS NOT NULL'));
    const lastHavingCall = queryBuilder.andHaving.mock.calls[queryBuilder.andHaving.mock.calls.length - 1][0];
    expect(lastHavingCall).toContain(') = (SELECT COUNT(*) FROM');
  });

  it('combines job-definition and coder-training scopes with OR', async () => {
    await service.getDoubleCodedVariablesForReview(
      workspaceId,
      {
        agreementFilter: 'all',
        jobDefinitionIds: [11],
        coderTrainingIds: [21]
      }
    );

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.job_definition_id IN (:...jobDefinitionIds) OR cj.training_id IN (:...coderTrainingIds))',
      {
        jobDefinitionIds: [11],
        coderTrainingIds: [21]
      }
    );
  });

  it('deduplicates multiple jobs for the same coder in one review row', async () => {
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        coding_job_id: 100,
        code: 1,
        created_at: new Date('2026-05-18T00:00:00.000Z'),
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: null,
          training_id: 60,
          name: 'Training duplicate',
          codingJobCoders: [{
            user_id: 1,
            user: { username: 'Coder 1' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 101,
        code: 2,
        created_at: new Date('2026-05-19T00:00:00.000Z'),
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Regular job',
          codingJobCoders: [{
            user_id: 1,
            user: { username: 'Coder 1' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 102,
        code: 3,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Other coder job',
          codingJobCoders: [{
            user_id: 2,
            user: { username: 'Coder 2' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(result.data[0].coderResults).toEqual([
      expect.objectContaining({ coderId: 1, jobId: 101, code: 2 }),
      expect.objectContaining({ coderId: 2, jobId: 102, code: 3 })
    ]);
  });

  it('does not treat multiple coders on the same job as independent review decisions', async () => {
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        coding_job_id: 100,
        code: 1,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Shared multi-coder job',
          codingJobCoders: [
            {
              user_id: 1,
              user: { username: 'Coder 1' }
            },
            {
              user_id: 2,
              user: { username: 'Coder 2' }
            }
          ]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 101,
        code: 1,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Single-coder job',
          codingJobCoders: [{
            user_id: 3,
            user: { username: 'Coder 3' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(result.data).toEqual([]);
  });

  it('treats duplicate rows for the same coder on one job as one review decision', async () => {
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        coding_job_id: 100,
        code: 1,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Duplicated assignment job',
          codingJobCoders: [
            {
              user_id: 1,
              user: { username: 'Coder 1' }
            },
            {
              user_id: 1,
              user: { username: 'Coder 1 duplicate' }
            }
          ]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 101,
        code: 2,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: 11,
          training_id: null,
          name: 'Other single-coder job',
          codingJobCoders: [{
            user_id: 2,
            user: { username: 'Coder 2' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(result.data[0].coderResults).toEqual([
      expect.objectContaining({ coderId: 1, jobId: 100, code: 1 }),
      expect.objectContaining({ coderId: 2, jobId: 101, code: 2 })
    ]);
  });

  it.each([false, true])('applies the coder filter through single-coder jobs with scope=%s', async scoped => {
    const result = await service.getDoubleCodedVariablesForReview(
      workspaceId,
      { coderId: 1, ...(scoped && { jobDefinitionIds: [11], coderTrainingIds: [21] }) }
    );

    const coderFilterFactory = queryBuilder.andWhere.mock.calls
      .map(([condition]) => condition)
      .find(condition => typeof condition === 'function') as (subQuery: {
      subQuery: jest.Mock;
      select: jest.Mock;
      from: jest.Mock;
      innerJoin: jest.Mock;
      where: jest.Mock;
      andWhere: jest.Mock;
      getQuery: jest.Mock;
    }) => string;
    const coderFilterSubQuery = {
      subQuery: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getQuery: jest.fn().mockReturnValue('(coder filter query)')
    };

    const condition = coderFilterFactory(coderFilterSubQuery);

    if (scoped) {
      expect(coderFilterSubQuery.andWhere).toHaveBeenCalledWith(
        '(cj2.job_definition_id IN (:...coderFilterJobDefinitionIds) OR cj2.training_id IN (:...coderFilterTrainingIds))',
        { coderFilterJobDefinitionIds: [11], coderFilterTrainingIds: [21] }
      );
      expect(result.total).toBe(1);
      expect(result.data.map(group => group.responseId)).toEqual([10]);
      expect(result.data[0].coderResults.map(row => row.coderId)).toEqual([1, 2]);
    }
    expect(condition).toBe('cju.response_id IN (coder filter query)');
    expect(coderFilterSubQuery.innerJoin).toHaveBeenCalledWith(
      CodingJobCoder,
      'cjc2',
      'cjc2.coding_job_id = cj2.id'
    );
    expect(coderFilterSubQuery.andWhere).toHaveBeenCalledWith(expect.stringContaining('COUNT(DISTINCT cjc2_distinct.user_id)'));
  });

  it('keeps legacy bundle jobs in job-definition scoped double-coding review rows', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([
      { responseId: 10, responseStatus: 5 }
    ]);
    jobDefinitionRepository.find.mockResolvedValueOnce([{
      assigned_variable_bundles: [{
        id: 9,
        name: 'Bundle'
      }]
    }]);
    variableBundleRepository.find.mockResolvedValueOnce([{
      id: 9,
      variables: [{ unitName: 'UNIT_1', variableId: 'VAR_1' }]
    }]);
    codingJobUnitRepository.find.mockResolvedValueOnce([
      makeCodingJobUnit({
        coding_job_id: 100,
        response: {
          value: 'answer',
          code_v2: 1,
          score_v2: 1,
          unit: {
            name: 'UNIT_1',
            booklet: {
              bookletinfo: { name: 'BOOKLET_1' },
              person: {
                login: 'person-1',
                code: 'P001'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: null,
          training_id: null,
          name: 'Legacy Bundle Job A',
          codingJobVariableBundles: [{ variable_bundle_id: 9 }],
          codingJobCoders: [{
            user_id: 1,
            user: { username: 'Coder 1' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 101,
        code: 2,
        response: {
          value: 'answer',
          code_v2: 1,
          score_v2: 1,
          unit: {
            name: 'UNIT_1',
            booklet: {
              bookletinfo: { name: 'BOOKLET_1' },
              person: {
                login: 'person-1',
                code: 'P001'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: null,
          training_id: null,
          name: 'Legacy Bundle Job B',
          codingJobVariableBundles: [{ variable_bundle_id: 9 }],
          codingJobCoders: [{
            user_id: 2,
            user: { username: 'Coder 2' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 106,
        code: 3,
        notes: 'Training note must not leak into the review',
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: null,
          training_id: 60,
          name: 'Training With Same Bundle',
          codingJobVariableBundles: [{ variable_bundle_id: 9 }],
          codingJobCoders: [{
            user_id: 6,
            user: { username: 'Training Coder' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 103,
        code: 4,
        variable_id: 'OTHER_VAR',
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: null,
          training_id: null,
          name: 'Same Bundle Other Variable',
          codingJobVariableBundles: [{ variable_bundle_id: 9 }],
          codingJobCoders: [{
            user_id: 4,
            user: { username: 'Coder 4' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 105,
        code: 1,
        score: 1,
        notes: 'Legacy bundle review note',
        variable_bundle_id: 9,
        response: {
          value: 'answer',
          code_v2: 1,
          score_v2: 1,
          unit: {
            name: 'UNIT_1',
            booklet: {
              bookletinfo: { name: 'BOOKLET_1' },
              person: {
                login: 'person-1',
                code: 'P001'
              }
            }
          }
        },
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: null,
          training_id: null,
          job_type: 'coding_issue_review',
          name: 'Legacy Bundle Issue Review',
          codingJobVariableBundles: [],
          codingJobCoders: [{
            user_id: 5,
            user: { username: 'Manager' }
          }]
        }
      }),
      makeCodingJobUnit({
        coding_job_id: 102,
        code: 3,
        coding_job: {
          workspace_id: workspaceId,
          job_definition_id: null,
          training_id: null,
          name: 'Different Bundle Job',
          codingJobVariableBundles: [{ variable_bundle_id: 10 }],
          codingJobCoders: [{
            user_id: 3,
            user: { username: 'Coder 3' }
          }]
        }
      })
    ]);

    const result = await service.getDoubleCodedVariablesForReview(
      workspaceId,
      { agreementFilter: 'all', jobDefinitionIds: [11] }
    );

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('scope_cjvb.variable_bundle_id IN (:...jobDefinitionBundleIds)'),
      { jobDefinitionIds: [11], jobDefinitionBundleIds: [9] }
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('cj.training_id IS NULL'),
      { jobDefinitionIds: [11], jobDefinitionBundleIds: [9] }
    );
    expect(variableBundleRepository.find).toHaveBeenCalledWith({
      where: {
        id: expect.any(Object),
        workspace_id: workspaceId
      },
      select: { id: true, variables: true }
    });
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('variable_bundle scope_vb');
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('scope_vb.variables');
    expect(queryBuilder.andWhere.mock.calls[1][0]).toContain('cju.unit_name');
    expect(result.data[0].coderResults).toEqual([
      expect.objectContaining({ coderId: 1, jobId: 100 }),
      expect.objectContaining({ coderId: 2, jobId: 101 })
    ]);
    expect(result.data[0].appliedComment).toBe('Legacy bundle review note');
  });

  it('returns an empty page without loading relations when no double-coded rows match', async () => {
    codingJobUnitRepository.query.mockResolvedValueOnce([{ total: '0' }]);

    const result = await service.getDoubleCodedVariablesForReview(workspaceId);

    expect(codingJobUnitRepository.find).not.toHaveBeenCalled();
    expect(result).toEqual({
      canApplyResults: true,
      data: [],
      total: 0,
      page: 1,
      limit: 50
    });
  });

  it.each([
    { unitName: 'UNIT', variableId: "VAR'%_" },
    { unitName: 'UNIT' },
    { variableId: 'VAR' },
    { unitName: '', variableId: '' }
  ])('binds exact optional Kappa predicates before paging: %j', async filters => {
    queryBuilder.getRawMany.mockResolvedValueOnce([]);
    await service.getCodedVariablesForKappa(workspaceId, true, [], [], [], 'code', filters);
    if (filters.unitName) {
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('cju.unit_name = :kappaUnitName', { kappaUnitName: filters.unitName });
    } else {
      expect(queryBuilder.andWhere).not.toHaveBeenCalledWith('cju.unit_name = :kappaUnitName', expect.anything());
    }
    if (filters.variableId) {
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('cju.variable_id = :kappaVariableId', { kappaVariableId: filters.variableId });
    } else {
      expect(queryBuilder.andWhere).not.toHaveBeenCalledWith('cju.variable_id = :kappaVariableId', expect.anything());
    }
    expect(queryBuilder.offset).not.toHaveBeenCalled();
    expect(queryBuilder.limit).toHaveBeenCalledWith(5000);
  });

  it.each([{ unitName: 'UNIT\0' }, { variableId: ['VAR'] as unknown as string }])(
    'does not bind filters that could never match a stored text value: %j', async filters => {
      queryBuilder.getRawMany.mockResolvedValueOnce([]);
      await service.getCodedVariablesForKappa(workspaceId, true, [], [], [], 'code', filters);
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('1 = 0');
      expect(queryBuilder.andWhere).not.toHaveBeenCalledWith('cju.unit_name = :kappaUnitName', expect.anything());
      expect(queryBuilder.andWhere).not.toHaveBeenCalledWith('cju.variable_id = :kappaVariableId', expect.anything());
    }
  );

  it('loads coded variables for kappa with exclusions, training filter and coder deduplication', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 100,
        jobName: 'Training duplicate',
        jobDefinitionId: null,
        trainingId: 60,
        trainingLabel: 'Training A',
        code: 1,
        score: 1,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      },
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 101,
        jobName: 'Regular job',
        jobDefinitionId: 11,
        trainingId: null,
        trainingLabel: null,
        code: 2,
        score: 1,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-19T00:00:00.000Z')
      },
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        coderId: 2,
        coderName: 'Coder 2',
        jobId: 102,
        jobName: 'Other coder job',
        jobDefinitionId: 12,
        trainingId: null,
        trainingLabel: null,
        code: 3,
        score: 1,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-20T00:00:00.000Z')
      },
      {
        responseId: 11,
        unitName: 'UNIT:2',
        variableId: 'VAR:2',
        variableAnchor: 'ANCHOR:2',
        personLogin: 'person-2',
        personCode: 'P002',
        personGroup: 'GROUP_2',
        coderId: 3,
        coderName: 'Coder 3',
        jobId: 103,
        jobName: 'Single coded job',
        jobDefinitionId: 13,
        trainingId: null,
        trainingLabel: null,
        code: 4,
        score: 1,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-21T00:00:00.000Z')
      }
    ]);

    const result = await service.getCodedVariablesForKappa(workspaceId);

    expect(queryBuilder.innerJoin).toHaveBeenCalledWith('cju.coding_job', 'cj');
    expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
      expect.any(Function),
      'single_coder_job',
      'single_coder_job.coding_job_id = cj.id'
    );
    expect(queryBuilder.innerJoin).toHaveBeenCalledWith('cj.codingJobCoders', 'cjc');
    expect(queryBuilder.leftJoin).toHaveBeenCalledWith('cj.training', 'training');
    expect(queryBuilder.select).toHaveBeenCalledWith('cju.response_id', 'responseId');
    expect(queryBuilder.addSelect).toHaveBeenCalledWith('cju.variable_anchor', 'variableAnchor');
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cju.code IS NOT NULL OR cju.coding_issue_option IN (-3, -4))'
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith('cj.training_id IS NULL');
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('cju.id', 'ASC');
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('cjc.id', 'ASC');
    expect(queryBuilder.offset).not.toHaveBeenCalled();
    expect(queryBuilder.limit).toHaveBeenCalledWith(5000);
    expect(applyResolvedExclusionsToQuery).toHaveBeenCalledWith(queryBuilder, emptyExclusions, {
      unitNameExpression: 'cju.unit_name',
      bookletNameExpression: 'cju.booklet_name',
      parameterPrefix: 'kappaCodedVariables'
    });
    expect(result).toMatchObject([
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        coderResults: [
          {
            coderId: 1,
            jobId: 101,
            jobDefinitionId: 11,
            trainingId: null,
            code: 2
          },
          {
            coderId: 2,
            jobId: 102,
            code: 3
          }
        ]
      },
      {
        responseId: 11,
        unitName: 'UNIT:2',
        variableId: 'VAR:2',
        variableAnchor: 'ANCHOR:2',
        coderResults: [
          {
            coderId: 3,
            jobId: 103,
            code: 4
          }
        ]
      }
    ]);
  });

  it('keeps coder training rows in kappa data when trainings are included', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([]);

    await service.getCodedVariablesForKappa(workspaceId, false);

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cju.code IS NOT NULL OR cju.coding_issue_option IN (-3, -4))'
    );
    expect(queryBuilder.andWhere).not.toHaveBeenCalledWith('cj.training_id IS NULL');
  });

  it('loads raw missing values for profile-aware score-level kappa normalization', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([]);

    await service.getCodedVariablesForKappa(workspaceId, true, [], [], [], 'score');

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cju.score IS NOT NULL OR cju.code < 0 OR cju.coding_issue_option IN (-3, -4))'
    );
  });

  it('normalizes general missing codes before filtering score-level kappa data', async () => {
    const resolveMissing = jest.fn().mockImplementation((_profileId, selector) => {
      if (selector.id === 'mir') {
        return {
          id: 'mir', label: 'Missing invalid response', code: -98, score: 0
        };
      }
      if (selector.id === 'mci') {
        return {
          id: 'mci', label: 'Missing coding impossible', code: -97, score: null
        };
      }
      return {
        id: 'mbi_mbo', label: 'Missing by omission', code: -99, score: 0
      };
    });
    const missingsProfilesService = { getMissingResolverForSnapshot: jest.fn().mockResolvedValue(resolveMissing) };
    service = new DoubleCodingReviewQueryService(
      codingJobUnitRepository as never,
      jobDefinitionRepository as never,
      variableBundleRepository as never,
      {} as never,
      {
        resolveExclusionsForQueries: jest.fn().mockResolvedValue(emptyExclusions)
      } as never,
      codingJobService as never,
      missingsProfilesService as never,
      reviewDecisionRepository as never
    );
    queryBuilder.getRawMany.mockResolvedValueOnce([
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 100,
        jobName: 'Training job 1',
        jobDefinitionId: null,
        trainingId: 60,
        trainingLabel: 'Training A',
        missingsProfileId: 77,
        code: -3,
        codingIssueOption: -3,
        score: null,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      },
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 2,
        coderName: 'Coder 2',
        jobId: 101,
        jobName: 'Training job 2',
        jobDefinitionId: null,
        trainingId: 60,
        trainingLabel: 'Training A',
        missingsProfileId: 77,
        code: -99,
        codingIssueOption: null,
        score: null,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      },
      {
        responseId: 11,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-2',
        personCode: 'P002',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 100,
        jobName: 'Training job 1',
        jobDefinitionId: null,
        trainingId: 60,
        trainingLabel: 'Training A',
        missingsProfileId: 77,
        code: -4,
        codingIssueOption: -4,
        score: null,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      }
    ]);

    const result = await service.getCodedVariablesForKappa(
      workspaceId,
      false,
      [],
      [60],
      [],
      'score'
    );

    expect(resolveMissing).toHaveBeenCalledWith(77, { id: 'mir' });
    expect(resolveMissing).toHaveBeenCalledWith(77, { id: 'mci' });
    expect(resolveMissing).toHaveBeenCalledWith(77, { code: -99 });
    expect(missingsProfilesService.getMissingResolverForSnapshot).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      expect.objectContaining({
        responseId: 10,
        coderResults: [
          expect.objectContaining({ coderId: 1, code: -98, score: 0 }),
          expect.objectContaining({ coderId: 2, code: -99, score: 0 })
        ]
      })
    ]);
  });

  it('excludes internal issue marker codes from code-level kappa data', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 100,
        jobName: 'Issue marker job',
        jobDefinitionId: null,
        trainingId: 60,
        trainingLabel: 'Training A',
        missingsProfileId: 77,
        code: -1,
        codingIssueOption: -1,
        score: null,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      },
      {
        responseId: 11,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-2',
        personCode: 'P002',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 100,
        jobName: 'Provisional regular code',
        jobDefinitionId: null,
        trainingId: 60,
        trainingLabel: 'Training A',
        missingsProfileId: 77,
        code: 1,
        codingIssueOption: -1,
        score: 1,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      }
    ]);

    const result = await service.getCodedVariablesForKappa(
      workspaceId,
      false,
      [],
      [60],
      [],
      'code'
    );

    expect(result).toEqual([
      expect.objectContaining({
        responseId: 11,
        coderResults: [
          expect.objectContaining({ coderId: 1, code: 1, score: 1 })
        ]
      })
    ]);
  });

  it('deduplicates kappa rows by score availability when score-level kappa data is loaded', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 100,
        jobName: 'Older code-level job',
        jobDefinitionId: null,
        trainingId: null,
        trainingLabel: null,
        code: 1,
        score: 1,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      },
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 1,
        coderName: 'Coder 1',
        jobId: 101,
        jobName: 'Newer score-only job',
        jobDefinitionId: null,
        trainingId: null,
        trainingLabel: null,
        code: null,
        score: 2,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-19T00:00:00.000Z')
      },
      {
        responseId: 10,
        unitName: 'UNIT_1',
        variableId: 'VAR_1',
        variableAnchor: 'ANCHOR_1',
        personLogin: 'person-1',
        personCode: 'P001',
        personGroup: 'GROUP_1',
        bookletName: 'BOOKLET_1',
        coderId: 2,
        coderName: 'Coder 2',
        jobId: 102,
        jobName: 'Other coder job',
        jobDefinitionId: null,
        trainingId: null,
        trainingLabel: null,
        code: 1,
        score: 2,
        notes: null,
        supervisorComment: null,
        codedAt: new Date('2026-05-18T00:00:00.000Z')
      }
    ]);

    const result = await service.getCodedVariablesForKappa(workspaceId, true, [], [], [], 'score');

    expect(result[0].coderResults).toEqual([
      expect.objectContaining({
        coderId: 1,
        jobId: 101,
        code: null,
        score: 2
      }),
      expect.objectContaining({
        coderId: 2,
        jobId: 102,
        code: 1,
        score: 2
      })
    ]);
  });

  it('applies job definition, coder training and coder scopes to kappa data', async () => {
    queryBuilder.getRawMany.mockResolvedValueOnce([]);

    await service.getCodedVariablesForKappa(workspaceId, false, [11], [21], [31]);

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(cj.job_definition_id IN (:...kappaJobDefinitionIds) OR cj.training_id IN (:...kappaCoderTrainingIds))'
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'cjc.user_id IN (:...kappaCoderIds)',
      { kappaCoderIds: [31] }
    );
    expect(queryBuilder.setParameter).toHaveBeenCalledWith('kappaJobDefinitionIds', [11]);
    expect(queryBuilder.setParameter).toHaveBeenCalledWith('kappaCoderTrainingIds', [21]);
  });

  describe('review capabilities with the real ownership policy', () => {
    let manager: { findOne: jest.Mock; find: jest.Mock };
    let units: Array<Record<string, unknown>>;
    let originalCapabilities: typeof getCodingReviewCapabilities;

    beforeEach(() => {
      originalCapabilities = jest.mocked(getCodingReviewCapabilities).getMockImplementation()!;
      jest.mocked(getCodingReviewCapabilities).mockImplementation(
        jest.requireActual('../shared/coding-ownership.policy').getCodingReviewCapabilities
      );
      units = [1, 2].map(coderId => makeCodingJobUnit({
        id: coderId,
        coding_job_id: 100 + coderId,
        code: coderId,
        coding_job: {
          workspace_id: workspaceId,
          creatorUserId: 7,
          training_id: null,
          codingJobCoders: [{ user_id: coderId, user: { username: `Coder ${coderId}` } }]
        }
      }));
      codingJobUnitRepository.find.mockResolvedValue(units);
      manager = {
        findOne: jest.fn(async entity => {
          if (entity === User) return { id: 7, isAdmin: false };
          if (entity === WorkspaceUser) return { accessLevel: 2 };
          return null;
        }),
        find: jest.fn().mockResolvedValue(units)
      };
      codingJobUnitRepository.manager = manager;
      service = new DoubleCodingReviewQueryService(
        codingJobUnitRepository as never,
        jobDefinitionRepository as never,
        variableBundleRepository as never,
        {
          calculateCohensKappa: jest.fn(pairs => pairs.map(pair => ({
            ...pair,
            kappa: 0.5,
            agreement: 0.75,
            validPairs: pair.codes.length,
            totalItems: pair.codes.length,
            interpretation: 'Moderate'
          }))),
          roundKappaCalculationResult: jest.fn(result => result)
        } as never,
        { resolveExclusionsForQueries: jest.fn().mockResolvedValue(emptyExclusions) } as never,
        codingJobService as never,
        defaultMissingsProfilesService as never,
        reviewDecisionRepository as never
      );
    });

    afterEach(() => {
      jest.mocked(getCodingReviewCapabilities).mockImplementation(originalCapabilities);
    });

    it.each([7, 8, null])('calculates workspace kappa without a review actor for owner %s', async owner => {
      (units[1].coding_job as { creatorUserId: number | null }).creatorUserId = owner;
      const result = await service.getWorkspaceCohensKappaSummary(workspaceId);

      expect(result.workspaceSummary).toMatchObject({
        totalDoubleCodedResponses: 1,
        totalCoderPairs: 1,
        averageKappa: 0.5,
        variablesIncluded: 1,
        codersIncluded: 2
      });
      expect(result.coderPairs[0]).toMatchObject({ coder1Id: 1, coder2Id: 2, validPairs: 1 });
      expect(manager.findOne).not.toHaveBeenCalled();
      expect(manager.find).not.toHaveBeenCalled();
    });

    it('returns an empty workspace kappa summary without a review actor', async () => {
      codingJobUnitRepository.query.mockResolvedValue([{ total: '0' }]);

      await expect(service.getWorkspaceCohensKappaSummary(workspaceId)).resolves.toMatchObject({
        coderPairs: [],
        workspaceSummary: { totalDoubleCodedResponses: 0, averageKappa: null }
      });
      expect(manager.findOne).not.toHaveBeenCalled();
      expect(manager.find).not.toHaveBeenCalled();
    });

    it.each([
      { owner: 7, canEditDraft: true },
      { owner: 8, canEditDraft: false },
      { owner: null, canEditDraft: false }
    ])(
      'keeps level 2 review capabilities scoped to owner $owner', async ({ owner, canEditDraft }) => {
        (units[1].coding_job as { creatorUserId: number | null }).creatorUserId = owner;

        const result = await service.getDoubleCodedVariablesForReview(workspaceId, {}, 7);

        expect(result.canApplyResults).toBe(false);
        expect(result.data[0].canEditDraft).toBe(canEditDraft);
      }
    );

    it.each([false, true])('retains elevated review capabilities (admin=%s)', async isAdmin => {
      manager.findOne.mockImplementation(async entity => (
        entity === User ? { id: 7, isAdmin } : { accessLevel: 3 }
      ));
      (units[1].coding_job as { creatorUserId: number | null }).creatorUserId = null;

      const result = await service.getDoubleCodedVariablesForReview(workspaceId, {}, 7);

      expect(result.canApplyResults).toBe(true);
      expect(result.data[0].canEditDraft).toBe(true);
    });

    it.each([0, 1])('rejects missing actors even when review total is %s', async total => {
      codingJobUnitRepository.query.mockResolvedValue([{ total: String(total) }]);

      await expect(service.getDoubleCodedVariablesForReview(workspaceId)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns capabilities for an authenticated empty review', async () => {
      codingJobUnitRepository.query.mockResolvedValue([{ total: '0' }]);

      await expect(service.getDoubleCodedVariablesForReview(workspaceId, {}, 7)).resolves.toMatchObject({
        canApplyResults: false, data: [], total: 0
      });
      expect(manager.find).not.toHaveBeenCalled();
    });
  });

  it('returns an empty workspace kappa summary for a single selected coder', async () => {
    const getDoubleCodedVariablesForReviewSpy = jest.spyOn(
      service,
      'getDoubleCodedVariablesForReview'
    );

    const result = await service.getWorkspaceCohensKappaSummary(
      workspaceId,
      true,
      true,
      [],
      [],
      [31]
    );

    expect(getDoubleCodedVariablesForReviewSpy).not.toHaveBeenCalled();
    expect(result).toEqual({
      coderPairs: [],
      workspaceSummary: {
        totalDoubleCodedResponses: 0,
        totalCoderPairs: 0,
        averageKappa: null,
        variablesIncluded: 0,
        codersIncluded: 0,
        weightingMethod: 'weighted'
      }
    });
  });

  it('keeps workspace kappa summary pairs within the selected coder scope', async () => {
    const codingStatisticsService = {
      calculateCohensKappa: jest.fn().mockReturnValue([
        {
          coder1Id: 31,
          coder1Name: 'Coder 31',
          coder2Id: 32,
          coder2Name: 'Coder 32',
          kappa: 1,
          agreement: 1,
          totalItems: 1,
          validPairs: 1,
          interpretation: 'Sehr gut'
        }
      ]),
      roundKappaCalculationResult: jest.fn(result => result)
    };
    service = new DoubleCodingReviewQueryService(
      codingJobUnitRepository as never,
      jobDefinitionRepository as never,
      variableBundleRepository as never,
      codingStatisticsService as never,
      {
        resolveExclusionsForQueries: jest.fn().mockResolvedValue(emptyExclusions)
      } as never,
      codingJobService as never,
      defaultMissingsProfilesService as never,
      reviewDecisionRepository as never
    );
    const queryService = service as unknown as {
      getDoubleCodedReviewData: DoubleCodingReviewQueryService['getDoubleCodedVariablesForReview'];
    };
    const getDoubleCodedReviewDataSpy = jest
      .spyOn(queryService, 'getDoubleCodedReviewData')
      .mockResolvedValueOnce({
        data: [
          {
            responseId: 10,
            sourceUnitId: 1,
            unitName: 'UNIT_1',
            variableId: 'VAR_1',
            personLogin: 'person-1',
            personCode: 'P001',
            personGroup: 'GROUP_1',
            bookletName: 'BOOKLET_1',
            givenAnswer: 'answer',
            isResolved: false,
            appliedCode: null,
            appliedScore: null,
            appliedComment: null,
            availableCodes: [],
            managerDrafts: [],
            managerHistory: [],
            coderResults: [
              {
                coderId: 31,
                coderName: 'Coder 31',
                jobId: 100,
                jobName: 'Job 31',
                jobDefinitionId: 11,
                trainingId: null,
                trainingLabel: null,
                code: 1,
                codingIssueOption: null,
                score: 1,
                notes: null,
                supervisorComment: null,
                codedAt: '2026-05-18T00:00:00.000Z'
              },
              {
                coderId: 32,
                coderName: 'Coder 32',
                jobId: 101,
                jobName: 'Job 32',
                jobDefinitionId: 11,
                trainingId: null,
                trainingLabel: null,
                code: 1,
                codingIssueOption: null,
                score: 1,
                notes: null,
                supervisorComment: null,
                codedAt: '2026-05-18T00:00:00.000Z'
              },
              {
                coderId: 33,
                coderName: 'Coder 33',
                jobId: 102,
                jobName: 'Job 33',
                jobDefinitionId: 11,
                trainingId: null,
                trainingLabel: null,
                code: 2,
                codingIssueOption: null,
                score: 1,
                notes: null,
                supervisorComment: null,
                codedAt: '2026-05-18T00:00:00.000Z'
              }
            ]
          }
        ],
        total: 1,
        page: 1,
        limit: 1000
      });

    const result = await service.getWorkspaceCohensKappaSummary(
      workspaceId,
      true,
      true,
      [],
      [],
      [31, 32]
    );

    expect(getDoubleCodedReviewDataSpy).toHaveBeenCalledWith(
      workspaceId,
      {
        page: 1,
        limit: 1000,
        onlyConflicts: false,
        excludeTrainings: true,
        jobDefinitionIds: [],
        coderTrainingIds: [],
        includeRelations: false
      }
    );
    expect(codingStatisticsService.calculateCohensKappa).toHaveBeenCalledWith([
      expect.objectContaining({
        coder1Id: 31,
        coder2Id: 32,
        codes: [{ code1: 1, code2: 1 }]
      })
    ]);
    expect(result.workspaceSummary.codersIncluded).toBe(2);
  });
});
