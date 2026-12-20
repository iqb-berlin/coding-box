import { Injectable, Logger, Inject } from '@nestjs/common';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { CacheService } from '../../../cache/cache.service';
import { ExpectedCombinationDto } from '../../../../../../../api-dto/coding/expected-combination.dto';
import { ValidateCodingCompletenessResponseDto } from '../../../../../../../api-dto/coding/validate-coding-completeness-response.dto';
import {
  ManualCodeAvailabilityValidationDto,
  ManualCodeAvailabilityWarningDto
} from '../../../../../../../api-dto/coding/manual-code-availability.dto';
import { WORKSPACE_FILE_METADATA_READER, type WorkspaceFileMetadataReader } from '../workspace/workspace-file-metadata-reader.token';
import { VariableDetailDto } from '../../../models/unit-variable-details.dto';
import {
  getCodingIncompleteVariablesCacheKey,
  getCodingIncompleteVariablesCacheKeys,
  getCodingIncompleteVariablesCacheVersionKey,
  getCodingIncompleteVariablesScopeCacheKey
} from './coding-incomplete-variables-cache-key.util';
import type { ManualCodingExcludedSourceSummary } from '../../utils/manual-coding-scope.util';
import { ManualCodingScopeFromDb } from './manual-coding-scope';
import { hasVisibleManualInstruction } from '../../../utils/manual-instruction.util';
import { CodingCompletenessService } from './coding-completeness.service';
import { ManualCodingCasesService, type ManualCodingVariableWithCaseInfo } from './manual-coding-cases.service';

export type ManualCodingScopeSummary = ManualCodingExcludedSourceSummary & {
  manualVariableCount: number;
  manualResponseCount: number;
};

type VersionedCodingCacheValue<T> = {
  invalidationVersion: number;
  data: T;
};

@Injectable()
export class CodingValidationService {
  private readonly logger = new Logger(CodingValidationService.name);
  private readonly incompleteVariablesCacheTtlSeconds = 300;
  private readonly incompleteVariablesInFlight = new Map<string, Promise<ManualCodingVariableWithCaseInfo[]>>();
  private readonly manualCodingScopeInFlight = new Map<string, Promise<ManualCodingScopeFromDb>>();
  private readonly manualCodeAvailabilityInFlight = new Map<string, Promise<ManualCodeAvailabilityValidationDto>>();

  constructor(
    private cacheService: CacheService,
    @Inject(WORKSPACE_FILE_METADATA_READER) private workspaceFilesService: WorkspaceFileMetadataReader,
    private readonly cases: ManualCodingCasesService,
    private readonly completeness: CodingCompletenessService
  ) {}

  async validateCodingCompleteness(
    workspaceId: number,
    expectedCombinations: ExpectedCombinationDto[],
    page: number = 1,
    pageSize: number = 50
  ): Promise<ValidateCodingCompletenessResponseDto> {
    return this.completeness.validateCodingCompleteness(workspaceId, expectedCombinations, page, pageSize);
  }

  async getCodingIncompleteVariables(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean,
    includeDeriveErrorOnly = false,
    excludeJobDefinitionId?: number
  ): Promise<ManualCodingVariableWithCaseInfo[]> {
    try {
      const defaultFilters = trainingRequired === undefined && !includeDeriveErrorOnly;
      if (defaultFilters && excludeJobDefinitionId === undefined) {
        if (!unitName) return await this.getDefaultCodingIncompleteVariables(workspaceId);
        const cached = await this.getCachedDefaultCodingIncompleteVariables(workspaceId);
        if (cached) return this.filterManualCodingVariables(cached, unitName);
      }

      // Excluding a job changes assignment counts but leaves the default variable scope intact.
      const scope = !unitName && defaultFilters ?
        await this.getDefaultManualCodingScope(workspaceId) :
        await this.cases.fetchManualCodingScopeFromDb(workspaceId, unitName, trainingRequired, includeDeriveErrorOnly);
      return await this.cases.enrichVariablesWithCaseInfo(
        workspaceId, scope.variables, includeDeriveErrorOnly, excludeJobDefinitionId
      );
    } catch (error) {
      this.logger.error(
        `Error getting manual coding variables: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        'Could not get manual coding variables. Please check the database connection.'
      );
    }
  }

  async getManualCodingScopeSummary(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean
  ): Promise<ManualCodingScopeSummary> {
    try {
      const scope = (!unitName && trainingRequired === undefined) ?
        await this.getDefaultManualCodingScope(workspaceId) :
        await this.cases.fetchManualCodingScopeFromDb(
          workspaceId,
          unitName,
          trainingRequired
        );

      return {
        manualVariableCount: scope.variables.length,
        manualResponseCount: scope.variables.reduce(
          (sum, variable) => sum + variable.responseCount,
          0
        ),
        ...scope.excludedSourceSummary
      };
    } catch (error) {
      this.logger.error(
        `Error getting manual coding scope summary: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        'Could not get manual coding scope summary. Please check the database connection.'
      );
    }
  }

