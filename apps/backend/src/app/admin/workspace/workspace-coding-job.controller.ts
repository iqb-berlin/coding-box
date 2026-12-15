import {
  Controller,
  Delete, Get, HttpCode, NotFoundException, Post,
  Param,
  UseGuards
} from '@nestjs/common';
import {
  ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiInternalServerErrorResponse, ApiNotFoundResponse, ApiOkResponse,
  ApiParam,
  ApiTags
} from '@nestjs/swagger';
import { httpErrorSchema } from '../../http/http-error.schema';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { WorkspaceGuard } from './workspace.guard';
import { AccessLevelGuard, RequireAccessLevel } from './access-level.guard';
import { WorkspaceId } from './workspace.decorator';
import { BullJobManagementService } from '../../database/services/jobs';
import { CodingStatisticsService } from '../../database/services/coding';
import { CodingStatistics } from '../../database/services/shared';

@ApiTags('Admin Workspace Coding')
@ApiInternalServerErrorResponse({ description: 'The job store could not process the request.', schema: httpErrorSchema })
@ApiBearerAuth()
@Controller('admin/workspace')
export class WorkspaceCodingJobController {
  constructor(
    private bullJobManagementService: BullJobManagementService,
    private codingStatisticsService: CodingStatisticsService
  ) { }

