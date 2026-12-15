import { randomUUID } from 'node:crypto';
import {
  Controller, Post, Get, Logger, Param, Req, UseGuards
} from '@nestjs/common';
import {
  ApiOkResponse, ApiParam, ApiTags, ApiConflictResponse
} from '@nestjs/swagger';
import { Request } from 'express';
import { ResetCodingPreviewJobStatus, ResetCodingScope } from '../../../../../../api-dto/coding/reset-coding-preview.dto';
import { resultRequestJobId } from '../../job-queue/workspace-result-job-start';
import { requireJobId } from '../../job-queue/job-queue.util';
import type { RequestBody } from '../../../../../../api-dto/request-contracts';
import { ValidatedBody } from '../../http/validated-body.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AccessLevelGuard, RequireAccessLevel } from './access-level.guard';
import { WorkspaceGuard } from './workspace.guard';
import { WorkspaceId } from './workspace.decorator';
import { CodingResetPreviewService } from '../../database/services/coding/coding-reset-preview.service';
import { CodingStatisticsService } from '../../database/services/coding';
import { JournalService } from '../../database/services/shared';
import { JobQueueService } from '../../job-queue/job-queue.service';

interface RequestWithUser extends Request {
  requestId?: string;
  user: {
    userId: string;
    id: string;
    name: string;
    workspace: string;
  };
}

@ApiTags('Admin Workspace Coding')
@Controller('admin/workspace')
export class WorkspaceCodingVersionController {
  private readonly logger = new Logger(WorkspaceCodingVersionController.name);

  constructor(
    private codingStatisticsService: CodingStatisticsService,
    private journalService: JournalService,
    private jobQueueService: JobQueueService,
    private previews: CodingResetPreviewService
  ) { }

  @Get(':workspace_id/coding/reset-version/units')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiOkResponse({ description: 'Distinct imported unit names for the reset filter.', type: [String] })
  listResetUnits(@WorkspaceId() workspaceId: number): Promise<string[]> {
    return this.previews.listUnits(workspaceId);
  }

  @Post(':workspace_id/coding/reset-version/preview')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse({
    description: 'Read-only reset preview queued; no results are changed.',
    schema: { type: 'object', properties: { jobId: { type: 'string' } } }
  })
  async previewReset(
    @WorkspaceId() workspaceId: number,
    @ValidatedBody('WorkspaceCodingVersionController_previewReset') body: RequestBody<'WorkspaceCodingVersionController_previewReset'>,
    @Req() request: RequestWithUser
  ): Promise<{ jobId: string }> {
    const scope: ResetCodingScope = {
      version: body.version,
      unitFilters: [...new Set(body.unitFilters)].sort(),
      variableFilters: [...new Set(body.variableFilters)].sort()
    };
    const job = await this.jobQueueService.addResetCodingPreviewJob({
      workspaceId,
      scope,
      dialog: body.dialog,
      requestedByUserId: request.user.id
    });
    return { jobId: requireJobId(job) };
  }

