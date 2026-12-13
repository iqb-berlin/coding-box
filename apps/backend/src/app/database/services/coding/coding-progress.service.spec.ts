import { Brackets } from 'typeorm';
import { CodingProgressService } from './coding-progress.service';
import { CodingAggregationPeerService } from './coding-aggregation-peer.service';
import { getManualCodingScopeKey } from '../../utils/manual-coding-scope.util';
import { statusStringToNumber } from '../../utils/response-status-converter';

jest.mock('../workspace/workspace-files.service', () => ({
  WorkspaceFilesService: class {}
}));

const createRepository = () => ({
  createQueryBuilder: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn()
});

type MockQueryBuilder = Record<string, jest.Mock> & {
  subQueryProbes: Record<string, jest.Mock>[];
};

const createSubQueryProbe = (queryBuilder: MockQueryBuilder) => {
  const subQueryBuilder: Record<string, jest.Mock> = {};
  [
    'select',
    'from',
    'innerJoin',
    'where',
    'andWhere'
  ].forEach(method => {
    subQueryBuilder[method] = jest.fn().mockReturnValue(subQueryBuilder);
  });
  subQueryBuilder.getQuery = jest.fn().mockReturnValue('SELECT 1');
  queryBuilder.subQueryProbes.push(subQueryBuilder);
  return subQueryBuilder;
};

const executeBrackets = (condition: unknown, queryBuilder: MockQueryBuilder) => {
  if (!(condition instanceof Brackets)) {
    return;
  }

  const bracketBuilder: Record<string, jest.Mock> = {};
  bracketBuilder.where = jest.fn().mockReturnValue(bracketBuilder);
  bracketBuilder.orWhere = jest.fn((conditionOrCallback: string | ((builder: { subQuery: jest.Mock }) => string)) => {
    if (typeof conditionOrCallback === 'function') {
      conditionOrCallback({
        subQuery: jest.fn().mockReturnValue(createSubQueryProbe(queryBuilder))
      });
    }
    return bracketBuilder;
  });
  condition.whereFactory(bracketBuilder as never);
};

const createQueryBuilder = (rawResults: unknown[] = []) => {
  const queryBuilder: MockQueryBuilder = {
    subQueryProbes: []
  } as MockQueryBuilder;
  [
    'select',
    'addSelect',
    'innerJoin',
    'leftJoin',
    'where',
    'andWhere',
    'distinct',
    'groupBy',
    'addGroupBy',
    'orderBy'
  ].forEach(method => {
    queryBuilder[method] = jest.fn((condition?: unknown) => {
      executeBrackets(condition, queryBuilder);
      return queryBuilder;
    });
  });
  queryBuilder.getRawMany = jest.fn().mockResolvedValue(rawResults);
  queryBuilder.setParameter = jest.fn().mockReturnValue(queryBuilder);
  queryBuilder.getRawOne = jest.fn(() => {
    const statuses: number[] = queryBuilder.setParameter.mock.calls.find(([name]) => name === 'candidateStatuses')?.[1] ?? [];
    return Promise.resolve({
      statusTotal: String(rawResults.length),
      responseAnalysisRawCases: String(rawResults.filter(row => statuses.includes(Number((row as { statusV1?: number }).statusV1))).length)
    });
  });
  queryBuilder.getCount = jest.fn().mockResolvedValue(0);
  return queryBuilder;
};

const expectProductiveManualPoolExists = (queryBuilder: MockQueryBuilder) => {
  expect(queryBuilder.subQueryProbes).toHaveLength(1);
  const [existsBuilder] = queryBuilder.subQueryProbes;
  expect(existsBuilder.from).toHaveBeenCalledWith('coding_job_unit', 'manual_cju');
  expect(existsBuilder.innerJoin).toHaveBeenCalledWith(
    'coding_job',
    'manual_cj',
    'manual_cj.id = manual_cju.coding_job_id'
  );
  expect(existsBuilder.where).toHaveBeenCalledWith('manual_cju.response_id = response.id');
  expect(existsBuilder.andWhere).toHaveBeenCalledWith('manual_cj.training_id IS NULL');
};