  @Get(':workspace_id/coding/job/:jobId')
  @ApiNotFoundResponse({ description: 'Job not found in this workspace.', schema: httpErrorSchema })
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'ID of the background job'
  })
  @ApiOkResponse({
    description: 'Job status retrieved successfully.',
    schema: {
      required: ['status', 'progress'],
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            'pending',
            'processing',
            'completed',
            'failed',
            'cancelled',
            'paused'
          ],
          description: 'Current status of the job'
        },
        progress: {
          type: 'number',
          description: 'Progress percentage (0-100)'
        },
        result: {
          type: 'object',
          description:
            'Result of the job (only available when status is completed)',
          properties: {
            totalResponses: { type: 'number' },
            statusCounts: {
              type: 'object',
              additionalProperties: { type: 'number' }
            }
          }
        },
        error: {
          type: 'string',
          description: 'Error message (only available when status is failed)'
        }
      }
    }
  })
  async getJobStatus(
    @WorkspaceId() workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<{ status: string; progress: number; result?: CodingStatistics; error?: string }> {
    const status = await this.codingStatisticsService.getJobStatus(jobId, workspaceId);
    if (!status) {
      throw new NotFoundException(`Job with ID ${jobId} not found`);
    }
    return status;
  }

  @Post(':workspace_id/coding/job/:jobId/cancel')
  @HttpCode(200)
  @ApiNotFoundResponse({ description: 'Job not found in this workspace.', schema: httpErrorSchema })
  @ApiConflictResponse({ description: 'Action unavailable in the current job state.', schema: httpErrorSchema })
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'ID of the background job to cancel'
  })
  @ApiOkResponse({
    description: 'Job cancellation request processed.',
    schema: {
      required: ['success', 'message'],
      type: 'object',
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the cancellation request was successful'
        },
        message: {
          type: 'string',
          description:
            'Message describing the result of the cancellation request'
        }
      }
    }
  })
  async cancelJob(
    @WorkspaceId() workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    return this.codingStatisticsService.cancelJob(jobId, workspaceId);
  }

  @Delete(':workspace_id/coding/job/:jobId')
  @ApiNotFoundResponse({ description: 'Job not found in this workspace.', schema: httpErrorSchema })
  @ApiConflictResponse({ description: 'Action unavailable in the current job state.', schema: httpErrorSchema })
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'ID of the background job to delete'
  })
  @ApiOkResponse({
    description: 'Job deletion request processed.',
    schema: {
      required: ['success', 'message'],
      type: 'object',
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the deletion request was successful'
        },
        message: {
          type: 'string',
          description: 'Message describing the result of the deletion request'
        }
      }
    }
  })
  async deleteJob(
    @WorkspaceId() workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    return this.codingStatisticsService.deleteJob(jobId, workspaceId);
  }

  @Get(':workspace_id/coding/jobs')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse({
    description: 'List of all jobs retrieved successfully.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          jobId: {
            type: 'string',
            description: 'Unique identifier for the job'
          },
          status: {
            type: 'string',
            enum: [
              'pending',
              'processing',
              'completed',
              'failed',
              'cancelled',
              'paused'
            ],
            description: 'Current status of the job'
          },
          progress: {
            type: 'number',
            description: 'Progress percentage (0-100)'
          },
          result: {
            type: 'object',
            description:
              'Result of the job (only available when status is completed)',
            properties: {
              totalResponses: { type: 'number' },
              statusCounts: {
                type: 'object',
                additionalProperties: { type: 'number' }
              }
            }
          },
          error: {
            type: 'string',
            description: 'Error message (only available when status is failed)'
          },
          workspaceId: {
            type: 'number',
            description: 'ID of the workspace the job belongs to'
          },
          createdAt: {
            type: 'string',
            format: 'date-time',
            description: 'Date and time when the job was created'
          }
        }
      }
    }
  })
  async getAllJobs(@WorkspaceId() workspace_id: number): Promise<
    {
      jobId: string;
      status:
    | 'pending'
    | 'processing'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'paused';
      progress: number;
      result?: CodingStatistics;
      error?: string;
      workspaceId?: number;
      createdAt?: Date;
      groupNames?: string;
      durationMs?: number;
      completedAt?: Date;
      autoCoderRun?: number;
    }[]
  > {
    return this.bullJobManagementService.getBullJobs(workspace_id);
  }

  @Get(':workspace_id/coding/bull-jobs')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse({
    description: 'List of jobs from Redis Bull retrieved successfully.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          jobId: {
            type: 'string',
            description: 'Unique identifier for the job'
          },
          status: {
            type: 'string',
            enum: [
              'pending',
              'processing',
              'completed',
              'failed',
              'cancelled',
              'paused'
            ],
            description: 'Current status of the job'
          },
          progress: {
            type: 'number',
            description: 'Progress percentage (0-100)'
          },
          result: {
            type: 'object',
            description:
              'Result of the job (only available when status is completed)',
            properties: {
              totalResponses: { type: 'number' },
              statusCounts: {
                type: 'object',
                additionalProperties: { type: 'number' }
              }
            }
          },
          error: {
            type: 'string',
            description: 'Error message (only available when status is failed)'
          },
          workspaceId: {
            type: 'number',
            description: 'ID of the workspace the job belongs to'
          },
          createdAt: {
            type: 'string',
            format: 'date-time',
            description: 'Date and time when the job was created'
          },
          groupNames: {
            type: 'string',
            description: 'Group names for the job'
          },
          durationMs: {
            type: 'number',
            description: 'Duration of the job in milliseconds'
          },
          completedAt: {
            type: 'string',
            format: 'date-time',
            description: 'Date and time when the job was completed'
          }
        }
      }
    }
  })
  async getBullJobs(@WorkspaceId() workspace_id: number): Promise<
    {
      jobId: string;
      status:
    | 'pending'
    | 'processing'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'paused';
      progress: number;
      result?: CodingStatistics;
      error?: string;
      workspaceId?: number;
      createdAt?: Date;
      groupNames?: string;
      durationMs?: number;
      completedAt?: Date;
    }[]
  > {
    return this.bullJobManagementService.getBullJobs(workspace_id);
  }

  @Post(':workspace_id/coding/job/:jobId/pause')
  @HttpCode(200)
  @ApiNotFoundResponse({ description: 'Job not found in this workspace.', schema: httpErrorSchema })
  @ApiConflictResponse({ description: 'Action unavailable in the current job state.', schema: httpErrorSchema })
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'ID of the background job to pause'
  })
  @ApiOkResponse({
    description: 'Job pause request processed.',
    schema: {
      required: ['success', 'message'],
      type: 'object',
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the pause request was successful'
        },
        message: {
          type: 'string',
          description: 'Message describing the result of the pause request'
        }
      }
    }
  })
  async pauseJob(
    @WorkspaceId() workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    return this.bullJobManagementService.pauseJob(jobId, workspaceId);
  }

  @Post(':workspace_id/coding/job/:jobId/resume')
  @HttpCode(200)
  @ApiNotFoundResponse({ description: 'Job not found in this workspace.', schema: httpErrorSchema })
  @ApiConflictResponse({ description: 'Action unavailable in the current job state.', schema: httpErrorSchema })
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiForbiddenResponse({ description: 'Resuming auto-coding requires workspace access level 3.' })
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'ID of the background job to resume'
  })
  @ApiOkResponse({
    description: 'Job resume request processed.',
    schema: {
      required: ['success', 'message'],
      type: 'object',
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the resume request was successful'
        },
        message: {
          type: 'string',
          description: 'Message describing the result of the resume request'
        }
      }
    }
  })
  async resumeJob(
    @WorkspaceId() workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    return this.bullJobManagementService.resumeJob(jobId, workspaceId);
  }

  @Post(':workspace_id/coding/job/:jobId/restart')
  @HttpCode(200)
  @ApiNotFoundResponse({ description: 'Job not found in this workspace.', schema: httpErrorSchema })
  @ApiConflictResponse({ description: 'Action unavailable in the current job state.', schema: httpErrorSchema })
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiForbiddenResponse({ description: 'Restarting auto-coding requires workspace access level 3.' })
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'ID of the failed background job to restart'
  })
  @ApiOkResponse({
    description: 'Job restart request processed.',
    schema: {
      required: ['success', 'message'],
      type: 'object',
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the restart request was successful'
        },
        message: {
          type: 'string',
          description: 'Message describing the result of the restart request'
        },
        jobId: {
          type: 'string',
          description: 'ID of the new job created from the restart'
        }
      }
    }
  })
  async restartJob(
    @WorkspaceId() workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string; jobId?: string }> {
    return this.bullJobManagementService.restartJob(jobId, workspaceId);
  }
}