  @Get(':workspace_id/coding/reset-version/preview/:jobId')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'jobId', type: String })
  @ApiOkResponse({
    description: 'Filter validation and exact reset counts for the requested workspace.',
    schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'processing', 'completed', 'failed', 'not_found'] },
        result: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['valid', 'invalid-filters'] },
            unknownUnits: { type: 'array', items: { type: 'string' } },
            unknownVariables: { type: 'array', items: { type: 'string' } },
            affectedResponseCount: { type: 'integer', nullable: true },
            resetResponseCount: { type: 'integer', nullable: true },
            deletedGeneratedResponseCount: { type: 'integer', nullable: true },
            checkedAt: { type: 'string', format: 'date-time' }
          }
        }
      }
    }
  })
  async getResetPreview(@WorkspaceId() workspaceId: number, @Param('jobId') jobId: string): Promise<ResetCodingPreviewJobStatus> {
    const job = await this.jobQueueService.getWorkspaceJob(workspaceId, 'coding-reset-preview', jobId);
    if (!job) return { status: 'not_found' };
    const state = await job.getState();
    if (state === 'completed') return { status: 'completed', result: job.returnvalue };
    if (state === 'failed') return { status: 'failed' };
    return { status: state === 'active' ? 'processing' : 'pending' };
  }

  @Post(':workspace_id/coding/reset-version')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiTags('coding')
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })

  @ApiOkResponse({
    description: 'Reset coding version job enqueued successfully',
    schema: {
      type: 'object',
      properties: {
        jobId: {
          type: 'string',
          description: 'ID of the background job'
        },
        message: {
          type: 'string',
          description: 'Summary message'
        }
      }
    }
  })
  @ApiConflictResponse({
    description: 'Another reset or auto-coding job is already running for this workspace'
  })
  async resetCodingVersion(
    @WorkspaceId() workspace_id: number,
    @ValidatedBody('WorkspaceCodingVersionController_resetCodingVersion')
                   body: RequestBody<'WorkspaceCodingVersionController_resetCodingVersion'>,
                   @Req() request: RequestWithUser
  ): Promise<{ jobId: string; message: string }> {
    const userId = request.user?.id || 'unknown';
    const receipt = resultRequestJobId(request.requestId, workspace_id, userId, body);
    const message = `Reset coding version job enqueued for version ${body.version}`;
    if (receipt && await this.jobQueueService.getResetCodingVersionJob(receipt)) return { jobId: receipt, message };
    const resetRunId = randomUUID();
    let job;
    try {
      await this.jobQueueService.assertNoDependencyConflicts('reset-coding-version', workspace_id);
      job = await this.jobQueueService.addResetCodingVersionJob({
        workspaceId: workspace_id,
        resetRunId,
        requestedByUserId: request.user?.id,
        version: body.version,
        unitFilters: body.unitFilters,
        variableFilters: body.variableFilters
      }, { jobId: receipt });
    } catch (error) {
      const accepted = receipt && await this.jobQueueService.getResetCodingVersionJob(receipt);
      if (!accepted) throw error;
      job = accepted;
    }

    // Only the request that created this run records its start, even after a lost acknowledgement.
    if (receipt && job.data.resetRunId !== resetRunId) return { jobId: receipt, message };
    await this.tryRecordAuditEvent({
      workspaceId: workspace_id,
      actorUserId: userId,
      eventType: 'CODING_VERSION_RESET',
      entityType: 'coding',
      entityId: workspace_id,
      result: 'started',
      summary: `Coding version reset queued for ${body.version}`,
      jobId: requireJobId(job),
      details: {
        version: body.version,
        jobId: requireJobId(job),
        unitFilterCount: body.unitFilters?.length || 0,
        variableFilterCount: body.variableFilters?.length || 0
      }
    });

    return {
      jobId: requireJobId(job),
      message
    };
  }

  private async tryRecordAuditEvent(
    event: Parameters<JournalService['recordEvent']>[0]
  ): Promise<void> {
    try {
      await this.journalService.recordEvent(event);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(
        `Failed to record audit journal event ${event.eventType}: ${message}`,
        stack
      );
    }
  }

  @Get(':workspace_id/coding/reset-version/job/:jobId')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'jobId', type: String, description: 'ID of the reset job' })
  @ApiOkResponse({
    description: 'Reset job status retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'processing', 'completed', 'failed']
        },
        progress: { type: 'number' },
        result: {
          type: 'object',
          properties: {
            affectedResponseCount: { type: 'number' },
            deletedGeneratedResponseCount: { type: 'number' },
            cascadeResetVersions: { type: 'array', items: { type: 'string' } },
            message: { type: 'string' }
          }
        },
        error: { type: 'string' }
      }
    }
  })
  async getResetJobStatus(
    @WorkspaceId() workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<{
    status: string;
    progress: number;
    result?: {
      affectedResponseCount: number;
      deletedGeneratedResponseCount: number;
      cascadeResetVersions: ('v2' | 'v3')[];
      message: string;
    };
    error?: string;
  }> {
    const job = await this.jobQueueService.getWorkspaceJob(workspaceId, 'reset-coding-version', jobId);
    if (!job) {
      return { status: 'not_found', progress: 0, error: `Job with ID ${jobId} not found` };
    }

    const state = await job.getState();
    const progress = typeof job.progress === 'number' ? job.progress as number : 0;

    const statusMap: Record<string, string> = {
      waiting: 'pending',
      delayed: 'pending',
      active: 'processing',
      completed: 'completed',
      failed: 'failed'
    };

    const result: {
      status: string;
      progress: number;
      result?: {
        affectedResponseCount: number;
        deletedGeneratedResponseCount: number;
        cascadeResetVersions: ('v2' | 'v3')[];
        message: string;
      };
      error?: string;
    } = {
      status: statusMap[state] || state,
      progress
    };

    if (state === 'completed') {
      result.result = job.returnvalue;
    }

    if (state === 'failed') {
      result.error = job.failedReason || 'Unknown error';
    }

    return result;
  }

  @Get(':workspace_id/coding/reset-version/active')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse({
    description: 'Active reset job for this workspace (if any)',
    schema: {
      type: 'object',
      properties: {
        hasActiveJob: { type: 'boolean' },
        jobId: { type: 'string' },
        version: { type: 'string' },
        progress: { type: 'number' },
        status: { type: 'string' }
      }
    }
  })
  async getActiveResetJob(
    @WorkspaceId() workspace_id: number
  ): Promise<{
    hasActiveJob: boolean;
    jobId?: string;
    version?: string;
    progress?: number;
    status?: string;
  }> {
    const job = await this.jobQueueService.getActiveResetCodingVersionJob(workspace_id);
    if (!job) {
      return { hasActiveJob: false };
    }

    const state = await job.getState();
    const progress = typeof job.progress === 'number' ? job.progress as number : 0;

    const statusMap: Record<string, string> = {
      waiting: 'pending',
      delayed: 'pending',
      active: 'processing'
    };

    return {
      hasActiveJob: true,
      jobId: requireJobId(job),
      version: job.data.version,
      progress,
      status: statusMap[state] || state
    };
  }
}