describe('CodingProgressService variable coverage conflicts', () => {
  let responseRepository: ReturnType<typeof createRepository>;
  let codingJobUnitRepository: ReturnType<typeof createRepository>;
  let jobDefinitionRepository: ReturnType<typeof createRepository>;
  let variableBundleRepository: ReturnType<typeof createRepository>;
  let settingRepository: ReturnType<typeof createRepository>;
  let workspaceFilesService: {
    getUnitVariableMap: jest.Mock;
    getDerivedVariableMap: jest.Mock;
    getDerivedVariablesBySourceMap: jest.Mock;
    getManualInstructionVariableMap: jest.Mock;
  };
  let cacheService: {
    get: jest.Mock;
    set: jest.Mock;
    delete: jest.Mock;
    getNumber: jest.Mock;
  };
  let missingsProfilesService: {
    getWorkspaceNegativeMissingCodes: jest.Mock;
    getMissingByIdForProfileOrDefault: jest.Mock;
  };
  let service: CodingProgressService;

  beforeEach(() => {
    responseRepository = createRepository();
    codingJobUnitRepository = createRepository();
    jobDefinitionRepository = createRepository();
    variableBundleRepository = createRepository();
    settingRepository = createRepository();
    settingRepository.findOne.mockResolvedValue({ content: 'disabled' });

    workspaceFilesService = {
      getUnitVariableMap: jest.fn().mockResolvedValue(new Map()),
      getDerivedVariableMap: jest.fn().mockResolvedValue(new Map()),
      getDerivedVariablesBySourceMap: jest.fn().mockResolvedValue(new Map()),
      getManualInstructionVariableMap: jest.fn().mockResolvedValue(new Map())
    };
    const workspaceExclusionService = {
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      })
    };
    cacheService = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(true),
      delete: jest.fn().mockResolvedValue(true),
      getNumber: jest.fn().mockResolvedValue(0)
    };
    missingsProfilesService = {
      getWorkspaceNegativeMissingCodes: jest.fn().mockResolvedValue(
        new Set([-18, -94, -96, -97, -98, -99])
      ),
      getMissingByIdForProfileOrDefault: jest.fn().mockResolvedValue({
        id: 'mir',
        label: 'Missing invalid response',
        code: -98,
        score: 0
      })
    };

    service = new CodingProgressService(
      responseRepository as never,
      codingJobUnitRepository as never,
      jobDefinitionRepository as never,
      variableBundleRepository as never,
      settingRepository as never,
      workspaceFilesService as never,
      workspaceExclusionService as never,
      cacheService as never,
      new CodingAggregationPeerService(responseRepository as never),
      missingsProfilesService as never
    );
  });

  it('shares only overlapping progress and coverage reads for the same workspace and version', async () => {
    responseRepository.createQueryBuilder.mockImplementation(() => createQueryBuilder());
    codingJobUnitRepository.createQueryBuilder.mockImplementation(() => createQueryBuilder());
    cacheService.getNumber.mockResolvedValueOnce(1).mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2).mockResolvedValueOnce(2);
    await Promise.all([
      service.getCodingProgressOverview(5),
      service.getCaseCoverageOverview(5),
      service.getCodingProgressOverview(5),
      service.getCaseCoverageOverview(6)
    ]);
    expect(workspaceFilesService.getUnitVariableMap.mock.calls).toEqual([[5], [5], [6]]);
    expect(responseRepository.createQueryBuilder).toHaveBeenCalledTimes(6);
    expect(codingJobUnitRepository.createQueryBuilder).toHaveBeenCalledTimes(4);
    cacheService.getNumber.mockResolvedValue(2);
    await service.getCodingProgressOverview(5);
    expect(workspaceFilesService.getUnitVariableMap).toHaveBeenCalledTimes(4);
  });

  it('releases failed shared reads so a retry can recompute the scope', async () => {
    workspaceFilesService.getUnitVariableMap.mockRejectedValueOnce(new Error('metadata unavailable'));
    responseRepository.createQueryBuilder.mockImplementation(() => createQueryBuilder());
    codingJobUnitRepository.createQueryBuilder.mockImplementation(() => createQueryBuilder());
    const results = await Promise.allSettled([
      service.getCodingProgressOverview(5), service.getCaseCoverageOverview(5)
    ]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    await expect(service.getCaseCoverageOverview(5)).resolves.toMatchObject({ casesInJobs: 0 });
    expect(workspaceFilesService.getUnitVariableMap).toHaveBeenCalledTimes(2);
  });

  it('counts multiple assignments once for effective coverage and retains double coding', async () => {
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([['UNIT', new Set(['A'])]]));
    responseRepository.createQueryBuilder.mockImplementation(() => createQueryBuilder([
      {
        responseId: '1', unitName: 'unit', variableId: 'A', statusV1: '8'
      },
      {
        responseId: '2', unitName: 'unit', variableId: 'A', statusV1: '8'
      }
    ]));
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      { responseId: '1' }, { responseId: '1' }, { responseId: '99' }
    ]));
    await expect(service.getCaseCoverageOverview(5)).resolves.toMatchObject({
      casesInJobs: 2, doubleCodedCases: 1, effectiveCasesInJobs: 1, effectiveUnassignedCases: 1
    });
    expect(codingJobUnitRepository.createQueryBuilder).toHaveBeenCalledTimes(1);
  });

  it('keeps one aggregation configuration while omitting unused answer values', async () => {
    const query = createQueryBuilder([]);
    responseRepository.createQueryBuilder.mockReturnValue(query);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([]));
    let thresholdReads = 0;
    settingRepository.findOne.mockImplementation(async ({ where }) => {
      if (where.key.endsWith('duplicate-aggregation-threshold')) {
        thresholdReads += 1;
        // A concurrent update must not change interpretation after projecting NULL values.
        return { content: thresholdReads === 1 ? 'disabled' : '2' };
      }
      return { content: '{"flags":[]}' };
    });
    const result = await service.getCodingProgressOverview(5);
    expect(thresholdReads).toBe(1);
    expect(query.addSelect).toHaveBeenCalledWith('NULL', 'value');
    expect(query.addSelect).not.toHaveBeenCalledWith('response.value', 'value');
    expect(result.aggregationActive).toBe(false);
  });

  it('keeps covered source responses in status totals but excludes them from progress totals', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const intendedIncompleteStatus = statusStringToNumber('INTENDED_INCOMPLETE');

    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        responseId: '100',
        unitName: 'UnitA',
        variableId: 'derived-var',
        value: 'derived value',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus)
      },
      {
        responseId: '101',
        unitName: 'UnitA',
        variableId: 'base-var',
        value: 'base value',
        codeV2: null,
        statusV2: null,
        statusV1: String(intendedIncompleteStatus)
      },
      {
        responseId: '102',
        unitName: 'UnitA',
        variableId: 'standalone-var',
        value: 'standalone value',
        codeV2: null,
        statusV2: null,
        statusV1: String(intendedIncompleteStatus)
      }
    ]));
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      { responseId: '100' },
      { responseId: '101' },
      { responseId: '102' }
    ]));
    settingRepository.findOne.mockResolvedValue({ content: 'disabled' });
    workspaceFilesService.getDerivedVariablesBySourceMap.mockResolvedValue(new Map([
      [getManualCodingScopeKey('UnitA', 'base-var'), new Set(['derived-var'])]
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['derived-var', 'base-var', 'standalone-var'])]
    ]));
    workspaceFilesService.getManualInstructionVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['base-var', 'standalone-var'])]
    ]));

    const result = await service.getCodingProgressOverview(5);

    expect(result).toMatchObject({
      rawTotalCasesToCode: 2,
      rawCompletedCases: 2,
      totalCasesToCode: 2,
      completedCases: 2,
      statusTotalCasesToCode: 3,
      coveredSourceVariableCount: 1,
      coveredSourceResponseCount: 1
    });
  });

  it('does not let unassigned pre-coded derived responses cover source responses in manual totals', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const intendedIncompleteStatus = statusStringToNumber('INTENDED_INCOMPLETE');
    const allResponses = [
      {
        responseId: '100',
        unitName: 'UnitA',
        variableId: 'derived-var',
        value: 'derived value',
        codeV2: '1',
        statusV2: null,
        statusV1: String(codingIncompleteStatus)
      },
      {
        responseId: '101',
        unitName: 'UnitA',
        variableId: 'base-var',
        value: 'base value',
        codeV2: null,
        statusV2: null,
        statusV1: String(intendedIncompleteStatus)
      },
      {
        responseId: '102',
        unitName: 'UnitA',
        variableId: 'standalone-var',
        value: 'standalone value',
        codeV2: null,
        statusV2: null,
        statusV1: String(intendedIncompleteStatus)
      }
    ];
    const manualPoolResponses = allResponses.slice(1);

    responseRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder(allResponses))
      .mockReturnValueOnce(createQueryBuilder(manualPoolResponses))
      .mockReturnValueOnce(createQueryBuilder(allResponses))
      .mockReturnValueOnce(createQueryBuilder(manualPoolResponses));
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([]))
      .mockReturnValueOnce(createQueryBuilder([]))
      .mockReturnValueOnce(createQueryBuilder([]));
    settingRepository.findOne.mockResolvedValue({ content: 'disabled' });
    workspaceFilesService.getDerivedVariablesBySourceMap.mockResolvedValue(new Map([
      [getManualCodingScopeKey('UnitA', 'base-var'), new Set(['derived-var'])]
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['derived-var', 'base-var', 'standalone-var'])]
    ]));
    workspaceFilesService.getManualInstructionVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['base-var', 'standalone-var'])]
    ]));

    const progress = await service.getCodingProgressOverview(5);
    const coverage = await service.getCaseCoverageOverview(5);

    expect(progress).toMatchObject({
      rawTotalCasesToCode: 2,
      rawCompletedCases: 0,
      totalCasesToCode: 2,
      completedCases: 0,
      statusTotalCasesToCode: 3,
      coveredSourceVariableCount: 0,
      coveredSourceResponseCount: 0
    });
    expect(coverage).toMatchObject({
      totalCasesToCode: 2,
      effectiveTotalCasesToCode: 2,
      casesInJobs: 0,
      effectiveCasesInJobs: 0,
      unassignedCases: 2,
      effectiveUnassignedCases: 2,
      statusTotalCasesToCode: 3,
      coveredSourceVariableCount: 0,
      coveredSourceResponseCount: 0
    });
  });

  it('includes DERIVE_ERROR manual job units in applied result progress', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const deriveErrorStatus = statusStringToNumber('DERIVE_ERROR');
    const codingCompleteStatus = statusStringToNumber('CODING_COMPLETE');
    const responses = [
      {
        responseId: '100',
        unitName: 'UnitA',
        variableId: 'standard-var',
        value: 'standard value',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus)
      },
      {
        responseId: '101',
        unitName: 'UnitA',
        variableId: 'derived-error-var',
        value: 'derive error value',
        codeV2: '2',
        statusV2: String(codingCompleteStatus),
        statusV1: String(deriveErrorStatus)
      }
    ];

    responseRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder(responses))
      .mockReturnValueOnce(createQueryBuilder(responses));
    settingRepository.findOne.mockResolvedValue({ content: 'disabled' });
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['standard-var', 'derived-error-var'])]
    ]));

    const result = await service.getAppliedResultsOverview(5);

    expect(result).toMatchObject({
      rawTotalIncompleteResponses: 2,
      rawAppliedResponses: 1,
      totalIncompleteResponses: 2,
      appliedResponses: 1,
      remainingResponses: 1,
      statusTotalIncompleteResponses: 2,
      responseAnalysisRawCases: 1,
      deriveErrorRawTotalResponses: 1,
      deriveErrorRawAppliedResponses: 1,
      deriveErrorTotalResponses: 1,
      deriveErrorAppliedResponses: 1,
      deriveErrorRemainingResponses: 0
    });
    expect(cacheService.set).toHaveBeenCalledWith(
      'coding-progress:applied-results-overview:v4:5',
      expect.objectContaining({
        cacheVersion: 0,
        data: expect.objectContaining({
          rawTotalIncompleteResponses: 2,
          rawAppliedResponses: 1,
          responseAnalysisRawCases: 1,
          deriveErrorRawTotalResponses: 1,
          deriveErrorRawAppliedResponses: 1
        })
      }),
      600
    );
  });

  it('counts final results with configured negative missing codes as applied', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const codingCompleteStatus = statusStringToNumber('CODING_COMPLETE');
    const responses = [
      {
        responseId: '100', variableId: 'positive', codeV2: '2', statusV2: String(codingCompleteStatus)
      },
      {
        responseId: '101', variableId: 'score-only', codeV2: null, statusV2: String(codingCompleteStatus)
      },
      {
        responseId: '102', variableId: 'mir', codeV2: '-98', statusV2: String(codingCompleteStatus)
      },
      {
        responseId: '103', variableId: 'mci', codeV2: '-97', statusV2: String(codingCompleteStatus)
      },
      {
        responseId: '104', variableId: 'custom', codeV2: '-18', statusV2: String(codingCompleteStatus)
      },
      {
        responseId: '105', variableId: 'invalid', codeV2: '-17', statusV2: String(codingCompleteStatus)
      },
      {
        responseId: '106', variableId: 'unfinished', codeV2: '-98', statusV2: null
      }
    ].map(response => ({
      unitName: 'UnitA',
      value: `${response.variableId} value`,
      statusV1: String(codingIncompleteStatus),
      ...response
    }));

    responseRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder(responses))
      .mockReturnValueOnce(createQueryBuilder(responses));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(responses.map(response => response.variableId))]
    ]));

    const result = await service.getAppliedResultsOverview(5);

    expect(result).toMatchObject({
      totalIncompleteResponses: 7,
      appliedResponses: 5,
      remainingResponses: 2,
      rawAppliedResponses: 5
    });
    expect(missingsProfilesService.getWorkspaceNegativeMissingCodes)
      .toHaveBeenCalledWith(5);
  });

  it('returns cached applied result progress without querying responses', async () => {
    const cachedOverview = {
      totalIncompleteResponses: 3,
      appliedResponses: 2,
      remainingResponses: 1,
      completionPercentage: 66.67,
      rawTotalIncompleteResponses: 4,
      rawAppliedResponses: 2,
      rawCompletionPercentage: 50,
      aggregationActive: false,
      aggregationThreshold: null,
      aggregatedDuplicateCases: 0,
      statusTotalIncompleteResponses: 4,
      coveredSourceVariableCount: 0,
      coveredSourceResponseCount: 0,
      deriveErrorTotalResponses: 1,
      deriveErrorAppliedResponses: 1,
      deriveErrorRemainingResponses: 0,
      deriveErrorRawTotalResponses: 1,
      deriveErrorRawAppliedResponses: 1
    };
    cacheService.get.mockResolvedValueOnce({
      cacheVersion: 0,
      data: cachedOverview
    });

    const result = await service.getAppliedResultsOverview(5);

    expect(result).toBe(cachedOverview);
    expect(cacheService.getNumber).toHaveBeenCalledWith(
      'coding_incomplete_variables_version:5',
      0
    );
    expect(cacheService.get).toHaveBeenCalledWith(
      'coding-progress:applied-results-overview:v4:5'
    );
    expect(responseRepository.createQueryBuilder).not.toHaveBeenCalled();
    expect(cacheService.set).not.toHaveBeenCalled();
  });

  it('invalidates cached applied result progress for the workspace', async () => {
    await service.invalidateAppliedResultsOverviewCache(5);

    expect(cacheService.delete).toHaveBeenCalledWith(
      'coding-progress:applied-results-overview:v4:5'
    );
    expect(cacheService.delete).toHaveBeenCalledWith(
      'coding-progress:applied-results-overview:v3:5'
    );
  });

  it('limits manual pool existence checks to non-training coding jobs', async () => {
    const allResponsesQuery = createQueryBuilder([]);
    const manualPoolQuery = createQueryBuilder([]);
    const variableCoverageQuery = createQueryBuilder([]);

    responseRepository.createQueryBuilder
      .mockReturnValueOnce(allResponsesQuery)
      .mockReturnValueOnce(manualPoolQuery)
      .mockReturnValueOnce(variableCoverageQuery);
    codingJobUnitRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([]));
    settingRepository.findOne.mockResolvedValue({ content: 'disabled' });
    jobDefinitionRepository.find.mockResolvedValue([]);

    await service.getCodingProgressOverview(5);
    await service.getVariableCoverageOverview(5);

    expect(allResponsesQuery.select).toHaveBeenCalledWith('COUNT(*)', 'statusTotal');
    expect(allResponsesQuery.getRawMany).not.toHaveBeenCalled();
    expectProductiveManualPoolExists(manualPoolQuery);
    expectProductiveManualPoolExists(variableCoverageQuery);
  });

  it('excludes covered source responses from case coverage while preserving status totals', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const intendedIncompleteStatus = statusStringToNumber('INTENDED_INCOMPLETE');

    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        responseId: '100',
        unitName: 'UnitA',
        variableId: 'derived-var',
        value: 'derived value',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus)
      },
      {
        responseId: '101',
        unitName: 'UnitA',
        variableId: 'base-var',
        value: 'base value',
        codeV2: null,
        statusV2: null,
        statusV1: String(intendedIncompleteStatus)
      },
      {
        responseId: '102',
        unitName: 'UnitA',
        variableId: 'standalone-var',
        value: 'standalone value',
        codeV2: null,
        statusV2: null,
        statusV1: String(intendedIncompleteStatus)
      }
    ]));
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([
        { responseId: '100' },
        { responseId: '101' },
        { responseId: '102' }
      ]))
      .mockReturnValueOnce(createQueryBuilder([
        { responseId: '100' },
        { responseId: '101' },
        { responseId: '102' }
      ]));
    settingRepository.findOne.mockResolvedValue({ content: 'disabled' });
    workspaceFilesService.getDerivedVariablesBySourceMap.mockResolvedValue(new Map([
      [getManualCodingScopeKey('UnitA', 'base-var'), new Set(['derived-var'])]
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['derived-var', 'base-var', 'standalone-var'])]
    ]));
    workspaceFilesService.getManualInstructionVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['base-var', 'standalone-var'])]
    ]));

    const result = await service.getCaseCoverageOverview(5);

    expect(result).toMatchObject({
      totalCasesToCode: 2,
      effectiveTotalCasesToCode: 2,
      casesInJobs: 2,
      effectiveCasesInJobs: 2,
      unassignedCases: 0,
      statusTotalCasesToCode: 3,
      coveredSourceVariableCount: 1,
      coveredSourceResponseCount: 1
    });
  });

  it('excludes covered source variables from variable coverage and reports the status-scope delta', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const intendedIncompleteStatus = statusStringToNumber('INTENDED_INCOMPLETE');

    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        unitName: 'UnitA',
        variableId: 'derived-var',
        statusV1: String(codingIncompleteStatus),
        caseCount: '2'
      },
      {
        unitName: 'UnitA',
        variableId: 'base-var',
        statusV1: String(intendedIncompleteStatus),
        caseCount: '2'
      },
      {
        unitName: 'UnitA',
        variableId: 'standalone-var',
        statusV1: String(intendedIncompleteStatus),
        caseCount: '1'
      }
    ]));
    jobDefinitionRepository.find.mockResolvedValue([
      {
        id: 20,
        status: 'approved',
        assigned_variables: [
          { unitName: 'UnitA', variableId: 'derived-var' },
          { unitName: 'UnitA', variableId: 'standalone-var' }
        ]
      }
    ]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([
        { unitName: 'UnitA', variableId: 'derived-var', casesInJobs: '2' },
        { unitName: 'UnitA', variableId: 'base-var', casesInJobs: '2' },
        { unitName: 'UnitA', variableId: 'standalone-var', casesInJobs: '1' }
      ]))
      .mockReturnValueOnce(createQueryBuilder([]));
    workspaceFilesService.getDerivedVariablesBySourceMap.mockResolvedValue(new Map([
      [getManualCodingScopeKey('UnitA', 'base-var'), new Set(['derived-var'])]
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['derived-var', 'base-var', 'standalone-var'])]
    ]));
    workspaceFilesService.getManualInstructionVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['base-var', 'standalone-var'])]
    ]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result).toMatchObject({
      totalVariables: 2,
      coveredVariables: 2,
      coveredByApproved: 2,
      missingVariables: 0,
      fullyAbgedeckteVariablen: 2,
      statusTotalVariables: 3,
      coveredSourceVariableCount: 1,
      coveredSourceResponseCount: 2
    });
    expect(result.variableCaseCounts).toEqual([
      { unitName: 'UnitA', variableId: 'derived-var', caseCount: 2 },
      { unitName: 'UnitA', variableId: 'standalone-var', caseCount: 1 }
    ]);
  });

  it('excludes intended-incomplete variables without manual instructions from variable coverage', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const intendedIncompleteStatus = statusStringToNumber('INTENDED_INCOMPLETE');

    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        unitName: 'UnitA',
        variableId: 'manual-var',
        statusV1: String(codingIncompleteStatus),
        caseCount: '3'
      },
      {
        unitName: 'UnitA',
        variableId: 'auto-intended-var',
        statusV1: String(intendedIncompleteStatus),
        caseCount: '5'
      }
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['manual-var', 'auto-intended-var'])]
    ]));
    workspaceFilesService.getManualInstructionVariableMap.mockResolvedValue(new Map());
    jobDefinitionRepository.find.mockResolvedValue([]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([]))
      .mockReturnValueOnce(createQueryBuilder([]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result.totalVariables).toBe(1);
    expect(result.missingVariables).toBe(1);
    expect(result.variableCaseCounts).toEqual([
      { unitName: 'UnitA', variableId: 'manual-var', caseCount: 3 }
    ]);
  });

  it('merges unit-name case variants into one covered variable', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        unitName: 'UnitA',
        variableId: 'manual-var',
        statusV1: String(codingIncompleteStatus),
        caseCount: '2'
      },
      {
        unitName: 'UNITA',
        variableId: 'manual-var',
        statusV1: String(codingIncompleteStatus),
        caseCount: '1'
      }
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['manual-var'])]
    ]));
    jobDefinitionRepository.find.mockResolvedValue([{
      id: 10,
      status: 'approved',
      assigned_variables: [{ unitName: 'unita', variableId: 'manual-var' }]
    }]);
    const casesInJobsQuery = createQueryBuilder([
      { unitName: 'UnitA', variableId: 'manual-var', casesInJobs: '2' },
      { unitName: 'UNITA', variableId: 'manual-var', casesInJobs: '1' }
    ]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(casesInJobsQuery)
      .mockReturnValueOnce(createQueryBuilder([]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result).toMatchObject({
      totalVariables: 1,
      coveredVariables: 1,
      fullyAbgedeckteVariablen: 1,
      statusTotalVariables: 1
    });
    expect(result.variableCaseCounts).toEqual([{
      unitName: 'UnitA',
      variableId: 'manual-var',
      caseCount: 3
    }]);
    expect(casesInJobsQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('variableCasesInJobsUnitName1'),
      expect.objectContaining({
        variableCasesInJobsUnitName0: 'UnitA',
        variableCasesInJobsUnitName1: 'UNITA'
      })
    );
  });

  it('excludes intended-incomplete variables without manual instructions from case coverage', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const intendedIncompleteStatus = statusStringToNumber('INTENDED_INCOMPLETE');
    const responses = [
      {
        responseId: '100',
        unitName: 'UnitA',
        variableId: 'manual-var',
        value: 'manual value',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus)
      },
      {
        responseId: '101',
        unitName: 'UnitA',
        variableId: 'auto-intended-var',
        value: 'auto intended value',
        codeV2: null,
        statusV2: null,
        statusV1: String(intendedIncompleteStatus)
      }
    ];

    responseRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder(responses))
      .mockReturnValueOnce(createQueryBuilder(responses));
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([]))
      .mockReturnValueOnce(createQueryBuilder([]));
    settingRepository.findOne.mockResolvedValue({ content: 'disabled' });
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['UNITA', new Set(['manual-var', 'auto-intended-var'])]
    ]));
    workspaceFilesService.getManualInstructionVariableMap.mockResolvedValue(new Map());

    const result = await service.getCaseCoverageOverview(5);

    expect(result).toMatchObject({
      totalCasesToCode: 1,
      effectiveTotalCasesToCode: 1,
      casesInJobs: 0,
      effectiveCasesInJobs: 0,
      unassignedCases: 1,
      effectiveUnassignedCases: 1,
      statusTotalCasesToCode: 2
    });
  });

  it('does not flag split definitions when their created jobs cover disjoint cases', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');

    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        unitName: 'MDB091',
        variableId: '01',
        statusV1: String(codingIncompleteStatus),
        caseCount: '7'
      }
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['MDB091', new Set(['01'])]
    ]));
    jobDefinitionRepository.find.mockResolvedValue([
      {
        id: 20,
        status: 'approved',
        assigned_variables: [{ unitName: 'MDB091', variableId: '01' }]
      },
      {
        id: 21,
        status: 'approved',
        assigned_variables: [{ unitName: 'MDB091', variableId: '01' }]
      }
    ]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([
        { unitName: 'MDB091', variableId: '01', casesInJobs: '7' }
      ]))
      .mockReturnValueOnce(createQueryBuilder([
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '100',
          definitionId: '20',
          definitionStatus: 'approved'
        },
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '101',
          definitionId: '20',
          definitionStatus: 'approved'
        },
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '102',
          definitionId: '21',
          definitionStatus: 'approved'
        },
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '103',
          definitionId: '21',
          definitionStatus: 'approved'
        },
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '103',
          definitionId: '21',
          definitionStatus: 'approved'
        }
      ]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result.conflictedVariables).toBe(0);
    expect(result.coverageByStatus.conflicted).toEqual([]);
    expect(result.fullyAbgedeckteVariablen).toBe(1);
  });

  it('classifies fully, partially, and missing variable coverage separately', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');

    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        unitName: 'FULL_UNIT',
        variableId: '01',
        statusV1: String(codingIncompleteStatus),
        caseCount: '3'
      },
      {
        unitName: 'PARTIAL_UNIT',
        variableId: '01',
        statusV1: String(codingIncompleteStatus),
        caseCount: '3'
      },
      {
        unitName: 'MISSING_UNIT',
        variableId: '01',
        statusV1: String(codingIncompleteStatus),
        caseCount: '2'
      }
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['FULL_UNIT', new Set(['01'])],
      ['PARTIAL_UNIT', new Set(['01'])],
      ['MISSING_UNIT', new Set(['01'])]
    ]));
    jobDefinitionRepository.find.mockResolvedValue([
      {
        id: 30,
        status: 'approved',
        assigned_variables: [{ unitName: 'FULL_UNIT', variableId: '01' }]
      },
      {
        id: 31,
        status: 'pending_review',
        assigned_variables: [{ unitName: 'PARTIAL_UNIT', variableId: '01' }]
      }
    ]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([
        { unitName: 'FULL_UNIT', variableId: '01', casesInJobs: '3' },
        { unitName: 'PARTIAL_UNIT', variableId: '01', casesInJobs: '1' }
      ]))
      .mockReturnValueOnce(createQueryBuilder([]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result.totalVariables).toBe(3);
    expect(result.coveredVariables).toBe(2);
    expect(result.missingVariables).toBe(1);
    expect(result.fullyAbgedeckteVariablen).toBe(1);
    expect(result.partiallyAbgedeckteVariablen).toBe(1);
    expect(result.conflictedVariables).toBe(0);
    expect(result.coveragePercentage).toBeCloseTo(66.67, 2);
    expect(result.coverageByStatus.approved).toEqual(['FULL_UNIT:01']);
    expect(result.coverageByStatus.pending_review).toEqual(['PARTIAL_UNIT:01']);
    expect(result.coverageByStatus.conflicted).toEqual([]);
  });

  it('classifies active duplicate-aggregated variable coverage on effective cases', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');

    settingRepository.findOne.mockImplementation(async ({ where }: { where: { key: string } }) => {
      if (where.key === 'workspace-5-duplicate-aggregation-threshold') {
        return { content: '2' };
      }

      if (where.key === 'workspace-5-response-matching-mode') {
        return { content: JSON.stringify({ flags: ['IGNORE_CASE', 'IGNORE_WHITESPACE'] }) };
      }

      return null;
    });
    const incompleteVariablesQuery = createQueryBuilder([
      {
        unitName: 'AGG_UNIT',
        variableId: '01',
        statusV1: String(codingIncompleteStatus),
        caseCount: '3'
      }
    ]);
    const activeResponsesQuery = createQueryBuilder([
      {
        responseId: '100',
        unitName: 'AGG_UNIT',
        variableId: '01',
        value: 'Same answer',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus),
        bookletName: 'BookletA',
        personLogin: 'login-1',
        personCode: 'code-1',
        personGroup: 'group-1'
      },
      {
        responseId: '101',
        unitName: 'AGG_UNIT',
        variableId: '01',
        value: 'sameanswer',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus),
        bookletName: 'BookletA',
        personLogin: 'login-2',
        personCode: 'code-2',
        personGroup: 'group-1'
      },
      {
        responseId: '102',
        unitName: 'AGG_UNIT',
        variableId: '01',
        value: ' SAME ANSWER ',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus),
        bookletName: 'BookletA',
        personLogin: 'login-3',
        personCode: 'code-3',
        personGroup: 'group-1'
      }
    ]);
    const unitNamesQuery = createQueryBuilder([
      { unitName: 'AGG_UNIT', variableId: '01' }
    ]);
    const completedPeersQuery = createQueryBuilder([]);
    responseRepository.createQueryBuilder
      .mockReturnValueOnce(incompleteVariablesQuery)
      .mockReturnValueOnce(activeResponsesQuery)
      .mockReturnValueOnce(unitNamesQuery)
      .mockReturnValueOnce(completedPeersQuery);
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['AGG_UNIT', new Set(['01'])]
    ]));
    jobDefinitionRepository.find.mockResolvedValue([
      {
        id: 40,
        status: 'approved',
        assigned_variables: [{ unitName: 'AGG_UNIT', variableId: '01' }]
      }
    ]);
    const assignedResponseIdsQuery = createQueryBuilder([{ responseId: '100' }]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(assignedResponseIdsQuery)
      .mockReturnValueOnce(createQueryBuilder([]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result.totalVariables).toBe(1);
    expect(result.coveredVariables).toBe(1);
    expect(result.fullyAbgedeckteVariablen).toBe(1);
    expect(result.partiallyAbgedeckteVariablen).toBe(0);
    expect(result.variableCaseCounts).toEqual([
      { unitName: 'AGG_UNIT', variableId: '01', caseCount: 3 }
    ]);
    expect(assignedResponseIdsQuery.andWhere).toHaveBeenCalledWith(
      'cju.response_id IN (:...responseIds)',
      { responseIds: [100, 101, 102] }
    );
  });

  it('keeps an open response covered after its assigned aggregation sibling completed', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');
    const codingCompleteStatus = statusStringToNumber('CODING_COMPLETE');

    settingRepository.findOne.mockImplementation(async ({ where }: { where: { key: string } }) => {
      if (where.key === 'workspace-5-duplicate-aggregation-threshold') {
        return { content: '2' };
      }

      if (where.key === 'workspace-5-response-matching-mode') {
        return { content: JSON.stringify({ flags: ['IGNORE_CASE', 'IGNORE_WHITESPACE'] }) };
      }

      return null;
    });
    const incompleteVariablesQuery = createQueryBuilder([
      {
        unitName: 'AGG_UNIT',
        variableId: '01',
        statusV1: String(codingIncompleteStatus),
        caseCount: '1'
      }
    ]);
    const variableResponsesQuery = createQueryBuilder([
      {
        responseId: '100',
        unitName: 'AGG_UNIT',
        variableId: '01',
        value: 'Same answer',
        codeV2: null,
        statusV2: null,
        statusV1: String(codingIncompleteStatus),
        bookletName: 'BookletA',
        personLogin: 'login-1',
        personCode: 'code-1',
        personGroup: 'group-1'
      }
    ]);
    const completedPeersQuery = createQueryBuilder([
      {
        responseId: '103',
        unitName: 'agg_unit',
        variableId: '01',
        value: ' sameanswer ',
        codeV2: '1',
        statusV2: String(codingCompleteStatus),
        statusV1: String(codingIncompleteStatus),
        bookletName: 'BookletA',
        personLogin: 'login-4',
        personCode: 'code-4',
        personGroup: 'group-1'
      }
    ]);
    const peerValueQuery = createQueryBuilder([
      { unitName: 'AGG_UNIT', variableId: '01', value: 'Same answer' },
      { unitName: 'agg_unit', variableId: '01', value: ' sameanswer ' }
    ]);
    responseRepository.createQueryBuilder
      .mockReturnValueOnce(incompleteVariablesQuery)
      .mockReturnValueOnce(variableResponsesQuery)
      .mockReturnValueOnce(peerValueQuery)
      .mockReturnValueOnce(completedPeersQuery);
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['AGG_UNIT', new Set(['01'])]
    ]));
    jobDefinitionRepository.find.mockResolvedValue([
      {
        id: 40,
        status: 'approved',
        assigned_variables: [{ unitName: 'AGG_UNIT', variableId: '01' }]
      }
    ]);
    const assignedResponseIdsQuery = createQueryBuilder([{ responseId: '103' }]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(assignedResponseIdsQuery)
      .mockReturnValueOnce(createQueryBuilder([]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result.totalVariables).toBe(1);
    expect(result.coveredVariables).toBe(1);
    expect(result.fullyAbgedeckteVariablen).toBe(1);
    expect(result.partiallyAbgedeckteVariablen).toBe(0);
    expect(result.variableCaseCounts).toEqual([
      { unitName: 'AGG_UNIT', variableId: '01', caseCount: 1 }
    ]);
    expect(variableResponsesQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('unit.name = :variableCoverageResponsesUnitName0'),
      expect.objectContaining({
        variableCoverageResponsesUnitName0: 'AGG_UNIT',
        variableCoverageResponsesVariableId0: '01'
      })
    );
    expect(variableResponsesQuery.andWhere).toHaveBeenCalledWith(
      '(response.status_v2 IS NULL OR response.status_v2 != :completedV2Status)',
      { completedV2Status: codingCompleteStatus }
    );
    expect(completedPeersQuery.andWhere).toHaveBeenCalledWith(
      'response.status_v2 = :completedV2Status',
      { completedV2Status: codingCompleteStatus }
    );
    expect(completedPeersQuery.andWhere).toHaveBeenCalledWith(
      '(response.code_v2 IS NULL OR (response.code_v2 != :aggregatedCode AND response.code_v2 != :defaultMirCode))',
      {
        aggregatedCode: -111,
        defaultMirCode: expect.any(Number)
      }
    );
    const peerLookupCondition = completedPeersQuery.andWhere.mock.calls.find(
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
    expect(peerValueQuery.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('aggregation_peer_variable'),
      {
        aggregationPeerVariables: JSON.stringify([
          { unitName: 'AGG_UNIT', variableId: '01' }
        ])
      }
    );
    expect(assignedResponseIdsQuery.andWhere).toHaveBeenCalledWith(
      'cju.response_id IN (:...responseIds)',
      { responseIds: [100, 103] }
    );
  });

  it('flags variables when the same response is assigned through multiple job definitions', async () => {
    const codingIncompleteStatus = statusStringToNumber('CODING_INCOMPLETE');

    responseRepository.createQueryBuilder.mockReturnValue(createQueryBuilder([
      {
        unitName: 'MDB091',
        variableId: '01',
        statusV1: String(codingIncompleteStatus),
        caseCount: '2'
      }
    ]));
    workspaceFilesService.getUnitVariableMap.mockResolvedValue(new Map([
      ['MDB091', new Set(['01'])]
    ]));
    jobDefinitionRepository.find.mockResolvedValue([
      {
        id: 20,
        status: 'approved',
        assigned_variables: [{ unitName: 'MDB091', variableId: '01' }]
      },
      {
        id: 21,
        status: 'approved',
        assigned_variables: [{ unitName: 'MDB091', variableId: '01' }]
      }
    ]);
    codingJobUnitRepository.createQueryBuilder
      .mockReturnValueOnce(createQueryBuilder([
        { unitName: 'MDB091', variableId: '01', casesInJobs: '2' }
      ]))
      .mockReturnValueOnce(createQueryBuilder([
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '100',
          definitionId: '20',
          definitionStatus: 'approved'
        },
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '100',
          definitionId: '21',
          definitionStatus: 'approved'
        },
        {
          unitName: 'MDB091',
          variableId: '01',
          responseId: '101',
          definitionId: '21',
          definitionStatus: 'approved'
        }
      ]));

    const result = await service.getVariableCoverageOverview(5);

    expect(result.conflictedVariables).toBe(1);
    expect(result.coverageByStatus.conflicted).toEqual([
      {
        variableKey: 'MDB091:01',
        conflictingDefinitions: [
          { id: 20, status: 'approved' },
          { id: 21, status: 'approved' }
        ]
      }
    ]);
  });
});
