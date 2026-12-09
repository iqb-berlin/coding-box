import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, InternalServerErrorException, Logger, NotFoundException, Param, Post, Req, Res, UseGuards, ParseIntPipe
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import * as fs from 'fs';
import { pipeline } from 'node:stream';
import { constants, createZstdCompress } from 'node:zlib';
import { isCancelledExport } from '../../job-queue/exceptions/export-job-cancelled.exception';
import { WorkspaceDownloadTicket, workspaceDownloadPath } from './workspace-download-ticket';
import { WORKSPACE_SQLITE_RETENTION_MS } from '../database/database-export-retention';
import { isTestDataCsvExport, requireJobId, withQueueJobId } from '../../job-queue/job-queue.util';
import type { RequestBody } from '../../../../../../api-dto/request-contracts';
import { ValidatedBody } from '../../http/validated-body.decorator';
import { httpErrorSchema } from '../../http/http-error.schema';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AccessLevelGuard, RequireAccessLevel } from './access-level.guard';
import { WorkspaceGuard } from './workspace.guard';
import { ExportArtifactService } from '../../database/services/coding/export-artifact.service';
import { WorkspaceTestResultsService } from '../../database/services/test-results';
import {
  ExportJobData,
  ExportJobProgress,
  JobQueueService
} from '../../job-queue/job-queue.service';
import { JournalService } from '../../database/services/shared';
import {
  DatabaseExportJobData,
  DatabaseExportJobResult
} from '../database/database-export.processor';
import {
  ExportJobStatus,
  type RequestWithUser
} from './dto/workspace-test-results.interfaces';

interface DatabaseExportJobStatusResponse {
  status: string;
  progress: number;
  result?: PublicDatabaseExportJobResult;
  error?: string;
}

type PublicDatabaseExportJobResult = Omit<DatabaseExportJobResult, 'filePath'>;

@ApiTags('Admin Workspace Test Results')
@Controller('admin/workspace')
export class WorkspaceTestResultsExportController {
  private readonly logger = new Logger(WorkspaceTestResultsExportController.name);

  constructor(
    private workspaceTestResultsService: WorkspaceTestResultsService,
    private jobQueueService: JobQueueService,
    private readonly exportArtifactService: ExportArtifactService,
    private journalService: JournalService,
    @InjectQueue('database-export')
    private readonly databaseExportQueue: Queue<DatabaseExportJobData>,
    private readonly downloadTicket: WorkspaceDownloadTicket
  ) { }

  private mapDataExportJobState(
    state: string,
    job: Job<ExportJobData>
  ): string {
    if (isCancelledExport(state, job)) return 'cancelled';

    return state;
  }

  private toPublicProgress(progress: unknown): number {
    if (typeof progress === 'number') {
      return Math.max(0, Math.min(100, Math.round(progress)));
    }

    if (!progress || typeof progress !== 'object') {
      return 0;
    }

    const percentage = Number((progress as Partial<ExportJobProgress>).percentage);
    return Number.isFinite(percentage) ?
      Math.max(0, Math.min(100, Math.round(percentage))) :
      0;
  }

