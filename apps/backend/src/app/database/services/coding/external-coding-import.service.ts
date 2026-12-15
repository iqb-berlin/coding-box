import {
  ForbiddenException, Injectable, Logger, Optional
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, QueryRunner, Repository } from 'typeorm';
import { CodingScheme } from '@iqbspecs/coding-scheme';
import * as cheerio from 'cheerio';
import {
  ExternalCodingFileReader, ExternalCodingRow, ImportContext, ParsedCoding
} from './external-coding-file-reader';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import { ResponseEntity } from '../../entities/response.entity';
import Persons from '../../entities/persons.entity';
import { Unit } from '../../entities/unit.entity';
import { Booklet } from '../../entities/booklet.entity';
import { CacheService } from '../../../cache/cache.service';
import { statusStringToNumber, statusNumberToString } from '../../utils/response-status-converter';
import FileUpload from '../../entities/file_upload.entity';
import { CodingFreshnessService } from './coding-freshness.service';
import { lockWorkspaceTestResultsMutationInTransaction, withWorkspaceTestResultsMutationPoolSlot } from '../shared/workspace-test-results-lock.util';
import { getCodingActor } from '../shared/coding-ownership.policy';
import {
  getCodingIncompleteVariablesCacheKeys,
  getCodingIncompleteVariablesCacheVersionKey
} from './coding-incomplete-variables-cache-key.util';
import type { ExternalCodingImportDto } from '../../../../../../../api-dto/coding/external-coding-import.dto';
import type { ExternalCodingImportResultDto } from '../../../../../../../api-dto/coding/external-coding-import-result.dto';

type ExternalCodingScoreMode = NonNullable<ExternalCodingImportDto['scoreMode']>;
type ExternalCodingExistingCodingMode = NonNullable<ExternalCodingImportDto['existingCodingMode']>;
type ExternalCodingImportAction = NonNullable<ExternalCodingImportResultDto['affectedRows'][number]['importAction']>;

interface CodeValidationResult {
  isValid: boolean;
  score: number | null;
  status: string;
  reason?: string;
}

interface ExistingManualCoding {
  status: string | null;
  code: number | null;
  score: number | null;
  hasAnyValue: boolean;
}

interface ResolvedCoding {
  status: string;
  code: number | null;
  score: number | null;
}

interface ImportDecision {
  action: ExternalCodingImportAction;
  reason?: string;
  hasExistingCoding: boolean;
  hasConflict: boolean;
}

interface ImportState {
  errors: string[];
  affectedRows: ExternalCodingImportResultDto['affectedRows'];
  updatedResponseIds: number[];
  updatedRows: number;
  skippedRowsWithoutCoding: number;
}

@Injectable()
export class ExternalCodingImportService {
  private readonly logger = new Logger(ExternalCodingImportService.name);

  private readonly reader = new ExternalCodingFileReader(this.logger);

  constructor(
    @InjectRepository(ResponseEntity)
    private responseRepository: Repository<ResponseEntity>,
    @InjectRepository(Persons)
    private personRepository: Repository<Persons>,
    @InjectRepository(Unit)
    private unitRepository: Repository<Unit>,
    @InjectRepository(Booklet)
    private bookletRepository: Repository<Booklet>,
    @InjectRepository(FileUpload)
    private fileUploadRepository: Repository<FileUpload>,
    private cacheService: CacheService,
    @Optional()
    private codingFreshnessService?: CodingFreshnessService
  ) {}

  async importExternalCodingWithProgress(
    workspaceId: number,
    body: ExternalCodingImportDto,
    progressCallback: (progress: number, message: string) => void,
    requestedByUserId?: number
  ): Promise<ExternalCodingImportResultDto> {
    return this.importExternalCoding(workspaceId, body, progressCallback, requestedByUserId);
  }

  async importExternalCoding(
    workspaceId: number,
    body: ExternalCodingImportDto,
    progressCallback?: (progress: number, message: string) => void,
    requestedByUserId?: number
  ): Promise<ExternalCodingImportResultDto> {
    const importCoding = () => this.importExternalCodingInPool(workspaceId, body, progressCallback, requestedByUserId);
    return body.previewOnly ? importCoding() :
      withWorkspaceTestResultsMutationPoolSlot(this.responseRepository.manager.dataSource, importCoding);
  }

