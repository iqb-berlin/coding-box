import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import * as cheerio from 'cheerio';
import * as crypto from 'crypto';
import FileUpload from '../../entities/file_upload.entity';
import Persons from '../../entities/persons.entity';
import {
  FileValidationResultDto,
  FilteredTestTaker,
  GeoGebraValidationResult
} from '../../../../../../../api-dto/files/file-validation-result.dto';
import { WorkspaceXmlSchemaValidationService } from '../workspace/workspace-xml-schema-validation.service';
import {
  normalizeExclusionBookletId,
  normalizeExclusionUnitId,
  WorkspaceExclusionService
} from '../workspace/workspace-exclusion.service';
import { ResourcePackageService } from '../workspace/resource-package.service';
import { WorkspaceSettingsDto } from '../../../../../../../api-dto/workspaces/workspace-settings-dto';
import type {
  SchemaValidationResult, ValidationContext, ValidationData, UnitRefs
} from './test-file-validation.types';
import { CodingSchemeValidationService } from './coding-scheme-validation.service';
import { TestFileReferencesService } from './test-file-references.service';
import { validateTestTakerFiles, createEmptyValidationData } from './test-taker-file-validation';
import {
  collectUsedFileTokens, containsGeoGebraDefinition, detectReplayCompatibilityWarnings, resourceFileMatchesRef
} from './test-file-resources';

const fileIdentitySelect = {
  id: true, file_id: true, filename: true, file_type: true
} as const;

type ValidationProgressReporter = (
  progress: number,
  message?: string
) => void | Promise<void>;

// Bump this whenever test-file validation semantics or result shape changes.
export const TEST_FILES_VALIDATION_CACHE_VERSION = 7;

@Injectable()
export class WorkspaceTestFilesValidationService {
  private readonly logger = new Logger(
    WorkspaceTestFilesValidationService.name
  );

  constructor(
    @InjectRepository(FileUpload)
    private fileUploadRepository: Repository<FileUpload>,
    @InjectRepository(Persons)
    private personsRepository: Repository<Persons>,
    private workspaceXmlSchemaValidationService: WorkspaceXmlSchemaValidationService,
    private readonly schemes: CodingSchemeValidationService,
    private readonly references: TestFileReferencesService,
    private workspaceExclusionService: WorkspaceExclusionService,
    private resourcePackageService: ResourcePackageService
  ) {}

  private createExclusionFingerprint(
    exclusions: WorkspaceSettingsDto | null | undefined
  ): {
    ignoredUnits: string[];
    ignoredBooklets: string[];
    ignoredTestlets: { bookletId: string; testletId: string }[];
  } {
    const uniqueSorted = (
      values: string[] | undefined,
      normalize: (value: string | null | undefined) => string
    ): string[] => Array.from(new Set(
      (values || [])
        .map(value => normalize(value))
        .filter(Boolean)
    )).sort();

    const ignoredTestletsByKey = new Map<
      string,
      { bookletId: string; testletId: string }
    >();
    (exclusions?.ignoredTestlets || []).forEach(testlet => {
      const bookletId = normalizeExclusionBookletId(testlet.bookletId);
      const testletId = normalizeExclusionBookletId(testlet.testletId);
      if (bookletId && testletId) {
        ignoredTestletsByKey.set(`${bookletId}|${testletId}`, {
          bookletId,
          testletId
        });
      }
    });

    return {
      ignoredUnits: uniqueSorted(
        exclusions?.ignoredUnits,
        normalizeExclusionUnitId
      ),
      ignoredBooklets: uniqueSorted(
        exclusions?.ignoredBooklets,
        normalizeExclusionBookletId
      ),
      ignoredTestlets: Array.from(ignoredTestletsByKey.values())
        .sort((a, b) => {
          const bookletCompare = a.bookletId.localeCompare(b.bookletId);
          if (bookletCompare !== 0) return bookletCompare;
          return a.testletId.localeCompare(b.testletId);
        })
    };
  }

