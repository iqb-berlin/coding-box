import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';

import {
  Brackets, EntityManager, In, Repository
} from 'typeorm';
import { ResponseStatusType } from '@iqbspecs/response/response.interface';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import {
  Log,
  Person,
  TcMergeBooklet,
  TcMergeSubForms,
  TcMergeUnit
} from '../shared';
import Persons from '../../entities/persons.entity';
import { Booklet } from '../../entities/booklet.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLastState } from '../../entities/unitLastState.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { ChunkEntity } from '../../entities/chunk.entity';
import { LogImportResult, PersonLogWriter } from './person-log-writer';
import { statusStringToNumber } from '../../utils/response-status-converter';
import { TestResultsUploadIssueDto } from '../../../../../../../api-dto/files/test-results-upload-result.dto';
import { JournalService, RecordAuditJournalEventInput } from '../shared/journal.service';

import {
  createMutationSummary, mergeMutationSummary, TestResultsMutationSummary
} from './response-import-mutations';

export type TestResultsImportAuditContext = Pick<RecordAuditJournalEventInput,
'workspaceId' | 'actorUserId' | 'actorType' | 'jobId' | 'correlationId'> & { source: 'upload' | 'testcenter' };

export type { TestResultsMutationSummary } from './response-import-mutations';

type ImportBatch = {
  manager: EntityManager;
  bookletInfos: Map<string, BookletInfo>;
};

type OverwriteMode = 'skip' | 'merge' | 'replace';

type ResponseProcessingResult = {
  success: boolean;
  saved: number;
  skipped: number;
  deleted: number;
  addedResponseIds: number[];
};

type ResponseInsertEntry = {
  unitid: number;
  variableid: string;
  status: number;
  value: string | null;
  subform: string;
};

/**
 * PersonPersistenceService
 *
 * Responsibility: Write operations and transaction management
 *
 * This service handles all database write operations for person-related data,
 * including persons, booklets, units, responses, logs, and sessions.
 * It manages transactions and ensures data integrity during bulk operations.
 */
@Injectable()
export class PersonPersistenceService {
  private readonly logger = new Logger(PersonPersistenceService.name);

  constructor(@InjectEntityManager() private readonly manager: EntityManager) {}

  private async completeWrites(writes: Promise<unknown>[]): Promise<void> {
    // Batch and unit transactions must wait for every write before rolling back.
    const results = await Promise.allSettled(writes);
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }

  private runAuditedBatch<T>(
    audit: TestResultsImportAuditContext,
    persons: Person[],
    write: (manager: EntityManager) => Promise<T>,
    describe: (result: T) => { success: boolean; details: Record<string, unknown> }
  ): Promise<T> {
    if (persons.some(person => person.workspace_id !== audit.workspaceId)) {
      throw new Error('Import audit workspace does not match');
    }
    return this.manager.transaction(async manager => {
      const result = await write(manager);
      const { success, details } = describe(result);
      const { source, ...provenance } = audit;
      await JournalService.recordEventInTransaction(manager, {
        ...provenance,
        eventType: 'TEST_RESULTS_IMPORTED',
        entityType: 'workspace',
        entityId: audit.workspaceId,
        result: success ? 'success' : 'failure',
        summary: 'Test results import batch committed',
        details: { source, ...details }
      });
      return result;
    });
  }

  /**
   * Mark persons as not to be considered
   *
   * @param workspaceId - The workspace identifier
   * @param logins - Array of login names to mark
   * @returns True if any persons were updated
   */
  async markPersonsAsNotConsidered(workspaceId: number, logins: string[]): Promise<boolean> {
    try {
      if (!workspaceId || !logins || logins.length === 0) {
        this.logger.warn('Invalid parameters for markPersonsAsNotConsidered');
        return false;
      }

      const result = await this.manager.getRepository(Persons).update(
        {
          workspace_id: workspaceId,
          login: In(logins)
        },
        { consider: false }
      );

      this.logger.log(`Marked ${result.affected} persons as not to be considered in workspace ${workspaceId}`);
      return (result.affected ?? 0) > 0;
    } catch (error) {
      this.logger.error(`Error marking persons as not considered: ${getErrorMessage(error)}`, getErrorStack(error));
      return false;
    }
  }

