import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AccessLevelGuard } from './access-level.guard';
import { WorkspaceGuard } from './workspace.guard';
import { WorkspaceCodingController } from './workspace-coding.controller';

describe('WorkspaceCodingController', () => {
  const codingProcessService = {
    startAutocoding: jest.fn(),
    codeTestPersons: jest.fn().mockResolvedValue({ totalResponses: 0, statusCounts: {} })
  };
  const autoCodingRunGuardService = {
    assertAutoCodingRunCanStart: jest.fn().mockResolvedValue(undefined)
  };
  const jobQueueService = {
    assertNoDependencyConflicts: jest.fn().mockResolvedValue(undefined)
  };

  const createController = () => new WorkspaceCodingController(
    codingProcessService as never,
    {} as never,
    {} as never,
    {} as never,
    autoCodingRunGuardService as never,
    jobQueueService as never
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each(['startAutocoding', 'codeTestPersons', 'applyEmptyResponseCoding'] as const)(
    'requires study-manager access for %s', method => {
      const handler = WorkspaceCodingController.prototype[method];

      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([JwtAuthGuard, WorkspaceGuard, AccessLevelGuard]);
      expect(Reflect.getMetadata('accessLevel', handler)).toBe(3);
    }
  );

  it.each(['startAutocoding', 'codeTestPersons'] as const)('enforces access levels on %s', async method => {
    const users = { getUserIsAdmin: jest.fn().mockResolvedValue(false), getUserAccessLevel: jest.fn() };
    const guard = new AccessLevelGuard(new Reflector(), users as never);
    const context = {
      getHandler: () => WorkspaceCodingController.prototype[method],
      getClass: () => WorkspaceCodingController,
      switchToHttp: () => ({ getRequest: () => ({ user: { id: 8 }, params: { workspace_id: '7' } }) })
    };
    users.getUserAccessLevel.mockResolvedValue(1);
    await expect(guard.canActivate(context as never)).rejects.toThrow('Access level 3 required');
    users.getUserAccessLevel.mockResolvedValue(2);
    await expect(guard.canActivate(context as never)).rejects.toThrow('Access level 3 required');
    users.getUserAccessLevel.mockResolvedValue(3);
    await expect(guard.canActivate(context as never)).resolves.toBe(true);
  });

  it('checks the workspace and run before forwarding an explicit selection', async () => {
    const selection = { groupNames: ['12'] };
    await createController().startAutocoding(7, { selection, autoCoderRun: 2 });
    expect(jobQueueService.assertNoDependencyConflicts).toHaveBeenCalledWith('test-person-coding', 7);
    expect(autoCodingRunGuardService.assertAutoCodingRunCanStart).toHaveBeenCalledWith(7, 2);
    expect(codingProcessService.startAutocoding).toHaveBeenCalledWith(7, selection, 2);
  });

  it('rejects unsupported autocoder run values before queue checks', async () => {
    const controller = createController();

    await expect(controller.codeTestPersons('1,2', 7, '3'))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(jobQueueService.assertNoDependencyConflicts).not.toHaveBeenCalled();
    expect(autoCodingRunGuardService.assertAutoCodingRunCanStart).not.toHaveBeenCalled();
    expect(codingProcessService.codeTestPersons).not.toHaveBeenCalled();
  });

  it('rejects a missing autocoder run before queue checks', async () => {
    const controller = createController();

    await expect(
      controller.codeTestPersons('1,2', 7, undefined as unknown as string)
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(jobQueueService.assertNoDependencyConflicts).not.toHaveBeenCalled();
    expect(autoCodingRunGuardService.assertAutoCodingRunCanStart).not.toHaveBeenCalled();
    expect(codingProcessService.codeTestPersons).not.toHaveBeenCalled();
  });

  it('rejects an empty autocoder run before queue checks', async () => {
    const controller = createController();

    await expect(controller.codeTestPersons('1,2', 7, ''))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(jobQueueService.assertNoDependencyConflicts).not.toHaveBeenCalled();
    expect(autoCodingRunGuardService.assertAutoCodingRunCanStart).not.toHaveBeenCalled();
    expect(codingProcessService.codeTestPersons).not.toHaveBeenCalled();
  });

  it('accepts a single autocoder run query value from an array', async () => {
    const controller = createController();

    await controller.codeTestPersons('1,2', 7, ['2']);

    expect(autoCodingRunGuardService.assertAutoCodingRunCanStart)
      .toHaveBeenCalledWith(7, 2);
    expect(codingProcessService.codeTestPersons).toHaveBeenCalledWith(7, '1,2', 2);
  });

  it('rejects repeated autocoder run query values before queue checks', async () => {
    const controller = createController();

    await expect(controller.codeTestPersons('1,2', 7, ['1', '2']))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(jobQueueService.assertNoDependencyConflicts).not.toHaveBeenCalled();
    expect(autoCodingRunGuardService.assertAutoCodingRunCanStart).not.toHaveBeenCalled();
    expect(codingProcessService.codeTestPersons).not.toHaveBeenCalled();
  });
});