  async validateManualCodeAvailability(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean
  ): Promise<ManualCodeAvailabilityValidationDto> {
    const cacheVersion =
      await this.getIncompleteVariablesCacheVersion(workspaceId);
    const inFlightKey = this.generateManualCodeAvailabilityInFlightKey(
      workspaceId,
      unitName,
      trainingRequired,
      cacheVersion
    );
    const inFlight = this.manualCodeAvailabilityInFlight.get(inFlightKey);
    if (inFlight) {
      this.logger.log(
        `Reusing in-flight manual code availability validation for workspace ${workspaceId}`
      );
      return inFlight;
    }

    const request = this.computeManualCodeAvailability(
      workspaceId,
      unitName,
      trainingRequired
    ).finally(() => {
      if (this.manualCodeAvailabilityInFlight.get(inFlightKey) === request) {
        this.manualCodeAvailabilityInFlight.delete(inFlightKey);
      }
    });
    this.manualCodeAvailabilityInFlight.set(inFlightKey, request);
    return request;
  }

  private async computeManualCodeAvailability(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean
  ): Promise<ManualCodeAvailabilityValidationDto> {
    try {
      const [variables, variableDetailsByKey] = await Promise.all([
        this.getCodingIncompleteVariables(
          workspaceId,
          unitName,
          trainingRequired
        ),
        this.getManualCodeAvailabilityDetailsByKey(workspaceId)
      ]);

      const warnings = variables.reduce<ManualCodeAvailabilityWarningDto[]>(
        (items, variable) => {
          const detail = variableDetailsByKey.get(
            this.getManualCodeAvailabilityKey(
              variable.unitName,
              variable.variableId
            )
          );
          const counts = this.getManualCodeAvailabilityCounts(detail);

          if (counts.selectableRegularCodeCount > 0) {
            return items;
          }

          items.push({
            unitName: variable.unitName,
            variableId: variable.variableId,
            responseCount: variable.responseCount,
            casesInJobs: variable.casesInJobs,
            availableCases: variable.availableCases,
            uniqueCasesAfterAggregation:
              variable.uniqueCasesAfterAggregation,
            regularCodeCount: counts.regularCodeCount,
            selectableRegularCodeCount: counts.selectableRegularCodeCount,
            onlySpecialOptionsAvailable: true,
            message:
              'Variable hat keine regulaeren Codes mit manueller Instruktion. In der Kodierung bleiben nur Sonderoptionen wie "Code-Vergabe unsicher" oder "Neuer Code noetig" verfuegbar.'
          });
          return items;
        },
        []
      );

      return {
        checkedVariables: variables.length,
        warningCount: warnings.length,
        warnings
      };
    } catch (error) {
      this.logger.error(
        `Error validating manual code availability: ${getErrorMessage(error)}`,
        getErrorStack(error)
      );
      throw new Error(
        'Could not validate manual code availability. Please check the coding schemes.'
      );
    }
  }

