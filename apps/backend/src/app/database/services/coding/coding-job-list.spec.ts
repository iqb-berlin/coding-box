import { createJobFixture, createQueryBuilder } from './coding-job-service-test.factory';
import { loadJobProgress } from './coding-job-list-progress';
import { CodingJobService } from './coding-job.service';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';

describe('CodingJobService job list and progress', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('reports coding job progress with totals and open units', async () => {
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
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
    const { service, codingJobRepository, codingJobUnitRepository } = createJobFixture();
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
    const { fixture, codingJobRepository } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobUnitRepository, codingFreshnessService
    } = createJobFixture();
    codingJobRepository.count.mockResolvedValue(0);
    codingJobRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(createQueryBuilder(0));
    await service.getCodingJobs(3, 1, 25, undefined, filters);
    expect(codingFreshnessService.reconcileAppliedManualCodingJobs).toHaveBeenCalledTimes(calls);
  });

  it('loads coding jobs with assignments, bundles and progress', async () => {
    const {
      fixture, service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, codingJobUnitRepository, codingFreshnessService
    } = createJobFixture();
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
    const { fixture, codingJobRepository, codingJobUnitRepository } = createJobFixture();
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
    createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, codingJobUnitRepository, connection, codingFreshnessService
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, codingJobUnitRepository
    } = createJobFixture();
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
    const { service, codingJobRepository, codingJobCoderRepository } = createJobFixture();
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
    const { service, codingJobRepository } = createJobFixture();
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
    const { service, codingJobRepository } = createJobFixture();
    await expect(
      service.getCodingJobCountsByDefinitionIds(7, [])
    ).resolves.toEqual(new Map());

    expect(codingJobRepository.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('counts coding jobs that still block job definition deletion by job definition id', async () => {
    const { service, codingJobRepository } = createJobFixture();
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
});
