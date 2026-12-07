import {
  BadRequestException,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import * as fs from 'fs';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { withQueueJobId } from '../../job-queue/job-queue.util';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AdminGuard } from '../admin.guard';
import {
  DatabaseExportJobData,
  DatabaseExportJobResult
} from './database-export.processor';

interface RequestWithUser extends Request {
  user: {
    id: number | string;
  };
}

interface DatabaseExportJobStatusResponse {
  status: string;
  progress: number;
  result?: PublicDatabaseExportJobResult;
  error?: string;
}

type PublicDatabaseExportJobResult = Omit<DatabaseExportJobResult, 'filePath'>;

@Controller('admin/database')
@ApiTags('admin')
export class DatabaseAdminController {
  constructor(
    @InjectQueue('database-export')
    private readonly databaseExportQueue: Queue<DatabaseExportJobData>,
    private readonly jobQueueService: JobQueueService
  ) {}

  @Post('export/sqlite/job')
  @ApiOperation({
    summary: 'Start database export job',
    description:
      'Starts a Bull background job that exports the PostgreSQL database to a SQLite file.'
  })
  @ApiOkResponse({
    description: 'Database export job started successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  async startDatabaseExportJob(
    @Req() req: RequestWithUser
  ): Promise<{ jobId: string; message: string }> {
    const runningJobs = await this.databaseExportQueue.getJobs([
      'active',
      'waiting',
      'prioritized',
      'delayed'
    ]);

    const activeJob = runningJobs.find(job => !job.data?.isCancelled);
    if (activeJob) {
      const state = await activeJob.getState();
      throw new ConflictException(
        `Ein Datenbank-Export läuft bereits (Job ${activeJob.id}, Status: ${state}).`
      );
    }

    const job = await this.databaseExportQueue.add('database-export', {
      scope: 'system',
      requestedByUserId: Number(req.user.id)
    }, withQueueJobId());

    return {
      jobId: String(job.id),
      message: 'Database export job started successfully.'
    };
  }

  @Get('export/sqlite/job/:jobId')
  @ApiOperation({
    summary: 'Get database export job status',
    description: 'Returns status and progress (0-100) for a database export job.'
  })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'Bull job ID of the database export'
  })
  @ApiOkResponse({
    description: 'Database export job status retrieved successfully.'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  async getDatabaseExportJobStatus(
    @Param('jobId') jobId: string
  ): Promise<DatabaseExportJobStatusResponse> {
    const job = await this.databaseExportQueue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(`Export job with ID ${jobId} not found.`);
    }

    const state = await job.getState();
    if (state === 'completed' && job.returnvalue && !await this.jobQueueService.isDatabaseExportPublished(jobId, job.returnvalue)) {
      throw new NotFoundException('Die Exportdatei ist nicht mehr verfügbar.');
    }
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

  @Get('export/sqlite/job/:jobId/download')
  @ApiOperation({
    summary: 'Download completed database export',
    description: 'Downloads the SQLite file of a completed database export job.'
  })
  @ApiParam({
    name: 'jobId',
    type: String,
    description: 'Bull job ID of the database export'
  })
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, AdminGuard)
  async downloadDatabaseExport(
    @Param('jobId') jobId: string,
    @Req() req: RequestWithUser,
    @Res() res: Response
  ): Promise<void> {
    const job = await this.databaseExportQueue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(`Export job with ID ${jobId} not found.`);
    }

    const state = await job.getState();
    if (state !== 'completed') {
      throw new BadRequestException(
        'Der Export ist noch nicht abgeschlossen und kann noch nicht heruntergeladen werden.'
      );
    }

    const result = job.returnvalue as DatabaseExportJobResult | undefined;
    if (!result?.filePath) {
      throw new NotFoundException('Export result metadata is missing.');
    }

    if (result.requestedByUserId !== Number(req.user.id)) {
      throw new ForbiddenException(
        'Dieser Export wurde von einem anderen Benutzer angefordert.'
      );
    }

    if (!await this.jobQueueService.isDatabaseExportPublished(jobId, result) || !fs.existsSync(result.filePath)) {
      throw new NotFoundException('Die Exportdatei wurde nicht gefunden.');
    }

    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.setHeader('Content-Length', String(result.fileSize));

    const stream = fs.createReadStream(result.filePath);
    this.cleanupExportFileAfterResponse(res, result.filePath);
    stream.on('error', () => {
      this.cleanupExportFile(result.filePath);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Fehler beim Lesen der Exportdatei.' });
      }
    });

    stream.pipe(res);
  }

  private mapJobState(
    state: string,
    job: Job<DatabaseExportJobData>
  ): 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' {
    if (
      (state === 'waiting' || state === 'delayed' || state === 'active') &&
      job.data?.isCancelled
    ) {
      return 'cancelled';
    }

    if (state === 'failed' && job.failedReason?.toLowerCase().includes('cancel')) {
      return 'cancelled';
    }

    switch (state) {
      case 'waiting':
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

  private cleanupExportFileAfterResponse(
    res: Response,
    filePath: string
  ): void {
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      this.cleanupExportFile(filePath);
    };

    res.once('finish', cleanup);
    res.once('close', () => {
      if (res.writableEnded) {
        cleanup();
      }
    });
  }

  private cleanupExportFile(filePath: string): void {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Best-effort cleanup; download failures should surface through the stream.
    }
  }
}
