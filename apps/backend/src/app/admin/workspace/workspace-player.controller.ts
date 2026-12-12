import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import {
  Controller, Get, NotFoundException, Param, Query, Res, UseGuards,
  ParseBoolPipe
} from '@nestjs/common';
import {
  ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags
} from '@nestjs/swagger';
import { setReplayAssetCacheHeaders } from './replay-cache-headers';
import { ReplayResourceNotFoundError } from '../../database/services/test-results/replay-resource-not-found.error';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { JwtOrWorkspaceTokenAuthGuard } from '../../auth/jwt-or-workspace-token-auth.guard';
import {
  AllowWorkspaceTokenScopes,
  WORKSPACE_TOKEN_SCOPE_REPLAY_READ
} from '../../auth/workspace-token';
import { WorkspaceGuard } from './workspace.guard';
import { WorkspaceId } from './workspace.decorator';
import { FilesDto } from '../../../../../../api-dto/files/files.dto';
import FileUpload from '../../database/entities/file_upload.entity';
import {
  WorkspacePlayerService,
  BookletUnit
} from '../../database/services/workspace';
import { ResponseEntity } from '../../database/entities/response.entity';

@ApiTags('Admin Workspace Player')
@Controller('admin/workspace')
export class WorkspacePlayerController {
  constructor(private workspacePlayerService: WorkspacePlayerService, private configService: ConfigService) {}

  @Get(':workspace_id/player/:playerName')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @ApiParam({ name: 'workspace_id', type: Number })
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiQuery({ name: 'replayPart', required: false, enum: ['player'] })
  async findPlayer(
    @WorkspaceId() workspaceId: number,
    @Param('playerName') playerName: string,
    @Res({ passthrough: true }) res: Response,
    @Query('replayPart') replayPart?: string
  ): Promise<FilesDto[]> {
    if (replayPart !== 'player') return this.workspacePlayerService.findPlayer(workspaceId, playerName);
    res.setHeader('Cache-Control', 'no-store');
    const player = await this.workspacePlayerService.findPlayer(workspaceId, playerName);
    if (!player.length) {
      const error = new ReplayResourceNotFoundError('REPLAY_PLAYER_NOT_FOUND');
      throw new NotFoundException({ statusCode: 404, code: error.code, message: error.message });
    }
    setReplayAssetCacheHeaders(res, this.configService);
    return player;
  }

  @Get(':workspace_id/units/:testPerson')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiParam({ name: 'workspace_id', type: Number })
  async findTestPersonUnits(
    @WorkspaceId() id: number,
    @Param('testPerson') testPerson: string
  ): Promise<ResponseEntity[]> {
    return this.workspacePlayerService.findTestPersonUnits(id, testPerson);
  }

  @Get(':workspace_id/test-groups')
  @UseGuards(JwtAuthGuard, WorkspaceGuard)
  @ApiParam({ name: 'workspace_id', type: Number })
  async findTestPersons(@WorkspaceId() id: number): Promise<number[]> {
    return this.workspacePlayerService.findTestPersons(id);
  }

  @Get(':workspace_id/:unit/unitDef')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiParam({ name: 'workspace_id', type: Number })
  async findUnitDef(
    @Param('workspace_id') workspace_id: number,
    @Param('unit') unit: string
  ): Promise<FilesDto[]> {
    const unitIdToUpperCase = unit.toUpperCase();
    return this.workspacePlayerService.findUnitDef(
      workspace_id,
      unitIdToUpperCase
    );
  }

  @Get(':workspace_id/unit/:unitId')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiParam({ name: 'workspace_id', type: Number })
  async findUnit(
    @WorkspaceId() id: number,
    @Param('unitId') unitId: string
  ): Promise<FileUpload[]> {
    const unitIdToUpperCase = unitId.toUpperCase();
    return this.workspacePlayerService.findUnit(id, unitIdToUpperCase);
  }

  @Get(':workspace_id/booklet/:bookletId/units')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({ name: 'bookletId', type: String })
  @ApiQuery({ name: 'testPerson', type: String, required: false })
  @ApiQuery({ name: 'includeReplayStatus', type: Boolean, required: false })
  @ApiOperation({ summary: 'Get units from a booklet in order' })
  @ApiResponse({
    status: 200,
    description:
      'Returns an array of units from the booklet in the correct order'
  })
  async getBookletUnits(
    @WorkspaceId() workspaceId: number,
    @Param('bookletId') bookletId: string,
    @Query('testPerson') testPerson?: string,
    @Query('includeReplayStatus', new ParseBoolPipe({ optional: true })) includeReplayStatus?: boolean
  ): Promise<BookletUnit[]> {
    return this.workspacePlayerService.getBookletUnits(
      workspaceId,
      bookletId,
      {
        testPerson,
        includeReplayStatus: includeReplayStatus === true || !!testPerson
      }
    );
  }
}