  private createPersonsFingerprint(
    persons: Pick<Persons, 'login' | 'consider'>[]
  ): { login: string; considerValues: boolean[] }[] {
    const considerValuesByLogin = new Map<string, Set<boolean>>();

    persons.forEach(person => {
      const login = String(person.login || '').trim();
      if (!login) {
        return;
      }
      const values = considerValuesByLogin.get(login) || new Set<boolean>();
      values.add(Boolean(person.consider));
      considerValuesByLogin.set(login, values);
    });

    return Array.from(considerValuesByLogin.entries())
      .map(([login, considerValues]) => ({
        login,
        considerValues: Array.from(considerValues).sort((a, b) => {
          if (a === b) return 0;
          return a ? 1 : -1;
        })
      }))
      .sort((a, b) => a.login.localeCompare(b.login));
  }

  async getTestFilesFingerprint(workspaceId: number): Promise<string> {
    const [files, exclusions, persons] = await Promise.all([
      this.fileUploadRepository.find({
        where: { workspace_id: workspaceId },
        select: {
          ...fileIdentitySelect, file_size: true, created_at: true, data: true
        }
      }),
      this.workspaceExclusionService.getExclusions(workspaceId),
      this.personsRepository.find({
        where: { workspace_id: workspaceId },
        select: { login: true, consider: true }
      })
    ]);

    const hash = crypto.createHash('sha256');
    hash.update(JSON.stringify({
      cacheVersion: TEST_FILES_VALIDATION_CACHE_VERSION,
      exclusions: this.createExclusionFingerprint(exclusions),
      persons: this.createPersonsFingerprint(persons)
    }));
    hash.update('\n');

    files
      .sort((a, b) => {
        const typeCompare = (a.file_type || '').localeCompare(b.file_type || '');
        if (typeCompare !== 0) return typeCompare;
        return (a.file_id || a.filename || '').localeCompare(
          b.file_id || b.filename || ''
        );
      })
      .forEach(file => {
        const dataHash = crypto
          .createHash('sha256')
          .update(file.data || '')
          .digest('hex');
        hash.update(
          JSON.stringify({
            id: file.id,
            fileId: file.file_id,
            filename: file.filename,
            fileType: file.file_type,
            fileSize: file.file_size,
            createdAt: file.created_at,
            dataHash
          })
        );
        hash.update('\n');
      });

    return hash.digest('hex');
  }

  async refreshGeoGebraPackageStatus(
    workspaceId: number,
    result: unknown
  ): Promise<unknown> {
    if (!result || typeof result !== 'object') {
      return result;
    }

    const validationResult = result as FileValidationResultDto;
    if (!validationResult.geogebra) {
      return result;
    }

    return {
      ...validationResult,
      geogebra: {
        ...validationResult.geogebra,
        packageStatus:
          await this.resourcePackageService.getGeoGebraPackageStatus(
            workspaceId
          )
      }
    };
  }

