import {
  Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth, ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags
} from '@nestjs/swagger';
import {
  TestcenterService,
  Result
} from '../../database/services/test-results';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { WorkspaceGuard } from './workspace.guard';
import { TestGroupsInfoDto } from '../../../../../../api-dto/files/test-groups-info.dto';
import type { RequestBody } from '../../../../../../api-dto/request-contracts';
import { ValidatedBody } from '../../http/validated-body.decorator';
import { ImportWorkspaceFilesProgressDto } from '../../../../../../api-dto/files/import-workspace-progress.dto';
import { TestGroupsLoadProgressDto } from '../../../../../../api-dto/files/test-groups-load-progress.dto';

import { CacheService } from '../../cache/cache.service';
import { JobQueueService } from '../../job-queue/job-queue.service';

@ApiTags('Admin Workspace Test Center')
@ApiBearerAuth()
@Controller('admin/workspace')
export class WorkspaceTestCenterController {
  constructor(
    private testCenterService: TestcenterService,
    private cacheService: CacheService,
    private jobQueueService: JobQueueService
  ) {}

  private async invalidateFlatResponseFilterOptionsCache(
    workspaceId: number
  ): Promise<void> {
    const versionKey =
      this.cacheService.generateFlatResponseFilterOptionsVersionKey(
        workspaceId
      );
    const nextVersion = await this.cacheService.incr(versionKey);
    await this.jobQueueService.addFlatResponseFilterOptionsJob(
      workspaceId,
      60000,
      {
        jobId: `flat-response-filter-options-${workspaceId}-v${nextVersion}-thr60000`,
        removeOnComplete: true,
        removeOnFail: true
      }
    );
  }

  @Post(':workspace_id/importWorkspaceFiles')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiOperation({
    summary: 'Import workspace files',
    description: 'Imports files from a test center into the workspace'
  })
  @ApiParam({
    name: 'workspace_id',
    required: true,
    description: 'ID of the workspace'
  })
  @ApiOkResponse({ description: 'Files imported successfully', type: Object })
  @ApiBadRequestResponse({ description: 'Failed to import files' })
  async importWorkspaceFiles(
    @Param('workspace_id') workspace_id: string,
    @ValidatedBody('TestcenterImportRequest') body: RequestBody<'TestcenterImportRequest'>,
    @Req() request?: { user: { id: number } }
  ): Promise<Result> {
    const { options } = body;
    const result = await this.testCenterService.importWorkspaceFiles(
      workspace_id,
      body.testCenterWorkspace,
      body.server,
      body.url,
      body.token,
      {
        responses: String(!!options.responses),
        definitions: String(!!options.definitions),
        units: String(!!options.units),
        player: String(!!options.player),
        codings: String(!!options.codings),
        logs: String(!!options.logs),
        testTakers: String(!!options.testTakers),
        booklets: String(!!options.booklets),
        metadata: String(!!options.metadata)
      },
      body.testGroups,
      body.overwriteExistingLogs ?? false,
      body.overwriteFileIds,
      body.importRunId,
      body.responseOverwriteMode,
      request?.user.id
    );

    if (result?.success || result?.responses || result?.logs) {
      const workspaceId = Number(workspace_id);
      if (Number.isFinite(workspaceId) && workspaceId > 0) {
        try {
          await this.invalidateFlatResponseFilterOptionsCache(workspaceId);
        } catch {
          result.issues = [...(result.issues || []), {
            level: 'warning',
            category: 'other',
            message: 'Der Import ist abgeschlossen, aber die Antwortfilter konnten noch nicht aktualisiert werden. Bitte die Übersicht später neu laden.'
          }];
        }
      }
    }

    return result;
  }

  @Get(':workspace_id/importWorkspaceFiles/progress')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiOperation({
    summary: 'Get running testcenter import progress',
    description:
      'Returns live progress for a testcenter import run (planned/uploaded/current file per option).'
  })
  @ApiParam({
    name: 'workspace_id',
    required: true,
    description: 'ID of the workspace'
  })
  @ApiQuery({
    name: 'importRunId',
    required: true,
    description: 'Import run id used when starting importWorkspaceFiles'
  })
  @ApiOkResponse({ type: Object })
  async getImportWorkspaceFilesProgress(
    @Param('workspace_id') workspace_id: string,
    @Query('importRunId') importRunId: string
  ): Promise<ImportWorkspaceFilesProgressDto> {
    return this.testCenterService.getImportWorkspaceFilesProgress(
      workspace_id,
      importRunId
    );
  }

  @Get(':workspace_id/importWorkspaceFiles/testGroups/progress')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiOperation({
    summary: 'Get running test group load progress',
    description:
      'Returns live progress for retrieving and annotating test groups from a test center.'
  })
  @ApiParam({
    name: 'workspace_id',
    required: true,
    description: 'ID of the workspace'
  })
  @ApiQuery({
    name: 'importRunId',
    required: true,
    description: 'Run id used when starting test group retrieval'
  })
  @ApiOkResponse({ type: Object })
  async getImportTestcenterGroupsProgress(
    @Param('workspace_id') workspace_id: string,
    @Query('importRunId') importRunId: string
  ): Promise<TestGroupsLoadProgressDto> {
    return this.testCenterService.getTestGroupsLoadProgress(
      workspace_id,
      importRunId
    );
  }

  @Post(':workspace_id/importWorkspaceFiles/testGroups')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiOperation({
    summary: 'Get test groups for import',
    description: 'Retrieves test groups from a test center for import'
  })
  @ApiParam({
    name: 'workspace_id',
    required: true,
    description: 'ID of the workspace'
  })
  @ApiOkResponse({
    description: 'Test groups retrieved successfully',
    type: [TestGroupsInfoDto]
  })
  @ApiBadRequestResponse({ description: 'Failed to retrieve test groups' })
  async getImportTestcenterGroups(
    @Param('workspace_id') workspace_id: string,
    @ValidatedBody('TestcenterGroupsRequest') body: RequestBody<'TestcenterGroupsRequest'>
  ): Promise<TestGroupsInfoDto[]> {
    return this.testCenterService.getTestgroups(
      workspace_id, body.testCenterWorkspace, body.server, body.url, body.token, body.importRunId
    );
  }
}
