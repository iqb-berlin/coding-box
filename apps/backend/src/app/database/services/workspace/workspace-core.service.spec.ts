import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminWorkspaceNotFoundException } from '../../../exceptions/admin-workspace-not-found.exception';
import Workspace from '../../entities/workspace.entity';
import WorkspaceUser from '../../entities/workspace_user.entity';
import { WorkspaceCoreService } from './workspace-core.service';
import { JournalService } from '../shared/journal.service';
import { ItemMatrixDiagnosticsArchive } from '../coding/item-matrix-diagnostics-archive';

const createRepo = () => ({
  find: jest.fn(),
  findAndCount: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn(value => ({ id: 9, ...value })),
  save: jest.fn(value => Promise.resolve({ id: 9, ...value }))
});

describe('WorkspaceCoreService', () => {
  let repo: ReturnType<typeof createRepo>;
  let cacheService: { delete: jest.Mock; deleteByPattern: jest.Mock; incr: jest.Mock };
  let workspaceTestResultsService: { invalidateWorkspaceStatsCache: jest.Mock };
  let queryRunner: {
    connect: jest.Mock;
    startTransaction: jest.Mock;
    commitTransaction: jest.Mock;
    rollbackTransaction: jest.Mock;
    release: jest.Mock;
    query: jest.Mock;
    manager: { delete: jest.Mock; findOne: jest.Mock; save: jest.Mock };
  };
  let managerSave: jest.Mock;
  let service: WorkspaceCoreService;
  let archiveCleanup: jest.SpyInstance;

  beforeEach(() => {
    archiveCleanup = jest.spyOn(ItemMatrixDiagnosticsArchive.prototype, 'removeWorkspace').mockResolvedValue(undefined);
    jest.spyOn(JournalService, 'recordEventInTransaction').mockResolvedValue({} as never);
    repo = createRepo();
    cacheService = {
      delete: jest.fn(),
      deleteByPattern: jest.fn(),
      incr: jest.fn().mockResolvedValue(1)
    };
    workspaceTestResultsService = { invalidateWorkspaceStatsCache: jest.fn() };
    queryRunner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('pg_try_advisory_lock')) {
          return [{ locked: true }];
        }
        return [];
      }),
      manager: {
        delete: jest.fn().mockResolvedValue({ affected: 1 }),
        findOne: jest.fn(),
        save: jest.fn().mockResolvedValue(undefined)
      }
    };
    managerSave = jest.fn((entity: unknown, value: object) => {
      if (entity === Workspace) {
        return Promise.resolve({ id: 9, ...value });
      }
      return Promise.resolve(value);
    });
    service = new WorkspaceCoreService(
      repo as never,
      {
        createQueryRunner: () => queryRunner,
        transaction: (callback: (manager: { save: jest.Mock }) => Promise<unknown>) => callback({ save: managerSave })
      } as never,
      cacheService as never,
      workspaceTestResultsService as never,
      { prepare: jest.fn().mockResolvedValue({ jobs: [], packageNames: [] }), cleanup: jest.fn() } as never
    );
    jest.spyOn((service as unknown as { logger: { log: jest.Mock; warn: jest.Mock; error: jest.Mock } }).logger, 'log').mockImplementation(jest.fn());
    jest.spyOn((service as unknown as { logger: { log: jest.Mock; warn: jest.Mock; error: jest.Mock } }).logger, 'warn').mockImplementation(jest.fn());
    jest.spyOn((service as unknown as { logger: { log: jest.Mock; warn: jest.Mock; error: jest.Mock } }).logger, 'error').mockImplementation(jest.fn());
  });

  afterEach(() => archiveCleanup.mockRestore());

  it('lists and loads workspaces', async () => {
    repo.findAndCount.mockResolvedValueOnce([[{ id: 1, name: 'A' }], 1]);
    repo.find.mockResolvedValueOnce([{ id: 2, name: 'B' }]);
    repo.findOne.mockResolvedValueOnce({ id: 1, name: 'A', settings: { ignoredUnits: ['U'] } });

    await expect(service.findAll({ page: 0, limit: 50000 })).resolves.toEqual([[{ id: 1, name: 'A' }], 1]);
    await expect(service.findAll()).resolves.toEqual([[{ id: 2, name: 'B' }], 1]);
    await expect(service.findOne(1)).resolves.toEqual({ id: 1, name: 'A', settings: { ignoredUnits: ['U'] } });
  });

  it('returns empty settings for a legacy workspace without settings', async () => {
    repo.findOne.mockResolvedValue({ id: 1, name: 'A', settings: null });
    await expect(service.findOne(1)).resolves.toEqual({ id: 1, name: 'A', settings: {} });
  });

  it('throws when a workspace is missing', async () => {
    repo.findOne.mockResolvedValue(null);

    await expect(service.findOne(99)).rejects.toBeInstanceOf(AdminWorkspaceNotFoundException);
  });

  it('does not persist a supplied workspace ID or entity relations during creation', async () => {
    await service.create({ name: 'New', id: 99, users: [{ userId: 88 }] } as never, 5);
    expect(repo.create).toHaveBeenCalledWith({ name: 'New', settings: undefined });
    expect(managerSave).toHaveBeenCalledWith(WorkspaceUser, {
      workspaceId: 9, userId: 5, accessLevel: 3, canCode: false
    });
  });

  it('creates, patches and removes workspaces', async () => {
    queryRunner.manager.findOne.mockResolvedValueOnce({
      id: 1,
      name: 'Old',
      settings: {}
    });

    await expect(service.create({ name: 'New' } as never, 5)).resolves.toBe(9);
    expect(managerSave).toHaveBeenCalledWith(WorkspaceUser, {
      workspaceId: 9,
      userId: 5,
      accessLevel: 3,
      canCode: false
    });
    await expect(service.patch({ id: 1, name: 'Patched', settings: { a: true } } as never)).resolves.toBeUndefined();
    expect(queryRunner.manager.save).toHaveBeenCalledWith(
      Workspace,
      { id: 1, name: 'Patched', settings: { a: true } }
    );
    expect(cacheService.delete).toHaveBeenCalled();
    expect(workspaceTestResultsService.invalidateWorkspaceStatsCache).toHaveBeenCalledWith(1);
    await expect(service.remove([])).resolves.toBeUndefined();
    expect(archiveCleanup).not.toHaveBeenCalled();
    await expect(service.remove([1])).resolves.toBeUndefined();
    expect(archiveCleanup).toHaveBeenCalledWith(1);
    expect(archiveCleanup.mock.invocationCallOrder[0]).toBeGreaterThan(queryRunner.commitTransaction.mock.invocationCallOrder.slice(-1)[0]);
    expect(queryRunner.commitTransaction).toHaveBeenCalled();
    expect(queryRunner.release).toHaveBeenCalled();
  });

  it('rejects workspace creation without a valid creator user id', async () => {
    await expect(service.create({ name: 'New' } as never, 0)).rejects.toBeInstanceOf(BadRequestException);
    expect(managerSave).not.toHaveBeenCalled();
  });

  it('rolls back failed removals', async () => {
    queryRunner.manager.delete.mockRejectedValueOnce(new Error('db down'));

    await expect(service.remove([1])).rejects.toThrow('db down');
    expect(archiveCleanup).not.toHaveBeenCalled();
    expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
    expect(queryRunner.release).toHaveBeenCalled();
  });

  it('gets and sets ignored units and settings', async () => {
    jest.spyOn(service, 'findOne')
      .mockResolvedValueOnce({ id: 1, name: 'A', settings: { ignoredUnits: ['U1'] } } as never)
      .mockResolvedValueOnce({ id: 1, name: 'A', settings: { theme: 'dark' } } as never);
    queryRunner.manager.findOne
      .mockResolvedValueOnce({ id: 1, settings: {} })
      .mockResolvedValueOnce({ id: 1, settings: { a: true } })
      .mockResolvedValueOnce(null);

    await expect(service.getIgnoredUnits(1)).resolves.toEqual(['U1']);
    await expect(service.setIgnoredUnits(1, ['U2'])).resolves.toBeUndefined();
    await expect(service.getWorkspaceSettings(1)).resolves.toEqual({ theme: 'dark' });
    await expect(service.setWorkspaceSettings(1, { b: true } as never)).resolves.toBeUndefined();
    await expect(service.setWorkspaceSettings(99, { b: true } as never)).rejects.toBeInstanceOf(AdminWorkspaceNotFoundException);
    expect(workspaceTestResultsService.invalidateWorkspaceStatsCache).toHaveBeenCalledWith(1);
    expect(cacheService.delete).toHaveBeenCalledWith('coding-statistics:schema-v5:1:v1');
    expect(cacheService.delete).toHaveBeenCalledWith('coding-statistics:schema-v5:1:v2');
    expect(cacheService.delete).toHaveBeenCalledWith('coding-statistics:schema-v5:1:v3');
    expect(cacheService.delete).toHaveBeenCalledWith('coding-statistics:schema-v4:1:v1');
    expect(cacheService.delete).toHaveBeenCalledWith('coding-statistics:schema-v4:1:v2');
    expect(cacheService.delete).toHaveBeenCalledWith('coding-statistics:schema-v4:1:v3');
    expect(cacheService.incr).toHaveBeenCalledWith('coding_incomplete_variables_version:1');
    expect(cacheService.delete).toHaveBeenCalledWith('coding_incomplete_variables_v9:1');
    expect(cacheService.delete).toHaveBeenCalledWith('coding_incomplete_variables_scope_v2:1');
    expect(cacheService.delete).toHaveBeenCalledWith('flat_response_filter_options:version:1');
    expect(cacheService.deleteByPattern).toHaveBeenCalledWith('response-analysis:1_*');
    expect(cacheService.deleteByPattern).toHaveBeenCalledWith('responses:1:*');
    expect(cacheService.deleteByPattern).toHaveBeenCalledWith('flat_response_filter_options:1:*');
  });

  it('audits settings before cache invalidation without persisting their contents', async () => {
    queryRunner.manager.findOne.mockResolvedValue({ id: 3, settings: {} });
    jest.mocked(JournalService.recordEventInTransaction).mockClear();
    await service.setWorkspaceSettings(3, { ignoredUnits: ['sensitive-unit'] }, 7);
    expect(JournalService.recordEventInTransaction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      workspaceId: 3, actorUserId: 7, eventType: 'WORKSPACE_SETTINGS_CHANGED', details: { changedKeys: ['ignoredUnits'] }
    }));
    expect(JSON.stringify(jest.mocked(JournalService.recordEventInTransaction).mock.calls)).not.toContain('sensitive-unit');
    expect(jest.mocked(JournalService.recordEventInTransaction).mock.invocationCallOrder[0]).toBeLessThan(cacheService.delete.mock.invocationCallOrder[0]);
  });

  it('unlocks Autocoder input before invalidating exclusion caches', async () => {
    const callOrder: string[] = [];
    queryRunner.manager.findOne.mockResolvedValueOnce({ id: 1, settings: {} });
    queryRunner.manager.save.mockImplementationOnce(async () => { callOrder.push('save'); });
    queryRunner.query.mockImplementation(async (sql: string) => {
      callOrder.push(sql.includes('pg_advisory_unlock') ? 'unlock' : 'lock');
      return sql.includes('pg_try_advisory_lock') ? [{ locked: true }] : [];
    });
    cacheService.delete.mockImplementation(async () => { callOrder.push('cache'); });
    await service.setIgnoredUnits(1, ['U2']);
    expect(callOrder.slice(0, 4)).toEqual(['lock', 'save', 'unlock', 'cache']);
  });

  it('fails fast without mutating when Autocoder input locks are occupied', async () => {
    queryRunner.query.mockResolvedValue([{ locked: false }]);
    await expect(service.setIgnoredUnits(1, ['U2'])).rejects.toBeInstanceOf(ConflictException);
    await expect(service.remove([1])).rejects.toBeInstanceOf(ConflictException);
    expect(queryRunner.manager.findOne).not.toHaveBeenCalled();
    expect(queryRunner.startTransaction).not.toHaveBeenCalled();
    expect(cacheService.delete).not.toHaveBeenCalled();
  });

  it('does not invalidate caches or return success when a settings audit write fails', async () => {
    queryRunner.manager.findOne.mockResolvedValue({ id: 3, settings: {} });
    jest.mocked(JournalService.recordEventInTransaction).mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(service.setIgnoredUnits(3, ['U'], 7)).rejects.toThrow('audit unavailable');
    expect(cacheService.delete).not.toHaveBeenCalled();
    expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
    expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
  });
});
