import {
  Injectable, Logger, BadRequestException, ForbiddenException, NotFoundException
} from '@nestjs/common';
import { isCancelledExport } from '../../job-queue/exceptions/export-job-cancelled.exception';
import { requireJobId } from '../../job-queue/job-queue.util';
import { getErrorMessage, getErrorStack } from '../../utils/error.util';
import type { RequestBody } from '../../../../../../api-dto/request-contracts';
import {
  JobQueueService,
  ExportJobProgress,
  ExportJobResult
} from '../../job-queue/job-queue.service';
import { ExportArtifactService } from '../../database/services/coding';
import {
  BackgroundExportRequest, ExportJobErrorMetadataDto,
  ExportJobProgressPhaseDto,
  ExportJobResultDto,
  ExportJobStateDto,
  ExportJobStatusBaseDto,
  ExportJobStatusResponseDto,
  ExportRequestValidationError, ITEM_MATRIX_UNRESOLVED_CELLS_ERROR_CODE,
  parseExportRequest
} from '../../../../../../api-dto/coding/export-request.dto';
import { parseItemMatrixExportIncompleteError } from '../../database/services/coding/item-matrix-export-incomplete.error';

export type CodingExportListEntry = Omit<ExportJobStatusBaseDto, 'result' | 'error'> & {
  jobId: string;
  exportType: string;
  createdAt: number;
};

@Injectable()
export class CodingExportJobsService {
  private readonly logger = new Logger(CodingExportJobsService.name);

  constructor(
    private readonly jobQueueService: JobQueueService,
    private readonly exportArtifactService: ExportArtifactService
  ) {}

  private mapExportJobState(
    state: string,
    job: { data?: { isCancelled?: boolean }; failedReason?: string }
  ): ExportJobStateDto {
    if (isCancelledExport(state, job)) return 'cancelled';

    switch (state) {
      case 'completed':
        return 'completed';
      case 'failed':
        return 'failed';
      case 'active':
        return 'processing';
      case 'waiting':
      case 'delayed':
      case 'stuck':
        return 'pending';
      case 'paused':
        return 'paused';
      default:
        this.logger.warn(`Unknown export job state "${state}"; using pending`);
        return 'pending';
    }
  }

  private async getPublicExportErrorDetails(
    jobId: string,
    error?: string
  ): Promise<ExportJobErrorMetadataDto> {
    const itemMatrixError = parseItemMatrixExportIncompleteError(error);
    if (itemMatrixError) {
      return {
        errorCode: ITEM_MATRIX_UNRESOLVED_CELLS_ERROR_CODE,
        errorDetails: await this.exportArtifactService.getErrorDetails(
          jobId,
          itemMatrixError.total
        )
      };
    }
    const worksheetLimitMatch = error?.match(
      /enthaelt\s+(\d+)\s+Unit-Variable-Kombinationen[\s\S]*Limit von\s+(\d+)\s+Tabellenblaettern/i
    );
    if (!worksheetLimitMatch) {
      return {};
    }

    return {
      errorCode: 'EXPORT_TOO_MANY_WORKSHEETS',
      errorDetails: {
        actual: Number(worksheetLimitMatch[1]),
        max: Number(worksheetLimitMatch[2])
      }
    };
  }

  private toPublicExportProgress(progress: unknown): {
    progress: number;
    progressPhase?: ExportJobProgressPhaseDto;
    processedRows?: number;
    totalRows?: number;
    progressMessage?: string;
  } {
    if (typeof progress === 'number') {
      return {
        progress: Math.max(0, Math.min(100, Math.round(progress)))
      };
    }

    if (!progress || typeof progress !== 'object') {
      return { progress: 0 };
    }

    const progressObject = progress as Partial<ExportJobProgress>;
    const percentage = Number(progressObject.percentage);
    const processedRows = Number(progressObject.processedRows);
    const totalRows = Number(progressObject.totalRows);

    return {
      progress: Number.isFinite(percentage) ?
        Math.max(0, Math.min(100, Math.round(percentage))) :
        0,
      ...(progressObject.phase ? { progressPhase: progressObject.phase } : {}),
      ...(Number.isFinite(processedRows) ? { processedRows } : {}),
      ...(Number.isFinite(totalRows) ? { totalRows } : {}),
      ...(progressObject.message ?
        { progressMessage: progressObject.message } :
        {})
    };
  }

  private toPublicExportJobResult(
    result: ExportJobResult
  ): ExportJobResultDto {
    return {
      fileId: result.fileId,
      fileName: result.fileName,
      fileSize: result.fileSize,
      workspaceId: result.workspaceId,
      userId: result.userId,
      exportType: result.exportType,
      createdAt: result.createdAt
    };
  }