  @Post(':workspace_id/export/sqlite/job')
  @ApiOperation({
    summary: 'Start workspace database export job',
    description:
            'Starts a Bull background job that exports a workspace-specific SQLite database file.'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiOkResponse({
    description: 'Workspace database export job started successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  async startWorkspaceDatabaseExportJob(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Req() req: RequestWithUser
  ): Promise<{ jobId: string; message: string }> {
    const runningJobs = await this.databaseExportQueue.getJobs([
      'active',
      'waiting',
      'prioritized',
      'delayed'
    ]);

    const activeJob = runningJobs.find(job => {
      if (job.data?.isCancelled) {
        return false;
      }

      if ((job.data?.scope || 'system') === 'system') {
        return true;
      }

      return job.data?.workspaceId === workspace_id;
    });

    if (activeJob) {
      const state = await activeJob.getState();
      throw new ConflictException(
        `Ein Datenbank-Export läuft bereits (Job ${activeJob.id}, Status: ${state}).`
      );
    }

    const job = await this.databaseExportQueue.add('database-export', {
      requestedByUserId: Number(req.user.id),
      scope: 'workspace',
      workspaceId: workspace_id
    }, withQueueJobId());

    await this.tryRecordAuditEvent({
      workspaceId: workspace_id,
      actorUserId: req.user.id,
      eventType: 'DATABASE_EXPORT_STARTED',
      entityType: 'workspace',
      entityId: workspace_id,
      result: 'started',
      summary: 'Workspace database export started',
      jobId: job.id
    });

    return {
      jobId: String(job.id),
      message: 'Workspace database export job started successfully.'
    };
  }

  @Get(':workspace_id/export/sqlite/job/:jobId')
  @ApiOperation({
    summary: 'Get workspace database export job status',
    description: 'Returns status and progress (0-100) for a workspace database export job.'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'Bull job ID of the workspace database export'
  })
  @ApiOkResponse({
    description: 'Workspace database export job status retrieved successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  async getWorkspaceDatabaseExportJobStatus(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<DatabaseExportJobStatusResponse> {
    const job = await this.getWorkspaceDatabaseExportJob(jobId, workspace_id);
    const state = await job.getState();
    const status = this.mapJobState(state, job);
    const progressValue = job.progress;
    const progress = this.toNumericProgress(progressValue, status);

    return {
      status,
      progress,
      ...(status === 'completed' && job.returnvalue ?
        { result: this.toPublicJobResult(job.returnvalue as DatabaseExportJobResult) } :
        {}),
      ...((status === 'failed' || status === 'cancelled') && job.failedReason ?
        { error: job.failedReason } :
        {})
    };
  }

  @Get(':workspace_id/export/sqlite/job/:jobId/download')
  @ApiOperation({
    summary: 'Download completed workspace database export',
    description: 'Downloads SQLite with HTTP zstd when accepted. Only the identity representation supports byte ranges.'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'Bull job ID of the workspace database export'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  async downloadWorkspaceDatabaseExport(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Param('jobId') jobId: string,
    @Req() req: RequestWithUser,
    @Res() res: Response
  ): Promise<void> {
    const result = await this.availableDatabaseFile(jobId, workspace_id, Number(req.user.id));
    this.sendDatabaseFile(result, req, res);
  }

  @Get(':workspace_id/export/sqlite/available')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  async availableWorkspaceDatabaseExport(
    @Param('workspace_id', ParseIntPipe) workspaceId: number,
    @Req() req: RequestWithUser
  ): Promise<{ readyJobId?: string; runningJobId?: string }> {
    const ownsJob = (job: Job<DatabaseExportJobData>) => job.data.scope === 'workspace' &&
      job.data.workspaceId === workspaceId && job.data.requestedByUserId === Number(req.user.id);
    const pending = await this.databaseExportQueue.getJobs(['active', 'waiting', 'prioritized', 'delayed']);
    const runningJobId = pending.find(job => ownsJob(job) && !job.data.isCancelled)?.id;
    const cutoff = Date.now() - WORKSPACE_SQLITE_RETENTION_MS;
    for (let offset = 0; ; offset += 50) {
      const jobs = await this.databaseExportQueue.getCompleted(offset, offset + 49);
      for (const job of jobs) {
        if (job.finishedOn && job.finishedOn < cutoff) return { runningJobId };
        const result: DatabaseExportJobResult | undefined = job.returnvalue;
        if (ownsJob(job) && result && result.createdAt > cutoff && fs.existsSync(result.filePath)) {
          return { readyJobId: job.id, runningJobId };
        }
      }
      if (jobs.length < 50) return { runningJobId };
    }
  }

  @Get(':workspace_id/export/sqlite/job/:jobId/download/prepare')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  async prepareDatabaseDownload(
    @Param('workspace_id', ParseIntPipe) workspaceId: number,
    @Param('jobId') jobId: string,
    @Req() req: RequestWithUser,
    @Res() res: Response
  ): Promise<void> {
    await this.availableDatabaseFile(jobId, workspaceId, Number(req.user.id));
    this.downloadTicket.issue(workspaceDownloadPath(req).replace(/\/prepare$/, '/file'), res);
    res.json({});
  }

  @Get(':workspace_id/export/sqlite/job/:jobId/download/file')
  async downloadPreparedDatabaseFile(
    @Param('workspace_id', ParseIntPipe) workspaceId: number,
    @Param('jobId') jobId: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<void> {
    if (!this.downloadTicket.matches(workspaceDownloadPath(req), req.get('cookie'))) {
      throw new NotFoundException('Export download unavailable');
    }
    this.sendDatabaseFile(await this.availableDatabaseFile(jobId, workspaceId), req, res);
  }

  private async availableDatabaseFile(jobId: string, workspaceId: number, userId?: number): Promise<DatabaseExportJobResult> {
    const job = await this.getWorkspaceDatabaseExportJob(jobId, workspaceId);
    if (await job.getState() !== 'completed') {
      throw new BadRequestException('Der Export ist noch nicht abgeschlossen.');
    }
    const result = job.returnvalue as DatabaseExportJobResult | undefined;
    if (!result?.filePath || result.workspaceId !== workspaceId || result.createdAt <= Date.now() - WORKSPACE_SQLITE_RETENTION_MS ||
      !fs.existsSync(result.filePath)) {
      throw new NotFoundException('Die Exportdatei ist nicht mehr verfügbar.');
    }
    if (userId !== undefined && result.requestedByUserId !== userId) {
      throw new ForbiddenException('Dieser Export wurde von einem anderen Benutzer angefordert.');
    }
    return result;
  }

  private sendDatabaseFile(result: DatabaseExportJobResult, req: Request, res: Response): void {
    res.vary('Accept-Encoding');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    const supportsZstd = req.get('Accept-Encoding')?.split(',').some(
      value => value.split(';')[0].trim().toLowerCase() === 'zstd'
    );
    const encodings = supportsZstd ? ['zstd', 'identity'] : ['identity'];
    const encoding = req.acceptsEncodings(...encodings);
    if (!encoding) {
      res.sendStatus(406);
      return;
    }
    if (encoding === 'identity') {
      res.download(result.filePath, result.fileName, { headers: { 'Content-Type': 'application/x-sqlite3' } });
      return;
    }

    // The streamed representation exists but has no ETag or Last-Modified of its own.
    // Only the wildcard matches it. Evaluate If-Match first, including on HEAD.
    const ifMatch = req.get('If-Match');
    if (ifMatch !== undefined && ifMatch !== '*') {
      res.status(412).end();
      return;
    }
    if (req.get('If-None-Match') === '*') {
      res.status(304).end();
      return;
    }

    res.attachment(result.fileName);
    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Encoding', 'zstd');
    res.setHeader('Accept-Ranges', 'none');
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    // RFC 9659 limits HTTP encoders to an 8 MiB window. Match repeated data across SQLite pages.
    const compressor = createZstdCompress({
      params: {
        [constants.ZSTD_c_compressionLevel]: 3,
        [constants.ZSTD_c_windowLog]: 23,
        [constants.ZSTD_c_enableLongDistanceMatching]: 1
      }
    });
    const started = Date.now();
    let encodedBytes = 0;
    compressor.on('data', (chunk: Buffer) => { encodedBytes += chunk.length; });
    pipeline(fs.createReadStream(result.filePath, { highWaterMark: 256 * 1024 }), compressor, res, error => {
      if (error) {
        this.logger.warn(`SQLite download interrupted (${error.message})`);
      } else {
        this.logger.log(
          `SQLite download completed (zstd, ${compressor.bytesWritten} input bytes, ${encodedBytes} encoded bytes, ${Date.now() - started} ms)`
        );
      }
    });
  }

  @Get(':workspace_id/results/export')
  @ApiOperation({
    summary: 'Export test results',
    description: 'Exports test results for a workspace as CSV'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiResponse({
    status: 200,
    description: 'CSV file downloaded successfully',
    content: {
      'text/csv': {
        schema: {
          type: 'string',
          format: 'binary'
        }
      }
    }
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  async exportTestResults(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Res() response: Response
  ): Promise<void> {
    try {
      response.setHeader('Content-Type', 'text/csv');
      response.setHeader(
        'Content-Disposition',
        `attachment; filename=workspace-${workspace_id}-results-${new Date().toISOString().split('T')[0]
        }.csv`
      );

      await this.workspaceTestResultsService.exportTestResults(
        workspace_id,
        response
      );
    } catch (error) {
      if (!response.headersSent) {
        response.status(500).json({ error: 'Failed to export test results' });
      }
    }
  }

  @Post(':workspace_id/results/export/job')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiOperation({
    summary: 'Start background export of test results',
    description:
            'Starts a background job to export test results for a workspace as CSV'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiOkResponse({
    description: 'Export job started successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  async startExportTestResultsJob(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Req() req: RequestWithUser,
    @ValidatedBody('WorkspaceTestResultsExportController_startExportTestResultsJob', true)
                                         filters?: RequestBody<'WorkspaceTestResultsExportController_startExportTestResultsJob'>
  ): Promise<{ jobId: string; message: string }> {
    const job = await this.jobQueueService.addExportJob({
      workspaceId: Number(workspace_id),
      userId: Number(req.user.id),
      exportType: 'test-results',
      authToken: req.headers.authorization?.replace('Bearer ', ''),
      testResultFilters: filters
    });

    await this.tryRecordAuditEvent({
      workspaceId: workspace_id,
      actorUserId: req.user.id,
      eventType: 'TEST_RESULTS_EXPORT_STARTED',
      entityType: 'test-results-export',
      entityId: workspace_id,
      result: 'started',
      summary: 'Test results export started',
      jobId: job.id,
      details: {
        exportType: 'test-results',
        hasFilters: Boolean(filters && Object.keys(filters).length > 0)
      }
    });

    return {
      jobId: requireJobId(job),
      message: 'Export job started successfully'
    };
  }

  @Post(':workspace_id/results/export/logs/job')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  @ApiOperation({
    summary: 'Start background export of test logs',
    description:
            'Starts a background job to export test logs for a workspace as CSV (re-importable)'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiOkResponse({
    description: 'Export job started successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  async startExportTestLogsJob(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Req() req: RequestWithUser,
    @ValidatedBody('WorkspaceTestResultsExportController_startExportTestLogsJob', true)
                                         filters?: RequestBody<'WorkspaceTestResultsExportController_startExportTestLogsJob'>
  ): Promise<{ jobId: string; message: string }> {
    const job = await this.jobQueueService.addExportJob({
      workspaceId: Number(workspace_id),
      userId: Number(req.user.id),
      exportType: 'test-logs',
      authToken: req.headers.authorization?.replace('Bearer ', ''),
      testResultFilters: filters
    });

    await this.tryRecordAuditEvent({
      workspaceId: workspace_id,
      actorUserId: req.user.id,
      eventType: 'TEST_LOGS_EXPORT_STARTED',
      entityType: 'test-logs-export',
      entityId: workspace_id,
      result: 'started',
      summary: 'Test logs export started',
      jobId: job.id,
      details: {
        exportType: 'test-logs',
        hasFilters: Boolean(filters && Object.keys(filters).length > 0)
      }
    });

    return {
      jobId: requireJobId(job),
      message: 'Export job started successfully'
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

  @Get(':workspace_id/results/export/jobs')
  @ApiOperation({
    summary: 'Get export jobs',
    description: 'Retrieves a list of export jobs for a workspace'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiOkResponse({
    description: 'List of export jobs retrieved successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  async getExportJobs(
    @Param('workspace_id', ParseIntPipe) workspace_id: number
  ): Promise<ExportJobStatus[]> {
    const jobs = await this.jobQueueService.getExportJobs(Number(workspace_id));

    const result: ExportJobStatus[] = [];
    for (const job of jobs) {
      const status = await this.getPublicExportStatus(job);
      if (status) result.push(status);
    }

    return result.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  @Get(':workspace_id/results/export/jobs/:jobId')
  @ApiOperation({ summary: 'Get a test results or test logs export job by ID' })
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'jobId', type: String })
  @ApiOkResponse({ description: 'The current export job status.' })
  @ApiResponse({ status: 404, description: 'The export job or its completed file is unavailable.' })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  async getExportJobStatus(
    @Param('workspace_id', ParseIntPipe) workspaceId: number,
    @Param('jobId') jobId: string
  ): Promise<ExportJobStatus> {
    const job = await this.jobQueueService.getExportJob(jobId);
    if (job && Number(job.data.workspaceId) === workspaceId && isTestDataCsvExport(job.data.exportType)) {
      const status = await this.getPublicExportStatus(job);
      if (status) return status;
    }
    throw new NotFoundException('Export job not found or expired.');
  }

  private async getPublicExportStatus(job: Job<ExportJobData>): Promise<ExportJobStatus | null> {
    const state = await job.getState();
    if (state === 'unknown') return null;

    const jobId = requireJobId(job);
    const { exportType } = job.data;
    const status = this.mapDataExportJobState(state, job);
    if (status === 'completed' && isTestDataCsvExport(exportType) && !(await this.exportArtifactService.getArtifact(jobId, { strict: true }))) {
      return null;
    }
    return {
      jobId,
      status,
      progress: this.toPublicProgress(job.progress),
      exportType,
      createdAt: new Date(job.timestamp),
      error: job.failedReason ?? ''
    };
  }

  @Get(':workspace_id/results/export/jobs/:jobId/download')
  @ApiOperation({
    summary: 'Download export job result',
    description: 'Downloads the result file of a completed export job'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiParam({ name: 'jobId', type: String, description: 'ID of the job' })
  @ApiOkResponse({
    description: 'File downloaded successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  async downloadExportJobResult(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Param('jobId') jobId: string,
    @Res() res: Response
  ): Promise<void> {
    const result = await this.exportArtifactService.getArtifact(jobId);

    if (!result) {
      throw new BadRequestException('Export result not found or expired.');
    }

    if (Number(result.workspaceId) !== Number(workspace_id)) {
      throw new BadRequestException('Invalid workspace ID.');
    }

    res.download(result.filePath, result.fileName);
  }

  @Delete(':workspace_id/results/export/jobs/:jobId')
  @ApiOperation({
    summary: 'Delete export job',
    description: 'Deletes an export job'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiParam({ name: 'jobId', type: String, description: 'ID of the job' })
  @ApiOkResponse({
    description: 'Job deleted successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  async deleteExportJob(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    const success = await this.jobQueueService.deleteExportJob(jobId, workspace_id);
    if (!success) {
      throw new BadRequestException('Failed to delete job');
    }
    return { success: true, message: 'Job deleted successfully' };
  }

  @Post(':workspace_id/results/export/jobs/:jobId/cancel')
  @HttpCode(200)
  @ApiResponse({ status: 404, description: 'Export job not found in this workspace.', schema: httpErrorSchema })
  @ApiResponse({ status: 409, description: 'The export job has already finished.', schema: httpErrorSchema })
  @ApiResponse({ status: 500, description: 'Cancellation could not be processed.', schema: httpErrorSchema })
  @ApiOperation({
    summary: 'Cancel export job',
    description: 'Cancels an active or queued test results/logs export job'
  })
  @ApiParam({
    name: 'workspace_id',
    type: Number,
    description: 'ID of the workspace'
  })
  @ApiParam({ name: 'jobId', type: String, description: 'ID of the job' })
  @ApiOkResponse({
    description: 'Job cancellation requested successfully.',
    schema: { type: 'object', required: ['success', 'message'], properties: { success: { type: 'boolean' }, message: { type: 'string' } } }
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @RequireAccessLevel(3)
  async cancelExportJob(
    @Param('workspace_id', ParseIntPipe) workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    const job = await this.jobQueueService.getExportJob(jobId);
    if (!job ||
      job.data.workspaceId !== Number(workspace_id) ||
      !isTestDataCsvExport(job.data.exportType)
    ) {
      throw new NotFoundException('Export job not found');
    }

    const state = await job.getState();
    if (state === 'completed') {
      throw new ConflictException('Job already completed');
    }
    if (state === 'failed' && !job.data.isCancelled) {
      throw new ConflictException('Job already failed');
    }

    const marked = await this.jobQueueService.markExportJobCancelled(jobId, workspace_id);
    const cancelled = await this.jobQueueService.cancelExportJob(jobId, workspace_id);

    const stateAfterCancellationRequest = await job.getState();
    if (stateAfterCancellationRequest === 'completed') {
      if (marked || job.data.isCancelled) {
        return {
          success: true,
          message: 'Export job cancellation requested'
        };
      }
      throw new ConflictException('Job already completed');
    }

    if (!marked && !cancelled) {
      throw new InternalServerErrorException('Export job cancellation could not be requested');
    }

    return {
      success: true,
      message: 'Export job cancellation requested'
    };
  }

  private async getWorkspaceDatabaseExportJob(
    jobId: string,
    workspaceId: number
  ): Promise<Job<DatabaseExportJobData>> {
    const job = await this.databaseExportQueue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(`Export job with ID ${jobId} not found.`);
    }

    if (job.data?.scope !== 'workspace' || job.data?.workspaceId !== workspaceId) {
      throw new NotFoundException(`Export job with ID ${jobId} not found.`);
    }

    return job;
  }

  private mapJobState(
    state: string,
    job: Job<DatabaseExportJobData>
  ): 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' {
    if (
      (state === 'waiting' || state === 'prioritized' || state === 'delayed' || state === 'active') &&
      job.data?.isCancelled
    ) {
      return 'cancelled';
    }

    if (state === 'failed' && job.failedReason?.toLowerCase().includes('cancel')) {
      return 'cancelled';
    }

    switch (state) {
      case 'waiting':
      case 'prioritized':
      case 'delayed':
        return 'queued';
      case 'active':
        return 'running';
      case 'completed':
        return 'completed';
      case 'failed':
        return 'failed';
      default:
        return 'failed';
    }
  }

  private toNumericProgress(progress: unknown, status: string): number {
    if (typeof progress === 'number') {
      return Math.max(0, Math.min(100, Math.round(progress)));
    }

    if (status === 'completed') {
      return 100;
    }

    return 0;
  }

  private toPublicJobResult(
    result: DatabaseExportJobResult
  ): PublicDatabaseExportJobResult {
    return {
      fileName: result.fileName,
      fileSize: result.fileSize,
      createdAt: result.createdAt,
      requestedByUserId: result.requestedByUserId,
      scope: result.scope,
      workspaceId: result.workspaceId
    };
  }
}
