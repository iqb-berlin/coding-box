import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import * as cheerio from 'cheerio';
import { AdminWorkspaceNotFoundException } from '../../../exceptions/admin-workspace-not-found.exception';
import { WorkspaceSettingsDto } from '../../../../../../../api-dto/workspaces/workspace-settings-dto';
import FileUpload from '../../entities/file_upload.entity';
import Workspace from '../../entities/workspace.entity';
import { CacheService } from '../../../cache/cache.service';
import { exclusionGenerationKey, invalidateWorkspaceExclusions } from './workspace-exclusion-cache.util';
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
    await invalidateWorkspaceExclusions(this.cacheService, workspaceId);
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

    const generationKey = exclusionGenerationKey(workspaceId);
    const generation = manager ? null : await this.cacheService.get<number>(generationKey);
    const exclusions = await this.getExclusions(workspaceId, manager);

    const globalIgnoredUnits = (exclusions.ignoredUnits || []).map(normalizeExclusionUnitId);
    const ignoredBooklets = (exclusions.ignoredBooklets || []).map(normalizeExclusionBookletId);
    const testletIgnoredUnits: { bookletId: string; unitId: string }[] = [];

    // If there are ignored testlets, we must parse the booklets to find out which units are inside them.
    if (exclusions.ignoredTestlets && exclusions.ignoredTestlets.length > 0) {
      // Find the unique booklets we need to parse.
      const bookletsToParse = Array.from(new Set(exclusions.ignoredTestlets.map(t => normalizeExclusionBookletId(t.bookletId))));

      const repository = manager?.getRepository(FileUpload) ||
        this.fileUploadRepository;
      const bookletFiles = await repository.find({
        where: {
          workspace_id: workspaceId,
          file_type: 'Booklet'
        }
      });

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

    const result = { globalIgnoredUnits, ignoredBooklets, testletIgnoredUnits };
    if (!manager) {
      try {
        await this.cacheService.publishIfMarkerMatches(cacheKey, result, 3600, { key: generationKey, value: generation });
      } catch (error) {
        this.logger.warn(`Could not cache exclusions for workspace ${workspaceId}: ${error}`);
      }
    }
    return result;
  }
}