  private async getDefaultCodingIncompleteVariables(
    workspaceId: number
  ): Promise<ManualCodingVariableWithCaseInfo[]> {
    const cacheVersion =
      await this.getIncompleteVariablesCacheVersion(workspaceId);
    const cachedResult = await this.getCachedDefaultCodingIncompleteVariables(
      workspaceId,
      cacheVersion
    );
    if (cachedResult) {
      return cachedResult;
    }

    const cacheKey = this.generateIncompleteVariablesCacheKey(workspaceId);
    const inFlightKey = this.generateVersionedInFlightKey(
      cacheKey,
      cacheVersion
    );
    const inFlight = this.incompleteVariablesInFlight.get(inFlightKey);
    if (inFlight) {
      this.logger.log(
        `Reusing in-flight manual coding variables query for workspace ${workspaceId}`
      );
      return inFlight;
    }

    const request = this.fetchDefaultCodingIncompleteVariables(
      workspaceId,
      cacheVersion
    )
      .finally(() => {
        if (this.incompleteVariablesInFlight.get(inFlightKey) === request) {
          this.incompleteVariablesInFlight.delete(inFlightKey);
        }
      });
    this.incompleteVariablesInFlight.set(inFlightKey, request);
    return request;
  }

  private async getCachedDefaultCodingIncompleteVariables(
    workspaceId: number,
    cacheVersion?: number
  ): Promise<ManualCodingVariableWithCaseInfo[] | null> {
    const expectedCacheVersion =
      cacheVersion ?? await this.getIncompleteVariablesCacheVersion(workspaceId);
    const cacheKey = this.generateIncompleteVariablesCacheKey(workspaceId);
    const inFlightKey = this.generateVersionedInFlightKey(
      cacheKey,
      expectedCacheVersion
    );
    const inFlight = this.incompleteVariablesInFlight.get(inFlightKey);
    if (inFlight) {
      return inFlight;
    }

    const cachedResult = this.getVersionedCachedData(
      await this.cacheService.get<
      VersionedCodingCacheValue<ManualCodingVariableWithCaseInfo[]> |
      ManualCodingVariableWithCaseInfo[]
      >(cacheKey),
      expectedCacheVersion
    );
    if (cachedResult) {
      this.logger.log(
        `Retrieved ${cachedResult.length} manual coding variables from cache for workspace ${workspaceId}`
      );
    }
    return cachedResult;
  }

  private async fetchDefaultCodingIncompleteVariables(
    workspaceId: number,
    cacheVersion: number
  ): Promise<ManualCodingVariableWithCaseInfo[]> {
    this.logger.log(
      `Cache miss: Querying manual coding variables for workspace ${workspaceId}`
    );
    const scope = await this.getDefaultManualCodingScope(
      workspaceId,
      cacheVersion
    );
    const result = await this.cases.enrichVariablesWithCaseInfo(
      workspaceId,
      scope.variables
    );

    const cacheKey = this.generateIncompleteVariablesCacheKey(workspaceId);
    const cacheSet = await this.setVersionedCodingCache(
      workspaceId,
      cacheKey,
      result,
      cacheVersion
    );
    if (cacheSet) {
      this.logger.log(
        `Cached ${result.length} manual coding variables for workspace ${workspaceId}`
      );
    } else {
      this.logger.warn(
        `Failed to cache manual coding variables for workspace ${workspaceId}`
      );
    }
    return result;
  }

  private async getDefaultManualCodingScope(
    workspaceId: number,
    cacheVersion?: number
  ): Promise<ManualCodingScopeFromDb> {
    const expectedCacheVersion =
      cacheVersion ?? await this.getIncompleteVariablesCacheVersion(workspaceId);
    const cacheKey = this.generateManualCodingScopeCacheKey(workspaceId);
    const cachedScope = this.getVersionedCachedData(
      await this.cacheService.get<
      VersionedCodingCacheValue<ManualCodingScopeFromDb> |
      ManualCodingScopeFromDb
      >(cacheKey),
      expectedCacheVersion
    );
    if (cachedScope) {
      this.logger.log(
        `Retrieved manual coding scope summary data from cache for workspace ${workspaceId}`
      );
      return cachedScope;
    }

    const inFlightKey = this.generateVersionedInFlightKey(
      cacheKey,
      expectedCacheVersion
    );
    const inFlight = this.manualCodingScopeInFlight.get(inFlightKey);
    if (inFlight) {
      this.logger.log(
        `Reusing in-flight manual coding scope query for workspace ${workspaceId}`
      );
      return inFlight;
    }

    const request = this.fetchDefaultManualCodingScope(
      workspaceId,
      expectedCacheVersion
    )
      .finally(() => {
        if (this.manualCodingScopeInFlight.get(inFlightKey) === request) {
          this.manualCodingScopeInFlight.delete(inFlightKey);
        }
      });
    this.manualCodingScopeInFlight.set(inFlightKey, request);
    return request;
  }

