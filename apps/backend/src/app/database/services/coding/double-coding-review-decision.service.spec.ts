import { DoubleCodingReviewDecisionService } from './double-coding-review-decision.service';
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

jest.mock('../workspace/workspace-exclusion.service', () => ({
  applyResolvedExclusionsToQuery: jest.fn(),
  isExcludedByResolvedExclusions: jest.fn().mockReturnValue(false),
  WorkspaceExclusionService: jest.fn()
}));

describe('DoubleCodingReviewDecisionService', () => {
  const workspaceId = 123;
  const manager = { userId: 99, name: 'Reviewer' };
  const emptyExclusions = {
    globalIgnoredUnits: [],
    ignoredBooklets: [],
    testletIgnoredUnits: []
  };

  let codingJobService: {
    getCodingSchemeScoreForUnitCode: jest.Mock;
    getSelectableReviewCodeForUnit: jest.Mock;
    getAggregationSettingsForCodingJob: jest.Mock;
    getDerivedVariableMapForAggregation: jest.Mock;
  };
  let service: DoubleCodingReviewDecisionService;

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
      id: 10,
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

  const createDecisionService = (dependencies: {
    responseRepository?: unknown;
    codingStatisticsService?: unknown;
    codingAnalysisService?: unknown;
    codingValidationService?: unknown;
    codingProgressService?: unknown;
    workspaceExclusionService?: unknown;
    codingJobService?: unknown;
    missingsProfilesService?: unknown;
    reviewDecisionRepository?: unknown;
    codingFreshnessService?: unknown;
  } = {}): DoubleCodingReviewDecisionService => new DoubleCodingReviewDecisionService(
    (dependencies.responseRepository ?? {}) as never,
    (dependencies.codingStatisticsService ?? {}) as never,
    (dependencies.codingAnalysisService ?? {}) as never,
    (dependencies.codingValidationService ?? {}) as never,
    (dependencies.codingProgressService ?? {
      invalidateAppliedResultsOverviewCache: jest.fn()
    }) as never,
    (dependencies.workspaceExclusionService ?? {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue(emptyExclusions)
    }) as never,
    (dependencies.codingJobService ?? codingJobService) as never,
    (dependencies.missingsProfilesService ?? {
      getMissingByIdForProfileOrDefault: jest.fn()
    }) as never,
    (dependencies.reviewDecisionRepository ?? {}) as never,
    (dependencies.codingFreshnessService ?? {
      markManualCodingCurrent: jest.fn().mockResolvedValue(undefined)
    }) as never
  );

  beforeEach(() => {
    codingJobService = {
      getCodingSchemeScoreForUnitCode: jest.fn().mockResolvedValue(1),
      getSelectableReviewCodeForUnit: jest.fn().mockImplementation(
        async (_unit, _workspaceId, code: number) => ({
          code,
          label: `Code ${code}`,
          score: 1
        })
      ),
      getAggregationSettingsForCodingJob: jest.fn().mockResolvedValue({
        aggregationEnabled: false,
        aggregationThreshold: null,
        responseMatchingFlags: ['NO_AGGREGATION']
      }),
      getDerivedVariableMapForAggregation: jest.fn().mockResolvedValue(new Map())
    };
    service = createDecisionService();
  });

  it('rejects resolution application without a valid manager', async () => {
    await expect(service.applyDoubleCodedResolutions(
      workspaceId,
      [],
      undefined as never
    )).rejects.toThrow('A valid manager is required');
  });

  it('applies an explicit replay code with the score derived from the coding scheme', async () => {
    codingJobService.getSelectableReviewCodeForUnit.mockResolvedValueOnce({
      code: 3,
      label: 'Code 3',
      score: 7
    });
    const response = {
      id: 10,
      value: 'supervisor note\n\n--- ORIGINAL RESPONSE ---\noriginal answer',
      status_v2: null,
      code_v2: null,
      score_v2: null,
      autocoder_invalidated_version: 'v1'
    };
    const sourceUnit = makeCodingJobUnit({
      id: 77,
      response_id: 10,
      coding_job_id: 100,
      code: 1,
      score: 0,
      supervisor_comment: 'old comment',
      response
    });
    const clearCommentsQueryBuilder = {
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([{ id: 77 }])
    };
    const managerDecisionRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(clearCommentsQueryBuilder),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((decision: Record<string, unknown>) => decision),
      save: jest.fn().mockResolvedValue(undefined)
    };
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn()
        .mockResolvedValueOnce(sourceUnit)
        .mockResolvedValueOnce(response),
      save: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
      getRepository: jest.fn().mockReturnValue(managerDecisionRepository)
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async (callback: (manager: typeof transactionalEntityManager) => Promise<void>) => (
          callback(transactionalEntityManager)
        ))
      }
    };
    const codingStatisticsService = {
      invalidateCache: jest.fn().mockResolvedValue(undefined)
    };
    const codingAnalysisService = {
      invalidateCache: jest.fn().mockResolvedValue(undefined)
    };
    const codingValidationService = {
      invalidateIncompleteVariablesCache: jest.fn().mockResolvedValue(undefined)
    };
    const codingProgressService = {
      invalidateAppliedResultsOverviewCache: jest.fn().mockResolvedValue(undefined)
    };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockResolvedValue(undefined)
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue(emptyExclusions)
    };
    const localService = createDecisionService({
      responseRepository,
      codingStatisticsService,
      codingAnalysisService,
      codingValidationService,
      codingProgressService,
      workspaceExclusionService,
      reviewDecisionRepository: managerDecisionRepository,
      codingFreshnessService
    });

    const result = await localService.applyDoubleCodedResolutions(workspaceId, [{
      responseId: 10,
      sourceUnitId: 77,
      code: 3,
      score: 999,
      resolutionComment: 'Replay checked'
    }], manager);

    expect(transactionalEntityManager.findOne).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        where: expect.arrayContaining([
          expect.objectContaining({ id: 77, response_id: 10 })
        ]),
        relations: { response: true, coding_job: { codingJobCoders: true } }
      })
    );
    expect(codingJobService.getSelectableReviewCodeForUnit).toHaveBeenCalledWith(
      sourceUnit,
      workspaceId,
      3,
      transactionalEntityManager
    );
    expect(workspaceExclusionService.resolveExclusionsForQueries)
      .toHaveBeenCalledWith(workspaceId, transactionalEntityManager);
    expect(sourceUnit.supervisor_comment).toBe('old comment');
    expect(response.code_v2).toBe(3);
    expect(response.score_v2).toBe(7);
    expect(response.autocoder_invalidated_version).toBeNull();
    expect(response.value).toBe('original answer');
    expect(transactionalEntityManager.update).toHaveBeenCalled();
    expect(transactionalEntityManager.save).not.toHaveBeenCalledWith(
      expect.any(Function),
      sourceUnit
    );
    expect(transactionalEntityManager.save).toHaveBeenCalledWith(
      expect.any(Function),
      response
    );
    expect(managerDecisionRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_id: workspaceId,
        response_id: 10,
        manager_user_id: manager.userId,
        state: 'applied',
        effective_code: 3,
        score: 7,
        comment: 'Replay checked'
      })
    );
    expect(result).toMatchObject({
      success: true,
      appliedCount: 1,
      failedCount: 0,
      skippedCount: 0
    });
    expect(codingStatisticsService.invalidateCache).toHaveBeenCalledWith(workspaceId);
    expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(workspaceId);
    expect(codingValidationService.invalidateIncompleteVariablesCache).toHaveBeenCalledWith(workspaceId);
    expect(codingProgressService.invalidateAppliedResultsOverviewCache).toHaveBeenCalledWith(workspaceId);
    expect(codingJobService.getDerivedVariableMapForAggregation).not.toHaveBeenCalled();
    expect(codingFreshnessService.markManualCodingCurrent).toHaveBeenCalledWith(
      workspaceId,
      [10],
      {
        clearCoveredReviewJobs: true,
        manager: transactionalEntityManager
      }
    );
  });

  it('applies a manager decision to unresolved aggregation siblings in the same transaction', async () => {
    codingJobService.getAggregationSettingsForCodingJob.mockResolvedValueOnce({
      aggregationEnabled: true,
      aggregationThreshold: 2,
      responseMatchingFlags: ['IGNORE_WHITESPACE']
    });
    const representative = {
      id: 10,
      variableid: 'VAR_1',
      value: 'same answer',
      status_v1: 8,
      status_v2: 8,
      code_v2: null,
      score_v2: null,
      autocoder_invalidated_version: 'v1',
      unit: { id: 1, name: 'UNIT_1' }
    };
    const sibling = {
      id: 11,
      variableid: 'VAR_1',
      value: 'sameanswer',
      status_v1: 8,
      status_v2: 8,
      code_v2: null,
      score_v2: null,
      autocoder_invalidated_version: 'v2',
      unit: { id: 2, name: 'UNIT_1' }
    };
    const partialSibling = {
      id: 12,
      variableid: 'VAR_1',
      value: 'same answer',
      status_v1: 8,
      status_v2: 8,
      code_v2: -111,
      score_v2: null,
      autocoder_invalidated_version: 'v2',
      unit: { id: 3, name: 'UNIT_1' }
    };
    const sourceUnit = makeCodingJobUnit({
      id: 77,
      response_id: 10,
      response: representative
    });
    const commentsQueryBuilder = {
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([])
    };
    const candidateQueryBuilder = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([representative, sibling, partialSibling])
    };
    const reviewDecisionRepository = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((decision: Record<string, unknown>) => decision),
      save: jest.fn().mockResolvedValue(undefined)
    };
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn()
        .mockResolvedValueOnce(sourceUnit)
        .mockResolvedValueOnce(representative),
      save: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
      getRepository: jest.fn().mockImplementation((entity: { name: string }) => {
        if (entity.name === 'CodingJobUnit') {
          return { createQueryBuilder: jest.fn().mockReturnValue(commentsQueryBuilder) };
        }
        if (entity.name === 'ResponseEntity') {
          return { createQueryBuilder: jest.fn().mockReturnValue(candidateQueryBuilder) };
        }
        return reviewDecisionRepository;
      })
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async callback => callback(transactionalEntityManager))
      }
    };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockResolvedValue(undefined)
    };
    const localService = createDecisionService({
      responseRepository,
      reviewDecisionRepository,
      codingFreshnessService
    });

    const result = await localService.applyDoubleCodedResolutions(workspaceId, [{
      responseId: 10,
      sourceUnitId: 77,
      code: 3
    }], manager);

    expect(sibling).toMatchObject({
      status_v2: 5,
      code_v2: 3,
      score_v2: 1,
      autocoder_invalidated_version: null
    });
    expect(partialSibling).toMatchObject({
      status_v2: 8,
      code_v2: -111,
      score_v2: null
    });
    expect(transactionalEntityManager.save).toHaveBeenCalledWith(
      expect.any(Function),
      [sibling]
    );
    expect(codingFreshnessService.markManualCodingCurrent).toHaveBeenCalledWith(
      workspaceId,
      [10, 11],
      {
        clearCoveredReviewJobs: true,
        manager: transactionalEntityManager
      }
    );
    expect(result).toMatchObject({
      success: true,
      appliedCount: 1,
      failedCount: 0,
      results: [{
        responseId: 10,
        status: 'applied',
        message: '1 aggregation sibling(s) with existing v2 values were not overwritten'
      }]
    });
  });

  it('loads derived variables once per review transaction and retries a failed read after rollback', async () => {
    codingJobService.getAggregationSettingsForCodingJob.mockResolvedValue({
      aggregationEnabled: true, aggregationThreshold: 2, responseMatchingFlags: []
    });
    const read = codingJobService.getDerivedVariableMapForAggregation;
    read.mockRejectedValueOnce(new Error('Read failed'));
    const query = {
      innerJoin: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
      getRawMany: jest.fn().mockResolvedValue([])
    };
    const repository = {
      createQueryBuilder: () => query,
      find: async () => [],
      create: (decision: unknown) => decision,
      save: jest.fn()
    };
    const tx = {
      query: jest.fn(),
      getRepository: () => repository,
      save: jest.fn(),
      findOne: jest.fn()
    };
    const localService = createDecisionService({
      responseRepository: { manager: { transaction: jest.fn(callback => callback(tx)) } }
    });
    const apply = (ids: number[]) => {
      const decisions = ids.map(id => {
        const response = { id, variableid: 'VAR_1', value: 'answer' };
        tx.findOne.mockResolvedValueOnce(makeCodingJobUnit({ id, response_id: id, response }))
          .mockResolvedValueOnce(response);
        return { responseId: id, sourceUnitId: id, code: 3 };
      });
      return localService.applyDoubleCodedResolutions(workspaceId, decisions, manager);
    };

    await expect(apply([10, 11, 12])).resolves.toMatchObject({ failedCount: 1, appliedCount: 2 });
    expect(tx.query).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT double_coding_resolution');
    expect(read).toHaveBeenCalledWith(workspaceId, tx);
    expect(read).toHaveBeenCalledTimes(2);
    await expect(apply([13, 14])).resolves.toMatchObject({ failedCount: 0, appliedCount: 2 });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('shares successful metadata reads across preview transactions only within one request', async () => {
    codingJobService.getAggregationSettingsForCodingJob.mockResolvedValue({
      aggregationEnabled: true, aggregationThreshold: 2, responseMatchingFlags: [], fromJobSnapshot: true
    });
    const read = codingJobService.getDerivedVariableMapForAggregation;
    const candidates = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([])
    };
    const decisions = [10, 11, 12].map(id => ({ response_id: id, effective_code: 3, score: 1 }));
    const transaction = jest.fn(callback => callback({
      getRepository: () => ({ createQueryBuilder: () => candidates }),
      findOne: async (_entity: unknown, { where }: { where: { id: number } }) => ({
        id: where.id, variableid: 'VAR_1', value: 'answer', status_v2: 5, code_v2: 3, score_v2: 1
      }),
      find: async (_entity: unknown, { where }: { where: { response_id: number }[] }) => [
        makeCodingJobUnit({ response_id: where[0].response_id })
      ]
    }));
    const localService = createDecisionService({
      responseRepository: { manager: { transaction } },
      reviewDecisionRepository: { find: async () => decisions }
    });

    await expect(localService.reconcileAppliedAggregationResolutions(workspaceId))
      .resolves.toMatchObject({ failedCount: 0, noOpCount: 3 });
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRejectedValueOnce(new Error('Read failed'));
    await expect(localService.reconcileAppliedAggregationResolutions(workspaceId))
      .resolves.toMatchObject({ failedCount: 1, noOpCount: 2 });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('dry-runs and applies reconciliation for historical aggregation siblings', async () => {
    codingJobService.getAggregationSettingsForCodingJob.mockResolvedValue({
      aggregationEnabled: true,
      aggregationThreshold: 2,
      responseMatchingFlags: ['IGNORE_WHITESPACE'],
      aggregationSettingsVersion: 1,
      fromJobSnapshot: true
    });
    const representative = {
      id: 10,
      variableid: 'VAR_1',
      value: 'same answer',
      status_v1: 8,
      status_v2: 5,
      code_v2: 3,
      score_v2: 1,
      autocoder_invalidated_version: 'v1',
      unit: { id: 1, name: 'UNIT_1' }
    };
    const sibling = {
      id: 11,
      variableid: 'VAR_1',
      value: 'sameanswer',
      status_v1: 8,
      status_v2: 8,
      code_v2: null,
      score_v2: null,
      autocoder_invalidated_version: 'v2',
      unit: { id: 2, name: 'UNIT_1' }
    };
    const partialSibling = {
      id: 12,
      variableid: 'VAR_1',
      value: 'same answer',
      status_v1: 8,
      status_v2: 8,
      code_v2: -111,
      score_v2: null,
      autocoder_invalidated_version: 'v2',
      unit: { id: 3, name: 'UNIT_1' }
    };
    const sourceUnit = makeCodingJobUnit({
      id: 77,
      response_id: 10,
      response: representative
    });
    const candidateQueryBuilder = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([representative, sibling, partialSibling])
    };
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(representative),
      find: jest.fn().mockResolvedValue([sourceUnit]),
      save: jest.fn().mockResolvedValue(undefined),
      getRepository: jest.fn().mockReturnValue({
        createQueryBuilder: jest.fn().mockReturnValue(candidateQueryBuilder)
      })
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async callback => callback(transactionalEntityManager))
      }
    };
    const reviewDecisionRepository = {
      find: jest.fn().mockResolvedValue([{
        id: 1,
        workspace_id: workspaceId,
        response_id: 10,
        state: 'applied',
        effective_code: 3,
        score: 1,
        updated_at: new Date('2026-05-19T00:00:00.000Z'),
        finalized_at: new Date('2026-05-19T00:00:00.000Z')
      }])
    };
    const codingStatisticsService = { invalidateCache: jest.fn() };
    const codingAnalysisService = { invalidateCache: jest.fn() };
    const codingValidationService = { invalidateIncompleteVariablesCache: jest.fn() };
    const codingProgressService = { invalidateAppliedResultsOverviewCache: jest.fn() };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockResolvedValue(undefined)
    };
    const localService = createDecisionService({
      responseRepository,
      reviewDecisionRepository,
      codingStatisticsService,
      codingAnalysisService,
      codingValidationService,
      codingProgressService,
      codingFreshnessService
    });

    const dryRunResult = await localService.reconcileAppliedAggregationResolutions(
      workspaceId
    );

    expect(dryRunResult).toMatchObject({
      dryRun: true,
      representativeCount: 1,
      wouldUpdateCount: 1,
      updatedCount: 0,
      protectedPartialCount: 1,
      failedCount: 0
    });
    expect(sibling).toMatchObject({ status_v2: 8, code_v2: null, score_v2: null });
    expect(partialSibling).toMatchObject({ status_v2: 8, code_v2: -111, score_v2: null });
    expect(transactionalEntityManager.save).not.toHaveBeenCalled();
    expect(candidateQueryBuilder.setLock).not.toHaveBeenCalled();
    expect(codingFreshnessService.markManualCodingCurrent).not.toHaveBeenCalled();

    const applyResult = await localService.reconcileAppliedAggregationResolutions(
      workspaceId,
      { dryRun: false, responseIds: [10] }
    );

    expect(applyResult).toMatchObject({
      dryRun: false,
      representativeCount: 1,
      wouldUpdateCount: 0,
      updatedCount: 1,
      protectedPartialCount: 1,
      failedCount: 0
    });
    expect(sibling).toMatchObject({
      status_v2: 5,
      code_v2: 3,
      score_v2: 1,
      autocoder_invalidated_version: null
    });
    expect(partialSibling).toMatchObject({ status_v2: 8, code_v2: -111, score_v2: null });
    expect(candidateQueryBuilder.setLock).toHaveBeenCalled();
    expect(codingFreshnessService.markManualCodingCurrent).toHaveBeenCalledWith(
      workspaceId,
      [11],
      {
        clearCoveredReviewJobs: true,
        manager: transactionalEntityManager
      }
    );
    expect(codingStatisticsService.invalidateCache).toHaveBeenCalledWith(workspaceId);
    expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(workspaceId);
    expect(codingValidationService.invalidateIncompleteVariablesCache).toHaveBeenCalledWith(workspaceId);
    expect(codingProgressService.invalidateAppliedResultsOverviewCache).toHaveBeenCalledWith(workspaceId);
  });

  it('skips reconciliation when the applied decision no longer matches v2', async () => {
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue({
        id: 10,
        status_v2: 5,
        code_v2: 3,
        score_v2: 1
      })
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async callback => callback(transactionalEntityManager))
      }
    };
    const reviewDecisionRepository = {
      find: jest.fn().mockResolvedValue([{
        id: 1,
        workspace_id: workspaceId,
        response_id: 10,
        state: 'applied',
        effective_code: 4,
        score: 1,
        updated_at: new Date('2026-05-19T00:00:00.000Z')
      }])
    };
    const localService = createDecisionService({
      responseRepository,
      reviewDecisionRepository
    });

    const result = await localService.reconcileAppliedAggregationResolutions(workspaceId);

    expect(result).toMatchObject({
      representativeCount: 1,
      wouldUpdateCount: 0,
      skippedCount: 1,
      failedCount: 0,
      items: [{
        responseId: 10,
        status: 'skipped',
        reason: 'Applied manager decision no longer matches the v2 response'
      }]
    });
  });

  it('skips reconciliation for conflicting historical aggregation snapshots', async () => {
    const firstSourceUnit = makeCodingJobUnit({ id: 77 });
    const secondSourceUnit = makeCodingJobUnit({
      id: 78,
      coding_job_id: 101,
      coding_job: {
        workspace_id: workspaceId,
        job_definition_id: 12,
        training_id: null,
        name: 'Job B',
        codingJobCoders: [{ user_id: 2, user: { username: 'Coder 2' } }]
      }
    });
    codingJobService.getAggregationSettingsForCodingJob
      .mockResolvedValueOnce({
        aggregationEnabled: true,
        aggregationThreshold: 2,
        responseMatchingFlags: ['IGNORE_WHITESPACE'],
        aggregationSettingsVersion: 1,
        fromJobSnapshot: true
      })
      .mockResolvedValueOnce({
        aggregationEnabled: true,
        aggregationThreshold: 3,
        responseMatchingFlags: ['IGNORE_WHITESPACE'],
        aggregationSettingsVersion: 1,
        fromJobSnapshot: true
      });
    const localService = createDecisionService();
    const harness = localService as unknown as {
      getReconciliationSourceUnit: (
        entityManager: unknown,
        selectedWorkspaceId: number,
        decision: unknown
      ) => Promise<{ sourceUnit: unknown; reason?: string }>;
    };

    const result = await harness.getReconciliationSourceUnit(
      { find: jest.fn().mockResolvedValue([firstSourceUnit, secondSourceUnit]) },
      workspaceId,
      {
        response_id: 10,
        finalized_at: new Date('2026-05-19T00:00:00.000Z')
      }
    );

    expect(result).toMatchObject({
      sourceUnit: null,
      reason: 'Source jobs have conflicting aggregation snapshots'
    });
  });

  it('rolls a failed decision back to its savepoint while retaining the workspace lock', async () => {
    const response = {
      id: 10,
      value: 'answer',
      status_v2: 8,
      code_v2: null,
      score_v2: null
    };
    const sourceUnit = makeCodingJobUnit({ id: 77, response_id: 10, response });
    const commentsQueryBuilder = {
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([])
    };
    const reviewDecisionRepository = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((decision: Record<string, unknown>) => decision),
      save: jest.fn().mockResolvedValue(undefined)
    };
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn()
        .mockResolvedValueOnce(sourceUnit)
        .mockResolvedValueOnce(response),
      save: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
      getRepository: jest.fn().mockImplementation((entity: { name: string }) => (
        entity.name === 'CodingJobUnit' ?
          { createQueryBuilder: jest.fn().mockReturnValue(commentsQueryBuilder) } :
          reviewDecisionRepository
      ))
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async callback => callback(transactionalEntityManager))
      }
    };
    const codingStatisticsService = { invalidateCache: jest.fn() };
    const codingAnalysisService = { invalidateCache: jest.fn() };
    const codingValidationService = { invalidateIncompleteVariablesCache: jest.fn() };
    const codingProgressService = { invalidateAppliedResultsOverviewCache: jest.fn() };
    const codingFreshnessService = {
      markManualCodingCurrent: jest.fn().mockRejectedValue(new Error('freshness failed'))
    };
    const localService = createDecisionService({
      responseRepository,
      reviewDecisionRepository,
      codingStatisticsService,
      codingAnalysisService,
      codingValidationService,
      codingProgressService,
      codingFreshnessService
    });

    const result = await localService.applyDoubleCodedResolutions(workspaceId, [{
      responseId: 10,
      sourceUnitId: 77,
      code: 3
    }], manager);

    expect(transactionalEntityManager.query).toHaveBeenNthCalledWith(
      1,
      'SELECT pg_advisory_xact_lock($1::int, $2::int)',
      [774020251, workspaceId]
    );
    expect(transactionalEntityManager.query).toHaveBeenCalledWith(
      'ROLLBACK TO SAVEPOINT double_coding_resolution'
    );
    expect(transactionalEntityManager.query).toHaveBeenCalledWith(
      'RELEASE SAVEPOINT double_coding_resolution'
    );
    expect(result).toMatchObject({
      success: false,
      appliedCount: 0,
      failedCount: 1
    });
    expect(codingStatisticsService.invalidateCache).not.toHaveBeenCalled();
    expect(codingAnalysisService.invalidateCache).not.toHaveBeenCalled();
    expect(codingValidationService.invalidateIncompleteVariablesCache).not.toHaveBeenCalled();
    expect(codingProgressService.invalidateAppliedResultsOverviewCache).not.toHaveBeenCalled();
  });

  it('resolves general review selections through the coding job missing profile', async () => {
    const sourceUnit = makeCodingJobUnit({
      coding_job: {
        workspace_id: workspaceId,
        missings_profile_id: 77,
        job_definition_id: 11,
        training_id: null,
        name: 'Job A',
        codingJobCoders: []
      }
    });
    const missingsProfilesService = {
      getMissingByIdForProfileOrDefault: jest.fn().mockResolvedValue({
        id: 'mir',
        label: 'Missing invalid response',
        code: -98,
        score: 0
      })
    };
    const localService = createDecisionService({ missingsProfilesService });
    const harness = localService as unknown as {
      resolveReviewSelection: (
        selectedWorkspaceId: number,
        unit: unknown,
        code: number
      ) => Promise<{ code: number; score: number | null } | undefined>;
    };

    await expect(harness.resolveReviewSelection(workspaceId, sourceUnit, -3)).resolves.toEqual({
      code: -98,
      score: 0
    });
    expect(missingsProfilesService.getMissingByIdForProfileOrDefault)
      .toHaveBeenCalledWith(workspaceId, 77, 'mir', undefined);
  });

  it('persists the original general selection next to its profile-resolved code', async () => {
    const repository = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((decision: Record<string, unknown>) => decision),
      save: jest.fn().mockResolvedValue(undefined)
    };
    const entityManager = {
      getRepository: jest.fn().mockReturnValue(repository)
    };
    const localService = createDecisionService({
      workspaceExclusionService: {},
      reviewDecisionRepository: {}
    });
    const harness = localService as unknown as {
      persistAppliedManagerDecision: (
        entityManager: unknown,
        selectedWorkspaceId: number,
        responseId: number,
        managerData: { userId: number; name: string },
        selectionCode: number,
        code: number,
        score: number,
        comment: string | null
      ) => Promise<void>;
    };

    await harness.persistAppliedManagerDecision(
      entityManager,
      workspaceId,
      10,
      { userId: 99, name: 'Reviewer' },
      -3,
      -98,
      0,
      null
    );

    expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({
      selected_code: -3,
      effective_code: -98,
      score: 0
    }));
  });

  it('rejects selected legacy job results that are no longer manually selectable', async () => {
    const selectedUnit = makeCodingJobUnit({ code: 999, score: 123 });
    const currentSourceUnit = makeCodingJobUnit({ id: 1501, code: 2, score: 1 });
    codingJobService.getSelectableReviewCodeForUnit.mockRejectedValueOnce(
      new Error('Code is not available for manual review')
    );
    const entityManager = {
      findOne: jest.fn().mockResolvedValue(selectedUnit)
    };
    const harness = service as unknown as {
      getReviewSourceUnit: jest.Mock;
      resolveSelectedCodingJobResolution: (
        entityManager: unknown,
        selectedWorkspaceId: number,
        decision: { responseId: number; sourceUnitId: number; selectedJobId: number }
      ) => Promise<unknown>;
    };
    harness.getReviewSourceUnit = jest.fn().mockResolvedValue(currentSourceUnit);

    await expect(harness.resolveSelectedCodingJobResolution(
      entityManager,
      workspaceId,
      { responseId: 10, sourceUnitId: 1501, selectedJobId: 100 }
    )).resolves.toBeNull();
    expect(harness.getReviewSourceUnit).toHaveBeenCalledWith(
      entityManager,
      workspaceId,
      10,
      1501
    );
    expect(codingJobService.getSelectableReviewCodeForUnit)
      .toHaveBeenCalledWith(
        currentSourceUnit,
        workspaceId,
        999,
        entityManager
      );
  });

  it('rejects selected coder results without the current review source', async () => {
    const entityManager = { findOne: jest.fn() };
    const harness = service as unknown as {
      resolveSelectedCodingJobResolution: (
        entityManager: unknown,
        selectedWorkspaceId: number,
        decision: { responseId: number; selectedJobId: number }
      ) => Promise<unknown>;
    };

    await expect(harness.resolveSelectedCodingJobResolution(
      entityManager,
      workspaceId,
      { responseId: 10, selectedJobId: 100 }
    )).resolves.toBeNull();
    expect(entityManager.findOne).not.toHaveBeenCalled();
  });

  it('rejects selected legacy job results without a final code', async () => {
    const sourceUnit = makeCodingJobUnit({ code: null, score: 1 });
    const entityManager = {
      findOne: jest.fn().mockResolvedValue(sourceUnit)
    };
    const harness = service as unknown as {
      resolveSelectedCodingJobResolution: (
        entityManager: unknown,
        selectedWorkspaceId: number,
        decision: { responseId: number; sourceUnitId: number; selectedJobId: number }
      ) => Promise<unknown>;
    };

    await expect(harness.resolveSelectedCodingJobResolution(
      entityManager,
      workspaceId,
      { responseId: 10, sourceUnitId: 1501, selectedJobId: 100 }
    )).resolves.toBeNull();
    expect(codingJobService.getSelectableReviewCodeForUnit).not.toHaveBeenCalled();
  });

  it('skips explicit replay decisions with codes unsupported by the coding scheme', async () => {
    const sourceUnit = makeCodingJobUnit({
      response_id: 10,
      coding_job_id: 100
    });
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(sourceUnit),
      save: jest.fn(),
      update: jest.fn(),
      getRepository: jest.fn()
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async (callback: (manager: typeof transactionalEntityManager) => Promise<void>) => (
          callback(transactionalEntityManager)
        ))
      }
    };
    codingJobService.getSelectableReviewCodeForUnit.mockRejectedValueOnce(new Error('Unsupported code'));
    const localService = createDecisionService({ responseRepository });

    const result = await localService.applyDoubleCodedResolutions(workspaceId, [{
      responseId: 10,
      sourceUnitId: 1,
      code: 999,
      score: 1
    }], manager);

    expect(codingJobService.getSelectableReviewCodeForUnit).toHaveBeenCalledWith(
      sourceUnit,
      workspaceId,
      999,
      transactionalEntityManager
    );
    expect(transactionalEntityManager.save).not.toHaveBeenCalled();
    expect(transactionalEntityManager.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      appliedCount: 0,
      failedCount: 0,
      skippedCount: 1
    });
  });

  it('never applies internal workflow marker codes from legacy job selections', async () => {
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn()
        .mockResolvedValueOnce(makeCodingJobUnit({ response_id: 10, code: -1 }))
        .mockResolvedValueOnce(makeCodingJobUnit({ response_id: 11, code: -2 }))
        .mockResolvedValueOnce(makeCodingJobUnit({
          response_id: 12,
          code: 7,
          coding_issue_option: -1
        }))
        .mockResolvedValueOnce(makeCodingJobUnit({
          response_id: 13,
          code: 7,
          coding_issue_option: -2
        })),
      save: jest.fn(),
      update: jest.fn(),
      getRepository: jest.fn()
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async (callback: (manager: typeof transactionalEntityManager) => Promise<void>) => (
          callback(transactionalEntityManager)
        ))
      }
    };
    const localService = createDecisionService({ responseRepository });

    const result = await localService.applyDoubleCodedResolutions(workspaceId, [
      { responseId: 10, sourceUnitId: 1501, selectedJobId: 100 },
      { responseId: 11, sourceUnitId: 1502, selectedJobId: 101 },
      { responseId: 12, sourceUnitId: 1503, selectedJobId: 102 },
      { responseId: 13, sourceUnitId: 1504, selectedJobId: 103 }
    ], manager);

    expect(transactionalEntityManager.save).not.toHaveBeenCalled();
    expect(transactionalEntityManager.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      appliedCount: 0,
      failedCount: 0,
      skippedCount: 4
    });
  });

  it('upserts a shared manager draft with a server-derived score', async () => {
    const response = {
      id: 10,
      value: 'answer',
      status_v2: null,
      code_v2: null,
      score_v2: null
    };
    const sourceUnit = makeCodingJobUnit({ id: 77, response_id: 10, response });
    codingJobService.getSelectableReviewCodeForUnit.mockResolvedValueOnce({
      code: 3,
      label: 'Code 3',
      score: 4
    });
    const savedDecision = {
      id: 51,
      workspace_id: workspaceId,
      response_id: 10,
      manager_user_id: 99,
      manager_key: '99',
      manager_name: 'Reviewer',
      state: 'draft',
      effective_code: 3,
      selected_code: 3,
      score: 4,
      comment: 'Check this',
      created_at: new Date('2026-05-20T12:00:00.000Z'),
      updated_at: new Date('2026-05-20T12:01:00.000Z'),
      finalized_at: null
    };
    const reviewDecisionRepository = {
      upsert: jest.fn().mockResolvedValue(undefined),
      findOneOrFail: jest.fn().mockResolvedValue(savedDecision)
    };
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn()
        .mockResolvedValueOnce(sourceUnit)
        .mockResolvedValueOnce(response),
      getRepository: jest.fn().mockReturnValue(reviewDecisionRepository)
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async (callback: (manager: typeof transactionalEntityManager) => Promise<unknown>) => (
          callback(transactionalEntityManager)
        ))
      }
    };
    const localService = createDecisionService({
      responseRepository,
      reviewDecisionRepository
    });

    const result = await localService.saveDoubleCodedReviewDraft(
      workspaceId,
      10,
      99,
      'Reviewer',
      {
        sourceUnitId: 77, code: 3, score: 999, comment: ' Check this '
      }
    );

    expect(transactionalEntityManager.findOne).toHaveBeenNthCalledWith(
      1,
      expect.any(Function),
      expect.objectContaining({
        where: expect.arrayContaining([
          expect.objectContaining({ id: 77, response_id: 10 })
        ]),
        relations: { response: true, coding_job: { codingJobCoders: true } }
      })
    );
    expect(codingJobService.getSelectableReviewCodeForUnit).toHaveBeenCalledWith(
      sourceUnit,
      workspaceId,
      3,
      undefined
    );
    expect(transactionalEntityManager.findOne).toHaveBeenLastCalledWith(
      expect.any(Function),
      expect.objectContaining({
        where: { id: response.id },
        lock: { mode: 'pessimistic_write' }
      })
    );
    expect(reviewDecisionRepository.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_id: workspaceId,
        response_id: 10,
        manager_user_id: 99,
        manager_key: '99',
        state: 'draft',
        effective_code: 3,
        selected_code: 3,
        score: 4,
        comment: 'Check this'
      }),
      expect.objectContaining({
        conflictPaths: ['workspace_id', 'response_id', 'manager_user_id']
      })
    );
    expect(result).toMatchObject({
      id: 51,
      responseId: 10,
      managerUserId: 99,
      managerKey: '99',
      managerName: 'Reviewer',
      state: 'draft',
      effectiveCode: 3,
      selectedCode: 3,
      score: 4,
      comment: 'Check this',
      createdAt: '2026-05-20T12:00:00.000Z',
      updatedAt: '2026-05-20T12:01:00.000Z',
      finalizedAt: null
    });
  });

  it('skips explicit replay decisions with invalid code or score values', async () => {
    const transactionalEntityManager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn(),
      save: jest.fn(),
      update: jest.fn(),
      getRepository: jest.fn()
    };
    const responseRepository = {
      manager: {
        transaction: jest.fn(async (callback: (manager: typeof transactionalEntityManager) => Promise<void>) => (
          callback(transactionalEntityManager)
        ))
      }
    };
    const localService = createDecisionService({ responseRepository });

    const result = await localService.applyDoubleCodedResolutions(workspaceId, [
      { responseId: 10, code: '' },
      { responseId: 11, code: 1, score: ' ' },
      { responseId: 12, code: true },
      { responseId: 13, code: 1, score: [2] },
      { responseId: 14, selectedJobId: true }
    ] as never, manager);

    expect(transactionalEntityManager.findOne).not.toHaveBeenCalled();
    expect(transactionalEntityManager.save).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      appliedCount: 0,
      failedCount: 0,
      skippedCount: 5
    });
  });
});
