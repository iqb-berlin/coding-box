import { createHash } from 'node:crypto';
import {
  Controller,
  Get,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Param,
  Res,
  Req,
  ServiceUnavailableException,
  UseGuards
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { parseStringPromise } from 'xml2js';
import { normalizeCodingSchemeRefForLookup } from '../../database/services/workspace/workspace-file-write.util';
import type { ReplayBaseVariable } from '../../../../../../api-dto/files/replay-variables';
import { JwtOrWorkspaceTokenAuthGuard } from '../../auth/jwt-or-workspace-token-auth.guard';
import {
  AllowWorkspaceTokenScopes,
  WORKSPACE_TOKEN_SCOPE_REPLAY_READ
} from '../../auth/workspace-token';
import { WorkspaceGuard } from './workspace.guard';
import { WorkspaceId } from './workspace.decorator';
import { CodingReplayService } from '../../database/services/coding';
import {
  WorkspaceFilesService,
  WorkspacePlayerService
} from '../../database/services/workspace';
import {
  ReplayResourceNotFoundError,
  WorkspaceTestResultsService
} from '../../database/services/test-results';
import FileUpload from '../../database/entities/file_upload.entity';
import { FilesDto } from '../../../../../../api-dto/files/files.dto';
import { ReplayErrorDto } from '../../../../../../api-dto/coding/replay-error.dto';
import { isPostgresConnectionTimeout } from '../../database/postgres-connection-timeout';

interface ReplayUnitResponsePayload {
  responses: {
    id: string;
    content: string;
  }[];
}

interface ReplayAssetsPayload {
  unitDef: FilesDto[];
  player: FilesDto[];
  vocs: FilesDto[];
  highlightBaseVariables?: ReplayBaseVariable[];
}

interface ReplayResponsePayload {
  response: ReplayUnitResponsePayload;
  serverTimings: Record<string, number>;
}

type ReplayPayload = ReplayAssetsPayload & ReplayResponsePayload;

@ApiTags('Admin Workspace Coding')
@Controller('admin/workspace')
export class WorkspaceCodingReplayController {
  private readonly logger = new Logger(WorkspaceCodingReplayController.name);
  private readonly replayPayloadBrowserCacheSeconds: number;

  constructor(
    private codingReplayService: CodingReplayService,
    private workspacePlayerService: WorkspacePlayerService,
    private workspaceFilesService: WorkspaceFilesService,
    private workspaceTestResultsService: WorkspaceTestResultsService,
    private configService: ConfigService
  ) {
    const configuredTtl = Number(
      this.configService.get('REPLAY_PAYLOAD_BROWSER_CACHE_SECONDS')
    );
    this.replayPayloadBrowserCacheSeconds = Number.isFinite(configuredTtl) ?
      Math.max(0, Math.floor(configuredTtl)) :
      300;
  }

  @Get(':workspace_id/coding/responses/:responseId/replay-url')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'responseId',
    type: Number,
    description: 'ID of the response'
  })
  @ApiOkResponse({
    description: 'Replay URL generated successfully.',
    schema: {
      type: 'object',
      properties: {
        replayUrl: { type: 'string', description: 'The generated replay URL' }
      }
    }
  })
  async getReplayUrl(
    @WorkspaceId() workspace_id: number,
    @Param('responseId') responseId: number,
    @Req() req: Request
  ): Promise<{ replayUrl: string }> {
    // Use x-forwarded-proto header if present (set by reverse proxy) to ensure
    // HTTPS URLs are generated when the app is behind a proxy, preventing mixed content errors
    const protocol = req.get('x-forwarded-proto') || req.protocol;
    const serverUrl = `${protocol}://${req.get('host')}`;
    return this.codingReplayService.generateReplayUrlForResponse(
      workspace_id,
      responseId,
      serverUrl,
      ''
    );
  }

  @Get(':workspace_id/replay-payload/:testPerson/:unitId')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'testPerson',
    type: String,
    description: 'Replay test person connector'
  })
  @ApiParam({
    name: 'unitId',
    type: String,
    description: 'Unit alias/ID'
  })
  @ApiOkResponse({
    description: 'Replay payload retrieved successfully.'
  })
  @ApiNotFoundResponse({
    description: 'A required replay resource was not found.',
    type: ReplayErrorDto
  })
  @ApiServiceUnavailableResponse({ description: 'The optional PostgreSQL connection deadline was exceeded.' })
  async getReplayPayload(
    @WorkspaceId() workspaceId: number,
    @Param('testPerson') testPerson: string,
    @Param('unitId') unitId: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<ReplayPayload> {
    const startedAt = performance.now();
    const timings: Record<string, number> = {};

    try {
      const [assets, responsePayload] = await Promise.all([
        this.getReplayAssetsData(workspaceId, unitId, timings),
        this.getReplayResponseData(workspaceId, testPerson, unitId, timings)
      ]);

      const totalMs = Number((performance.now() - startedAt).toFixed(2));
      const serverTimings = this.prefixTimings(
        'payload',
        this.withTotalTiming(timings, totalMs)
      );
      this.logger.debug(
        `Replay payload timings ws=${workspaceId} unit=${unitId.toUpperCase()}: ${JSON.stringify(serverTimings)}`
      );

      this.setReplayNoStoreHeaders(res);
      return {
        ...assets,
        response: responsePayload.response,
        serverTimings
      };
    } catch (error) {
      const totalMs = Number((performance.now() - startedAt).toFixed(2));
      this.setReplayNoStoreHeaders(res);
      return this.handleReplayError(
        error,
        workspaceId,
        unitId,
        'payload',
        totalMs
      );
    }
  }

  @Get(':workspace_id/replay-assets/:unitId')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'unitId',
    type: String,
    description: 'Unit alias/ID'
  })
  @ApiOkResponse({
    description: 'Replay unit assets retrieved successfully.'
  })
  @ApiNotFoundResponse({
    description: 'A required replay asset was not found.',
    type: ReplayErrorDto
  })
  @ApiServiceUnavailableResponse({ description: 'The optional PostgreSQL connection deadline was exceeded.' })
  async getReplayAssets(
    @WorkspaceId() workspaceId: number,
    @Param('unitId') unitId: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<ReplayAssetsPayload> {
    const startedAt = performance.now();
    const timings: Record<string, number> = {};

    try {
      const assets = await this.getReplayAssetsData(workspaceId, unitId, timings);
      const totalMs = Number((performance.now() - startedAt).toFixed(2));
      const serverTimings = this.withTotalTiming(timings, totalMs);
      this.logger.debug(
        `Replay asset timings ws=${workspaceId} unit=${unitId.toUpperCase()}: ${JSON.stringify(serverTimings)}`
      );
      if (assets.highlightBaseVariables) this.setReplayNoStoreHeaders(res);
      else this.setReplayCacheHeaders(res);
      return assets;
    } catch (error) {
      const totalMs = Number((performance.now() - startedAt).toFixed(2));
      this.setReplayNoStoreHeaders(res);
      return this.handleReplayError(
        error,
        workspaceId,
        unitId,
        'assets',
        totalMs
      );
    }
  }

  @Get(':workspace_id/replay-response/:testPerson/:unitId')
  @AllowWorkspaceTokenScopes(WORKSPACE_TOKEN_SCOPE_REPLAY_READ)
  @UseGuards(JwtOrWorkspaceTokenAuthGuard, WorkspaceGuard)
  @ApiTags('coding')
  @ApiParam({ name: 'workspace_id', type: Number })
  @ApiParam({
    name: 'testPerson',
    type: String,
    description: 'Replay test person connector'
  })
  @ApiParam({
    name: 'unitId',
    type: String,
    description: 'Unit alias/ID'
  })
  @ApiOkResponse({
    description: 'Replay response retrieved successfully.'
  })
  @ApiNotFoundResponse({
    description: 'A required replay response resource was not found.',
    type: ReplayErrorDto
  })
  @ApiServiceUnavailableResponse({ description: 'The optional PostgreSQL connection deadline was exceeded.' })
  async getReplayResponse(
    @WorkspaceId() workspaceId: number,
    @Param('testPerson') testPerson: string,
    @Param('unitId') unitId: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<ReplayResponsePayload> {
    const startedAt = performance.now();
    const timings: Record<string, number> = {};

    try {
      const responsePayload = await this.getReplayResponseData(
        workspaceId,
        testPerson,
        unitId,
        timings
      );
      const totalMs = Number((performance.now() - startedAt).toFixed(2));
      const serverTimings = this.withTotalTiming(timings, totalMs);
      this.logger.debug(
        `Replay response timings ws=${workspaceId} unit=${unitId}: ${JSON.stringify(serverTimings)}`
      );
      this.setReplayNoStoreHeaders(res);
      return {
        ...responsePayload,
        serverTimings
      };
    } catch (error) {
      const totalMs = Number((performance.now() - startedAt).toFixed(2));
      this.setReplayNoStoreHeaders(res);
      return this.handleReplayError(
        error,
        workspaceId,
        unitId,
        'response',
        totalMs
      );
    }
  }

  private async getReplayAssetsData(
    workspaceId: number,
    unitId: string,
    timings: Record<string, number>
  ): Promise<ReplayAssetsPayload> {
    const normalizedUnitId = unitId.toUpperCase();
    const [unitDef, unit] = await Promise.all([
      this.timed(timings, 'findUnitDefMs', () => this.workspacePlayerService.findUnitDef(
        workspaceId,
        normalizedUnitId
      )),
      this.timed(timings, 'findUnitMs', () => this.workspacePlayerService.findUnit(
        workspaceId,
        normalizedUnitId
      ))
    ]);

    if (!unitDef?.length) {
      throw new ReplayResourceNotFoundError('REPLAY_UNIT_DEFINITION_NOT_FOUND');
    }
    if (!unit?.length) {
      throw new ReplayResourceNotFoundError('REPLAY_UNIT_NOT_FOUND');
    }

    const { playerName, scheme, bases } = await this.timed(
      timings,
      'extractPlayerIdMs',
      () => this.readUnitReferences(unit[0])
    );
    const [player, vocs] = await Promise.all([
      this.timed(timings, 'findPlayerMs', () => this.workspacePlayerService.findPlayer(workspaceId, playerName)),
      this.timed(timings, 'getVocsMs', () => this.workspaceFilesService.getVocs(workspaceId, scheme || normalizedUnitId))
    ]);

    if (!player?.length) {
      throw new ReplayResourceNotFoundError('REPLAY_PLAYER_NOT_FOUND');
    }

    // findPlayer may substitute a different patch release. Check the actual HTML served.
    const approved = String(this.configService.get('REPLAY_HIGHLIGHT_PLAYER_SHA256') || '').toLowerCase().split(/[\s,]+/);
    const enabled = approved.some(Boolean) && approved.includes(createHash('sha256').update(player[0].data).digest('hex'));
    return {
      unitDef,
      player,
      ...(enabled ? { highlightBaseVariables: bases } : {}),
      vocs
    };
  }

  private async getReplayResponseData(
    workspaceId: number,
    testPerson: string,
    unitId: string,
    timings: Record<string, number>
  ): Promise<ReplayResponsePayload> {
    const response = await this.timed(
      timings,
      'findUnitResponseMs',
      () => this.workspaceTestResultsService.findUnitResponse(
        workspaceId,
        testPerson,
        unitId
      )
    );

    return { response, serverTimings: {} };
  }

  private async timed<T>(
    timings: Record<string, number>,
    key: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const started = performance.now();
    const result = await fn();
    timings[key] = Number((performance.now() - started).toFixed(2));
    return result;
  }

  private withTotalTiming(
    timings: Record<string, number>,
    totalMs: number
  ): Record<string, number> {
    return {
      ...timings,
      totalMs
    };
  }

  private prefixTimings(
    prefix: string,
    timings: Record<string, number>
  ): Record<string, number> {
    return Object.entries(timings).reduce<Record<string, number>>(
      (acc, [key, value]) => {
        acc[`${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`] = value;
        return acc;
      },
      {}
    );
  }

  private setReplayCacheHeaders(res: Response): void {
    if (this.replayPayloadBrowserCacheSeconds > 0) {
      res.setHeader(
        'Cache-Control',
        `private, max-age=${this.replayPayloadBrowserCacheSeconds}`
      );
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    res.setHeader('Vary', 'Authorization');
  }

  private setReplayNoStoreHeaders(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Authorization');
  }

  private handleReplayError(
    error: unknown,
    workspaceId: number,
    unitId: string,
    resourceKind: 'payload' | 'assets' | 'response',
    totalMs: number
  ): never {
    if (error instanceof ReplayResourceNotFoundError) {
      this.logger.warn(
        `Replay ${resourceKind} resource missing ws=${workspaceId} ` +
          `unit=${unitId} code=${error.code} after ${totalMs}ms`
      );
      throw new NotFoundException({
        statusCode: 404,
        code: error.code,
        message: error.message
      });
    }

    if (error instanceof HttpException) {
      throw error;
    }

    if (isPostgresConnectionTimeout(error)) {
      throw new ServiceUnavailableException('Database temporarily unavailable', { cause: error });
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    this.logger.warn(
      `Replay ${resourceKind} failed ws=${workspaceId} ` +
        `unit=${unitId} after ${totalMs}ms: ${errorMessage}`
    );
    throw new InternalServerErrorException(
      `Error retrieving replay ${resourceKind}: ${errorMessage}`
    );
  }

  private async readUnitReferences(unitFile: FileUpload) {
    const { Unit: unit } = await parseStringPromise(unitFile.data, {
      tagNameProcessors: [(name: string) => (name === 'codingSchemeRef' ? 'CodingSchemeRef' : name)]
    });
    const playerRef = unit?.DefinitionRef?.[0]?.$?.player;
    if (!playerRef || typeof playerRef !== 'string') {
      throw new Error('Invalid unit file: player definition missing');
    }
    const refs: (string | { _?: string })[] = unit.CodingSchemeRef || [];
    const scheme = refs.map(ref => normalizeCodingSchemeRefForLookup(typeof ref === 'string' ? ref : ref._)).find(Boolean);
    const bases: ReplayBaseVariable[] = (unit.BaseVariables?.[0]?.Variable ?? [])
      .flatMap((entry: { $?: ReplayBaseVariable; _?: string }) => {
        if (!entry.$?.id) return [];
        const { id, alias, type } = entry.$;
        return [{ id, alias: entry._?.trim() || alias, type }];
      });
    return { playerName: this.normalizePlayerId(playerRef), scheme, bases };
  }

  private normalizePlayerId(name: string): string {
    const reg = /^(\D+?)[@V-]?((\d+)(\.\d+)?(\.\d+)?(-\S+?)?)?(.\D{3,4})?$/;
    const matches = name.match(reg);
    if (!matches) {
      throw new Error(`Invalid player id format: ${name}`);
    }

    const module = matches[1] || '';
    const major = parseInt(matches[3], 10) || 0;
    const minor = typeof matches[4] === 'string' ? parseInt(matches[4].substring(1), 10) : 0;
    const patch = typeof matches[5] === 'string' ? parseInt(matches[5].substring(1), 10) : 0;
    return `${module}-${major}.${minor}.${patch}`.toUpperCase();
  }
}
