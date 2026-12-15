import { createJobFixture, createQueryBuilder } from './coding-job-service-test.factory';
import { ResponseMatchingFlag } from './coding-job.service';
import { statusStringToNumber } from '../../utils/response-status-converter';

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

describe('CodingJobService response selection and aggregation', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('builds response queries for coding job variables and bundles', async () => {
    const {
      service, codingJobRepository, codingJobVariableRepository, codingJobVariableBundleRepository, responseRepository
    } = createJobFixture();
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

  it('loads completed aggregation peers only for normalized active response values', async () => {
    const { service, responseRepository } = createJobFixture();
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
    const { service, responseRepository } = createJobFixture();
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

  it('does not include DERIVE_ERROR responses when saving coding-job units', async () => {
    const {
      service, codingJobRepository, codingJobVariableRepository, codingJobVariableBundleRepository, responseRepository
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobVariableRepository, codingJobVariableBundleRepository, codingJobUnitRepository, responseRepository
    } = createJobFixture();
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

  it('returns no coding-job responses when no variables are assigned', async () => {
    const { service, codingJobVariableRepository, codingJobVariableBundleRepository } = createJobFixture();
    codingJobVariableRepository.find.mockResolvedValue([]);
    codingJobVariableBundleRepository.find.mockResolvedValue([]);

    await expect(service.getResponsesForCodingJob(1)).resolves.toEqual([]);
  });

  it('normalizes and aggregates response values according to matching flags', () => {
    const { service } = createJobFixture();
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
    const { service, settingRepository } = createJobFixture();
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
    const { service, settingRepository } = createJobFixture();
    settingRepository.findOne
      .mockResolvedValueOnce({
        content: JSON.stringify({ flags: [ResponseMatchingFlag.IGNORE_CASE] })
      })
      .mockResolvedValueOnce({ content: 'disabled' });

    await expect(service.getResponseMatchingMode(3)).resolves.toEqual([
      ResponseMatchingFlag.NO_AGGREGATION
    ]);
  });
});
