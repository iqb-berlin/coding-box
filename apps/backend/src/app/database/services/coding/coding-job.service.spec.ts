import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createJobFixture, createQueryBuilder, createRepo } from './coding-job-service-test.factory';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { JobDefinition } from '../../entities/job-definition.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { statusStringToNumber } from '../../utils/response-status-converter';

describe('CodingJobService access and assignments', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('allows assigned coder access only when coding capability is active', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, usersService
    } = createJobFixture();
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
    const { fixture, codingJobUnitRepository, responseRepository } = createJobFixture();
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
    const { service, codingJobCoderRepository, usersService } = createJobFixture();
    await expect(
      service.assignCoders(12, [5, 5], undefined, 7)
    ).rejects.toThrow(BadRequestException);

    expect(usersService.assertUsersCanCodeInWorkspace).not.toHaveBeenCalled();
    expect(codingJobCoderRepository.delete).not.toHaveBeenCalled();
    expect(codingJobCoderRepository.save).not.toHaveBeenCalled();
  });

  it('rejects DERIVE_ERROR manual coding opt-ins when the workspace setting is disabled', async () => {
    const { service, settingRepository } = createJobFixture();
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
    const { service, settingRepository } = createJobFixture();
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
    const { fixture, service, settingRepository } = createJobFixture();
    settingRepository.findOne.mockResolvedValue(null);
    jest.spyOn(fixture.aggregation, 'getResponseMatchingMode').mockResolvedValue([]);
    jest.spyOn(fixture.aggregation, 'getAggregationThreshold').mockResolvedValue(null);
    jest.spyOn(fixture.responses, 'getAssignedResponseIdsForVariables').mockResolvedValue(new Set());
    jest.spyOn(fixture.responses, 'getSlimResponsesForVariableCoverage').mockResolvedValue([{
      id: 1,
      unitName: 'UNIT',
      variableid: 'VAR',
      statusV1: statusStringToNumber('DERIVE_ERROR'),
      unitAlias: null,
      value: 'A',
      bookletName: 'B',
      personLogin: 'P',
      personCode: '1',
      personGroup: 'G'
    }]);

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
    ).resolves.toEqual(new Map([['existing-definition', new Map([['UNIT::VAR', 1]])]]));

    expect(settingRepository.findOne).not.toHaveBeenCalled();
  });

  it('rejects missings profile changes after coding work exists', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, codingJobUnitRepository, variableBundleRepository, missingsProfilesService
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, codingJobUnitRepository, variableBundleRepository, coderTrainingDiscussionResultRepository
    } = createJobFixture();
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

  it('rejects assigned coder access when coding capability was revoked', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, usersService
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    usersService.canUserCodeInWorkspace.mockResolvedValueOnce(false);

    await expect(
      service.assertUserCanAccessCodingJob(12, 7, 5)
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(usersService.canUserCodeInWorkspace).toHaveBeenCalledWith(5, 7);
    expect(codingJobCoderRepository.count).not.toHaveBeenCalled();
  });

  it('keeps manager access independent from coding capability for management actions', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, usersService
    } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 12, workspace_id: 7 });
    usersService.getUserAccessLevel.mockResolvedValueOnce(2);

    await expect(
      service.assertUserCanAccessCodingJob(12, 7, 5)
    ).resolves.toBeUndefined();

    expect(usersService.canUserCodeInWorkspace).not.toHaveBeenCalled();
    expect(codingJobCoderRepository.count).not.toHaveBeenCalled();
  });

  it('requires coding capability for coding actions even when the user has manager access', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, usersService
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, usersService
    } = createJobFixture();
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

  it('does not persist jobDefinitionId from direct coding job creates', async () => {
    const { service, codingJobRepository, cacheService } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, codingJobUnitRepository, jobDefinitionRepository, variableBundleRepository, responseRepository, connection, missingsProfilesService
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
    } = createJobFixture();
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
    const { service, codingJobRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue(null);

    await expect(service.getCodingJob(99, 3)).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('creates, updates and deletes direct assignments', async () => {
    const { service, codingJobRepository, codingJobCoderRepository } = createJobFixture();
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
    const {
      service, codingJobCoderRepository, codingJobUnitRepository, usersService
    } = createJobFixture();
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
    const { service } = createJobFixture();
    await expect(service.transferCodingCases(3, 1, 1)).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('rejects transfer when target user is not enabled as coder', async () => {
    const { service, connection, usersService } = createJobFixture();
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
    const { service, codingJobCoderRepository } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository
    } = createJobFixture();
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
});