  private async fetchDefaultManualCodingScope(
    workspaceId: number,
    cacheVersion: number
  ): Promise<ManualCodingScopeFromDb> {
    const scope = await this.cases.fetchManualCodingScopeFromDb(workspaceId);
    const cacheKey = this.generateManualCodingScopeCacheKey(workspaceId);
    const cacheSet = await this.setVersionedCodingCache(
      workspaceId,
      cacheKey,
      scope,
      cacheVersion
    );
    if (cacheSet) {
      this.logger.log(
        `Cached manual coding scope summary data for workspace ${workspaceId}`
      );
    } else {
      this.logger.warn(
        `Failed to cache manual coding scope summary data for workspace ${workspaceId}`
      );
    }
    return scope;
  }

  private filterManualCodingVariables<T extends {
    unitName: string;
    coderTrainingRequired?: boolean;
  }>(
    variables: T[],
    unitName?: string,
    trainingRequired?: boolean
  ): T[] {
    const normalizedUnitName = unitName ? String(unitName).toUpperCase() : undefined;
    return variables.filter(variable => (
      (!normalizedUnitName || variable.unitName.toUpperCase() === normalizedUnitName) &&
      (
        trainingRequired === undefined ||
        variable.coderTrainingRequired === trainingRequired
      )
    ));
  }

  private async getIncompleteVariablesCacheVersion(
    workspaceId: number
  ): Promise<number> {
    return this.cacheService.getNumber(
      getCodingIncompleteVariablesCacheVersionKey(workspaceId),
      0
    );
  }

  private async setVersionedCodingCache<T>(
    workspaceId: number,
    cacheKey: string,
    data: T,
    cacheVersion: number
  ): Promise<boolean> {
    const currentCacheVersion =
      await this.getIncompleteVariablesCacheVersion(workspaceId);
    if (currentCacheVersion !== cacheVersion) {
      this.logger.log(
        `Skipped caching ${cacheKey} because workspace ${workspaceId} was invalidated while the query was running`
      );
      return false;
    }

    return this.cacheService.set<VersionedCodingCacheValue<T>>(
      cacheKey,
      {
        invalidationVersion: cacheVersion,
        data
      },
      this.incompleteVariablesCacheTtlSeconds
    );
  }

  private getVersionedCachedData<T>(
    cachedValue: VersionedCodingCacheValue<T> | T | null,
    expectedCacheVersion: number
  ): T | null {
    if (!cachedValue) {
      return null;
    }

    if (this.isVersionedCodingCacheValue(cachedValue)) {
      return cachedValue.invalidationVersion === expectedCacheVersion ?
        cachedValue.data :
        null;
    }

    return expectedCacheVersion === 0 ? cachedValue : null;
  }

  private isVersionedCodingCacheValue<T>(
    value: VersionedCodingCacheValue<T> | T
  ): value is VersionedCodingCacheValue<T> {
    return (
      typeof value === 'object' &&
      value !== null &&
      'invalidationVersion' in value &&
      'data' in value
    );
  }

  private generateVersionedInFlightKey(
    cacheKey: string,
    cacheVersion: number
  ): string {
    return `${cacheKey}:version:${cacheVersion}`;
  }

  private generateManualCodingScopeCacheKey(workspaceId: number): string {
    return getCodingIncompleteVariablesScopeCacheKey(workspaceId);
  }

  private generateManualCodeAvailabilityInFlightKey(
    workspaceId: number,
    unitName?: string,
    trainingRequired?: boolean,
    cacheVersion = 0
  ): string {
    const unitKey = unitName ? encodeURIComponent(unitName) : 'all';
    const trainingKey = trainingRequired === undefined ?
      'all' :
      String(trainingRequired);
    return `${workspaceId}:${cacheVersion}:${trainingKey}:${unitKey}`;
  }

