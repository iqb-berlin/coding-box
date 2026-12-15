import { createJobFixture, createQueryBuilder } from './coding-job-service-test.factory';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import { ResponseEntity } from '../../entities/response.entity';

describe('CodingJobService replay and bundle targets', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('builds a replay session from one visible-unit scan without peer lookup', async () => {
    const {
      fixture, service, codingJobRepository, codingJobVariableBundleRepository, codingJobUnitRepository, fileUploadRepository, codingFileCacheService, mockCodingScheme
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobVariableBundleRepository, codingJobUnitRepository, codingFileCacheService
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobVariableBundleRepository, codingJobUnitRepository, codingFileCacheService
    } = createJobFixture();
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
    const { fixture } = createJobFixture();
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

  it.each([0, 7])('keeps manual bundle code %i authoritative over a response result', code => {
    const { fixture } = createJobFixture();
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
      code,
      score: 2,
      is_open: false
    } as CodingJobUnit)).toEqual({
      status: 'manual-coded',
      code,
      score: 2,
      source: 'manual'
    });
  });

  it('builds response targets only from the bundle assigned to each case', () => {
    const { fixture } = createJobFixture();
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
      is_autocoder_generated: true, status_v1: 5, code_v1: 0, score_v1: 0
    }, 'auto-coded'],
    [{ is_autocoder_generated: true, status_v1: 8, code_v1: null }, 'not-coded'],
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
    const { fixture } = createJobFixture();
    const replay = fixture.replay as unknown as {
      getCodingJobBundleVariableStatus: (response: unknown, unit: undefined, ids: number[]) => { status: string };
    };
    expect(replay.getCodingJobBundleVariableStatus(row, undefined, [4]).status).toBe(status);
  });

  it.each([
    {
      is_autocoder_generated: false, status_v1: null, code_v1: null, score_v1: null
    },
    {
      is_autocoder_generated: true, status_v1: 8, code_v1: null, score_v1: null
    },
    {
      is_autocoder_generated: true, status_v1: 12, code_v1: 0, score_v1: 0
    }
  ])('keeps the assigned variable open alongside prepared bundle results for %j', async openResponse => {
    const {
      service, codingJobRepository, codingJobVariableBundleRepository, codingJobUnitRepository, variableBundleRepository, responseRepository, codingFileCacheService
    } = createJobFixture();
    const openUnit = {
      response_id: 99,
      aggregated_bundle_response_ids: [98, 103],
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
      ...[
        { id: 103, variableid: 'AGG', value: 'identical' },
        { id: 104, variableid: 'EMPTY', value: '' },
        { id: 105, variableid: 'OTHER', value: 'identical' },
        { id: 98, variableid: 'VAR_A', value: 'identical' },
        { id: 97, variableid: 'AGG', value: '' }
      ].map(response => ({
        ...response,
        status_v1: response.value ? 8 : 2,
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
        ...openResponse,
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
        code: null,
        score: null,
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
