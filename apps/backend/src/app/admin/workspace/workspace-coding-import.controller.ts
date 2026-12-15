import {
  ConflictException,
  Controller,
  Post,
  Get,
  UseGuards,
  Res,
  Param,
  BadRequestException,
  NotFoundException,
  Logger,
  HttpCode,
  Req,
  ForbiddenException
} from '@nestjs/common';
import {
  ApiOkResponse, ApiParam, ApiTags, ApiOperation
} from '@nestjs/swagger';
import { Response } from 'express';
import { resultRequestJobId } from '../../job-queue/workspace-result-job-start';
import { requireJobId } from '../../job-queue/job-queue.util';
import { createExternalCodingImportFile, externalImportJobId, removeExternalCodingImportFile } from '../../job-queue/external-coding-import-file.util';
import { getErrorMessage } from '../../utils/error.util';
import type { RequestBody } from '../../../../../../api-dto/request-contracts';
import type { ExternalCodingImportResultDto } from '../../../../../../api-dto/coding/external-coding-import-result.dto';
import { ValidatedBody } from '../../http/validated-body.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AccessLevelGuard, RequireAccessLevel } from './access-level.guard';
import { WorkspaceGuard } from './workspace.guard';
import { WorkspaceId } from './workspace.decorator';
import { ExternalCodingImportService } from '../../database/services/coding';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { CacheService } from '../../cache/cache.service';

@ApiTags('Admin Workspace Coding')
@Controller('admin/workspace')
export class WorkspaceCodingImportController {
  private readonly logger = new Logger(WorkspaceCodingImportController.name);

  constructor(
    private externalCodingImportService: ExternalCodingImportService,
    private jobQueueService: JobQueueService,
    private cacheService: CacheService
  ) { }

