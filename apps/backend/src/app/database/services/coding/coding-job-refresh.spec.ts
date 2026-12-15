import { BadRequestException } from '@nestjs/common';
import { createJobFixture, createQueryBuilder, createRepo } from './coding-job-service-test.factory';
import { ResponseMatchingFlag } from './coding-job.service';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';

describe('CodingJobService distribution and refresh', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('sets variable bundle ids on distributed bundle job units', async () => {
    const {
      fixture, codingJobRepository, codingJobCoderRepository, codingJobVariableBundleRepository, codingJobUnitRepository, variableBundleRepository
    } = createJobFixture();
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
    const {
      fixture, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobUnitRepository
    } = createJobFixture();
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

  it('counts task deltas for retained cases in job definition refresh previews', async () => {
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository
    } = createJobFixture();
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
    const { fixture, codingJobUnitRepository } = createJobFixture();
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
    const { fixture, service, settingRepository } = createJobFixture();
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
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository
    } = createJobFixture();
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
    const {
      fixture, service, codingJobRepository, codingJobUnitRepository
    } = createJobFixture();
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
    const { fixture, service, connection } = createJobFixture();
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
    const { fixture, service, connection } = createJobFixture();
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
});