  /**
   * Mark persons as to be considered
   *
   * @param workspaceId - The workspace identifier
   * @param logins - Array of login names to mark
   * @returns True if any persons were updated
   */
  async markPersonsAsConsidered(workspaceId: number, logins: string[]): Promise<boolean> {
    try {
      if (!workspaceId || !logins || logins.length === 0) {
        this.logger.warn('Invalid parameters for markPersonsAsConsidered');
        return false;
      }

      const result = await this.manager.getRepository(Persons).update(
        {
          workspace_id: workspaceId,
          login: In(logins)
        },
        { consider: true }
      );

      this.logger.log(`Marked ${result.affected} persons as considered in workspace ${workspaceId}`);
      return (result.affected ?? 0) > 0;
    } catch (error) {
      this.logger.error(`Error marking persons as considered: ${getErrorMessage(error)}`, getErrorStack(error));
      return false;
    }
  }

  /**
   * Process and persist person booklets with their units and responses
   *
   * @param personList - List of persons with booklet data
   * @param workspace_id - The workspace identifier
   * @param overwriteMode - How to handle existing data: 'skip', 'merge', or 'replace'
   * @param scope - Process scope: 'person' (only uploaded persons) or 'workspace' (all persons)
   */
  async processPersonBooklets(
    personList: Person[],
    workspace_id: number,
    overwriteMode: OverwriteMode = 'skip',
    scope: 'person' | 'workspace' = 'person',
    issues: TestResultsUploadIssueDto[] = [],
    audit?: TestResultsImportAuditContext
  ): Promise<TestResultsMutationSummary> {
    if (!audit) return this.writePersonBooklets(personList, workspace_id, overwriteMode, scope, issues);
    if (audit.workspaceId !== workspace_id) throw new Error('Import audit workspace does not match');
    const issueOffset = issues.length;
    return this.runAuditedBatch(audit, personList, async manager => {
      await manager.query("SET LOCAL statement_timeout = '120s'");
      return this.writePersonBooklets(personList, workspace_id, overwriteMode, scope, issues, {
        manager, bookletInfos: new Map()
      });
    }, result => ({
      success: !issues.slice(issueOffset).some(issue => issue.level === 'error'),
      details: {
        phase: 'responses',
        personCount: personList.length,
        overwriteMode,
        savedResponses: result.savedResponseCount || 0,
        deletedResponses: result.deletedResponseCount || 0,
        addedUnitCount: result.addedUnitIds.length,
        changedUnitCount: result.changedUnitIds.length
      }
    }));
  }

  private async writePersonBooklets(
    personList: Person[], workspace_id: number, overwriteMode: OverwriteMode,
    scope: 'person' | 'workspace', issues: TestResultsUploadIssueDto[], batch?: ImportBatch
  ): Promise<TestResultsMutationSummary> {
    const mutationSummary = createMutationSummary();
    try {
      if (!Array.isArray(personList) || personList.length === 0) {
        this.logger.warn('Person list is empty or invalid');
        return mutationSummary;
      }
      if (!workspace_id || workspace_id <= 0) {
        this.logger.error('Invalid workspace ID provided');
        return mutationSummary;
      }

      this.logger.log(`Starting to process ${personList.length} persons for workspace ${workspace_id}`);

      const persons = await this.upsertPersons((batch?.manager ?? this.manager).getRepository(Persons), personList, workspace_id, scope);

      if (!persons || persons.length === 0) {
        this.logger.warn(`No persons found for workspace_id: ${workspace_id}`);
        issues.push({ level: 'error', category: 'other', message: 'Die importierten Testpersonen konnten nach dem Speichern nicht gelesen werden.' });
        return mutationSummary;
      }

      this.logger.log(`Found ${persons.length} persons for workspace ${workspace_id}`);

      const totalBookletsProcessed = await this.writeBooklets(persons, overwriteMode, issues, mutationSummary, batch);
      this.logger.log(
        `Completed processing for workspace ${workspace_id}: ` +
        `${totalBookletsProcessed} booklets, ${mutationSummary.savedResponseCount || 0} responses saved, ` +
        `${mutationSummary.skippedExistingResponseCount || 0} existing responses skipped.`
      );
    } catch (error) {
      if (batch) throw error;
      this.logger.error(`Failed to process person booklets: ${getErrorMessage(error)}`);
      issues.push({ level: 'error', category: 'other', message: `Testdaten konnten nicht vollständig gespeichert werden: ${getErrorMessage(error)}` });
    }

    this.dedupeMutationSummaryUnitIds(mutationSummary);
    return mutationSummary;
  }

