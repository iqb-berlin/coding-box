import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as cheerio from 'cheerio';
import FileUpload from '../../entities/file_upload.entity';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { WorkspaceSettingsDto } from '../../../../../../../api-dto/workspaces/workspace-settings-dto';
import type { UnitRefs, TestletDto } from './test-file-validation.types';

@Injectable()
export class TestFileReferencesService {
  private readonly logger = new Logger(TestFileReferencesService.name);

  constructor(
    @InjectRepository(FileUpload) private readonly fileUploadRepository: Repository<FileUpload>,
    private readonly workspaceExclusionService: WorkspaceExclusionService
  ) {}

  async preloadBookletToUnits(
    workspaceId: number,
    exclusions: WorkspaceSettingsDto
  ): Promise<Map<string, { unitIds: string[]; testlets: TestletDto[] }>> {
    const bookletMap = new Map<
      string,
      { unitIds: string[]; testlets: TestletDto[] }
    >();
    const BATCH_SIZE = 100;
    let offset = 0;

    let booklets = await this.fileUploadRepository.find({
      where: { workspace_id: workspaceId, file_type: 'Booklet' },
      select: { file_id: true, data: true },
      skip: offset,
      take: BATCH_SIZE
    });

    while (booklets.length > 0) {
      for (const booklet of booklets) {
        try {
          const $ = cheerio.load(booklet.data, { xmlMode: true });
          const bookletId = booklet.file_id.toUpperCase();

          if (
            this.workspaceExclusionService.isExcluded({ bookletId }, exclusions)
          ) {
            bookletMap.set(bookletId, { unitIds: [], testlets: [] });
            continue;
          }

          const testlets: TestletDto[] = [];
          $('Testlet, testlet').each((_, element) => {
            const id = $(element).attr('id');
            const label = $(element).attr('label');
            if (id) {
              testlets.push({
                id,
                bookletId,
                label,
                ignored: this.workspaceExclusionService.isExcluded(
                  { bookletId, testletId: id },
                  exclusions
                )
              });
            }
          });

          const unitIds: string[] = [];
          $('Unit, unit').each((_, element) => {
            const unitId = $(element).attr('id');
            if (unitId) {
              let ignoredByTestlet = false;
              let current = $(element).parent();
              while (
                current.length &&
                current[0].tagName?.toLowerCase() === 'testlet'
              ) {
                const testletId = current.attr('id');
                if (
                  testletId &&
                  this.workspaceExclusionService.isExcluded(
                    { bookletId, testletId },
                    exclusions
                  )
                ) {
                  ignoredByTestlet = true;
                  break;
                }
                current = current.parent();
              }
              if (!ignoredByTestlet) {
                unitIds.push(unitId.toUpperCase());
              }
            }
          });
          bookletMap.set(bookletId, { unitIds, testlets });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          this.logger.warn(
            `Failed to parse booklet ${booklet.file_id}: ${message}`
          );
        }
      }
      offset += BATCH_SIZE;
      booklets = await this.fileUploadRepository.find({
        where: { workspace_id: workspaceId, file_type: 'Booklet' },
        select: { file_id: true, data: true },
        skip: offset,
        take: BATCH_SIZE
      });
    }
    return bookletMap;
  }

