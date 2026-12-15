import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { createJobFixture, createQueryBuilder, createRepo } from './coding-job-service-test.factory';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import WorkspaceUser from '../../entities/workspace_user.entity';
import Workspace from '../../entities/workspace.entity';
import { MissingsProfile } from '../../entities/missings-profile.entity';
import { UsersService } from '../users/users.service';
import { MissingsProfilesService } from './missings-profiles.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { JournalService } from '../shared/journal.service';

describe('CodingJobService status changes', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('rejects unsupported status changes away from completed coding jobs', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
    } = createJobFixture();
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
      const {
        service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
      } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, connection
    } = createJobFixture();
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
    const { service, codingJobRepository, codingJobCoderRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'pending' });
    codingJobCoderRepository.count.mockResolvedValueOnce(0);
    jest.mocked(JournalService.recordEventInTransaction).mockClear();

    await expect(service.startCodingJob(1, 3, 7)).rejects.toBeInstanceOf(ForbiddenException);

    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(JournalService.recordEventInTransaction).not.toHaveBeenCalled();
  });

  it('takes the workspace mutation lock before reopening a completed job', async () => {
    const { service, codingJobRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'completed' });

    await expect(service.startCodingJob(1, 3, 7)).resolves.toMatchObject({ status: 'active' });

    const manager = jest.mocked(JournalService.recordEventInTransaction).mock.lastCall?.[0];
    expect(manager?.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock($1::int, $2::int)', [expect.any(Number), 3]);
  });

  it('pauses active coding jobs through the coder action', async () => {
    const { service, codingJobRepository } = createJobFixture();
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
    const { service, codingJobRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'active' });
    jest.mocked(JournalService.recordEventInTransaction).mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(service.pauseCodingJob(1, 3, 7)).rejects.toThrow('audit unavailable');
  });

  it('leaves completed coding jobs unchanged when a pause arrives late', async () => {
    const { service, codingJobRepository } = createJobFixture();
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
    const { service, codingJobRepository } = createJobFixture();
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
    const { service, codingJobRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue(null);

    await expect(service.pauseCodingJob(1, 3, 7)).rejects.toBeInstanceOf(
      NotFoundException
    );
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it.each(['review', 'results_applied'])('does not restart a protected %s job', async status => {
    const { fixture, service, codingJobRepository } = createJobFixture();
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
    const { fixture, service, codingJobRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'active' });
    jest.spyOn(fixture.query, 'getCodingJobProgress').mockResolvedValue({ total: 1, coded: 1, open: 0 } as never);
    await expect(service.restartCodingJobWithOpenUnits(1, 3)).rejects.toThrow('without open units');
    expect(codingJobRepository.save).not.toHaveBeenCalled();
  });

  it('restarts an active job with open units using the same transaction', async () => {
    const { fixture, service, codingJobRepository } = createJobFixture();
    codingJobRepository.findOne.mockResolvedValue({ id: 1, workspace_id: 3, status: 'active' });
    const progress = jest.spyOn(fixture.query, 'getCodingJobProgress')
      .mockResolvedValue({ total: 1, coded: 0, open: 1 } as never);
    await expect(service.restartCodingJobWithOpenUnits(1, 3)).resolves.toMatchObject({ status: 'open' });
    expect(progress).toHaveBeenCalledWith(1, expect.any(Object));
  });

  it.each(['review', 'results_applied'])('preserves a %s status when a pause arrives late', async status => {
    const { service, codingJobRepository } = createJobFixture();
    const job = { id: 1, workspace_id: 3, status };
    codingJobRepository.findOne.mockResolvedValue(job);
    await expect(service.pauseCodingJob(1, 3, 7)).resolves.toBe(job);
    expect(codingJobRepository.save).not.toHaveBeenCalled();
    expect(codingJobRepository.findOne).toHaveBeenCalledWith({
      where: { id: 1, workspace_id: 3 }, lock: { mode: 'pessimistic_write' }
    });
  });

  it('validates updated coders before saving job fields or deleting existing assignments', async () => {
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository, usersService
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
    } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
    } = createJobFixture();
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
      const {
        service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
      } = createJobFixture();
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
    const { service, codingJobRepository } = createJobFixture();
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
    const {
      service, codingJobRepository, codingJobCoderRepository, codingJobVariableRepository, codingJobVariableBundleRepository, variableBundleRepository
    } = createJobFixture();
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
    const { service, connection } = createJobFixture();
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
});