  private async importExternalCodingInPool(
    workspaceId: number,
    body: ExternalCodingImportDto,
    progressCallback?: (progress: number, message: string) => void,
    requestedByUserId?: number
  ): Promise<ExternalCodingImportResultDto> {
    let queryRunner: QueryRunner | undefined;
    let transactionCommitted = false;

    try {
      this.logger.log(`Starting external coding import for workspace ${workspaceId}`);
      progressCallback?.(5, 'Starting external coding import...');

      const prepared = await this.prepareImport(body, progressCallback);
      if ('failure' in prepared) return prepared.failure;
      const { parsedData, importContext } = prepared;
      const processedRows = parsedData.length;
      // Process data in batches for better performance
      const batchSize = 1000;
      const totalBatches = Math.ceil(parsedData.length / batchSize);

      this.logger.log(`Processing ${parsedData.length} rows in ${totalBatches} batches of ${batchSize}`);
      progressCallback?.(25, `Starting to process ${parsedData.length} rows in ${totalBatches} batches`);

      if (!body.previewOnly) {
        queryRunner = this.responseRepository.manager.dataSource.createQueryRunner();
        await this.startImportTransaction(queryRunner, workspaceId, requestedByUserId);
      }

      const responseRepository = queryRunner ?
        queryRunner.manager.getRepository(ResponseEntity) :
        this.responseRepository;

      const {
        updatedRows, updatedResponseIds, errors, affectedRows
      } = await this.processBatches(
        responseRepository, workspaceId, parsedData, importContext, body, batchSize, progressCallback
      );
      const message = body.previewOnly ?
        `External coding preview completed. Processed ${processedRows} rows, ${updatedRows} response records would be updated.` :
        `External coding import completed. Processed ${processedRows} rows, updated ${updatedRows} response records.`;

      this.logger.log(message);
      progressCallback?.(100, body.previewOnly ?
        `Preview completed: ${updatedRows} of ${processedRows} rows would be updated` :
        `Import completed: ${updatedRows} of ${processedRows} rows updated`);

      const hasWrites = updatedRows > 0 && !body.previewOnly;
      if (hasWrites) {
        await this.markManualFreshnessCurrent(
          workspaceId,
          updatedResponseIds,
          queryRunner?.manager
        );
      }

      if (queryRunner) {
        await queryRunner.commitTransaction();
        transactionCommitted = true;
      }

      if (hasWrites) {
        await this.invalidateIncompleteVariablesCache(workspaceId);
      }

      return {
        message,
        processedRows,
        updatedRows,
        errors,
        affectedRows
      };
    } catch (error) {
      if (queryRunner && !transactionCommitted) await this.rollbackImport(queryRunner);
      this.logger.error(`Error importing external coding: ${getErrorMessage(error)}`, getErrorStack(error));
      progressCallback?.(0, `Import failed: ${getErrorMessage(error)}`);
      if (error instanceof ForbiddenException) throw error;
      throw new Error(`Could not import external coding data: ${getErrorMessage(error)}`);
    } finally {
      if (queryRunner) {
        await queryRunner.release();
      }
    }
  }

  private async rollbackImport(queryRunner: QueryRunner): Promise<void> {
    try {
      await queryRunner.rollbackTransaction();
    } catch (error) {
      this.logger.error(`Error rolling back external coding import: ${getErrorMessage(error)}`, getErrorStack(error));
    }
  }

  private async startImportTransaction(queryRunner: QueryRunner, workspaceId: number, requestedByUserId?: number) {
    await queryRunner.connect();
    await queryRunner.startTransaction('READ COMMITTED');
    await lockWorkspaceTestResultsMutationInTransaction(queryRunner.manager, workspaceId);
    // A queued import may outlive the requester's workspace permissions.
    const actor = await getCodingActor(queryRunner.manager, workspaceId, requestedByUserId);
    if (!actor.isAdmin && actor.accessLevel < 3) {
      throw new ForbiddenException('Study manager access is required to apply coding results');
    }
  }

