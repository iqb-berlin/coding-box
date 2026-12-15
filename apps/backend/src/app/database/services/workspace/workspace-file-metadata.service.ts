import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Like, Repository } from 'typeorm';
import * as cheerio from 'cheerio';
import { parseStringPromise } from 'xml2js';
import { VariableInfo } from '@iqbspecs/variable-info/variable-info.interface';
import { readSchemerVariable } from './scheme-variable-info';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import FileUpload from '../../entities/file_upload.entity';
import { UnitVariableDetailsDto } from '../../../models/unit-variable-details.dto';
import { CacheService } from '../../../cache/cache.service';
import { isExcludedByResolvedExclusions, normalizeExclusionUnitId, WorkspaceExclusionService } from './workspace-exclusion.service';
import { getManualCodingScopeKey } from '../../utils/manual-coding-scope.util';
import {
  readUnitScheme, SchemeView, unitVariableAliases, UnitScheme, unitVariableDetails as buildVariableDetails
} from './unit-scheme-index';
import { isExportWorkerProcess } from '../../../export-worker/export-worker-role';
import { WorkspaceFileMetadataReader, DerivedVariableMetadataSnapshot } from './workspace-file-metadata-reader.token';

type AliasIndex = Record<string, string[]>;
interface FileMetadataSnapshot {
  complete: boolean;
  variables: AliasIndex;
  incomplete: AliasIndex;
  training: AliasIndex;
  derived: AliasIndex;
  bySource: AliasIndex;
  manual: AliasIndex;
}

type WorkspaceUnitVisibility = {
  globalIgnoredUnits: Set<string>;
  visibleUnitIds: Set<string> | null;
};

@Injectable()
export class WorkspaceFileMetadataService implements OnModuleInit, WorkspaceFileMetadataReader {
  constructor(
    @InjectRepository(FileUpload) private readonly fileUploadRepository: Repository<FileUpload>,
    private readonly cacheService: CacheService,
    private readonly workspaceExclusionService: WorkspaceExclusionService
  ) {}

  private readonly logger = new Logger(WorkspaceFileMetadataService.name);

  private readonly detailedUnitCacheLogging =
    process.env.DEBUG_UNIT_CACHE === 'true';

  private readonly refreshes = new Map<string, Promise<FileMetadataSnapshot | null>>();

  private logUnitCacheDebug(message: string): void {
    if (this.detailedUnitCacheLogging) {
      this.logger.debug(message);
    }
  }

  private toRedisMap(map: Map<string, Set<string>>): Record<string, string[]> {
    return Object.fromEntries(
      Array.from(map.entries()).map(([k, v]) => [k, Array.from(v)])
    );
  }

  private fromRedisMap(
    data: Record<string, string[]> | null
  ): Map<string, Set<string>> {
    if (!data) return new Map();
    return new Map(Object.entries(data).map(([k, v]) => [k, new Set(v)]));
  }

  private normalizeFileUnitId(value: string | null | undefined): string {
    return normalizeExclusionUnitId(value).replace(/\.VOCS$/i, '');
  }

  async getWorkspaceUnitVisibility(
    workspaceId: number
  ): Promise<WorkspaceUnitVisibility> {
    if (!this.workspaceExclusionService) {
      return { globalIgnoredUnits: new Set(), visibleUnitIds: null };
    }

    const exclusions = await this.workspaceExclusionService.resolveExclusionsForQueries(workspaceId);
    const globalIgnoredUnits = new Set(
      exclusions.globalIgnoredUnits.map(unitId => this.normalizeFileUnitId(unitId))
    );
    const hasContextualExclusions =
      exclusions.ignoredBooklets.length > 0 ||
      exclusions.testletIgnoredUnits.length > 0;

    if (!hasContextualExclusions) {
      return { globalIgnoredUnits, visibleUnitIds: null };
    }

    const bookletFiles = await this.fileUploadRepository.find({
      where: { workspace_id: workspaceId, file_type: 'Booklet' }
    });

    if (!bookletFiles || bookletFiles.length === 0) {
      return { globalIgnoredUnits, visibleUnitIds: null };
    }

    const visibleUnitIds = new Set<string>();
    for (const bookletFile of bookletFiles) {
      try {
        const bookletId = String(bookletFile.file_id || '');
        const $ = cheerio.load(bookletFile.data, { xmlMode: true });
        $('Unit, unit').each((_, element) => {
          const unitId = $(element).attr('id');
          const normalizedUnitId = this.normalizeFileUnitId(unitId);
          if (!normalizedUnitId || globalIgnoredUnits.has(normalizedUnitId)) {
            return;
          }
          if (!isExcludedByResolvedExclusions(exclusions, bookletId, unitId)) {
            visibleUnitIds.add(normalizedUnitId);
          }
        });
      } catch (error) {
        this.logger.warn(
          `Could not parse booklet ${bookletFile.file_id} for unit visibility in workspace ${workspaceId}: ${getErrorMessage(error)}`
        );
      }
    }

    return { globalIgnoredUnits, visibleUnitIds };
  }

