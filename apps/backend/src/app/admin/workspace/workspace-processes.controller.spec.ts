import { WorkspaceProcessesController } from './workspace-processes.controller';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { WorkspaceJobService } from '../../job-queue/workspace-job.service';
import { TEST_FILES_UPLOAD_PROCESS, WorkspaceFileUploadProcessService } from '../../database/services/workspace/workspace-file-upload-process.service';

describe('WorkspaceProcessesController', () => {
  let controller: WorkspaceProcessesController;
  let jobQueueService: {
    cancelWorkspaceJob: jest.Mock;
  };
  let workspaceJobs: { listProcessPage: jest.Mock; listProcesses: jest.Mock };
  let uploadProcesses: {
    getProcess: jest.Mock;
    removeFinishedProcess: jest.Mock;
  };

  beforeEach(() => {
    jobQueueService = {
      cancelWorkspaceJob: jest.fn().mockResolvedValue(true)
    };
    workspaceJobs = { listProcessPage: jest.fn(), listProcesses: jest.fn().mockResolvedValue([]) };
    uploadProcesses = {
      getProcess: jest.fn().mockResolvedValue(null),
      removeFinishedProcess: jest.fn().mockResolvedValue(true)
    };
    controller = new WorkspaceProcessesController(
      jobQueueService as unknown as JobQueueService,
      workspaceJobs as unknown as WorkspaceJobService,
      uploadProcesses as unknown as WorkspaceFileUploadProcessService
    );
  });

  it('loads workspace-scoped processes', async () => {
    await expect(controller.getProcesses(5)).resolves.toEqual([]);

    expect(workspaceJobs.listProcesses).toHaveBeenCalledWith(5);
    expect(uploadProcesses.getProcess).toHaveBeenCalledWith(5);
  });

  it('lists a workspace file upload alongside queue jobs in timestamp order', async () => {
    const older = { id: 'job-1', timestamp: 10 };
    const upload = { id: 'upload-1', queueName: TEST_FILES_UPLOAD_PROCESS, timestamp: 20 };
    const newer = { id: 'job-2', timestamp: 30 };
    uploadProcesses.getProcess.mockResolvedValue(upload);
    workspaceJobs.listProcesses.mockResolvedValue([newer, older]);

    await expect(controller.getProcesses(5)).resolves.toEqual([newer, upload, older]);
  });

  it('limits pages and passes the upload to the time-ordered index', async () => {
    const upload = { id: 'upload-1', queueName: TEST_FILES_UPLOAD_PROCESS };
    uploadProcesses.getProcess.mockResolvedValue(upload);
    await controller.getProcesses(5, 10, 5);
    expect(workspaceJobs.listProcessPage).toHaveBeenCalledWith(5, 10, 5, upload);
    await expect(controller.getProcesses(5, -1, 20)).rejects.toThrow('offset');
    await expect(controller.getProcesses(5, 0, 101)).rejects.toThrow('limit');
    expect(workspaceJobs.listProcesses).not.toHaveBeenCalled();
  });

  it('reads only the upload entry when polling its status', async () => {
    const upload = { id: 'upload-1', queueName: TEST_FILES_UPLOAD_PROCESS };
    uploadProcesses.getProcess.mockResolvedValueOnce(upload);
    await expect(controller.getFileUpload(5)).resolves.toEqual(upload);
    await expect(controller.getFileUpload(5)).resolves.toBeNull();
    expect(uploadProcesses.getProcess).toHaveBeenCalledWith(5);
    expect(workspaceJobs.listProcesses).not.toHaveBeenCalled();
  });

  it('cancels processes through the workspace-scoped queue method', async () => {
    await expect(controller.deleteProcess(5, 'data-export', 'job-1')).resolves.toBe(true);

    expect(jobQueueService.cancelWorkspaceJob).toHaveBeenCalledWith(5, 'data-export', 'job-1');
  });

  it('routes removal of upload entries to the workspace upload process service', async () => {
    await expect(controller.deleteProcess(5, TEST_FILES_UPLOAD_PROCESS, 'upload-1')).resolves.toBe(true);

    expect(uploadProcesses.removeFinishedProcess).toHaveBeenCalledWith(5, 'upload-1');
    expect(jobQueueService.cancelWorkspaceJob).not.toHaveBeenCalled();
  });
});