  private async prepareImport(
    body: ExternalCodingImportDto, progressCallback?: (progress: number, message: string) => void
  ): Promise<{ failure: ExternalCodingImportResultDto } | { parsedData: ExternalCodingRow[]; importContext: ImportContext }> {
    progressCallback?.(10, 'Parsing file...');
    const parsedData = await this.reader.parseImportFile(body);
    if (!parsedData) {
      const message = 'Unsupported file format. Please use CSV or Excel files.';
      return {
        failure: {
          message, processedRows: 0, updatedRows: 0, errors: [message], affectedRows: []
        }
      };
    }
    this.logger.log(`Parsed ${parsedData.length} rows from external coding file`);
    progressCallback?.(20, `Parsed ${parsedData.length} rows from file`);

    const importContext = this.reader.createImportContext(parsedData, body);
    if (!importContext.canImport) {
      const message = 'Die Datei konnte nicht als Kodierungsimport verarbeitet werden.';
      return {
        failure: {
          message, processedRows: parsedData.length, updatedRows: 0, errors: importContext.errors, affectedRows: []
        }
      };
    }
    return { parsedData, importContext };
  }

  private async processBatches(
    responseRepository: Repository<ResponseEntity>,
    workspaceId: number,
    parsedData: ExternalCodingRow[],
    importContext: ImportContext,
    body: ExternalCodingImportDto,
    batchSize: number,
    progressCallback?: (progress: number, message: string) => void
  ): Promise<ImportState> {
    const state: ImportState = {
      errors: [], affectedRows: [], updatedResponseIds: [], updatedRows: 0, skippedRowsWithoutCoding: 0
    };
    const totalBatches = Math.ceil(parsedData.length / batchSize);
    for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
      const batchStart = batchIndex * batchSize;
      const batchEnd = Math.min(batchStart + batchSize, parsedData.length);
      const batch = parsedData.slice(batchStart, batchEnd);

      this.logger.log(`Processing batch ${batchIndex + 1}/${totalBatches} (rows ${batchStart + 1}-${batchEnd})`);

      // Calculate progress: 25% start + 70% for batch processing
      const batchProgress = 25 + Math.floor(((batchIndex) / totalBatches) * 70);
      progressCallback?.(batchProgress, `Processing batch ${batchIndex + 1}/${totalBatches} (rows ${batchStart + 1}-${batchEnd})`);

      for (const rawRow of batch) {
        try {
          const row = this.reader.normalizeRowForImport(rawRow, importContext);
          const parsed = this.reader.parseCoding(row, importContext, state);
          if (!parsed) continue;
          const responses = await this.findResponses(responseRepository, workspaceId, row, parsed);
          if (!responses.length) {
            state.errors.push(this.noMatchMessage(row, parsed));
            continue;
          }
          await this.processMatches(responseRepository, responses, row, parsed, body, state);
        } catch (rowError) {
          state.errors.push(`Error processing row: ${getErrorMessage(rowError)}`);
          this.logger.error(`Error processing row: ${getErrorMessage(rowError)}`, getErrorStack(rowError));
        }
      }

      // Small delay between batches to prevent overwhelming the database
      if (batchIndex < totalBatches - 1) {
        await new Promise(resolve => {
          setTimeout(resolve, 10);
        });
      }
    }