  @Post(':workspace_id/coding/external-coding-import/stream')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(2)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })

  @ApiOkResponse({
    description: 'External coding import preview with progress streaming',
    content: {
      'text/event-stream': {
        schema: {
          type: 'string'
        }
      }
    }
  })
  async importExternalCodingWithProgress(
    @WorkspaceId() workspace_id: number,
    @ValidatedBody('ExternalCodingImportDto') body: RequestBody<'ExternalCodingImportDto'>,
    @Res() res: Response
  ): Promise<void> {
    // Guard: SSE endpoint is only for preview mode
    if (body.previewOnly === false) {
      res.status(400).json({
        statusCode: 400,
        message: 'Use the /apply endpoint for applying changes. This endpoint is only for preview mode.'
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Cache-Control');

    try {
      const result =
        await this.externalCodingImportService.importExternalCodingWithProgress(
          workspace_id,
          { ...body, previewOnly: true },
          (progress: number, message: string) => {
            res.write(`data: ${JSON.stringify({ progress, message })}\n\n`);
          }
        );

      // Send final result
      res.write(
        `data: ${JSON.stringify({
          progress: 100,
          message: 'Import completed',
          result
        })}\n\n`
      );
      res.end();
    } catch (error) {
      res.write(
        `data: ${JSON.stringify({
          progress: 0,
          message: `Import failed: ${getErrorMessage(error)}`,
          error: true
        })}\n\n`
      );
      res.end();
    }
  }

  @Post(':workspace_id/coding/external-coding-import/apply')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @HttpCode(202)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOperation({
    summary: 'Apply external coding import via background job',
    description: 'Queues an external coding import job. Returns a job ID for polling progress.'
  })

  async applyExternalCodingImport(
    @WorkspaceId() workspace_id: number,
    @ValidatedBody('ExternalCodingImportDto') body: RequestBody<'ExternalCodingImportDto'>,
    @Req() req: { user?: { id?: number }; requestId?: string }
  ): Promise<{ jobId: string }> {
    const requestedByUserId = req.user?.id;
    if (typeof requestedByUserId !== 'number' || !Number.isSafeInteger(requestedByUserId) || requestedByUserId <= 0) {
      throw new ForbiddenException('An authenticated study manager is required');
    }
    if (!body.file) {
      throw new BadRequestException('File data is required.');
    }

    const { file, ...parameters } = body;
    const receipt = resultRequestJobId(req.requestId, workspace_id, requestedByUserId, parameters, file);
    if (receipt && await this.jobQueueService.getExternalCodingImportJob(receipt)) return { jobId: receipt };
    await this.jobQueueService.assertNoDependencyConflicts('external-coding-import', workspace_id);

    const fileBuffer = Buffer.from(file, 'base64');
    let tempFilePath: string;
    try {
      tempFilePath = createExternalCodingImportFile(fileBuffer, receipt);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ConflictException('This import is already being submitted.');
      }
      throw error;
    }

    this.logger.log(
      `Wrote temp file for external coding import: ${tempFilePath} (${fileBuffer.length} bytes)`
    );

    let job;
    try {
      job = await this.jobQueueService.addExternalCodingImportJob({
        workspaceId: workspace_id,
        requestedByUserId,
        tempFilePath,
        fileName: body.fileName || 'external-coding.csv',
        sourceFormat: body.sourceFormat,
        sourceVersion: body.sourceVersion,
        scoreMode: body.scoreMode,
        existingCodingMode: body.existingCodingMode
      });
    } catch (error) {
      try {
        // A lost enqueue acknowledgement or a failed DB commit does not undo a Redis write.
        const id = externalImportJobId(tempFilePath);
        const accepted = id && await this.jobQueueService.getExternalCodingImportJob(id);
        if (accepted && accepted.data.tempFilePath === tempFilePath && accepted.data.workspaceId === workspace_id) {
          return { jobId: requireJobId(accepted) };
        }
        removeExternalCodingImportFile(tempFilePath);
      } catch (cleanupError) {
        this.logger.warn(`Failed to clean up unqueued import: ${getErrorMessage(cleanupError)}`);
      }
      throw error;
    }

    this.logger.log(
      `External coding import job ${job.id} queued for workspace ${workspace_id}`
    );

    return { jobId: requireJobId(job) };
  }

  @Get(':workspace_id/coding/external-coding-import/job/:jobId')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'jobId', type: String })
  @ApiOperation({
    summary: 'Get external coding import job status',
    description: 'Returns the status and progress of an external coding import job.'
  })
  async getExternalCodingImportJobStatus(
    @WorkspaceId() workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<{
    status: string;
    progress: number;
    result?: {
      message: string;
      processedRows: number;
      updatedRows: number;
      errorCount: number;
      affectedRowCount: number;
    };
    error?: string;
  }> {
    const job = await this.jobQueueService.getExternalCodingImportJob(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    if (job.data.workspaceId !== workspace_id) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    const state = await job.getState();
    const progress = job.progress;
    const failedReason = job.failedReason;

    let status: string;
    switch (state) {
      case 'completed':
        status = 'completed';
        break;
      case 'failed':
        status = 'failed';
        break;
      case 'active':
        status = 'processing';
        break;
      case 'waiting':
      case 'delayed':
        status = 'pending';
        break;
      case 'prioritized':
      case 'waiting-children':
        status = 'pending';
        break;
      default:
        status = state;
    }

    return {
      status,
      progress: typeof progress === 'number' ? progress : 0,
      ...(status === 'completed' && job.returnvalue ?
        { result: job.returnvalue } :
        {}),
      ...(status === 'failed' && failedReason ? { error: failedReason } : {})
    };
  }

  @Get(':workspace_id/coding/external-coding-import/job/:jobId/result')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'jobId', type: String })
  @ApiOperation({
    summary: 'Get full external coding import result',
    description: 'Returns the full import result including affected rows from cache.'
  })
  async getExternalCodingImportResult(
    @WorkspaceId() workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<ExternalCodingImportResultDto> {
    // Verify job belongs to this workspace
    const job = await this.jobQueueService.getExternalCodingImportJob(jobId);
    if (!job || job.data.workspaceId !== workspace_id || await job.getState() !== 'completed') {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    const cacheKey = `external-coding-import-result:${jobId}`;
    const cached = await this.cacheService.get<ExternalCodingImportResultDto & { importRunId?: string }>(cacheKey);
    if (cached) {
      // Older jobs and their matching cached results both lack an importRunId.
      const { importRunId, ...result } = cached;
      if (importRunId === job.data.importRunId) return result;
    }
    throw new NotFoundException(`Result for job ${jobId} not found. It may have expired.`);
  }

  @Post(':workspace_id/coding/external-coding-import')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(2)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })

  async importExternalCoding(
    @WorkspaceId() workspace_id: number,
    @ValidatedBody('ExternalCodingImportDto') body: RequestBody<'ExternalCodingImportDto'>
  ): Promise<{
    message: string;
    processedRows: number;
    updatedRows: number;
    errors: string[];
    affectedRows: Array<{
      unitAlias: string;
      variableId: string;
      personCode?: string;
      personLogin?: string;
      personGroup?: string;
      bookletName?: string;
      originalCodedStatus: string;
      originalCode: number | null;
      originalScore: number | null;
      updatedCodedStatus: string | null;
      updatedCode: number | null;
      updatedScore: number | null;
      importAction?: 'update' | 'skip' | 'unchanged';
      actionReason?: string;
      hasExistingCoding?: boolean;
      hasConflict?: boolean;
    }>;
  }> {
    if (body.previewOnly !== true) {
      throw new BadRequestException(
        'Use the /apply endpoint for applying changes. This endpoint is only for preview mode.'
      );
    }

    await this.jobQueueService.assertNoDependencyConflicts('external-coding-import', workspace_id);
    return this.externalCodingImportService.importExternalCoding(
      workspace_id,
      { ...body, previewOnly: true }
    );
  }
}
