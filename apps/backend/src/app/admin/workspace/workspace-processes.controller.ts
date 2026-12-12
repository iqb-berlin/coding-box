import {
  BadRequestException,
  Query,
  Controller,
  Get,
  Delete,
  Param,
  UseGuards,
  ParseIntPipe
} from '@nestjs/common';
import {
  ApiTags, ApiOperation, ApiBearerAuth, ApiParam, ApiQuery
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { WorkspaceGuard } from './workspace.guard';
import { AccessLevelGuard, RequireAccessLevel } from './access-level.guard';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { WorkspaceJobService } from '../../job-queue/workspace-job.service';
import { TEST_FILES_UPLOAD_PROCESS, WorkspaceFileUploadProcessService } from '../../database/services/workspace/workspace-file-upload-process.service';
import { ProcessDto, ProcessPageDto } from '../../../../../../api-dto/workspaces/process-dto';

@ApiTags('Workspace Admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
@RequireAccessLevel(3)
@Controller('admin/workspace/:workspace_id/processes')
export class WorkspaceProcessesController {
  constructor(
    private readonly jobQueueService: JobQueueService,
    private readonly workspaceJobs: WorkspaceJobService,
    private readonly uploadProcesses: WorkspaceFileUploadProcessService
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Get workspace processes in descending timestamp order',
    description: 'With offset or limit, returns items, total and types. Without either parameter, returns the full workspace array.'
  })
  @ApiParam({
    name: 'workspace_id', required: true, description: 'Workspace ID', type: Number
  })
  @ApiQuery({ name: 'offset', required: false, schema: { type: 'integer', minimum: 0, default: 0 } })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: {
      type: 'integer', minimum: 1, maximum: 100, default: 10
    }
  })
  async getProcesses(
    @Param('workspace_id', ParseIntPipe) wsId: number,
    @Query('offset', new ParseIntPipe({ optional: true })) offset?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number
  ): Promise<ProcessDto[] | ProcessPageDto> {
    if (offset !== undefined || limit !== undefined) {
      const start = offset ?? 0;
      const size = limit ?? 10;
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(size) || size < 1 || size > 100) {
        throw new BadRequestException('Expected a non-negative offset and a limit between 1 and 100.');
      }
      return this.workspaceJobs.listProcessPage(wsId, start, size, await this.uploadProcesses.getProcess(wsId));
    }

    const [jobs, upload] = await Promise.all([
      this.workspaceJobs.listProcesses(wsId),
      this.uploadProcesses.getProcess(wsId)
    ]);
    return upload ? [...jobs, upload].sort((a, b) => b.timestamp - a.timestamp) : jobs;
  }

  @Get(TEST_FILES_UPLOAD_PROCESS)
  @ApiOperation({ summary: 'Get the latest test file upload for this workspace' })
  @ApiParam({
    name: 'workspace_id', required: true, description: 'Workspace ID', type: Number
  })
  getFileUpload(@Param('workspace_id', ParseIntPipe) wsId: number): Promise<ProcessDto | null> {
    return this.uploadProcesses.getProcess(wsId);
  }

  @Delete(':queueName/:id')
  @ApiOperation({ summary: 'Cancel or delete a process' })
  @ApiParam({
    name: 'workspace_id', required: true, description: 'Workspace ID', type: Number
  })
  @ApiParam({ name: 'queueName', required: true })
  @ApiParam({ name: 'id', required: true })
  async deleteProcess(
    @Param('workspace_id', ParseIntPipe) wsId: number,
    @Param('queueName') queueName: string,
    @Param('id') id: string
  ): Promise<boolean> {
    if (queueName === TEST_FILES_UPLOAD_PROCESS) {
      return this.uploadProcesses.removeFinishedProcess(wsId, id);
    }
    return this.jobQueueService.cancelWorkspaceJob(wsId, queueName, id);
  }
}
