import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import * as cheerio from 'cheerio';
import { AdminWorkspaceNotFoundException } from '../../../exceptions/admin-workspace-not-found.exception';
import { WorkspaceSettingsDto } from '../../../../../../../api-dto/workspaces/workspace-settings-dto';
import FileUpload from '../../entities/file_upload.entity';
import Workspace from '../../entities/workspace.entity';
import { CacheService } from '../../../cache/cache.service';
import { EXCLUSION_CACHE_PREFIX } from './workspace-constants';
import {
  normalizeExclusionBookletId,
  normalizeExclusionUnitId,
  ResolvedWorkspaceExclusions
} from './workspace-exclusion-query.util';

export {
  applyResolvedExclusionsToQuery,
  isExcludedByResolvedExclusions,
  normalizeExclusionBookletId,
  normalizeExclusionUnitId
} from './workspace-exclusion-query.util';
export type {
  ExclusionQueryOptions,
  ResolvedWorkspaceExclusions
} from './workspace-exclusion-query.util';

export type ExclusionContext = {
  unitId?: string;
  bookletId?: string;
  testletId?: string;
};

@Injectable()
export class WorkspaceExclusionService {
  private readonly logger = new Logger(WorkspaceExclusionService.name);

  constructor(
    @InjectRepository(Workspace)
    private readonly workspaceRepository: Repository<Workspace>,
    @InjectRepository(FileUpload)
    private readonly fileUploadRepository: Repository<FileUpload>,
    private readonly cacheService: CacheService
  ) {}

  async invalidateExclusionCache(workspaceId: number): Promise<void> {
    await this.cacheService.delete(`${EXCLUSION_CACHE_PREFIX}${workspaceId}`);
  }

  async getExclusions(
    workspaceId: number,
    manager?: EntityManager
  ): Promise<WorkspaceSettingsDto> {
    const workspace = manager ?
      await manager.getRepository(Workspace).findOne({
        where: { id: workspaceId },
        select: { id: true, name: true, settings: true }
      }) :
      await this.workspaceRepository.findOne({
        where: { id: workspaceId },
        select: { id: true, name: true, settings: true }
      });
    if (!workspace) {
      if (!manager) throw new AdminWorkspaceNotFoundException(workspaceId, 'GET');
      return {};
    }
    return (workspace.settings as WorkspaceSettingsDto) || {};
  }

  isExcluded(context: ExclusionContext, exclusions: WorkspaceSettingsDto): boolean {
    if (!exclusions) return false;

    if (context.bookletId && exclusions.ignoredBooklets) {
      if (exclusions.ignoredBooklets.some(b => b.toUpperCase() === context.bookletId!.toUpperCase())) {
        return true;
      }
    }

    if (context.bookletId && context.testletId && exclusions.ignoredTestlets) {
      const isTestletIgnored = exclusions.ignoredTestlets.some(
        t => t.bookletId.toUpperCase() === context.bookletId!.toUpperCase() &&
          t.testletId.toUpperCase() === context.testletId!.toUpperCase()
      );
      if (isTestletIgnored) {
        return true;
      }
    }

    if (context.unitId && exclusions.ignoredUnits) {
      if (exclusions.ignoredUnits.some(u => u.toUpperCase() === context.unitId!.toUpperCase())) {
        return true;
      }
    }

    return false;
  }

  async resolveExclusionsForQueries(
    workspaceId: number,
    manager?: EntityManager
  ): Promise<ResolvedWorkspaceExclusions> {
    const cacheKey = `${EXCLUSION_CACHE_PREFIX}${workspaceId}`;
    const cached = manager ? null :
      await this.cacheService.get<ResolvedWorkspaceExclusions>(cacheKey);

    if (cached) {
      return cached;
    }

    const exclusions = await this.getExclusions(workspaceId, manager);

    let bookletFiles: FileUpload[] = [];
    if (exclusions.ignoredTestlets?.length) {
      const repository = manager?.getRepository(FileUpload) ||
        this.fileUploadRepository;
      bookletFiles = await repository.find({
        where: {
          workspace_id: workspaceId,
          file_type: 'Booklet'
        }
      });
    }
    const result = this.resolveSettings(workspaceId, exclusions, bookletFiles);
    if (!manager) {
      await this.cacheService.set(cacheKey, result, 3600); // Cache for 1 hour
    }
    return result;
  }

