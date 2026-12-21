import {
  ForbiddenException, Controller, Get, Query, Res, Req, UseGuards, Post, Param, Delete, Logger, BadRequestException, NotFoundException,
  ParseBoolPipe, DefaultValuePipe, ParseEnumPipe
} from '@nestjs/common';
import {
  ApiOkResponse, ApiBadRequestResponse, ApiParam, ApiQuery, ApiTags
} from '@nestjs/swagger';
import { Response, Request } from 'express';
import * as fs from 'fs';
import {
  defaultExportVersion, exportQueries, exportResponses, exportVersionQuery
} from './coding-export.openapi';
import { CodingExportJobsService, type CodingExportListEntry } from './coding-export-jobs.service';
import { exportContentType, pipeExportStream, sendExcelExport } from './coding-export-download';
import { getErrorMessage, getErrorStack } from '../../utils/error.util';
import type { RequestBody } from '../../../../../../api-dto/request-contracts';
import { ValidatedBody } from '../../http/validated-body.decorator';
import { rethrowDownloadError } from '../../http/download-error';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { WorkspaceGuard } from './workspace.guard';
import { WorkspaceId } from './workspace.decorator';
import { AccessLevelGuard, RequireAccessLevel } from './access-level.guard';
import {
  CodingExportService,
  CodingExportOrchestratorService,
  CodingListExportService,
  CodingPsychometricExportService,
  ExportArtifactService
} from '../../database/services/coding';
import type { AggregatedExportOptions } from '../../database/services/coding/coding-export.types';
import { PsychometricDomainCandidatesDto } from '../../../../../../api-dto/coding/psychometric-discrimination.dto';
import {
  EXPORT_VERSIONS,
  type ExportVersion,
  ExportJobStatusResponseDto, ItemDatasetOptionsDto,
  ItemMatrixDiagnosticsArchiveEntryDto,
  ItemMatrixExportDiagnosticsDto
} from '../../../../../../api-dto/coding/export-request.dto';

type RequestUser = { id?: number | string; userId?: number | string };

type ByVariableExportEstimateResponse = {
  exportType: 'by-variable' | 'by-variable-compact';
  unitVariableCount: number;
  worksheetLimit: number | null;
  exceedsWorksheetLimit: boolean;
};

@ApiTags('Admin Workspace Coding')
@RequireAccessLevel(2)
@Controller('admin/workspace')
export class WorkspaceCodingExportController {
  private readonly logger = new Logger(WorkspaceCodingExportController.name);

  constructor(
    private readonly codingListExportService: CodingListExportService,
    private readonly codingExportService: CodingExportService,
    private readonly codingExportOrchestratorService: CodingExportOrchestratorService,
    private readonly jobs: CodingExportJobsService,
    private readonly codingPsychometricExportService: CodingPsychometricExportService,
    private readonly exportArtifactService: ExportArtifactService
  ) {}

  private parseVersionedExportMissingsProfileId(value?: string): number {
    if (value === undefined || value === '') {
      throw new BadRequestException(
        'Versioned exports require missingsProfileId to be a positive integer'
      );
    }
    const profileId = Number(value);
    if (!Number.isSafeInteger(profileId) || profileId <= 0) {
      throw new BadRequestException(
        'missingsProfileId must be a positive integer'
      );
    }
    return profileId;
  }

  private getRequestUserId(req: Request): number {
    const user = (req as Request & { user?: RequestUser }).user;
    const userId = Number(user?.id ?? user?.userId);

    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException('Authenticated user id is invalid');
    }