  async startExportJob(workspaceId: number, userId: number, body: RequestBody<'BackgroundExportRequest'>): Promise<{ jobId: string; message: string }> {
    let request: BackgroundExportRequest;
    try {
      request = parseExportRequest(body);
    } catch (error) {
      if (error instanceof ExportRequestValidationError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    try {
      const job = await this.jobQueueService.addExportJob({
        ...request,
        workspaceId,
        userId
      });

      this.logger.log(
        `Export job ${job.id} created for workspace ${workspaceId}, type: ${request.exportType}`
      );

      return {
        jobId: requireJobId(job),
        message: `Export job created successfully. Job ID: ${job.id}`
      };
    } catch (error) {
      this.logger.error(
        `Error creating export job: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw error;
    }
  }

  async getExportJobStatus(workspaceId: number, jobId: string): Promise<ExportJobStatusResponseDto> {
    try {
      const job = await this.jobQueueService.getExportJob(jobId);
      if (!job) {
        return { error: `Export job with ID ${jobId} not found` };
      }
      if (job.data.workspaceId !== workspaceId) {
        return { error: 'Access denied to this export' };
      }

      const state = await job.getState();
      const progress = this.toPublicExportProgress(job.progress);
      const failedReason = job.failedReason;
      const status = this.mapExportJobState(state, job);

      return {
        status,
        ...progress,
        ...(status === 'completed' && job.returnvalue ?
          {
            result: this.toPublicExportJobResult(
              job.returnvalue as ExportJobResult
            )
          } :
          {}),
        ...(status === 'failed' && failedReason ?
          {
            error: failedReason,
            ...await this.getPublicExportErrorDetails(
              job.id?.toString() || jobId,
              failedReason
            )
          } :
          {})
      };
    } catch (error) {
      this.logger.error(
        `Error getting export job status: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw error;
    }
  }

  async getExportJobs(workspaceId: number): Promise<CodingExportListEntry[]> {
    try {
      const jobs = await this.jobQueueService.getExportJobs(workspaceId);

      return await Promise.all(
        jobs.map(async job => {
          const state = await job.getState();
          const progress = this.toPublicExportProgress(job.progress);

          return {
            jobId: requireJobId(job),
            status: this.mapExportJobState(state, job),
            ...progress,
            exportType: job.data.exportType,
            createdAt: job.timestamp
          };
        })
      );
    } catch (error) {
      this.logger.error(
        `Error getting export jobs: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw error;
    }
  }

  async deleteExportJob(workspaceId: number, jobId: string): Promise<{ success: boolean; message: string }> {
    try {
      const job = await this.jobQueueService.getExportJob(jobId);
      if (!job) {
        return {
          success: false,
          message: 'Export job not found'
        };
      }
      if (job.data.workspaceId !== workspaceId) {
        return {
          success: false,
          message: 'Access denied to this export'
        };
      }

      await this.exportArtifactService.deleteArtifacts(jobId);

      const success = await this.jobQueueService.deleteExportJob(jobId, workspaceId);
      if (success) {
        return {
          success: true,
          message: 'Export job deleted successfully'
        };
      }
      return {
        success: false,
        message: 'Export job not found'
      };
    } catch (error) {
      this.logger.error(
        `Error deleting export job: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw error;
    }
  }

  async cancelExportJob(workspaceId: number, jobId: string): Promise<{ success: boolean; message: string }> {
    const result = await this.jobQueueService.cancelExportJob(jobId, workspaceId);
    switch (result) {
      case 'missing': return { success: false, message: 'Export job not found' };
      case 'forbidden': return { success: false, message: 'Access denied to this export' };
      case 'completed': return { success: false, message: 'Job already completed' };
      case 'failed': return { success: false, message: 'Job already failed' };
      case 'requested': return {
        success: true,
        message: 'Export job cancellation requested (job will stop at next checkpoint)'
      };
      case 'removed':
      case 'cancelled': return { success: true, message: 'Export job cancelled successfully' };
      default: return { success: false, message: 'Export job cancellation could not be requested' };
    }
  }

  async assertFailedItemMatrix(workspaceId: number, jobId: string, message: string): Promise<void> {
    const job = await this.jobQueueService.getExportJob(jobId);
    if (!job) throw new NotFoundException('Export job not found');
    if (job.data.workspaceId !== workspaceId) throw new ForbiddenException('Access denied to this export');
    if (job.data.exportType !== 'item-matrix' || await job.getState() !== 'failed') {
      throw new BadRequestException(message);
    }
  }
}