  /** Read the settings and relevant booklet XML from the same snapshot as the job list. */
  async resolveForWorkspaces(workspaceIds: number[], manager: EntityManager): Promise<Map<number, ResolvedWorkspaceExclusions>> {
    if (!workspaceIds.length) return new Map();
    const workspaces = await manager.getRepository(Workspace).find({
      select: { id: true, settings: true },
      where: { id: In(workspaceIds) }
    });
    const settings = new Map(workspaces.map(ws => [ws.id, (ws.settings ?? {}) as WorkspaceSettingsDto]));
    const targets = Array.from(settings).flatMap(([workspaceId, value]) => {
      const ids = new Set((value.ignoredTestlets ?? []).map(t => normalizeExclusionBookletId(t.bookletId)));
      return Array.from(ids, bookletId => ({ workspaceId, bookletId }));
    });
    const files = new Map<number, FileUpload[]>();
    if (targets.length) {
      const booklets = await manager.getRepository(FileUpload).createQueryBuilder('file')
        .select(['file.workspace_id', 'file.file_id', 'file.data'])
        .where('file.file_type = :type', { type: 'Booklet' })
        .andWhere(`(file.workspace_id, UPPER(TRIM(file.file_id))) IN (
          SELECT * FROM unnest(CAST(:workspaceIds AS int[]), CAST(:bookletIds AS text[]))
        )`, {
          workspaceIds: targets.map(t => t.workspaceId),
          bookletIds: targets.map(t => t.bookletId)
        })
        .getMany();
      for (const file of booklets) {
        if (!files.has(file.workspace_id)) files.set(file.workspace_id, []);
        files.get(file.workspace_id)!.push(file);
      }
    }
    return new Map(workspaceIds.map(id => [id, this.resolveSettings(id, settings.get(id) ?? {}, files.get(id) ?? [])]));
  }

  private resolveSettings(
    workspaceId: number,
    exclusions: WorkspaceSettingsDto,
    bookletFiles: FileUpload[]
  ): ResolvedWorkspaceExclusions {
    const globalIgnoredUnits = (exclusions.ignoredUnits || []).map(normalizeExclusionUnitId);
    const ignoredBooklets = (exclusions.ignoredBooklets || []).map(normalizeExclusionBookletId);
    const testletIgnoredUnits: { bookletId: string; unitId: string }[] = [];

    // If there are ignored testlets, we must parse the booklets to find out which units are inside them.
    if (exclusions.ignoredTestlets && exclusions.ignoredTestlets.length > 0) {
      // Find the unique booklets we need to parse.
      const bookletsToParse = Array.from(new Set(exclusions.ignoredTestlets.map(t => normalizeExclusionBookletId(t.bookletId))));

      for (const bookletFile of bookletFiles) {
        const fileId = normalizeExclusionBookletId(bookletFile.file_id);
        if (fileId && bookletsToParse.includes(fileId)) {
          try {
            const $ = cheerio.load(bookletFile.data, { xmlMode: true });
            const testletsToIgnore = exclusions.ignoredTestlets
              .filter(t => normalizeExclusionBookletId(t.bookletId) === fileId)
              .map(t => normalizeExclusionBookletId(t.testletId));
            $('Unit, unit').each((_, element) => {
              const unitId = $(element).attr('id');
              if (unitId) {
                let current = $(element).parent();
                while (current.length && current[0].tagName.toLowerCase() === 'testlet') {
                  const testletId = current.attr('id');
                  if (testletId && testletsToIgnore.includes(normalizeExclusionBookletId(testletId))) {
                    testletIgnoredUnits.push({
                      bookletId: fileId,
                      unitId: normalizeExclusionUnitId(unitId)
                    });
                    break; // No need to check ancestors if one matches
                  }
                  current = current.parent();
                }
              }
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.warn(
              `Could not parse booklet ${fileId} while resolving ignored testlets for workspace ${workspaceId}: ${message}`
            );
          }
        }
      }
    }

    return { globalIgnoredUnits, ignoredBooklets, testletIgnoredUnits };
  }
}