  async preloadUnitRefs(
    workspaceId: number
  ): Promise<Map<string, UnitRefs>> {
    const unitMap = new Map<string, UnitRefs>();
    const BATCH_SIZE = 200;
    let offset = 0;

    let units = await this.fileUploadRepository.find({
      where: { workspace_id: workspaceId, file_type: 'Unit' },
      select: { file_id: true, data: true },
      skip: offset,
      take: BATCH_SIZE
    });

    while (units.length > 0) {
      for (const unit of units) {
        try {
          const $ = cheerio.load(unit.data, { xmlMode: true });
          const refs: UnitRefs = {
            schemerRefs: [],
            codingSchemeRefs: [],
            definitionRefs: [],
            playerRefs: [],
            metadataRefs: [],
            hasPlayer: false,
            hasGeoGebraVariable: false
          };

          $('Unit').each((_, element) => {
            const codingSchemeRef = $(element).find('CodingSchemeRef').text();
            const schemerRefAttr = $(element)
              .find('CodingSchemeRef')
              .attr('schemer');
            const definitionRef = $(element).find('DefinitionRef').text();
            const playerRefAttr = $(element)
              .find('DefinitionRef')
              .attr('player');
            const playerRef = playerRefAttr ?
              playerRefAttr.replace('@', '-') :
              '';

            const metadataRef = $(element).find('Metadata > Reference').text();

            const schemerRef = schemerRefAttr ?
              schemerRefAttr.replace('@', '-') :
              '';

            $(element)
              .find('BaseVariables Variable, DerivedVariables Variable')
              .each((__, variableElement) => {
                const variable = $(variableElement);
                const format = (variable.attr('format') || '').toLowerCase();
                const type = (variable.attr('type') || '').toLowerCase();
                if (format === 'ggb-file' || type === 'geometry') {
                  refs.hasGeoGebraVariable = true;
                }
              });

            if (unit.data.toLowerCase().includes('ggb-file')) {
              refs.hasGeoGebraVariable = true;
            }

            if (codingSchemeRef) refs.codingSchemeRefs.push(codingSchemeRef.toUpperCase());
            if (schemerRef) refs.schemerRefs.push(schemerRef.toUpperCase());
            if (definitionRef) refs.definitionRefs.push(definitionRef.toUpperCase());
            if (playerRef) {
              refs.playerRefs.push(playerRef.toUpperCase());
              refs.hasPlayer = true;
            }
            if (metadataRef) refs.metadataRefs.push(metadataRef.toUpperCase());
          });
          unitMap.set(unit.file_id.toUpperCase(), refs);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          this.logger.warn(`Failed to parse unit ${unit.file_id}: ${message}`);
        }
      }
      offset += BATCH_SIZE;
      units = await this.fileUploadRepository.find({
        where: { workspace_id: workspaceId, file_type: 'Unit' },
        select: { file_id: true, data: true },
        skip: offset,
        take: BATCH_SIZE
      });
    }
    return unitMap;
  }

  async getAllResourceIds(workspaceId: number): Promise<Set<string>> {
    const resourceIds = new Set<string>();
    const BATCH_SIZE = 5000;
    let offset = 0;

    let files = await this.fileUploadRepository
      .createQueryBuilder('file')
      .select(['file.file_id', 'file.filename'])
      .where('file.workspace_id = :workspaceId', { workspaceId })
      .andWhere("file.file_type IN ('Resource', 'Schemer')")
      .skip(offset)
      .take(BATCH_SIZE)
      .getRawMany();

    while (files.length > 0) {
      files.forEach(f => {
        if (f) {
          const id = f.file_id || f.file_file_id;
          const name = f.filename || f.file_filename;

          if (id) {
            const decodedId = decodeURIComponent(id).trim().toUpperCase();
            resourceIds.add(decodedId);
            resourceIds.add(decodedId.replace('@', '-'));
          }
          if (name) {
            const decodedName = decodeURIComponent(name).trim().toUpperCase();
            resourceIds.add(decodedName);
            resourceIds.add(decodedName.replace('@', '-'));
          }
        }
      });
      offset += BATCH_SIZE;
      files = await this.fileUploadRepository
        .createQueryBuilder('file')
        .select(['file.file_id', 'file.filename'])
        .where('file.workspace_id = :workspaceId', { workspaceId })
        .andWhere("file.file_type IN ('Resource', 'Schemer')")
        .skip(offset)
        .take(BATCH_SIZE)
        .getRawMany();
    }
    this.logger.log(
      `Preloaded ${resourceIds.size} unique resource IDs/filenames for workspace ${workspaceId}`
    );
    return resourceIds;
  }
}