  private async writeBooklets(
    persons: Persons[], overwriteMode: OverwriteMode, issues: TestResultsUploadIssueDto[],
    mutationSummary: Required<TestResultsMutationSummary>, batch?: ImportBatch
  ): Promise<number> {
    let totalBookletsProcessed = 0;

    for (const person of persons) {
      for (const booklet of person.booklets || []) {
        if (!booklet?.id) continue;
        try {
          const bookletSummary = await this.processBookletWithTransaction(booklet, person, overwriteMode, issues, batch);
          mergeMutationSummary(mutationSummary, bookletSummary);
          totalBookletsProcessed += 1;
        } catch (bookletError) {
          if (batch) throw bookletError;
          issues.push({ level: 'error', category: 'other', message: `Testheft ${booklet.id} konnte nicht gespeichert werden: ${getErrorMessage(bookletError)}` });
          this.logger.error(
            `Failed to process booklet ${booklet.id} for person ${person.id}: ${getErrorMessage(bookletError)}`
          );
        }
      }
    }

    return totalBookletsProcessed;
  }

  private async upsertPersons(
    repository: Repository<Persons>, personList: Person[], workspace_id: number, scope: 'person' | 'workspace'
  ): Promise<Persons[]> {
    const UPSERT_BATCH_SIZE = 25;
    for (let i = 0; i < personList.length; i += UPSERT_BATCH_SIZE) {
      const batch = personList.slice(i, i + UPSERT_BATCH_SIZE);
      await repository.upsert(batch, ['group', 'code', 'login', 'workspace_id']);
    }

    const persons: Persons[] = [];
    if (scope === 'workspace') {
      return repository.find({ where: { workspace_id } });
    }
    // Person-scope default: process only persons that were part of the uploaded file.
    // This avoids unintentionally re-processing all persons in the workspace.
    const uniqueKeys = Array.from(new Map(personList.map(p => [JSON.stringify([p.group, p.login, p.code]), p])).values());
    const BATCH_SIZE = 200;
    for (let i = 0; i < uniqueKeys.length; i += BATCH_SIZE) {
      const batchKeys = uniqueKeys.slice(i, i + BATCH_SIZE);
      const batchPersons = await repository
        .createQueryBuilder('person')
        .where('person.workspace_id = :workspaceId', { workspaceId: workspace_id })
        .andWhere(new Brackets(qb => {
          batchKeys.forEach((k, idx) => {
            const clause = `(person.group = :g${idx} AND person.login = :l${idx} AND person.code = :c${idx})`;
            if (idx === 0) {
              qb.where(clause, { [`g${idx}`]: k.group, [`l${idx}`]: k.login, [`c${idx}`]: k.code });
            } else {
              qb.orWhere(clause, { [`g${idx}`]: k.group, [`l${idx}`]: k.login, [`c${idx}`]: k.code });
            }
          });
        }))
        .getMany();

      persons.push(...batchPersons);
    }
    return persons;
  }

