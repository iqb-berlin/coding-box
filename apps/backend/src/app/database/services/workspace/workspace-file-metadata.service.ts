import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Like, Repository } from 'typeorm';
import * as cheerio from 'cheerio';
import { parseStringPromise } from 'xml2js';
import { VariableInfo } from '@iqbspecs/variable-info/variable-info.interface';
import { readSchemerVariable } from './scheme-variable-info';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import FileUpload from '../../entities/file_upload.entity';
import { isPostgresConnectionTimeout } from '../../postgres-connection-timeout';
import { UnitVariableDetailsDto } from '../../../models/unit-variable-details.dto';
import { CacheService } from '../../../cache/cache.service';
import { isExcludedByResolvedExclusions, normalizeExclusionUnitId, WorkspaceExclusionService } from './workspace-exclusion.service';
import { getManualCodingScopeKey } from '../../utils/manual-coding-scope.util';
import {
  readUnitScheme, SchemeView, unitVariableAliases, UnitScheme, unitVariableDetails as buildVariableDetails
} from './unit-scheme-index';
import { isExportWorkerProcess } from '../../../export-worker/export-worker-role';
import { WorkspaceFileMetadataReader, DerivedVariableMetadataSnapshot } from './workspace-file-metadata-reader.token';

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

  private readonly unitVariableCacheVersion = 'v2';

  private readonly unitVariableCacheRefreshes = new Map<number, Promise<void>>();

  private getCacheKey(workspaceId: number, type: string): string {
    return `workspace_files:${this.unitVariableCacheVersion}:${type}:${workspaceId}`;
  }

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
    const activeRefresh = this.unitVariableCacheRefreshes.get(workspaceId);
    if (activeRefresh) {
      await activeRefresh;
      return;
    }

    const refresh = this.refreshUnitVariableCacheInternal(workspaceId);
    this.unitVariableCacheRefreshes.set(workspaceId, refresh);

    try {
      await refresh;
    } finally {
      this.unitVariableCacheRefreshes.delete(workspaceId);
    }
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

  private async refreshUnitVariableCacheInternal(
    workspaceId: number,
    manager?: EntityManager
  ): Promise<void> {
    this.logger.log(
      `Refreshing unit variable cache for workspace ${workspaceId}`
    );

    const derivedMetadataCompleteKey = this.getCacheKey(workspaceId, 'derived_variable_metadata_complete');

    try {
      await this.cacheService.set(derivedMetadataCompleteKey, false);

      const repository = manager?.getRepository(FileUpload) ||
        this.fileUploadRepository;
      const unitFiles = await repository.find({
        where: { workspace_id: workspaceId, file_type: 'Unit' }
      });

      const codingSchemes = await repository.find({
        where: {
          workspace_id: workspaceId,
          file_type: 'Resource',
          file_id: Like('%.VOCS')
        }
      });

      const index = this.indexUnitSchemes(codingSchemes, 'cache');
      const {
        complete, unitVariables, intendedIncompleteAliasByUnit, derivedVariablesByUnit, derivedVariablesBySource,
        trainingRequiredAliasByUnit, manualInstructionAliasByUnit
      } = await this.collectUnitAliases(unitFiles, index.schemes);
      const derivedMetadataComplete = index.complete && complete;

      await this.cacheService.set(
        this.getCacheKey(workspaceId, 'unit_variables'),
        this.toRedisMap(unitVariables)
      );
      await this.cacheService.set(
        this.getCacheKey(workspaceId, 'intended_incomplete'),
        this.toRedisMap(intendedIncompleteAliasByUnit)
      );
      await this.cacheService.set(
        this.getCacheKey(workspaceId, 'training_required'),
        this.toRedisMap(trainingRequiredAliasByUnit)
      );
      await this.cacheService.set(
        this.getCacheKey(workspaceId, 'derived_variables'),
        this.toRedisMap(derivedVariablesByUnit)
      );
      await this.cacheService.set(
        this.getCacheKey(workspaceId, 'derived_variables_by_source'),
        this.toRedisMap(derivedVariablesBySource)
      );
      await this.cacheService.set(
        this.getCacheKey(workspaceId, 'manual_instruction_variables'),
        this.toRedisMap(manualInstructionAliasByUnit)
      );
      await this.cacheService.set(
        derivedMetadataCompleteKey,
        derivedMetadataComplete
      );

      this.logger.log(
        `Cached ${unitVariables.size} units with their variables for workspace ${workspaceId} to Redis`
      );
      this.logger.log(
        `Unit variable cache summary for workspace ${workspaceId}: ` +
        `${intendedIncompleteAliasByUnit.size} units with intended-incomplete variables, ` +
        `${trainingRequiredAliasByUnit.size} units with training-required variables, ` +
        `${manualInstructionAliasByUnit.size} units with manual instructions, ` +
        `${derivedVariablesByUnit.size} units with derived variables, ` +
        `${derivedVariablesBySource.size} source variables for derived variables`
      );
      this.logUnitCacheDebug(
        `intendedIncompleteSchemeCache (by alias) for workspace ${workspaceId}: ` +
          `${intendedIncompleteAliasByUnit.size} units with INTENDED_INCOMPLETE codes. ${Array.from(
            intendedIncompleteAliasByUnit.entries()
          )
            .map(([u, vars]) => `${u}: [${Array.from(vars).join(', ')}]`)
            .join(' | ')}`
      );
    } catch (error) {
      await this.handleMetadataRefreshFailure(workspaceId, derivedMetadataCompleteKey, error);
    }
  }

  private async handleMetadataRefreshFailure(workspaceId: number, completenessKey: string, error: unknown): Promise<void> {
    this.logger.error(`Error refreshing unit variable cache for workspace ${workspaceId}: ${getErrorMessage(error)}`, getErrorStack(error));
    try {
      await this.cacheService.set(completenessKey, false);
    } catch (cacheError) {
      this.logger.error(
        `Could not mark derived-variable metadata as unavailable for workspace ${workspaceId}: ${getErrorMessage(cacheError)}`,
        getErrorStack(cacheError)
      );
    }
    if (isPostgresConnectionTimeout(error)) throw error;
  }

  async getUnitVariableMap(
    workspaceId: number,
    manager?: EntityManager
  ): Promise<Map<string, Set<string>>> {
    const cacheKey = this.getCacheKey(workspaceId, 'unit_variables');
    const cached =
      await this.cacheService.get<Record<string, string[]>>(cacheKey);
    if (!cached) {
      if (manager) {
        await this.refreshUnitVariableCacheInternal(workspaceId, manager);
      } else {
        await this.refreshUnitVariableCache(workspaceId);
      }
      return this.fromRedisMap(
        await this.cacheService.get<Record<string, string[]>>(cacheKey)
      );
    }
    return this.fromRedisMap(cached);
  }

  async getIntendedIncompleteSchemeVariableMap(
    workspaceId: number
  ): Promise<Map<string, Set<string>>> {
    const cacheKey = this.getCacheKey(workspaceId, 'intended_incomplete');
    const cached =
      await this.cacheService.get<Record<string, string[]>>(cacheKey);
    if (!cached) {
      await this.refreshUnitVariableCache(workspaceId);
      return this.fromRedisMap(
        await this.cacheService.get<Record<string, string[]>>(cacheKey)
      );
    }
    return this.fromRedisMap(cached);
  }

  async getDerivedVariableMap(
    workspaceId: number,
    manager?: EntityManager
  ): Promise<Map<string, Set<string>>> {
    const cacheKey = this.getCacheKey(workspaceId, 'derived_variables');
    const cached =
      await this.cacheService.get<Record<string, string[]>>(cacheKey);
    if (!cached) {
      if (manager) {
        await this.refreshUnitVariableCacheInternal(workspaceId, manager);
      } else {
        await this.refreshUnitVariableCache(workspaceId);
      }
      return this.fromRedisMap(
        await this.cacheService.get<Record<string, string[]>>(cacheKey)
      );
    }
    return this.fromRedisMap(cached);
  }

  async getDerivedVariablesBySourceMap(
    workspaceId: number,
    manager?: EntityManager
  ): Promise<Map<string, Set<string>>> {
    const cacheKey = this.getCacheKey(workspaceId, 'derived_variables_by_source');
    const cached =
      await this.cacheService.get<Record<string, string[]>>(cacheKey);
    if (!cached) {
      if (manager) {
        await this.refreshUnitVariableCacheInternal(workspaceId, manager);
      } else {
        await this.refreshUnitVariableCache(workspaceId);
      }
      return this.fromRedisMap(
        await this.cacheService.get<Record<string, string[]>>(cacheKey)
      );
    }
    return this.fromRedisMap(cached);
  }

  async getDerivedVariableMetadata(
    workspaceId: number,
    manager?: EntityManager
  ): Promise<DerivedVariableMetadataSnapshot> {
    const metadataCompleteKey = this.getCacheKey(
      workspaceId,
      'derived_variable_metadata_complete'
    );
    const derivedVariableKey = this.getCacheKey(
      workspaceId,
      'derived_variables'
    );
    const derivedVariablesBySourceKey = this.getCacheKey(
      workspaceId,
      'derived_variables_by_source'
    );

    const readMetadata = async () => Promise.all([
      this.cacheService.get<boolean>(metadataCompleteKey),
      this.cacheService.get<Record<string, string[]>>(derivedVariableKey),
      this.cacheService.get<Record<string, string[]>>(
        derivedVariablesBySourceKey
      )
    ]);

    let [
      metadataComplete,
      derivedVariableData,
      derivedVariablesBySourceData
    ] = await readMetadata();

    if (
      metadataComplete == null ||
      (
        metadataComplete === true &&
        (!derivedVariableData || !derivedVariablesBySourceData)
      )
    ) {
      if (manager) {
        await this.refreshUnitVariableCacheInternal(workspaceId, manager);
      } else {
        await this.refreshUnitVariableCache(workspaceId);
      }
      [
        metadataComplete,
        derivedVariableData,
        derivedVariablesBySourceData
      ] = await readMetadata();
    }

    const metadataAvailable =
      metadataComplete === true &&
      !!derivedVariableData &&
      !!derivedVariablesBySourceData;

    return {
      metadataAvailable,
      derivedVariableMap: metadataAvailable ?
        this.fromRedisMap(derivedVariableData) :
        new Map(),
      derivedVariablesBySourceMap: metadataAvailable ?
        this.fromRedisMap(derivedVariablesBySourceData) :
        new Map()
    };
  }

  async getManualInstructionVariableMap(
    workspaceId: number
  ): Promise<Map<string, Set<string>>> {
    const cacheKey = this.getCacheKey(workspaceId, 'manual_instruction_variables');
    const cached =
      await this.cacheService.get<Record<string, string[]>>(cacheKey);
    if (!cached) {
      await this.refreshUnitVariableCache(workspaceId);
      return this.fromRedisMap(
        await this.cacheService.get<Record<string, string[]>>(cacheKey)
      );
    }
    return this.fromRedisMap(cached);
  }

  async getCoderTrainingRequiredVariableMap(
    workspaceId: number
  ): Promise<Map<string, Set<string>>> {
    const cacheKey = this.getCacheKey(workspaceId, 'training_required');
    const cached =
      await this.cacheService.get<Record<string, string[]>>(cacheKey);
    if (!cached) {
      await this.refreshUnitVariableCache(workspaceId);
      return this.fromRedisMap(
        await this.cacheService.get<Record<string, string[]>>(cacheKey)
      );
    }
    return this.fromRedisMap(cached);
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
    await Promise.all([
      'unit_variables', 'intended_incomplete', 'training_required', 'derived_variables',
      'derived_variables_by_source', 'derived_variable_metadata_complete', 'manual_instruction_variables'
    ].map(type => this.cacheService.delete(this.getCacheKey(workspaceId, type))));
  }
}
