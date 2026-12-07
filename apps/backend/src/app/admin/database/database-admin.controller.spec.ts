import { ConflictException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { DatabaseAdminController } from './database-admin.controller';
import {
  DatabaseExportJobData,
  DatabaseExportJobResult
} from './database-export.processor';

describe('DatabaseAdminController', () => {
  const createController = (
    queueOverrides: Partial<Queue<DatabaseExportJobData>> = {}
  ) => {
    const databaseExportQueue = {
      add: jest.fn().mockResolvedValue({ id: 'database-job-1' }),
      getJob: jest.fn(),
      getJobs: jest.fn().mockResolvedValue([]),
      ...queueOverrides
    } as unknown as Queue<DatabaseExportJobData>;

    const isDatabaseExportPublished = jest.fn().mockResolvedValue(true);
    return {
      isDatabaseExportPublished,
      controller: new DatabaseAdminController(databaseExportQueue, { isDatabaseExportPublished } as never),
      databaseExportQueue
    };
  };

  it('starts system database exports as BullMQ jobs', async () => {
    const { controller, databaseExportQueue } = createController();

    await expect(controller.startDatabaseExportJob(
      { user: { id: 5 } } as never
    )).resolves.toEqual({
      jobId: 'database-job-1',
      message: 'Database export job started successfully.'
    });

    expect(databaseExportQueue.add).toHaveBeenCalledWith('database-export', {
      scope: 'system',
      requestedByUserId: 5
    }, expect.objectContaining({ jobId: expect.any(String) }));
  });

  it('rejects duplicate active system database exports', async () => {
    const activeJob = {
      id: 'database-job-1',
      data: { requestedByUserId: 5 },
      getState: jest.fn().mockResolvedValue('active')
    };
    const { controller } = createController({
      getJobs: jest.fn().mockResolvedValue([activeJob])
    } as never);

    await expect(controller.startDatabaseExportJob(
      { user: { id: 7 } } as never
    )).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a removed workspace result restored as completed on the admin routes', async () => {
    const job = {
      getState: async () => 'completed',
      returnvalue: { requestedByUserId: 5, fileName: 'export.sqlite', filePath: __filename }
    };
    const { controller, isDatabaseExportPublished } = createController({ getJob: jest.fn().mockResolvedValue(job) });
    isDatabaseExportPublished.mockResolvedValue(false);
    await expect(controller.getDatabaseExportJobStatus('job')).rejects.toMatchObject({ status: 404 });
    await expect(controller.downloadDatabaseExport('job', { user: { id: 5 } } as never, {} as never))
      .rejects.toMatchObject({ status: 404 });
  });

  it('does not expose server file paths in status responses', async () => {
    const result: DatabaseExportJobResult = {
      filePath: '/server/temp/database-export.sqlite',
      fileName: 'database-export.sqlite',
      fileSize: 2048,
      createdAt: 123456789,
      requestedByUserId: 5,
      scope: 'system'
    };
    const job = {
      data: { requestedByUserId: 5 },
      getState: jest.fn().mockResolvedValue('completed'),
      progress: 100,
      updateProgress: jest.fn().mockResolvedValue(100),
      returnvalue: result
    };
    const { controller, databaseExportQueue } = createController({
      getJob: jest.fn().mockResolvedValue(job)
    } as never);

    const status = await controller.getDatabaseExportJobStatus('job-1');

    expect(databaseExportQueue.getJob).toHaveBeenCalledWith('job-1');
    expect(status).toEqual({
      status: 'completed',
      progress: 100,
      result: {
        fileName: 'database-export.sqlite',
        fileSize: 2048,
        createdAt: 123456789,
        requestedByUserId: 5,
        scope: 'system',
        workspaceId: undefined
      }
    });
    expect(status.result).not.toHaveProperty('filePath');
  });
});