  /**
   * Process a single booklet with transaction handling
   *
   * @param booklet - The booklet data to process
   * @param person - The person entity
   * @param overwriteMode - How to handle existing data
   */
  async processBookletWithTransaction(
    booklet: TcMergeBooklet,
    person: Persons,
    overwriteMode: OverwriteMode = 'skip',
    issues: TestResultsUploadIssueDto[] = [],
    batch?: ImportBatch
  ): Promise<TestResultsMutationSummary> {
    const mutationSummary = createMutationSummary();
    const bookletInfo = await this.resolveBookletInfo(booklet.id, batch);
    const bookletRepository = (batch?.manager ?? this.manager).getRepository(Booklet);

    const existingBooklet = await bookletRepository.findOne({
      where: {
        personid: person.id,
        infoid: bookletInfo.id
      }
    });

    if (!person.id) {
      this.logger.error(`Person ID is missing for person: ${person.group}-${person.login}-${person.code}`);
      issues.push({ level: 'error', category: 'other', message: `Testheft ${booklet.id} konnte keiner gespeicherten Testperson zugeordnet werden.` });
      return mutationSummary;
    }

    const targetBooklet = existingBooklet || await bookletRepository.save(
      bookletRepository.create({
        personid: person.id,
        infoid: bookletInfo.id,
        lastts: Date.now(),
        firstts: Date.now()
      })
    );

    if (existingBooklet && overwriteMode === 'skip') {
      this.logger.log(`Booklet ${booklet.id} already exists for person ${person.id}, proceeding to merge new units (overwriteMode=skip)`);
    }

    if (Array.isArray(booklet.units) && booklet.units.length > 0) {
      const batchSize = 10;
      for (let i = 0; i < booklet.units.length; i += batchSize) {
        const unitBatch = booklet.units.slice(i, i + batchSize);
        await this.completeWrites(
          unitBatch.map(async unit => {
            if (!unit || !unit.id) {
              return;
            }
            try {
              // An audited batch owns one transaction. Concurrent savepoints on a
              // shared query runner cannot isolate individual units.
              const unitSummary = batch ?
                await this.persistUnit(batch.manager, unit, booklet, targetBooklet.id, overwriteMode) :
                await this.manager.transaction(async manager => {
                  await manager.query("SET LOCAL statement_timeout = '120s'");
                  return this.persistUnit(manager, unit, booklet, targetBooklet.id, overwriteMode);
                });
              mergeMutationSummary(mutationSummary, unitSummary);
            } catch (unitError) {
              if (batch) throw unitError;
              this.logger.error(`Failed to process unit ${unit.id} in booklet ${booklet.id} for person ${person.id}: ${getErrorMessage(unitError)}`);
              issues.push({
                level: 'error',
                category: 'other',
                message: `Aufgabe ${unit.id} in Testheft ${booklet.id} und die zugehörigen Antworten konnten nicht gespeichert werden.`
              });
            }
          })
        );
      }
    }

    this.dedupeMutationSummaryUnitIds(mutationSummary);
    return mutationSummary;
  }

  private async persistUnit(
    manager: EntityManager, unit: TcMergeUnit, booklet: TcMergeBooklet, bookletId: number, overwriteMode: OverwriteMode
  ): Promise<TestResultsMutationSummary> {
    const summary = createMutationSummary();
    const unitRepository = manager.getRepository(Unit);
    const existingUnit = await unitRepository.findOne({
      where: { alias: unit.alias, name: unit.id, bookletid: bookletId }
    });

    if (existingUnit && overwriteMode === 'skip') {
      summary.skippedExistingUnitIds?.push(existingUnit.id);
      summary.skippedExistingResponseCount =
        (summary.skippedExistingResponseCount || 0) +
        this.countUnitResponses(unit);
      return summary;
    }

    const isNewUnit = !existingUnit;
    const targetUnit = existingUnit || await unitRepository.save(
      unitRepository.create({
        alias: unit.alias,
        name: unit.id,
        bookletid: bookletId
      })
    );

    if (targetUnit) {
      await this.completeWrites([
        this.saveUnitLastState(unit, targetUnit, manager),
        this.processChunks(unit, targetUnit, booklet, manager, isNewUnit)
      ]);
      const responseResult = await this.processSubforms(unit, targetUnit, overwriteMode, manager, isNewUnit);
      if (!responseResult.success) throw new Error('Antworten konnten nicht gespeichert werden.');
      summary.savedResponseCount = responseResult.saved;
      summary.deletedResponseCount = responseResult.deleted;
      summary.skippedExistingResponseCount = responseResult.skipped;
      if (isNewUnit) {
        summary.addedUnitIds.push(targetUnit.id);
        summary.addedResponseCount += responseResult.saved;
      } else if (overwriteMode === 'merge' && responseResult.saved > 0) {
        summary.addedResponseIds?.push(...responseResult.addedResponseIds);
      } else if (
        responseResult.saved > 0 ||
        responseResult.deleted > 0 ||
        overwriteMode === 'replace'
      ) {
        summary.changedUnitIds.push(targetUnit.id);
        summary.changedResponseCount +=
          responseResult.saved + responseResult.deleted;
      }
    }
    return summary;
  }