  isUnitVisibleInWorkspace(
    unitId: string | null | undefined,
    visibility: WorkspaceUnitVisibility
  ): boolean {
    const normalizedUnitId = this.normalizeFileUnitId(unitId);
    if (!normalizedUnitId) {
      return false;
    }
    if (visibility.globalIgnoredUnits.has(normalizedUnitId)) {
      return false;
    }
    if (visibility.visibleUnitIds !== null) {
      return visibility.visibleUnitIds.has(normalizedUnitId);
    }
    return true;
  }

  private normalizeFileIdForLookup(fileId: unknown): string | null {
    const normalized = String(fileId || '')
      .trim()
      .toUpperCase()
      .replace(/\.XML$/i, '');
    return normalized || null;
  }

  async getVariableInfoForScheme(
    workspaceId: number,
    schemeFileId: string,
    manager?: EntityManager,
    consumer: 'autocoder' | 'schemer' = 'autocoder'
  ): Promise<VariableInfo[]> {
    try {
      const expectedUnitId = this.normalizeFileUnitId(schemeFileId);
      const repository = manager?.getRepository(FileUpload) ||
        this.fileUploadRepository;
      const unitFiles = await repository.find({
        where: {
          workspace_id: workspaceId,
          file_type: 'Unit',
          file_id_normalized: expectedUnitId
        },
        select: { file_id: true, data: true }
      });

      if (!unitFiles || unitFiles.length === 0) {
        this.logger.warn(`No Unit files found in workspace ${workspaceId}`);
        return [];
      }

      const filteredUnitFiles = unitFiles.filter(
        file => this.normalizeFileIdForLookup(file.file_id) === expectedUnitId &&
          !file.file_id.toUpperCase().includes('VOCS')
      );

      if (filteredUnitFiles.length === 0) {
        this.logger.warn(
          `No Unit files with file_id ${schemeFileId} (without VOCS) found in workspace ${workspaceId}`
        );
        return [];
      }

      const variableInfoArray: VariableInfo[] = [];

      for (const unitFile of filteredUnitFiles) {
        try {
          const variables = await WorkspaceFileMetadataService.parseSchemeVariables(unitFile.data.toString(), consumer);
          variableInfoArray.push(...variables);
        } catch (e) {
          this.logger.error(
            `Error parsing XML for unit file ${unitFile.file_id}: ${getErrorMessage(e)}`
          );
        }
      }

      return variableInfoArray;
    } catch (error) {
      this.logger.error(
        `Error retrieving variable info: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return [];
    }
  }

  private static async parseSchemeVariables(
    xmlContent: string,
    consumer: 'autocoder' | 'schemer'
  ): Promise<VariableInfo[]> {
    const variableInfoArray: VariableInfo[] = [];
    const parsedXml = await parseStringPromise(xmlContent, {
      explicitArray: false
    });

    const baseVariables = parsedXml.Unit?.BaseVariables?.Variable;
    if (!baseVariables) return [];
    for (const variable of Array.isArray(baseVariables) ? baseVariables : [baseVariables]) {
      if (consumer === 'schemer') {
        const info = readSchemerVariable(variable);
        if (info) variableInfoArray.push(info);
      } else if (variable.$?.alias && variable.$.type) {
        // Preserve the autocoder's existing variable selection and namespace.
        variableInfoArray.push({
          id: variable.$.id,
          alias: variable.$.alias,
          type: variable.$.type,
          multiple:
            variable.$.multiple === 'true' ||
            variable.$.multiple === true,
          nullable:
            variable.$.nullable !== 'false' &&
            variable.$.nullable !== false, // Default to true if not specified
          values: variable.$.values ?
            variable.$.values.split('|') :
            undefined,
          valuesComplete:
            variable.$.valuesComplete === 'true' ||
            variable.$.valuesComplete === true,
          page: variable.$.page,
          format: '',
          valuePositionLabels: []
        });
      }
    }
    return variableInfoArray;
  }

  async onModuleInit(): Promise<void> {
    if (isExportWorkerProcess()) {
      this.logger.log('Skipping unit variable cache startup refresh in export worker');
      return;
    }

    this.logger.log(
      'Initializing WorkspaceFileMetadataService - refreshing unit variable cache for all workspaces'
    );

    try {
      const workspacesWithUnits: {
        workspaceId?: number | string | null;
        workspace_id?: number | string | null;
        [key: string]: number | string | null | undefined;
      }[] =
        await this.fileUploadRepository
          .createQueryBuilder('file')
          .select('DISTINCT file.workspace_id', 'workspaceId')
          .where('file.file_type = :fileType', { fileType: 'Unit' })
          .getRawMany();

      for (const workspace of workspacesWithUnits) {
        const rawWorkspaceId = workspace.workspaceId ?? workspace.workspace_id;
        const workspaceId = Number(rawWorkspaceId);
        if (
          rawWorkspaceId == null ||
          !Number.isInteger(workspaceId) ||
          workspaceId < 1
        ) {
          this.logger.error(
            `Skipping unit variable cache refresh for invalid workspace id: ${rawWorkspaceId}`
          );
          continue;
        }

        await this.refreshUnitVariableCache(workspaceId);
      }
      this.logger.log(
        `Successfully initialized unit variable cache for ${workspacesWithUnits.length} workspaces`
      );
    } catch (error) {
      this.logger.error(
        `Error initializing unit variable cache: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
    }
  }

  async refreshUnitVariableCache(workspaceId: number): Promise<void> {
    await this.readMetadata(workspaceId, undefined, true);
  }

  private indexUnitSchemes(files: FileUpload[], view: SchemeView) {
    const schemes = new Map<string, UnitScheme>();
    const references = new Map<string, string>();
    let complete = true;
    for (const scheme of files) {
      try {
        const unitId = scheme.file_id.replace('.VOCS', '');
        references.set(unitId, scheme.file_id);
        const index = readUnitScheme(scheme.data, view);
        if (index) schemes.set(unitId, index);
      } catch (error) {
        complete = false;
        this.logger.error(
          `Error parsing coding scheme ${scheme.file_id}: ${getErrorMessage(error)}`,
          getErrorStack(error)
        );
      }
    }
    return { schemes, references, complete };
  }

  private async collectUnitAliases(unitFiles: FileUpload[], schemes: Map<string, UnitScheme>) {
    let complete = true;
    const unitVariables: Map<string, Set<string>> = new Map();
    // Built during XML parsing where we can translate id → alias.
    const intendedIncompleteAliasByUnit = new Map<string, Set<string>>();
    // Tracks derived variable aliases per unit for derivedVariableCache
    const derivedVariablesByUnit = new Map<string, Set<string>>();
    const derivedVariablesBySource = new Map<string, Set<string>>();
    // Maps unitId → alias-keyed set of variables with CODER_TRAINING_REQUIRED
    const trainingRequiredAliasByUnit = new Map<string, Set<string>>();
    const manualInstructionAliasByUnit = new Map<string, Set<string>>();

    for (const unitFile of unitFiles) {
      try {
        const xmlContent = unitFile.data.toString();
        const parsedXml = await parseStringPromise(xmlContent, {
          explicitArray: false
        });

        const unitName = parsedXml.Unit?.Metadata?.Id;
        if (!unitName) continue;
        const scheme = schemes.get(unitName);
        const idToAlias = scheme?.idToAlias;
        const {
          variables, derivedAliases, xmlIdToAlias, aliasesWithIntendedIncomplete,
          aliasesWithTrainingRequired, aliasesWithManualInstructions
        } = unitVariableAliases(parsedXml.Unit, scheme);
        unitVariables.set(unitName, variables);
        this.logUnitCacheDebug(`Unit "${unitName}": ${variables.size} variables, ${derivedAliases.size} derived`);

        const derivedSourceEntries = scheme?.derivedSources || [];
        const resolveVariableAlias = (idOrAlias: string | undefined): string | null => {
          const key = String(idOrAlias || '').trim();
          if (!key) {
            return null;
          }
          return idToAlias?.get(key) ?? xmlIdToAlias.get(key) ?? key;
        };

        derivedSourceEntries.forEach(entry => {
          const derivedAlias = resolveVariableAlias(entry.derivedAlias || entry.derivedId);
          if (!derivedAlias || !derivedAliases.has(derivedAlias)) {
            return;
          }

          entry.sourceIds.forEach(sourceId => {
            const sourceAlias = resolveVariableAlias(sourceId);
            if (!sourceAlias) {
              return;
            }

            const sourceKey = getManualCodingScopeKey(unitName, sourceAlias);
            const derivedAliasesForSource =
              derivedVariablesBySource.get(sourceKey) || new Set<string>();
            derivedAliasesForSource.add(derivedAlias);
            derivedVariablesBySource.set(sourceKey, derivedAliasesForSource);
          });
        });

        if (aliasesWithIntendedIncomplete.size > 0) {
          intendedIncompleteAliasByUnit.set(
            unitName,
            aliasesWithIntendedIncomplete
          );
        }
        if (aliasesWithTrainingRequired.size > 0) {
          trainingRequiredAliasByUnit.set(
            unitName,
            aliasesWithTrainingRequired
          );
        }
        if (aliasesWithManualInstructions.size > 0) {
          manualInstructionAliasByUnit.set(
            unitName,
            aliasesWithManualInstructions
          );
        }
        if (derivedAliases.size > 0) {
          derivedVariablesByUnit.set(unitName, derivedAliases);
        }
      } catch (e) {
        complete = false;
        this.logger.warn(
          `Error parsing unit file ${unitFile.file_id}: ${
            (e as Error).message
          }`
        );
      }
    }

    return {
      complete,
      unitVariables,
      intendedIncompleteAliasByUnit,
      derivedVariablesByUnit,
      derivedVariablesBySource,
      trainingRequiredAliasByUnit,
      manualInstructionAliasByUnit
    };
  }

  private async buildMetadata(workspaceId: number, repository: Repository<FileUpload>): Promise<FileMetadataSnapshot> {
    // One statement gives the units and their schemes the same PostgreSQL snapshot.
    const files = await repository.find({
      select: { file_id: true, file_type: true, data: true },
      where: [
        { workspace_id: workspaceId, file_type: 'Unit' },
        { workspace_id: workspaceId, file_type: 'Resource', file_id: Like('%.VOCS') }
      ]
    });
    const index = this.indexUnitSchemes(files.filter(file => file.file_type === 'Resource'), 'cache');
    const aliases = await this.collectUnitAliases(files.filter(file => file.file_type === 'Unit'), index.schemes);
    return {
      complete: index.complete && aliases.complete,
      variables: this.toRedisMap(aliases.unitVariables),
      incomplete: this.toRedisMap(aliases.intendedIncompleteAliasByUnit),
      training: this.toRedisMap(aliases.trainingRequiredAliasByUnit),
      derived: this.toRedisMap(aliases.derivedVariablesByUnit),
      bySource: this.toRedisMap(aliases.derivedVariablesBySource),
      manual: this.toRedisMap(aliases.manualInstructionAliasByUnit)
    };
  }

  private async readMetadata(
    workspaceId: number, manager?: EntityManager, force = false
  ): Promise<FileMetadataSnapshot | null> {
    try {
      const repository = manager?.getRepository(FileUpload) ?? this.fileUploadRepository;
      // A caller can see uncommitted changes. Never publish those to other transactions.
      if (manager?.queryRunner?.isTransactionActive) return await this.buildMetadata(workspaceId, repository);
      const key = await this.metadataKey(workspaceId, repository);
      if (!key) return null;
      if (!force) {
        const cached = await this.cacheService.get<FileMetadataSnapshot>(key);
        if (cached) return cached;
      }
      // Never wait on work that could be waiting for the caller's own connection.
      if (manager) return await this.publishMetadata(workspaceId, key, repository);
      const active = this.refreshes.get(key);
      if (active) return await active;
      const refresh = this.publishMetadata(workspaceId, key, repository);
      this.refreshes.set(key, refresh);
      try {
        return await refresh;
      } finally {
        this.refreshes.delete(key);
      }
    } catch (error) {
      this.logger.error(`Could not load file metadata for workspace ${workspaceId}: ${getErrorMessage(error)}`, getErrorStack(error));
      // An unavailable snapshot is not an empty workspace. Callers cache statistics based on these maps.
      throw error;
    }
  }

  private async metadataKey(workspaceId: number, repository: Repository<FileUpload>): Promise<string | null> {
    const [row] = await repository.query(
      'SELECT file_metadata_revision AS revision FROM public.workspace WHERE id = $1', [workspaceId]
    ) as { revision: string }[];
    return row ? `workspace_files:v3:${workspaceId}:${row.revision}` : null;
  }

  private async publishMetadata(workspaceId: number, key: string, repository: Repository<FileUpload>): Promise<FileMetadataSnapshot> {
    const snapshot = await this.buildMetadata(workspaceId, repository);
    // If a writer committed between the revision read and the file query, the
    // snapshot still serves this reader but cannot be attributed to that key.
    if (await this.metadataKey(workspaceId, repository) === key) {
      await this.cacheService.set(key, snapshot);
    }
    return snapshot;
  }

  async getStatisticsVariables(workspaceId: number) {
    // Both indexes must describe the same file revision, even if an upload commits mid-read.
    const metadata = await this.readMetadata(workspaceId);
    return { unitVariables: metadata?.variables ?? {}, derivedVariables: metadata?.derived ?? {} };
  }

  async getUnitVariableMap(workspaceId: number, manager?: EntityManager): Promise<Map<string, Set<string>>> {
    const metadata = await this.readMetadata(workspaceId, manager);
    return this.fromRedisMap(metadata?.variables ?? null);
  }

  async getIntendedIncompleteSchemeVariableMap(workspaceId: number): Promise<Map<string, Set<string>>> {
    const metadata = await this.readMetadata(workspaceId);
    return this.fromRedisMap(metadata?.incomplete ?? null);
  }

  async getDerivedVariableMap(workspaceId: number, manager?: EntityManager): Promise<Map<string, Set<string>>> {
    const metadata = await this.readMetadata(workspaceId, manager);
    return this.fromRedisMap(metadata?.derived ?? null);
  }

  async getDerivedVariablesBySourceMap(workspaceId: number, manager?: EntityManager): Promise<Map<string, Set<string>>> {
    const metadata = await this.readMetadata(workspaceId, manager);
    return this.fromRedisMap(metadata?.bySource ?? null);
  }

  async getManualInstructionVariableMap(workspaceId: number): Promise<Map<string, Set<string>>> {
    const metadata = await this.readMetadata(workspaceId);
    return this.fromRedisMap(metadata?.manual ?? null);
  }

  async getCoderTrainingRequiredVariableMap(workspaceId: number): Promise<Map<string, Set<string>>> {
    const metadata = await this.readMetadata(workspaceId);
    return this.fromRedisMap(metadata?.training ?? null);
  }

  async getDerivedVariableMetadata(workspaceId: number, manager?: EntityManager): Promise<DerivedVariableMetadataSnapshot> {
    const metadata = await this.readMetadata(workspaceId, manager);
    return {
      metadataAvailable: metadata?.complete === true,
      derivedVariableMap: this.fromRedisMap(metadata?.complete ? metadata.derived : null),
      derivedVariablesBySourceMap: this.fromRedisMap(metadata?.complete ? metadata.bySource : null)
    };
  }

  async getUnitVariableDetails(
    workspaceId: number,
    options: { includeCodingRules?: boolean } = {}
  ): Promise<UnitVariableDetailsDto[]> {
    this.logger.log(
      `Getting detailed unit variable information for workspace ${workspaceId}`
    );

    try {
      const unitFiles = await this.fileUploadRepository.find({
        where: { workspace_id: workspaceId, file_type: 'Unit' }
      });

      const codingSchemes = await this.fileUploadRepository.find({
        where: {
          workspace_id: workspaceId,
          file_type: 'Resource',
          file_id: Like('%.VOCS')
        }
      });

      const { schemes, references } = this.indexUnitSchemes(codingSchemes, options.includeCodingRules ? 'rules' : 'details');

      const unitVariableDetails: UnitVariableDetailsDto[] = [];
      const visibility = await this.getWorkspaceUnitVisibility(workspaceId);

      for (const unitFile of unitFiles) {
        try {
          const xmlContent = unitFile.data.toString();
          const parsedXml = await parseStringPromise(xmlContent, {
            explicitArray: false
          });

          const unitName = parsedXml.Unit?.Metadata?.Id;
          if (!unitName || !this.isUnitVisibleInWorkspace(unitName, visibility)) continue;
          const variables = buildVariableDetails(
            parsedXml.Unit, schemes.get(unitName), references.get(unitName)
          );

          // Only include units with at least one variable
          if (variables.length > 0) {
            unitVariableDetails.push({
              unitName,
              unitId: unitName,
              variables
            });
          }
        } catch (e) {
          this.logger.warn(
            `Error parsing unit file ${unitFile.file_id}: ${
              (e as Error).message
            }`
          );
        }
      }

      this.logger.log(
        `Retrieved ${unitVariableDetails.length} units with variables for workspace ${workspaceId}`
      );
      return unitVariableDetails;
    } catch (error) {
      this.logger.error(
        `Error getting unit variable details for workspace ${workspaceId}: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      return [];
    }
  }

  async invalidateMetadataCache(workspaceId: number): Promise<void> {
    // v3 readers switch revisions at commit. Evict old keys for rolling upgrades.
    await Promise.all([
      'unit_variables', 'intended_incomplete', 'training_required', 'derived_variables',
      'derived_variables_by_source', 'derived_variable_metadata_complete', 'manual_instruction_variables'
    ].map(type => this.cacheService.delete(`workspace_files:v2:${type}:${workspaceId}`)));
  }
}