  async validateTestFiles(
    workspaceId: number,
    onProgress?: ValidationProgressReporter
  ): Promise<FileValidationResultDto> {
    try {
      const context = await this.prepareValidation(workspaceId, onProgress);
      const batch = await this.validateTestTakers(workspaceId, context, onProgress);
      if (!batch.hasTestTakers) {
        this.logger.warn(`No TestTakers found in workspace with ID ${workspaceId}.`);
        await this.reportProgress(onProgress, 100, 'Keine TestTakers-Dateien gefunden.');
        return {
          testTakersFound: false,
          geogebra: await this.createGeoGebraValidationResult(workspaceId, []),
          validationResults: createEmptyValidationData()
        };
      }

      const { unitMap, resourceIdsArray } = context;
      const { validationResults, usedTestTakerFileIds, loginOccurrences } = batch;
      await this.reportProgress(
        onProgress,
        84,
        'Nicht verwendete Dateien werden ermittelt...'
      );
      const unusedTestFiles = await this.getUnusedTestFilesFromValidationGraph(
        workspaceId,
        validationResults,
        usedTestTakerFileIds,
        resourceIdsArray
      );

      const duplicateTestTakers = Array.from(loginOccurrences.entries())
        .filter(([, occurrences]) => occurrences.length > 1)
        .map(([login, occurrences]) => ({
          login,
          occurrences
        }));

      this.logger.log(
        `Found ${duplicateTestTakers.length} duplicate test takers across files`
      );

      await this.reportProgress(
        onProgress,
        88,
        'Doppelte TestTaker wurden geprüft.'
      );

      const filteredTestTakers = await this.withPersonStatus(workspaceId, batch.filteredTestTakers, onProgress);
      const geogebra = await this.detectGeoGebraUsage(
        workspaceId,
        validationResults,
        unitMap,
        onProgress
      );
      const replayCompatibilityWarnings =
        detectReplayCompatibilityWarnings(
          validationResults,
          unitMap,
          resourceIdsArray
        );

      await this.reportProgress(
        onProgress,
        98,
        'Validierungsergebnis wird vorbereitet...'
      );

      return {
        testTakersFound: true,
        filteredTestTakers:
          filteredTestTakers.length > 0 ? filteredTestTakers : undefined,
        duplicateTestTakers:
          duplicateTestTakers.length > 0 ? duplicateTestTakers : undefined,
        unusedTestFiles:
          unusedTestFiles.length > 0 ? unusedTestFiles : undefined,
        geogebra,
        replayCompatibilityWarnings:
          replayCompatibilityWarnings.length > 0 ?
            replayCompatibilityWarnings :
            undefined,
        validationResults: validationResults.length ? validationResults : createEmptyValidationData()
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Error during test file validation for workspace ID ${workspaceId}: ${message}`,
        error instanceof Error ? error.stack : undefined
      );
      throw new Error(
        `Error during test file validation for workspace ID ${workspaceId}: ${message}`
      );
    }
  }

  private async withPersonStatus(
    workspaceId: number, entries: FilteredTestTaker[], onProgress?: ValidationProgressReporter
  ): Promise<FilteredTestTaker[]> {
    if (!entries.length) return [];
    await this.reportProgress(onProgress, 90, 'Personenstatus für gefilterte TestTaker wird geladen...');
    const logins = Array.from(new Set(entries.map(item => item.login)));
    const considerByLogin = await this.getPersonsConsiderStatus(workspaceId, logins);
    return entries
      .filter(item => considerByLogin.has(item.login))
      .map(item => ({ ...item, consider: considerByLogin.get(item.login)! }));
  }

  private async prepareValidation(workspaceId: number, onProgress?: ValidationProgressReporter): Promise<ValidationContext> {
    this.logger.log(
      `Starting batched test file validation for workspace ${workspaceId}`
    );

    await this.reportProgress(onProgress, 3, 'Testdatei-Validierung wird vorbereitet...');

    const exclusions =
      await this.workspaceExclusionService.getExclusions(workspaceId);

    await this.reportProgress(onProgress, 8, 'Ausschlüsse wurden geladen.');

    await this.reportProgress(onProgress, 12, 'Booklets und Testlets werden analysiert...');
    const bookletMap = await this.references.preloadBookletToUnits(
      workspaceId,
      exclusions
    );

    await this.reportProgress(onProgress, 22, 'Aufgabenreferenzen werden analysiert...');
    const unitMap = await this.references.preloadUnitRefs(workspaceId);

    await this.reportProgress(onProgress, 30, 'Ressourcenreferenzen werden geladen...');
    const resourceIds = await this.references.getAllResourceIds(workspaceId);

    await this.reportProgress(onProgress, 38, 'XML-Schemata werden validiert...');
    const xmlSchemaResults =
      await this.workspaceXmlSchemaValidationService.validateAllXmlSchemas(
        workspaceId
      );

    await this.reportProgress(onProgress, 48, 'Kodierschemata werden validiert...');
    const codingSchemeResults = await this.schemes.validateAllCodingSchemes(
      workspaceId
    );

    await this.reportProgress(onProgress, 55, 'Validierungsdaten wurden vorbereitet.');

    this.summarizeSchemaResults(workspaceId, 'XSD schema', xmlSchemaResults);
    this.summarizeSchemaResults(workspaceId, 'JSON schema (coding scheme)', codingSchemeResults);
    return {
      exclusions, bookletMap, unitMap, resourceIds, resourceIdsArray: Array.from(resourceIds), xmlSchemaResults, codingSchemeResults
    };
  }

  private summarizeSchemaResults(workspaceId: number, label: string, results: Map<string, SchemaValidationResult>): void {
    const entries = Array.from(results.entries());
    const ok = entries.filter(([, r]) => r.schemaValid).length;
    const failed = entries.length - ok;
    const warnings = entries.reduce(
      (sum, [, r]) => sum + (r.warnings || []).length,
      0
    );
    this.logger.log(
      `${label} validation results for workspace ${workspaceId}: total=${entries.length}, ok=${ok}, failed=${failed}, warnings=${warnings}`
    );
    if (failed > 0) {
      const maxFailedToLog = 20;
      const failedPreview = entries
        .filter(([, r]) => !r.schemaValid)
        .slice(0, maxFailedToLog)
        .map(([key, r]) => ({
          key,
          errors: (r.errors || []).slice(0, 5)
        }));
      this.logger.warn(
        `${label} validation failed for workspace ${workspaceId}: ${JSON.stringify(failedPreview)}`
      );
      if (failed > maxFailedToLog) {
        this.logger.warn(
          `${label} validation: ${failed - maxFailedToLog} more failed file(s) not logged (preview limit reached).`
        );
      }
    }
    if (warnings > 0) {
      const warningPreview = entries
        .filter(([, r]) => (r.warnings || []).length > 0)
        .slice(0, 20)
        .map(([key, r]) => ({
          key,
          warnings: (r.warnings || []).slice(0, 5)
        }));
      this.logger.warn(
        `${label} validation warnings for workspace ${workspaceId}: ${JSON.stringify(warningPreview)}`
      );
    }
  }

  private async validateTestTakers(workspaceId: number, context: ValidationContext, onProgress?: ValidationProgressReporter) {
    const validationResults: ValidationData[] = [];
    const usedTestTakerFileIds = new Set<string>();
    const filteredTestTakers: FilteredTestTaker[] = [];
    const loginOccurrences = new Map<string, { testTaker: string; mode: string }[]>();
    const batchSize = 20;
    const where = { workspace_id: workspaceId, file_type: In(['TestTakers', 'Testtakers']) };
    const totalTestTakers = await this.fileUploadRepository.count({ where });
    let processedTestTakers = 0;
    for (let offset = 0; ; offset += batchSize) {
      const files = await this.fileUploadRepository.find({ where, skip: offset, take: batchSize });
      if (!files.length) break;
      for (const testTaker of files) {
        processedTestTakers += 1;
        await this.reportProgress(
          onProgress,
          55 + Math.floor((processedTestTakers / totalTestTakers) * 25),
          `TestTakers werden verarbeitet (${processedTestTakers}/${totalTestTakers})...`
        );
        if (testTaker.file_id) {
          usedTestTakerFileIds.add(testTaker.file_id.toUpperCase());
        }
        const xml = cheerio.load(testTaker.data, { xml: true });
        for (const entry of this.filteredLogins(testTaker.file_id, xml)) {
          filteredTestTakers.push(entry);
          const occurrences = loginOccurrences.get(entry.login) ?? [];
          occurrences.push({ testTaker: entry.testTaker, mode: entry.mode });
          loginOccurrences.set(entry.login, occurrences);
        }
        const result = validateTestTakerFiles(this.workspaceExclusionService, testTaker, xml, context);
        if (result) validationResults.push(result);
      }
    }
    return {
      hasTestTakers: processedTestTakers > 0, usedTestTakerFileIds, validationResults, filteredTestTakers, loginOccurrences
    };
  }

  private filteredLogins(testTaker: string, xml: cheerio.CheerioAPI): FilteredTestTaker[] {
    const entries: FilteredTestTaker[] = [];
    const unfiltered = ['run-hot-return', 'run-hot-restart', 'run-trial'];
    xml('Group').each((_, group) => {
      xml(group).find('Login').each((__, loginElement) => {
        const login = xml(loginElement).attr('name');
        const mode = xml(loginElement).attr('mode');
        if (mode && login && !unfiltered.includes(mode)) entries.push({ testTaker, login, mode });
      });
    });
    return entries;
  }

  private async getUnusedTestFilesFromValidationGraph(
    workspaceId: number,
    validationResults: ValidationData[],
    usedTestTakerFileIds: Set<string>,
    allResourceIds: string[]
  ): Promise<
    Array<{ id: number; fileId: string; filename: string; fileType: string }>
  > {
    const usedTokens = collectUsedFileTokens(
      validationResults, usedTestTakerFileIds, allResourceIds
    );
    const allFiles = await this.fileUploadRepository.find({
      where: { workspace_id: workspaceId },
      select: fileIdentitySelect
    });

    return allFiles
      .filter(file => {
        const fileId = (file.file_id || '').trim().toUpperCase();
        const filename = (file.filename || '').trim().toUpperCase();
        if (!fileId && !filename) {
          return false;
        }
        const isUsed = usedTokens.has(fileId) || usedTokens.has(filename);
        return !isUsed;
      })
      .map(file => ({
        id: file.id,
        fileId: file.file_id,
        filename: file.filename,
        fileType: file.file_type
      }));
  }

  private async getPersonsConsiderStatus(
    workspaceId: number,
    loginNames: string[]
  ): Promise<Map<string, boolean>> {
    const BATCH_SIZE = 500;
    const considerByLogin = new Map<string, boolean>();

    for (let i = 0; i < loginNames.length; i += BATCH_SIZE) {
      const batch = loginNames.slice(i, i + BATCH_SIZE);
      const persons = await this.personsRepository.find({
        where: {
          workspace_id: workspaceId,
          login: In(batch)
        },
        select: { login: true, consider: true }
      });

      persons.forEach(p => {
        considerByLogin.set(p.login, p.consider);
      });
    }

    return considerByLogin;
  }

  private async reportProgress(
    onProgress: ValidationProgressReporter | undefined,
    progress: number,
    message?: string
  ): Promise<void> {
    if (!onProgress) {
      return;
    }
    await onProgress(progress, message);
  }

  private async detectGeoGebraUsage(
    workspaceId: number,
    validationResults: ValidationData[],
    unitMap: Map<string, UnitRefs>,
    onProgress?: ValidationProgressReporter
  ): Promise<GeoGebraValidationResult> {
    await this.reportProgress(onProgress, 92, 'GeoGebra-Aufgaben werden erkannt...');

    const geogebraUnits = new Set<string>();
    const visibleUnitIds = new Set<string>();

    validationResults.forEach(result => {
      result.units.files.forEach(file => {
        if (file.exists && !file.ignored && file.filename) {
          visibleUnitIds.add(file.filename.toUpperCase());
        }
      });
    });

    visibleUnitIds.forEach(unitId => {
      const refs = unitMap.get(unitId);
      if (refs?.hasGeoGebraVariable) {
        geogebraUnits.add(unitId);
      }
    });

    const definitionRefsByUnit = new Map<string, string[]>();
    visibleUnitIds.forEach(unitId => {
      const refs = unitMap.get(unitId);
      if (refs?.definitionRefs.length) {
        definitionRefsByUnit.set(unitId, refs.definitionRefs);
      }
    });

    if (definitionRefsByUnit.size > 0) {
      const resourceFiles = await this.fileUploadRepository.find({
        where: {
          workspace_id: workspaceId,
          file_type: 'Resource'
        },
        select: { file_id: true, filename: true, data: true }
      });

      definitionRefsByUnit.forEach((definitionRefs, unitId) => {
        const hasGeoGebraDefinition = definitionRefs.some(ref => {
          const resourceFile = resourceFiles.find(
            file => resourceFileMatchesRef(ref, file)
          );
          return resourceFile ?
            containsGeoGebraDefinition(resourceFile.data || '') :
            false;
        });

        if (hasGeoGebraDefinition) {
          geogebraUnits.add(unitId);
        }
      });
    }

    await this.reportProgress(onProgress, 94, 'GeoGebra-Ressourcenpaket wird geprüft...');

    return this.createGeoGebraValidationResult(
      workspaceId,
      Array.from(geogebraUnits).sort()
    );
  }

  private async createGeoGebraValidationResult(
    workspaceId: number,
    units: string[]
  ): Promise<GeoGebraValidationResult> {
    const packageStatus =
      await this.resourcePackageService.getGeoGebraPackageStatus(workspaceId);

    return {
      hasTasks: units.length > 0,
      units,
      packageStatus
    };
  }
}