  private async getManualCodeAvailabilityDetailsByKey(
    workspaceId: number
  ): Promise<Map<string, VariableDetailDto>> {
    const unitVariableDetails =
      await this.workspaceFilesService.getUnitVariableDetails(workspaceId);
    const variableDetailsByKey = new Map<string, VariableDetailDto>();

    unitVariableDetails.forEach(unitDetails => {
      const unitKeys = [
        unitDetails.unitName,
        unitDetails.unitId
      ].filter(Boolean);

      unitDetails.variables.forEach(variable => {
        const variableIds = [
          variable.alias || variable.id
        ].filter(Boolean);

        unitKeys.forEach(unitKey => {
          variableIds.forEach(variableId => {
            const key = this.getManualCodeAvailabilityKey(
              unitKey,
              variableId
            );
            if (!variableDetailsByKey.has(key)) {
              variableDetailsByKey.set(key, variable);
            }
          });
        });
      });
    });

    return variableDetailsByKey;
  }

  private getManualCodeAvailabilityCounts(
    variable: VariableDetailDto | undefined
  ): { regularCodeCount: number; selectableRegularCodeCount: number } {
    const regularCodes = (variable?.codes || []).filter(
      code => code.id !== undefined && code.id !== null
    );

    return {
      regularCodeCount: regularCodes.length,
      selectableRegularCodeCount: regularCodes.filter(
        code => this.hasManualInstruction(code)
      ).length
    };
  }

  private hasManualInstruction(
    code: { manualInstruction?: string | null }
  ): boolean {
    return hasVisibleManualInstruction(code);
  }

  private getManualCodeAvailabilityKey(
    unitName: string | null | undefined,
    variableId: string | null | undefined
  ): string {
    return `${String(unitName || '').trim().toUpperCase()}::${String(variableId || '').trim()}`;
  }

  generateIncompleteVariablesCacheKey(workspaceId: number): string {
    return getCodingIncompleteVariablesCacheKey(workspaceId);
  }

  async invalidateIncompleteVariablesCache(workspaceId: number): Promise<boolean> {
    const cacheKey = this.generateIncompleteVariablesCacheKey(workspaceId);
    const scopeCacheKey = this.generateManualCodingScopeCacheKey(workspaceId);
    const version = await this.cacheService.incr(
      getCodingIncompleteVariablesCacheVersionKey(workspaceId)
    );
    const deletions = await Promise.all(
      getCodingIncompleteVariablesCacheKeys(workspaceId)
        .map(key => this.cacheService.delete(key))
    );
    this.deleteInFlightEntriesForCacheKey(
      this.incompleteVariablesInFlight,
      cacheKey
    );
    this.deleteInFlightEntriesForCacheKey(
      this.manualCodingScopeInFlight,
      scopeCacheKey
    );
    const availabilityKeyPrefix = `${workspaceId}:`;
    Array.from(this.manualCodeAvailabilityInFlight.keys())
      .filter(key => key.startsWith(availabilityKeyPrefix))
      .forEach(key => this.manualCodeAvailabilityInFlight.delete(key));
    this.logger.log(
      `Invalidated manual coding variables cache for workspace ${workspaceId}`
    );
    return version > 0 && deletions.every(deleted => deleted);
  }

  private deleteInFlightEntriesForCacheKey<T>(
    inFlightEntries: Map<string, Promise<T>>,
    cacheKey: string
  ): void {
    const keyPrefix = `${cacheKey}:version:`;
    Array.from(inFlightEntries.keys())
      .filter(key => key.startsWith(keyPrefix))
      .forEach(key => inFlightEntries.delete(key));
  }

  async getVariableCasesInJobs(
    workspaceId: number
  ): Promise<Map<string, number>> {
    return this.cases.getVariableCasesInJobs(workspaceId);
  }

  async getAppliedResultsCount(
    workspaceId: number,
    incompleteVariables: { unitName: string; variableId: string }[]
  ): Promise<number> {
    return this.cases.getAppliedResultsCount(workspaceId, incompleteVariables);
  }
}