    return userId;
  }

  @Get(':workspace_id/coding/coding-list')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.trainingRequired)
  @ApiOkResponse(exportResponses.getCodingListAsCsv)
  async getCodingListAsCsv(
    @WorkspaceId() workspace_id: number,
    @Query('authToken') authToken: string,
    @Query('serverUrl') serverUrl: string,
    @Query('trainingRequired', new ParseBoolPipe({ optional: true })) trainingRequired: boolean | undefined,
    @Res() res: Response
  ): Promise<void> {
    return this.codingListExportService.exportCodingListAsCsv(
      workspace_id,
      authToken,
      serverUrl,
      res,
      trainingRequired
    );
  }

  @Get(':workspace_id/coding/coding-list/excel')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.requiredAuthToken)
  @ApiQuery(exportQueries.serverUrl)
  @ApiQuery(exportQueries.trainingRequired)
  @ApiOkResponse(exportResponses.getCodingListAsExcel)
  async getCodingListAsExcel(
    @WorkspaceId() workspace_id: number,
    @Query('authToken') authToken: string,
    @Query('serverUrl') serverUrl: string,
    @Query('trainingRequired', new ParseBoolPipe({ optional: true })) trainingRequired: boolean | undefined,
    @Res() res: Response
  ): Promise<void> {
    return this.codingListExportService.exportCodingListAsExcel(
      workspace_id,
      authToken,
      serverUrl,
      res,
      trainingRequired
    );
  }

  @Get(':workspace_id/coding/coding-list/json')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.requiredAuthToken)
  @ApiQuery(exportQueries.serverUrl)
  @ApiQuery(exportQueries.trainingRequired)
  @ApiOkResponse(exportResponses.getCodingListAsJson)
  async getCodingListAsJson(
    @WorkspaceId() workspace_id: number,
    @Query('authToken') authToken: string,
    @Query('serverUrl') serverUrl: string,
    @Query('trainingRequired', new ParseBoolPipe({ optional: true })) trainingRequired: boolean | undefined,
    @Res() res: Response
  ): Promise<void> {
    return this.codingListExportService.exportCodingListAsJson(
      workspace_id,
      authToken,
      serverUrl,
      res,
      trainingRequired
    );
  }

  @Get(':workspace_id/coding/results-by-version')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportVersionQuery)
  @ApiBadRequestResponse({ description: 'Invalid coding version or export parameters' })
  @ApiQuery(exportQueries.requiredAuthToken)
  @ApiQuery(exportQueries.serverUrl)
  @ApiQuery(exportQueries.includeReplayUrls)
  @ApiQuery(exportQueries.includeResponseValues)
  @ApiQuery(exportQueries.includeGeoGebraResponseValues)
  @ApiQuery(exportQueries.missingsProfileId)
  @ApiOkResponse(exportResponses.getCodingResultsByVersion)
  async getCodingResultsByVersion(
    @WorkspaceId() workspace_id: number,
    @Query('version', new DefaultValuePipe(defaultExportVersion), new ParseEnumPipe(EXPORT_VERSIONS)) version: ExportVersion,
    @Query('authToken') authToken: string,
    @Query('serverUrl') serverUrl: string,
    @Query('includeReplayUrls', new DefaultValuePipe(false), ParseBoolPipe)
                   includeReplayUrls: boolean,
    @Query('includeResponseValues', new DefaultValuePipe(true), ParseBoolPipe)
                   includeResponseValues: boolean,
    @Query('includeGeoGebraResponseValues', new DefaultValuePipe(false), ParseBoolPipe)
                   includeGeoGebraResponseValues: boolean,
                   @Res() res: Response,
                   @Query('missingsProfileId') missingsProfileId?: string
  ): Promise<void> {
    try {
      const resolvedMissingsProfileId = this.parseVersionedExportMissingsProfileId(missingsProfileId);
      const csvStream =
        await this.codingExportOrchestratorService.exportResultsByVersionAsCsv({
          workspaceId: workspace_id,
          version,
          authToken: authToken || '',
          serverUrl,
          includeReplayUrl: includeReplayUrls,
          includeResponseValues,
          includeGeoGebraResponseValues,
          missingsProfileId: resolvedMissingsProfileId
        });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="coding-results-${version}-${new Date()
          .toISOString()
          .slice(0, 10)}.csv"`
      );

      // Excel compatibility: UTF-8 BOM
      res.write('\uFEFF');
      await pipeExportStream(
        csvStream,
        res,
        `Error streaming coding results export for workspace ${workspace_id}, version ${version}`
      );
    } catch (error) {
      this.logger.error(
        `Error preparing coding results export for workspace ${workspace_id}, version ${version}: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );

      if (!res.headersSent) {
        if (error instanceof BadRequestException) {
          res.status(error.getStatus()).json(error.getResponse());
        } else {
          res.status(500).json({ error: 'Export failed' });
        }
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  }

  @Get(':workspace_id/coding/results-by-version/excel')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportVersionQuery)
  @ApiBadRequestResponse({ description: 'Invalid coding version or export parameters' })
  @ApiQuery(exportQueries.requiredAuthToken)
  @ApiQuery(exportQueries.serverUrl)
  @ApiQuery(exportQueries.includeReplayUrls)
  @ApiQuery(exportQueries.includeResponseValues)
  @ApiQuery(exportQueries.includeGeoGebraResponseValues)
  @ApiQuery(exportQueries.includeGeoGebraFiles)
  @ApiQuery(exportQueries.missingsProfileId)
  @ApiOkResponse(exportResponses.getCodingResultsByVersionAsExcel)
  async getCodingResultsByVersionAsExcel(
    @WorkspaceId() workspace_id: number,
    @Query('version', new DefaultValuePipe(defaultExportVersion), new ParseEnumPipe(EXPORT_VERSIONS)) version: ExportVersion,
    @Query('authToken') authToken: string,
    @Query('serverUrl') serverUrl: string,
    @Query('includeReplayUrls', new DefaultValuePipe(false), ParseBoolPipe)
                   includeReplayUrls: boolean,
    @Query('includeResponseValues', new DefaultValuePipe(true), ParseBoolPipe)
                   includeResponseValues: boolean,
    @Query('includeGeoGebraResponseValues', new DefaultValuePipe(false), ParseBoolPipe)
                   includeGeoGebraResponseValues: boolean,
    @Query('includeGeoGebraFiles', new DefaultValuePipe(false), ParseBoolPipe)
                   includeGeoGebraFiles: boolean,
                   @Res() res: Response,
                   @Query('missingsProfileId') missingsProfileId?: string
  ): Promise<void> {
    if (includeGeoGebraFiles && !includeResponseValues) {
      throw new BadRequestException(
        'GeoGebra file packages require response values because links are written to the value column'
      );
    }

    const resolvedMissingsProfileId = this.parseVersionedExportMissingsProfileId(missingsProfileId);
    const buffer =
      await this.codingExportOrchestratorService.exportResultsByVersionAsExcel({
        workspaceId: workspace_id,
        version,
        authToken: authToken || '',
        serverUrl,
        includeReplayUrl: includeReplayUrls,
        includeResponseValues,
        includeGeoGebraResponseValues,
        includeGeoGebraFiles,
        missingsProfileId: resolvedMissingsProfileId
      });

    res.setHeader(
      'Content-Type',
      includeGeoGebraFiles ?
        'application/zip' :
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="coding-results-${version}-${new Date()
        .toISOString()
        .slice(0, 10)}.${includeGeoGebraFiles ? 'zip' : 'xlsx'}"`
    );

    res.send(buffer);
  }

  @Get(':workspace_id/coding/export/aggregated')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.outputCommentsInsteadOfCodes)
  @ApiQuery(exportQueries.includeReplayUrl)
  @ApiQuery(exportQueries.authToken)
  @ApiQuery(exportQueries.anonymizeCoders)
  @ApiQuery(exportQueries.usePseudoCoders)
  @ApiQuery(exportQueries.doubleCodingMethod)
  @ApiQuery(exportQueries.includeComments)
  @ApiQuery(exportQueries.includeModalValue)
  @ApiQuery(exportQueries.excludeAutoCoded)
  @ApiOkResponse(exportResponses.exportCodingResultsAggregated)
  async exportCodingResultsAggregated(
    @WorkspaceId() workspace_id: number,
    @Res() res: Response,
    @Req() req: Request,
    @Query('outputCommentsInsteadOfCodes', new ParseBoolPipe({ optional: true }))
                   outputCommentsInsteadOfCodes?: boolean,
                   @Query('includeReplayUrl', new ParseBoolPipe({ optional: true })) includeReplayUrl?: boolean,
                   @Query('authToken') authToken?: string,
                   @Query('anonymizeCoders', new ParseBoolPipe({ optional: true })) anonymizeCoders?: boolean,
                   @Query('usePseudoCoders', new ParseBoolPipe({ optional: true })) usePseudoCoders?: boolean,
                   @Query('doubleCodingMethod') doubleCodingMethod?: AggregatedExportOptions['doubleCodingMethod'],
                   @Query('includeComments', new ParseBoolPipe({ optional: true })) includeComments?: boolean,
                   @Query('includeModalValue', new ParseBoolPipe({ optional: true })) includeModalValue?: boolean,
                   @Query('excludeAutoCoded', new ParseBoolPipe({ optional: true })) excludeAutoCoded?: boolean
  ): Promise<void> {
    try {
      const buffer = await this.codingExportService.exportCodingResultsAggregated({
        workspaceId: workspace_id,
        outputCommentsInsteadOfCodes,
        includeReplayUrl,
        anonymizeCoders,
        usePseudoCoders,
        doubleCodingMethod: doubleCodingMethod || 'most-frequent',
        includeComments,
        includeModalValue,
        authToken,
        req,
        excludeAutoCoded
      });

      sendExcelExport(res, buffer, 'coding-results-aggregated');
    } catch (error) {
      rethrowDownloadError(error, res);
    }
  }

  @Get(':workspace_id/coding/export/by-coder')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.outputCommentsInsteadOfCodes)
  @ApiQuery(exportQueries.includeReplayUrl)
  @ApiQuery(exportQueries.authToken)
  @ApiQuery(exportQueries.anonymizeCoders)
  @ApiQuery(exportQueries.usePseudoCoders)
  @ApiQuery(exportQueries.excludeAutoCoded)
  @ApiOkResponse(exportResponses.exportCodingResultsByCoder)
  async exportCodingResultsByCoder(
    @WorkspaceId() workspace_id: number,
    @Res() res: Response,
    @Req() req: Request,
    @Query('outputCommentsInsteadOfCodes', new ParseBoolPipe({ optional: true }))
                   outputCommentsInsteadOfCodes?: boolean,
                   @Query('includeReplayUrl', new ParseBoolPipe({ optional: true })) includeReplayUrl?: boolean,
                   @Query('authToken') authToken?: string,
                   @Query('anonymizeCoders', new ParseBoolPipe({ optional: true })) anonymizeCoders?: boolean,
                   @Query('usePseudoCoders', new ParseBoolPipe({ optional: true })) usePseudoCoders?: boolean,
                   @Query('excludeAutoCoded', new ParseBoolPipe({ optional: true })) excludeAutoCoded?: boolean
  ): Promise<void> {
    try {
      const buffer = await this.codingExportService.exportCodingResultsByCoder({
        workspaceId: workspace_id,
        req,
        authToken: authToken || '',
        outputCommentsInsteadOfCodes: outputCommentsInsteadOfCodes === true,
        includeReplayUrl: includeReplayUrl === true,
        anonymizeCoders: anonymizeCoders === true,
        usePseudoCoders: usePseudoCoders === true,
        excludeAutoCoded: excludeAutoCoded === true
      });

      sendExcelExport(res, buffer, 'coding-results-by-coder');
    } catch (error) {
      rethrowDownloadError(error, res);
    }
  }

  @Get(':workspace_id/coding/export/by-variable')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.includeModalValue)
  @ApiQuery(exportQueries.includeDoubleCoded)
  @ApiQuery(exportQueries.includeComments)
  @ApiQuery(exportQueries.outputCommentsInsteadOfCodes)
  @ApiQuery(exportQueries.includeReplayUrl)
  @ApiQuery(exportQueries.authToken)
  @ApiQuery(exportQueries.anonymizeCoders)
  @ApiQuery(exportQueries.usePseudoCoders)
  @ApiQuery(exportQueries.excludeAutoCoded)
  @ApiOkResponse(exportResponses.exportCodingResultsByVariable)
  async exportCodingResultsByVariable(
    @WorkspaceId() workspace_id: number,
    @Res() res: Response,
    @Req() req: Request,
    @Query('includeModalValue', new ParseBoolPipe({ optional: true })) includeModalValue?: boolean,
    @Query('includeDoubleCoded', new ParseBoolPipe({ optional: true })) includeDoubleCoded?: boolean,
    @Query('includeComments', new ParseBoolPipe({ optional: true })) includeComments?: boolean,
    @Query('outputCommentsInsteadOfCodes', new ParseBoolPipe({ optional: true }))
                   outputCommentsInsteadOfCodes?: boolean,
                   @Query('includeReplayUrl', new ParseBoolPipe({ optional: true })) includeReplayUrl?: boolean,
                   @Query('authToken') authToken?: string,
                   @Query('anonymizeCoders', new ParseBoolPipe({ optional: true })) anonymizeCoders?: boolean,
                   @Query('usePseudoCoders', new ParseBoolPipe({ optional: true })) usePseudoCoders?: boolean,
                   @Query('excludeAutoCoded', new ParseBoolPipe({ optional: true })) excludeAutoCoded?: boolean
  ): Promise<void> {
    try {
      const buffer = await this.codingExportService.exportCodingResultsByVariable({
        workspaceId: workspace_id,
        req,
        authToken: authToken || '',
        includeModalValue: includeModalValue === true,
        includeDoubleCoded: includeDoubleCoded === true,
        includeComments: includeComments === true,
        outputCommentsInsteadOfCodes: outputCommentsInsteadOfCodes === true,
        includeReplayUrl: includeReplayUrl === true,
        anonymizeCoders: anonymizeCoders === true,
        usePseudoCoders: usePseudoCoders === true,
        excludeAutoCoded: excludeAutoCoded === true
      });

      sendExcelExport(res, buffer, 'coding-results-by-variable');
    } catch (error) {
      rethrowDownloadError(error, res);
    }
  }

  @Get(':workspace_id/coding/export/detailed')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.singleCodeColumn)
  @ApiQuery(exportQueries.includeReplayUrl)
  @ApiQuery(exportQueries.authToken)
  @ApiQuery(exportQueries.anonymizeCoders)
  @ApiQuery(exportQueries.usePseudoCoders)
  @ApiQuery(exportQueries.excludeAutoCoded)
  @ApiOkResponse(exportResponses.exportCodingResultsDetailed)
  async exportCodingResultsDetailed(
    @WorkspaceId() workspace_id: number,
    @Res() res: Response,
    @Req() req: Request,
    @Query('outputCommentsInsteadOfCodes', new ParseBoolPipe({ optional: true }))
                   outputCommentsInsteadOfCodes?: boolean,
                   @Query('includeReplayUrl', new ParseBoolPipe({ optional: true })) includeReplayUrl?: boolean,
                   @Query('authToken') authToken?: string,
                   @Query('anonymizeCoders', new ParseBoolPipe({ optional: true })) anonymizeCoders?: boolean,
                   @Query('usePseudoCoders', new ParseBoolPipe({ optional: true })) usePseudoCoders?: boolean,
                   @Query('excludeAutoCoded', new ParseBoolPipe({ optional: true })) excludeAutoCoded?: boolean
  ): Promise<void> {
    try {
      const buffer = await this.codingExportOrchestratorService.exportDetailed({
        workspaceId: workspace_id,
        outputCommentsInsteadOfCodes: outputCommentsInsteadOfCodes === true,
        includeReplayUrl: includeReplayUrl === true,
        anonymizeCoders: anonymizeCoders === true,
        usePseudoCoders: usePseudoCoders === true,
        authToken: authToken || '',
        req,
        excludeAutoCoded: excludeAutoCoded === true
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=coding-results-detailed-${new Date()
          .toISOString()
          .slice(0, 10)}.csv`
      );
      res.send(buffer);
    } catch (error) {
      rethrowDownloadError(error, res);
    }
  }

  @Get(':workspace_id/coding/export/coding-times')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiQuery(exportQueries.anonymizeCoders)
  @ApiQuery(exportQueries.usePseudoCoders)
  @ApiQuery(exportQueries.excludeAutoCoded)
  @ApiOkResponse(exportResponses.exportCodingTimesReport)
  async exportCodingTimesReport(
    @WorkspaceId() workspace_id: number,
    @Res() res: Response,
    @Query('anonymizeCoders', new ParseBoolPipe({ optional: true })) anonymizeCoders?: boolean,
    @Query('usePseudoCoders', new ParseBoolPipe({ optional: true })) usePseudoCoders?: boolean,
    @Query('excludeAutoCoded', new ParseBoolPipe({ optional: true })) excludeAutoCoded?: boolean
  ): Promise<void> {
    const buffer = await this.codingExportService.exportCodingTimesReport({
      workspaceId: workspace_id,
      anonymizeCoders: anonymizeCoders === true,
      usePseudoCoders: usePseudoCoders === true,
      excludeAutoCoded: excludeAutoCoded === true
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=coding-times-${new Date()
        .toISOString()
        .slice(0, 10)}.xlsx`
    );
    res.send(buffer);
  }

  @Post(':workspace_id/coding/export/estimate')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  async estimateExportJob(
    @WorkspaceId() workspace_id: number,
    @ValidatedBody('BackgroundExportRequest') body: RequestBody<'BackgroundExportRequest'>
  ): Promise<ByVariableExportEstimateResponse> {
    if (
      body.exportType !== 'by-variable' &&
      body.exportType !== 'by-variable-compact'
    ) {
      throw new BadRequestException(
        'Export estimates are only supported for by-variable exports'
      );
    }

    return this.codingExportService.estimateCodingResultsByVariableExport({
      workspaceId: workspace_id,
      exportType: body.exportType,
      excludeAutoCoded: body.excludeAutoCoded ?? false,
      jobDefinitionIds: body.jobDefinitionIds,
      coderTrainingIds: body.coderTrainingIds,
      coderIds: body.coderIds
    });
  }

  @Post(':workspace_id/coding/export/start')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })

  @ApiOkResponse(exportResponses.startExportJob)
  @ApiBadRequestResponse({
    description: 'Invalid export format for the selected export type'
  })
  async startExportJob(
    @WorkspaceId() workspace_id: number,
    @Req() req: Request,
    @ValidatedBody('BackgroundExportRequest') body: RequestBody<'BackgroundExportRequest'>
  ): Promise<{ jobId: string; message: string }> {
    return this.jobs.startExportJob(workspace_id, this.getRequestUserId(req), body);
  }

  @Get(':workspace_id/coding/export/psychometric-domain-candidates')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse(exportResponses.getPsychometricDomainCandidates)
  async getPsychometricDomainCandidates(
    @WorkspaceId() workspace_id: number
  ): Promise<PsychometricDomainCandidatesDto> {
    return this.codingPsychometricExportService.getDomainCandidates(
      workspace_id
    );
  }

  @Get(':workspace_id/coding/export/item-dataset-options')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse(exportResponses.getItemDatasetOptions)
  async getItemDatasetOptions(
    @WorkspaceId() workspace_id: number
  ): Promise<ItemDatasetOptionsDto> {
    return this.codingExportOrchestratorService.getItemDatasetOptions(
      workspace_id
    );
  }

  @Get(':workspace_id/coding/export/job/:jobId')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: 'string',
    description: 'ID of the export job'
  })
  @ApiOkResponse(exportResponses.getExportJobStatus)
  async getExportJobStatus(
    @WorkspaceId() workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<ExportJobStatusResponseDto> {
    return this.jobs.getExportJobStatus(workspace_id, jobId);
  }

  @Get(':workspace_id/coding/export/job/:jobId/download')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: 'string',
    description: 'ID of the export job'
  })
  @ApiOkResponse(exportResponses.downloadExport)
  async downloadExport(
    @Param('jobId') jobId: string,
    @WorkspaceId() workspace_id: number,
    @Res() res: Response
  ): Promise<void> {
    try {
      const metadata = await this.exportArtifactService.getArtifact(jobId);

      if (!metadata) {
        res.status(404).json({ error: 'Export file not found or expired' });
        return;
      }

      if (metadata.workspaceId !== workspace_id) {
        res.status(403).json({ error: 'Access denied to this export' });
        return;
      }

      const filePath = metadata.filePath;

      const contentType = exportContentType(metadata.fileName, metadata.exportType);
      res.setHeader('Content-Type', contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${metadata.fileName}"`
      );
      res.setHeader('Content-Length', metadata.fileSize);

      const fileStream = fs.createReadStream(filePath);
      await pipeExportStream(
        fileStream,
        res,
        `Error streaming downloaded export ${jobId} for workspace ${workspace_id}`
      );
    } catch (error) {
      this.logger.error(
        `Error downloading export: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      rethrowDownloadError(error, res);
    }
  }

  @Get(':workspace_id/coding/export/item-matrix-diagnostics')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse({ description: 'Persisted item matrix diagnoses, independent of export jobs' })
  async listArchivedItemMatrixDiagnostics(
    @WorkspaceId() workspaceId: number
  ): Promise<ItemMatrixDiagnosticsArchiveEntryDto[]> {
    return this.exportArtifactService.diagnosticsArchive.list(workspaceId);
  }

  @Get(':workspace_id/coding/export/item-matrix-diagnostics/:archiveId')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'archiveId', type: String })
  @ApiOkResponse({ description: 'Persisted grouped item matrix diagnosis' })
  async getArchivedItemMatrixDiagnostics(
    @WorkspaceId() workspaceId: number,
    @Param('archiveId') archiveId: string
  ): Promise<ItemMatrixExportDiagnosticsDto> {
    const archived = await this.exportArtifactService.diagnosticsArchive.get(workspaceId, archiveId);
    if (!archived) throw new NotFoundException('Item matrix diagnosis not found');
    return archived.diagnostics;
  }

  @Get(':workspace_id/coding/export/item-matrix-diagnostics/:archiveId/download')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'archiveId', type: String })
  @ApiOkResponse(exportResponses.downloadArchivedItemMatrixDiagnostics)
  async downloadArchivedItemMatrixDiagnostics(
    @WorkspaceId() workspaceId: number,
    @Param('archiveId') archiveId: string,
    @Res() res: Response
  ): Promise<void> {
    const filePath = await this.exportArtifactService.diagnosticsArchive.getCsvPath(workspaceId, archiveId);
    if (!filePath) throw new NotFoundException('Item matrix diagnosis not found');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Itemdatensatz-Diagnose-${archiveId}.csv"`);
    await pipeExportStream(fs.createReadStream(filePath), res, 'Error streaming item matrix diagnosis');
  }

  @Get(':workspace_id/coding/export/job/:jobId/item-matrix-diagnostics')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'jobId', type: String })
  @ApiOkResponse({ description: 'Non-personal item matrix diagnostics' })
  async getItemMatrixExportDiagnostics(
    @WorkspaceId() workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<ItemMatrixExportDiagnosticsDto> {
    await this.jobs.assertFailedItemMatrix(workspace_id, jobId, 'Diagnostics are available only for failed item matrix exports');
    const diagnostics =
      await this.exportArtifactService.getDiagnostics(jobId);
    if (!diagnostics) {
      throw new NotFoundException('Item matrix diagnostics not found or expired');
    }
    return diagnostics;
  }

  @Get(':workspace_id/coding/export/job/:jobId/download-incomplete')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'jobId', type: String })
  @ApiOkResponse(exportResponses.downloadIncompleteItemMatrix)
  async downloadIncompleteItemMatrix(
    @WorkspaceId() workspace_id: number,
    @Param('jobId') jobId: string,
    @Res() res: Response
  ): Promise<void> {
    try {
      await this.jobs.assertFailedItemMatrix(workspace_id, jobId, 'Incomplete downloads are available only for failed item matrix exports');
    } catch (error) {
      if (!(error instanceof NotFoundException || error instanceof ForbiddenException || error instanceof BadRequestException)) {
        throw error;
      }
      res.status(error.getStatus()).json({ error: error.message });
      return;
    }
    const metadata =
      await this.exportArtifactService.getIncompleteArtifact(jobId);
    if (!metadata) {
      res.status(404).json({
        error: 'Incomplete item matrix package not found or expired'
      });
      return;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${metadata.fileName}"`
    );
    res.setHeader('Content-Length', metadata.fileSize);
    await pipeExportStream(
      fs.createReadStream(metadata.filePath),
      res,
      `Error streaming incomplete item matrix ${jobId} for workspace ${workspace_id}`
    );
  }

  @Get(':workspace_id/coding/export/jobs')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiOkResponse(exportResponses.getExportJobs)
  async getExportJobs(@WorkspaceId() workspace_id: number): Promise<CodingExportListEntry[]> {
    return this.jobs.getExportJobs(workspace_id);
  }

  @Delete(':workspace_id/coding/export/job/:jobId')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: 'string',
    description: 'ID of the export job to delete'
  })
  @ApiOkResponse(exportResponses.deleteExportJob)
  async deleteExportJob(
    @WorkspaceId() workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    return this.jobs.deleteExportJob(workspace_id, jobId);
  }

  @Post(':workspace_id/coding/export/job/:jobId/cancel')
  @UseGuards(JwtAuthGuard, WorkspaceGuard, AccessLevelGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'jobId',
    type: 'string',
    description: 'ID of the export job to cancel'
  })
  @ApiOkResponse(exportResponses.cancelExportJob)
  async cancelExportJob(
    @WorkspaceId() workspace_id: number,
    @Param('jobId') jobId: string
  ): Promise<{ success: boolean; message: string }> {
    return this.jobs.cancelExportJob(workspace_id, jobId);
  }
}