    const { skippedRowsWithoutCoding, errors } = state;
    if (skippedRowsWithoutCoding > 0) {
      errors.push(
        skippedRowsWithoutCoding === 1 ?
          '1 Zeile ohne Kodierungswerte wurde übersprungen.' :
          `${skippedRowsWithoutCoding} Zeilen ohne Kodierungswerte wurden übersprungen.`
      );
    }
    return state;
  }

  private noMatchMessage(row: ExternalCodingRow, { unitIdentifier, variableId, rowPrefix }: ParsedCoding): string {
    const {
      person_code: personCode, person_login: personLogin, person_group: personGroup, booklet_name: bookletName
    } = row;
    const matchingCriteria = [`unit_key/unit_alias=${unitIdentifier}`, `variable_id=${variableId}`];
    if (personCode) matchingCriteria.push(`person_code=${personCode}`);
    if (personLogin) matchingCriteria.push(`person_login=${personLogin}`);
    if (personGroup) matchingCriteria.push(`person_group=${personGroup}`);
    if (bookletName) matchingCriteria.push(`booklet_name=${bookletName}`);
    return `${rowPrefix}Keine passende Antwort gefunden für ${matchingCriteria.join(', ')}`;
  }

  private async findResponses(
    responseRepository: Repository<ResponseEntity>, workspaceId: number, row: ExternalCodingRow,
    { unitIdentifier, variableId }: ParsedCoding
  ): Promise<ResponseEntity[]> {
    const {
      unit_key: unitKey,
      person_code: personCode, person_login: personLogin, person_group: personGroup, booklet_name: bookletName
    } = row;
    const queryBuilder = responseRepository
      .createQueryBuilder('response')
      .leftJoinAndSelect('response.unit', 'unit')
      .leftJoinAndSelect('unit.booklet', 'booklet')
      .leftJoinAndSelect('booklet.person', 'person')
      .leftJoinAndSelect('booklet.bookletinfo', 'bookletinfo');

    // Use unit.name if unit_key was provided, otherwise unit.alias for unit_alias
    if (unitKey) {
      queryBuilder.andWhere('unit.name = :unitIdentifier', { unitIdentifier });
    } else {
      queryBuilder.andWhere('unit.alias = :unitIdentifier', { unitIdentifier });
    }

    queryBuilder
      .andWhere('response.variableid = :variableId', { variableId })
      .andWhere('person.workspace_id = :workspaceId', { workspaceId });

    if (personCode) {
      queryBuilder.andWhere('person.code = :personCode', { personCode });
    }
    if (personLogin) {
      queryBuilder.andWhere('person.login = :personLogin', { personLogin });
    }
    if (personGroup) {
      queryBuilder.andWhere('person.group = :personGroup', { personGroup });
    }
    if (bookletName) {
      queryBuilder.andWhere('bookletinfo.name = :bookletName', { bookletName });
    }

    return queryBuilder.getMany();
  }

  private async processMatches(
    responseRepository: Repository<ResponseEntity>, responsesToUpdate: ResponseEntity[],
    row: ExternalCodingRow, parsed: ParsedCoding, body: ExternalCodingImportDto, state: ImportState
  ): Promise<void> {
    const {
      code, score, status, variableId, rowPrefix
    } = parsed;
    const { errors, affectedRows, updatedResponseIds } = state;
    const existingCodingMode = body.existingCodingMode || 'skip-conflicts';
    const validationPromises = responsesToUpdate.map(async response => {
      const validation = await this.validateCodeAgainstScheme(
        response.unit!,
        variableId,
        code
      );
      const resolvedCoding = this.resolveImportedCoding(
        code,
        score,
        status,
        validation,
        body.scoreMode || 'import',
        rowPrefix
      );
      const targetCoding: ResolvedCoding = {
        status: resolvedCoding.status,
        code,
        score: resolvedCoding.score
      };
      const existingCoding = this.getExistingManualCoding(response);
      const decision = this.resolveExistingCodingDecision(
        existingCoding,
        targetCoding,
        existingCodingMode
      );

      return {
        response,
        responseId: response.id,
        validatedStatus: resolvedCoding.status,
        validatedScore: resolvedCoding.score,
        validatedCode: code,
        warnings: resolvedCoding.warnings,
        decision
      };
    });

    const validationResults = await Promise.all(validationPromises);
    validationResults.forEach(validation => {
      errors.push(...validation.warnings);
      if (validation.decision.reason && validation.decision.action === 'skip') {
        errors.push(`${rowPrefix}${validation.decision.reason}`);
      }
    });

    const updates = validationResults.filter(result => result.decision.action === 'update');
    if (!body.previewOnly) {
      // Update each response with validated status and score
      for (const validation of updates) {
        await responseRepository
          .createQueryBuilder()
          .update(ResponseEntity)
          .set({
            status_v2: statusStringToNumber(validation.validatedStatus) ?? null,
            code_v2: validation.validatedCode,
            score_v2: validation.validatedScore,
            autocoder_invalidated_version: null
          })
          .where('id = :responseId', { responseId: validation.responseId })
          .execute();
        updatedResponseIds.push(validation.responseId);
      }
    }
    state.updatedRows += updates.length;

    for (const validation of validationResults) {
      const { response } = validation;
      affectedRows.push({
        ...this.originalResponse(response, row.unit_alias, variableId),
        updatedCodedStatus: validation.validatedStatus,
        updatedCode: validation.validatedCode,
        updatedScore: validation.validatedScore,
        importAction: validation.decision.action,
        actionReason: validation.decision.reason,
        hasExistingCoding: validation.decision.hasExistingCoding,
        hasConflict: validation.decision.hasConflict
      });
    }
  }

  private originalResponse(response: ResponseEntity, unitAlias: string | undefined, variableId: string) {
    const booklet = response.unit?.booklet;
    const person = booklet?.person;
    const originalStatus = response.status_v2 ?? response.status_v1;
    return {
      unitAlias: response.unit?.alias || unitAlias || '',
      variableId,
      personCode: person?.code || undefined,
      personLogin: person?.login || undefined,
      personGroup: person?.group || undefined,
      bookletName: booklet?.bookletinfo?.name || undefined,
      originalCodedStatus: originalStatus != null ? statusNumberToString(originalStatus) || '' : '',
      originalCode: response.code_v2 ?? response.code_v1,
      originalScore: response.score_v2 ?? response.score_v1
    };
  }

  async applyExternalCoding(
    workspaceId: number,
    body: ExternalCodingImportDto,
    progressCallback?: (progress: number, message: string) => void,
    requestedByUserId?: number
  ): Promise<ExternalCodingImportResultDto> {
    // Set previewOnly to false for actual application
    return this.importExternalCoding(workspaceId, { ...body, previewOnly: false }, progressCallback, requestedByUserId);
  }

  private async markManualFreshnessCurrent(
    workspaceId: number,
    responseIds: number[],
    manager?: EntityManager
  ): Promise<void> {
    if (!this.codingFreshnessService || responseIds.length === 0) {
      return;
    }

    await this.codingFreshnessService.markManualCodingCurrent(
      workspaceId,
      responseIds,
      { clearCoveredReviewJobs: true, manager }
    );
  }

  private resolveImportedCoding(
    code: number | null,
    score: number | null,
    status: string | null,
    validation: CodeValidationResult,
    scoreMode: ExternalCodingScoreMode,
    rowPrefix: string
  ): { status: string; score: number | null; warnings: string[] } {
    const warnings: string[] = [];
    const shouldUseImportedScore = scoreMode !== 'derive' && score !== null;
    let resolvedScore = shouldUseImportedScore ? score : validation.score;

    if (code !== null && validation.reason) {
      warnings.push(`${rowPrefix}${validation.reason}`);
    }

    if (
      code !== null &&
        validation.isValid &&
        score !== null &&
        validation.score !== null &&
        score !== validation.score
    ) {
      warnings.push(`${rowPrefix}Der importierte Score ${score} weicht vom Score ${validation.score} im Kodierschema ab. Der importierte Score wird übernommen.`);
    }

    if (scoreMode === 'derive' && !validation.isValid) {
      resolvedScore = null;
    }

    if (status) {
      return { status, score: resolvedScore, warnings };
    }

    if (validation.isValid) {
      return { status: 'CODING_COMPLETE', score: resolvedScore, warnings };
    }

    if (code !== null && score !== null) {
      return { status: 'CODING_COMPLETE', score: resolvedScore, warnings };
    }

    return { status: 'CODING_INCOMPLETE', score: resolvedScore, warnings };
  }

  private getExistingManualCoding(response: ResponseEntity): ExistingManualCoding {
    const status = response.status_v2 != null ? statusNumberToString(response.status_v2) || null : null;
    const code = response.code_v2 ?? null;
    const score = response.score_v2 ?? null;

    return {
      status,
      code,
      score,
      hasAnyValue: status !== null || code !== null || score !== null
    };
  }

  private resolveExistingCodingDecision(
    existingCoding: ExistingManualCoding,
    targetCoding: ResolvedCoding,
    existingCodingMode: ExternalCodingExistingCodingMode
  ): ImportDecision {
    const hasConflict = this.hasExistingCodingConflict(existingCoding, targetCoding);
    const hasTargetChange = this.hasTargetCodingChange(existingCoding, targetCoding);

    if (!existingCoding.hasAnyValue) {
      return {
        action: 'update',
        hasExistingCoding: false,
        hasConflict: false
      };
    }

    if (existingCodingMode === 'fill-empty') {
      return {
        action: 'skip',
        reason: 'Bestehende manuelle Kodierung vorhanden. Im Modus "Nur leere Kodierungen füllen" wird diese Zeile übersprungen.',
        hasExistingCoding: true,
        hasConflict
      };
    }

    if (existingCodingMode === 'skip-conflicts' && hasConflict) {
      return {
        action: 'skip',
        reason: 'Konflikt mit vorhandener manueller Kodierung. Die vorhandenen Werte werden nicht überschrieben.',
        hasExistingCoding: true,
        hasConflict: true
      };
    }

    if (!hasTargetChange) {
      return {
        action: 'unchanged',
        reason: 'Die vorhandene manuelle Kodierung ist bereits identisch.',
        hasExistingCoding: true,
        hasConflict: false
      };
    }

    return {
      action: 'update',
      reason: existingCodingMode === 'overwrite' ?
        'Bestehende manuelle Kodierung wird überschrieben.' :
        'Vorhandene manuelle Kodierung wird ohne Konflikt ergänzt.',
      hasExistingCoding: true,
      hasConflict: false
    };
  }

  private hasExistingCodingConflict(
    existingCoding: ExistingManualCoding,
    targetCoding: ResolvedCoding
  ): boolean {
    return (
      this.hasConflictingValue(existingCoding.status, targetCoding.status) ||
      this.hasConflictingValue(existingCoding.code, targetCoding.code) ||
      this.hasConflictingValue(existingCoding.score, targetCoding.score)
    );
  }

  private hasConflictingValue<T>(existingValue: T | null, targetValue: T | null): boolean {
    return existingValue !== null && existingValue !== targetValue;
  }

  private hasTargetCodingChange(
    existingCoding: ExistingManualCoding,
    targetCoding: ResolvedCoding
  ): boolean {
    return (
      existingCoding.status !== targetCoding.status ||
      existingCoding.code !== targetCoding.code ||
      existingCoding.score !== targetCoding.score
    );
  }

  private async getCodingSchemeForUnit(unit: Unit): Promise<CodingScheme | null> {
    try {
      // Get the unit's test file to access the coding scheme reference
      const testFile = await this.fileUploadRepository.findOne({
        where: { file_id: unit.alias.toUpperCase() }
      });

      if (!testFile) {
        this.logger.warn(`Test file not found for unit: ${unit.alias}`);
        return null;
      }

      // Load the unit test file XML to find coding scheme reference
      const $ = cheerio.load(testFile.data, { xmlMode: true });
      const codingSchemeRefText = $('codingSchemeRef').text();

      if (!codingSchemeRefText) {
        return null;
      }

      const codingSchemeRef = codingSchemeRefText.toUpperCase();

      // Get the coding scheme file from the database
      const codingSchemeFile = await this.fileUploadRepository.findOne({
        where: { file_id: codingSchemeRef }
      });

      if (!codingSchemeFile) {
        this.logger.warn(`Coding scheme file not found: ${codingSchemeRef}`);
        return null;
      }

      // Parse and return the coding scheme
      return new CodingScheme(Buffer.from(codingSchemeFile.data));
    } catch (error) {
      this.logger.error(`Error loading coding scheme for unit ${unit.id}: ${getErrorMessage(error)}`, getErrorStack(error));
      return null;
    }
  }

  private async validateCodeAgainstScheme(
    unit: Unit,
    variableId: string,
    code: number | null
  ): Promise<CodeValidationResult> {
    try {
      const codingScheme = await this.getCodingSchemeForUnit(unit);

      if (!codingScheme) {
        // No coding scheme found, leave as CODING_INCOMPLETE
        return {
          isValid: false,
          score: null,
          status: 'CODING_INCOMPLETE',
          reason: `Kein Kodierschema für Unit '${unit.alias || unit.name}' gefunden. Code und Score werden als externe Kodierung übernommen, soweit vorhanden.`
        };
      }

      const variableCoding = Array.isArray(codingScheme.variableCodings) ?
        this.findVariableCoding(codingScheme.variableCodings, variableId) : null;

      if (!variableCoding) {
        // Variable not found in coding scheme, leave as CODING_INCOMPLETE
        return {
          isValid: false,
          score: null,
          status: 'CODING_INCOMPLETE',
          reason: `Variable '${variableId}' wurde im Kodierschema nicht gefunden. Code und Score werden als externe Kodierung übernommen, soweit vorhanden.`
        };
      }

      if (code === null || code === undefined) {
        // No code provided, leave as CODING_INCOMPLETE
        return {
          isValid: false,
          score: null,
          status: 'CODING_INCOMPLETE'
        };
      }

      // Check if the code exists in the variable's codes
      const codeDefinition = variableCoding.codes?.find(c => c.id === code);

      if (!codeDefinition) {
        // Code not found in coding scheme, leave as CODING_INCOMPLETE
        return {
          isValid: false,
          score: null,
          status: 'CODING_INCOMPLETE',
          reason: `Code '${code}' wurde im Kodierschema für Variable '${variableId}' nicht gefunden. Code und Score werden als externe Kodierung übernommen, soweit vorhanden.`
        };
      }

      const hasScore = Object.prototype.hasOwnProperty.call(
        codeDefinition,
        'score'
      );
      const rawScore = (codeDefinition as { score?: unknown }).score;
      if (
        !hasScore ||
        (rawScore !== null &&
          (typeof rawScore !== 'number' || !Number.isFinite(rawScore)))
      ) {
        return {
          isValid: false,
          score: null,
          status: 'CODING_INCOMPLETE',
          reason: `Code '${code}' definiert im Kodierschema für Variable '${variableId}' keinen gültigen Score.`
        };
      }
      const score = rawScore as number | null;

      // Code is valid, return the score and CODING_COMPLETE status
      return {
        isValid: true,
        score,
        status: 'CODING_COMPLETE'
      };
    } catch (error) {
      this.logger.error(`Error validating code against scheme: ${getErrorMessage(error)}`, getErrorStack(error));
      // On error, leave as CODING_INCOMPLETE
      return {
        isValid: false,
        score: null,
        status: 'CODING_INCOMPLETE'
      };
    }
  }

  private findVariableCoding<T extends { id?: string | number; alias?: string | number }>(
    variableCodings: T[],
    variableId: string
  ): T | undefined {
    const normalizedVariableId = String(variableId || '').trim();
    if (!normalizedVariableId) {
      return undefined;
    }

    return variableCodings.find(variableCoding => (
      String(variableCoding.alias || '').trim() === normalizedVariableId
    )) || variableCodings.find(variableCoding => (
      String(variableCoding.id || '').trim() === normalizedVariableId
    ));
  }

  /**
   * Clear the manual coding variables cache for a specific workspace
   * Should be called whenever coding status changes for the workspace
   * @param workspaceId The workspace ID to clear cache for
   */
  async invalidateIncompleteVariablesCache(workspaceId: number): Promise<void> {
    await this.cacheService.incr(
      getCodingIncompleteVariablesCacheVersionKey(workspaceId)
    );
    await Promise.all(
      getCodingIncompleteVariablesCacheKeys(workspaceId)
        .map(cacheKey => this.cacheService.delete(cacheKey))
    );
    this.logger.log(`Invalidated manual coding variables cache for workspace ${workspaceId}`);
  }
}