  private async resolveBookletInfo(name: string, batch?: ImportBatch): Promise<BookletInfo> {
    const cached = batch?.bookletInfos.get(name);
    if (cached) return cached;
    const repository = (batch?.manager ?? this.manager).getRepository(BookletInfo);
    const info = await repository.findOne({ where: { name } }) ||
      await repository.save(repository.create({ name, size: 0 }));
    batch?.bookletInfos.set(name, info);
    return info;
  }

  /**
   * Save unit last state entries
   *
   * @param unit - The unit data with last state
   * @param savedUnit - The persisted unit entity
   */
  async saveUnitLastState(unit: TcMergeUnit, savedUnit: Unit, manager?: EntityManager): Promise<void> {
    if (!unit.laststate || Object.keys(unit.laststate).length === 0) return;
    const repository = (manager ?? this.manager).getRepository(UnitLastState);
    try {
      const currentLastState = await repository.find({
        where: { unitid: savedUnit.id }
      });

      if (currentLastState.length === 0 && unit.laststate) {
        const lastStateEntries = Object.entries(unit.laststate).map(([, state]) => ({
          unitid: savedUnit.id,
          key: state.key,
          value: state.value
        }));

        if (lastStateEntries.length > 0) {
          await repository.insert(lastStateEntries);
          if (lastStateEntries.length > 10) {
            this.logger.log(`Saved ${lastStateEntries.length} laststate entries for unit ${unit.id}`);
          }
        }
      }
    } catch (error) {
      if (manager) throw error;
      this.logger.error(`Failed to save last state for unit ${unit.id}: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Process subforms for a unit
   *
   * @param unit - The unit data with subforms
   * @param savedUnit - The persisted unit entity
   * @param overwriteMode - How to handle existing data
   * @returns Processing result with counts
   */
  async processSubforms(
    unit: TcMergeUnit,
    savedUnit: Unit,
    overwriteMode: OverwriteMode = 'skip',
    manager?: EntityManager,
    isNewUnit = false
  ): Promise<ResponseProcessingResult> {
    try {
      const subforms = unit.subforms;
      if (subforms && subforms.length > 0) {
        return await this.saveSubformResponsesForUnit(savedUnit, subforms, overwriteMode, manager, isNewUnit);
      }
      return {
        success: true, saved: 0, skipped: 0, deleted: 0, addedResponseIds: []
      };
    } catch (error) {
      if (manager) throw error;
      this.logger.error(`Failed to process subform responses for unit: ${unit.id}: ${getErrorMessage(error)}`);
      return {
        success: false, saved: 0, skipped: 0, deleted: 0, addedResponseIds: []
      };
    }
  }

  /**
   * Process and save chunks for a unit
   *
   * @param unit - The unit data with chunks
   * @param savedUnit - The persisted unit entity
   * @param booklet - The booklet containing the unit
   */
  async processChunks(
    unit: TcMergeUnit, savedUnit: Unit, booklet: TcMergeBooklet, manager?: EntityManager, isNewUnit = false
  ): Promise<void> {
    const repository = (manager ?? this.manager).getRepository(ChunkEntity);
    try {
      // Always rewrite chunk rows for a unit to keep uploads idempotent
      // and avoid stale/duplicate chunk mappings in replay.
      if (!isNewUnit) await repository.delete({ unitid: savedUnit.id });

      if (!Array.isArray(unit.chunks) || unit.chunks.length === 0) {
        return;
      }

      const dedupeMap = new Map<string, {
        unitid: number;
        key: string;
        type: string;
        ts: number;
        variables: string;
      }>();

      unit.chunks.forEach(chunk => {
        const key = String(chunk.id || '').trim();
        if (!key) {
          return;
        }
        const type = String(chunk.type || '').trim();
        const ts = Number(chunk.ts) || 0;
        const variables = Array.isArray(chunk.variables) ?
          Array.from(new Set(
            chunk.variables
              .map(variable => String(variable || '').trim())
              .filter(Boolean)
          )).join(',') :
          '';

        const dedupeKey = `${key}@@${type}@@${ts}@@${variables}`;
        if (!dedupeMap.has(dedupeKey)) {
          dedupeMap.set(dedupeKey, {
            unitid: savedUnit.id,
            key,
            type,
            ts,
            variables
          });
        }
      });

      const chunkEntries = Array.from(dedupeMap.values());
      if (chunkEntries.length > 0) {
        await repository.insert(chunkEntries);
        if (chunkEntries.length > 5) {
          this.logger.log(`Saved ${chunkEntries.length} chunks for unit ${unit.id}`);
        }
      }
    } catch (error) {
      if (manager) throw error;
      this.logger.error(`Failed to save chunks for unit ${unit.id} in booklet ${booklet.id}: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Save subform responses for a unit
   *
   * @param savedUnit - The persisted unit entity
   * @param subforms - Array of subforms with responses
   * @param overwriteMode - How to handle existing data
   * @returns Processing result with counts
   */
  async saveSubformResponsesForUnit(
    savedUnit: Unit,
    subforms: TcMergeSubForms[],
    overwriteMode: OverwriteMode = 'skip',
    manager?: EntityManager,
    isNewUnit = false
  ): Promise<ResponseProcessingResult> {
    const repository = (manager ?? this.manager).getRepository(ResponseEntity);
    try {
      let totalResponsesSaved = 0;
      let totalResponsesSkipped = 0;
      let totalResponsesDeleted = 0;
      const addedResponseIds: number[] = [];
      const writtenSubforms = new Set<string>();
      for (const subform of subforms) {
        if (!subform.responses?.length) continue;
        const responseEntries: ResponseInsertEntry[] = subform.responses.map(response => {
          let value: string | null;
          if (response.value === null) {
            value = null;
          } else if (typeof response.value === 'object' || Array.isArray(response.value)) {
            // For objects and arrays, use JSON.stringify to properly serialize
            value = JSON.stringify(response.value);
          } else {
            // For primitive values (string, number, boolean), convert to string without extra quotes
            value = String(response.value);
          }

          return {
            unitid: Number(savedUnit.id),
            variableid: response.id,
            status: statusStringToNumber(response.status as ResponseStatusType) || 0,
            value: value,
            subform: subform.id
          };
        });

        const couldContainResponses = !isNewUnit || writtenSubforms.has(subform.id);
        const variables = Array.from(new Set(responseEntries.map(r => r.variableid)));

        if (couldContainResponses && overwriteMode === 'replace') {
          const deleteResult = await repository
            .createQueryBuilder()
            .delete()
            .from(ResponseEntity)
            .where('unitid = :unitid', { unitid: savedUnit.id })
            .andWhere('subform = :subform', { subform: subform.id })
            .andWhere('variableid IN (:...variables)', { variables })
            .execute();
          totalResponsesDeleted += deleteResult.affected || 0;
        }

        let filteredEntries = responseEntries;
        if (couldContainResponses && overwriteMode !== 'replace') {
          const existing = await repository.find({
            where: {
              unitid: Number(savedUnit.id),
              subform: subform.id,
              variableid: In(variables)
            },
            select: { variableid: true, subform: true }
          });
          const existingKeys = new Set(existing.map(r => `${r.variableid}@@${r.subform || ''}`));
          filteredEntries = responseEntries.filter(r => {
            const k = `${r.variableid}@@${r.subform || ''}`;
            return !existingKeys.has(k);
          });
          totalResponsesSkipped += (responseEntries.length - filteredEntries.length);
        }

        if (filteredEntries.length === 0) {
          continue;
        }
        const BATCH_SIZE = 1000;
        for (let i = 0; i < filteredEntries.length; i += BATCH_SIZE) {
          const batch = filteredEntries.slice(i, i + BATCH_SIZE);
          const savedResponses = await repository.save(batch);
          addedResponseIds.push(
            ...(await this.collectSavedResponseIds(savedResponses, batch, repository, !!manager))
          );
        }
        totalResponsesSaved += filteredEntries.length;
        writtenSubforms.add(subform.id);
      }

      return {
        success: true,
        saved: totalResponsesSaved,
        skipped: totalResponsesSkipped,
        deleted: totalResponsesDeleted,
        addedResponseIds: Array.from(new Set(addedResponseIds))
      };
    } catch (error) {
      if (manager) throw error;
      this.logger.error(`Failed to save responses for unit: ${savedUnit.id}: ${getErrorMessage(error)}`);
      return {
        success: false,
        saved: 0,
        skipped: 0,
        deleted: 0,
        addedResponseIds: []
      };
    }
  }

  private async collectSavedResponseIds(
    savedResponses: Array<Pick<Partial<ResponseEntity>, 'id'>>,
    entries: ResponseInsertEntry[],
    repository = this.manager.getRepository(ResponseEntity),
    requireIds = false
  ): Promise<number[]> {
    const savedIds = this.uniquePositiveIds(
      (savedResponses || []).map(response => Number(response.id))
    );

    if (savedIds.length >= entries.length) {
      return savedIds;
    }

    try {
      const fallbackIds = await this.findResponseIdsForEntries(entries, repository);
      return this.uniquePositiveIds([...savedIds, ...fallbackIds]);
    } catch (error) {
      if (requireIds) throw error;
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not resolve saved response ids after import: ${detail}`);
      return savedIds;
    }
  }

  private async findResponseIdsForEntries(entries: ResponseInsertEntry[], repository = this.manager.getRepository(ResponseEntity)): Promise<number[]> {
    const unitIds = this.uniquePositiveIds(entries.map(entry => entry.unitid));
    const variableIds = Array.from(new Set(
      entries
        .map(entry => entry.variableid)
        .filter((variableId): variableId is string => Boolean(variableId))
    ));
    if (unitIds.length === 0 || variableIds.length === 0) {
      return [];
    }

    const targetKeys = new Set(entries.map(entry => this.responseEntryKey(entry)));
    const rows = await repository.find({
      where: { unitid: In(unitIds), variableid: In(variableIds) },
      select: {
        id: true, unitid: true, variableid: true, subform: true
      }
    });

    if (!Array.isArray(rows)) {
      return [];
    }

    return this.uniquePositiveIds(
      rows
        .filter(row => targetKeys.has(this.responseEntryKey(row)))
        .map(row => Number(row.id))
    );
  }

  private responseEntryKey(entry: Pick<ResponseEntity, 'unitid' | 'variableid' | 'subform'>): string {
    return `${Number(entry.unitid)}@@${entry.variableid}@@${entry.subform || ''}`;
  }

  private dedupeMutationSummaryUnitIds(summary: TestResultsMutationSummary): void {
    summary.addedUnitIds = Array.from(new Set(summary.addedUnitIds));
    summary.changedUnitIds = Array.from(new Set(summary.changedUnitIds));
    summary.skippedExistingUnitIds = Array.from(new Set(summary.skippedExistingUnitIds || []));
    summary.addedResponseIds = Array.from(new Set(summary.addedResponseIds || []));
  }

  private uniquePositiveIds(ids: number[]): number[] {
    return Array.from(new Set(
      ids
        .map(id => Number(id))
        .filter(id => Number.isInteger(id) && id > 0)
    ));
  }

  private countUnitResponses(unit: TcMergeUnit): number {
    return (unit.subforms || []).reduce(
      (count, subform) => count + (subform.responses?.length || 0),
      0
    );
  }

  /**
   * Process and persist logs for persons
   *
   * @param persons - Array of persons
   * @param _unitLogs - Logs are already assigned to persons
   * @param _bookletLogs - Logs are already assigned to persons
   * @param overwriteExistingLogs - Whether to overwrite existing logs
   * @returns Processing result with counts
   */
  async processPersonLogs(
    persons: Person[],
    _unitLogs: Log[],
    _bookletLogs: Log[],
    overwriteExistingLogs: boolean = true,
    audit?: TestResultsImportAuditContext
  ): Promise<LogImportResult> {
    if (!audit) return new PersonLogWriter(this.manager, 'best-effort').write(persons, overwriteExistingLogs);
    return this.runAuditedBatch(
      audit,
      persons,
      manager => new PersonLogWriter(manager, 'atomic').write(persons, overwriteExistingLogs),
      result => ({
        success: result.success,
        details: {
          phase: 'logs', savedLogs: result.totalLogsSaved, skippedLogs: result.totalLogsSkipped, overwriteExistingLogs
        }
      })
    );
  }
}
