import { Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { getErrorMessage } from '../../../utils/error.util';
import { Person, TcMergeBooklet, TcMergeUnit } from '../shared';
import Persons from '../../entities/persons.entity';
import { Booklet } from '../../entities/booklet.entity';
import { Unit } from '../../entities/unit.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { TestResultsUploadIssueDto } from '../../../../../../../api-dto/files/test-results-upload-result.dto';

export interface LogImportResult {
  success: boolean;
  totalBooklets: number;
  totalLogsSaved: number;
  totalLogsSkipped: number;
  issues?: TestResultsUploadIssueDto[];
}

export class PersonLogWriter {
  private readonly logger = new Logger(PersonLogWriter.name);

  constructor(private readonly manager: EntityManager, private readonly mode: 'atomic' | 'best-effort') {}

  async write(persons: Person[], overwriteExistingLogs: boolean): Promise<LogImportResult> {
    const result: Required<LogImportResult> = {
      success: true, totalBooklets: 0, totalLogsSaved: 0, totalLogsSkipped: 0, issues: []
    };

    try {
      const existingPersons = await this.findPersons(persons);
      for (const originalPerson of persons) {
        const enrichedPerson = existingPersons.get(this.personKey(originalPerson));
        if (!enrichedPerson) {
          const message = `Person not found in database: ${originalPerson.group}-${originalPerson.login}-${originalPerson.code}`;
          this.logger.warn(message);
          result.issues.push({
            level: 'warning',
            category: 'other',
            message: `${message}. Logs for this person will be skipped.`
          });
          continue;
        }

        await this.writeBooklets(originalPerson, enrichedPerson.id, overwriteExistingLogs, result);
      }
      this.logger.log(
        `Processed logs for ${result.totalBooklets} booklets: ` +
        `${result.totalLogsSaved} logs saved, ${result.totalLogsSkipped} logs skipped`
      );
    } catch (error) {
      if (this.mode === 'atomic') throw error;
      this.logger.error(`Critical error while processing person logs: ${getErrorMessage(error)}`);
      result.success = false;
      result.issues.push({ level: 'error', category: 'other', message: `Logs konnten nicht vollständig gespeichert werden: ${getErrorMessage(error)}` });
    }
    return { ...result, issues: result.issues.length ? result.issues : undefined };
  }

  private async writeBooklets(
    originalPerson: Person, personId: number, overwriteExistingLogs: boolean, result: Required<LogImportResult>
  ): Promise<void> {
    const { issues } = result;
    for (const booklet of originalPerson.booklets || []) {
      if (!booklet?.id) continue;
      const existingBooklet = await this.findBooklet(personId, booklet.id, issues);
      if (!existingBooklet) continue;

      try {
        result.totalBooklets += 1;
        const logsResult = await this.storeBookletLogs(
          booklet,
          existingBooklet.id,
          overwriteExistingLogs
        );

        if (logsResult.success) {
          result.totalLogsSaved += logsResult.saved;
          result.totalLogsSkipped += logsResult.skipped;
        } else {
          result.success = false;
          issues.push({ level: 'error', category: 'other', message: `Logs für Testheft ${booklet.id} konnten nicht gespeichert werden.` });
        }

        await this.storeBookletSessions(booklet, existingBooklet, overwriteExistingLogs);
        const unitLogsResult = await this.processUnits(booklet, existingBooklet, originalPerson, overwriteExistingLogs, issues);
        result.totalLogsSaved += unitLogsResult.saved;
        result.totalLogsSkipped += unitLogsResult.skipped;
        result.success = result.success && unitLogsResult.success;
      } catch (error) {
        if (this.mode === 'atomic') throw error;
        result.success = false;
        issues.push({ level: 'error', category: 'other', message: `Logs für Testheft ${booklet.id} konnten nicht vollständig gespeichert werden: ${getErrorMessage(error)}` });
        this.logger.error(
          `Failed to process booklet ${booklet.id} for person ${originalPerson.code}: ${getErrorMessage(error)}`
        );
      }
    }
  }

  private personKey({
    workspace_id, group, login, code
  }: Pick<Person, 'workspace_id' | 'group' | 'login' | 'code'>): string {
    return JSON.stringify([workspace_id, group, login, code]);
  }

  private async findPersons(persons: Person[]): Promise<Map<string, Persons>> {
    if (!persons.length) return new Map();
    const matches = await this.manager.getRepository(Persons).find({
      where: persons.map(({
        group, code, login, workspace_id
      }) => ({
        group, code, login, workspace_id
      })),
      select: {
        id: true, group: true, code: true, login: true, workspace_id: true
      }
    });
    return new Map(matches.map(person => [this.personKey(person), person]));
  }

  private async findBooklet(personid: number, name: string, issues: TestResultsUploadIssueDto[]): Promise<Booklet | null> {
    const info = await this.manager.getRepository(BookletInfo).findOne({ where: { name } });
    const booklet = info && await this.manager.getRepository(Booklet).findOne({
      where: { personid, infoid: info.id }
    });
    if (!booklet) {
      const reason = info ? `Booklet not found in the repository: ${name}` : `BookletInfo not found for booklet ID: ${name}`;
      this.logger.warn(reason);
      issues.push({
        level: 'warning',
        category: 'missing_booklet',
        message: `${reason}. Logs for this booklet will be skipped.`
      });
    }
    return booklet;
  }

  /**
   * Store booklet logs
   *
   * @param booklet - The booklet with logs
   * @param bookletId - The booklet database ID
   * @param overwriteExisting - Whether to overwrite existing logs
   * @returns Processing result with counts
   */
  async storeBookletLogs(
    booklet: TcMergeBooklet,
    bookletId: number,
    overwriteExisting: boolean = true
  ): Promise<{ success: boolean; saved: number; skipped: number }> {
    if (!booklet.logs || booklet.logs.length === 0) {
      return { success: true, saved: 0, skipped: 0 };
    }

    try {
      const existingLogsCount = await this.manager.getRepository(BookletLog).count({
        where: { bookletid: bookletId }
      });

      if (existingLogsCount > 0 && !overwriteExisting) {
        this.logger.log(`Skipping ${booklet.logs.length} logs for booklet ${booklet.id} (logs already exist)`);
        return { success: true, saved: 0, skipped: booklet.logs.length };
      }

      if (existingLogsCount > 0 && overwriteExisting) {
        await this.manager.getRepository(BookletLog).delete({ bookletid: bookletId });
        this.logger.log(`Deleted ${existingLogsCount} existing logs for booklet ${booklet.id}`);
      }

      const bookletLogEntries = booklet.logs.map(log => ({
        key: log.key,
        parameter: log.parameter,
        bookletid: bookletId,
        ts: Number(log.ts)
      }));

      await this.manager.getRepository(BookletLog).save(bookletLogEntries);
      this.logger.log(`Saved ${booklet.logs.length} logs for booklet ${booklet.id}`);

      return { success: true, saved: booklet.logs.length, skipped: 0 };
    } catch (error) {
      if (this.mode === 'atomic') throw error;
      this.logger.error(
        `Failed to save logs for booklet ${booklet.id}: ${getErrorMessage(error)}`
      );
      return { success: false, saved: 0, skipped: booklet.logs.length };
    }
  }

  /**
   * Store booklet sessions
   *
   * @param booklet - The booklet with sessions
   * @param existingBooklet - The persisted booklet entity
   */
  async storeBookletSessions(
    booklet: TcMergeBooklet,
    existingBooklet: Booklet,
    overwriteExisting: boolean = true
  ): Promise<void> {
    if (!booklet.sessions || booklet.sessions.length === 0) {
      return;
    }

    let sessionEntries = booklet.sessions.map(session => ({
      browser: session.browser,
      os: session.os,
      screen: session.screen,
      loadcompletems: session.loadCompleteMS,
      ts: Number(session.ts),
      booklet: existingBooklet
    }));

    try {
      if (overwriteExisting) {
        await this.manager.getRepository(Session).delete({
          booklet: { id: existingBooklet.id } as Booklet
        });
      } else {
        const existingSessions = await this.manager.getRepository(Session).find({
          where: { booklet: { id: existingBooklet.id } as Booklet },
          select: {
            browser: true, os: true, screen: true, loadcompletems: true, ts: true
          }
        });
        const existingSessionKeys = new Set(
          existingSessions.map(session => [
            session.browser || '',
            session.os || '',
            session.screen || '',
            Number(session.loadcompletems) || 0,
            Number(session.ts) || 0
          ].join('@@'))
        );

        sessionEntries = sessionEntries.filter(session => {
          const key = [
            session.browser || '',
            session.os || '',
            session.screen || '',
            Number(session.loadcompletems) || 0,
            Number(session.ts) || 0
          ].join('@@');
          return !existingSessionKeys.has(key);
        });
      }

      if (sessionEntries.length === 0) {
        this.logger.log(`Skipped duplicate sessions for booklet ${booklet.id}`);
        return;
      }

      await this.manager.getRepository(Session).save(sessionEntries);
      this.logger.log(
        `Saved ${sessionEntries.length} sessions for booklet ${booklet.id}`
      );
    } catch (error) {
      this.logger.error(
        `Failed to save sessions for booklet ${booklet.id}: ${getErrorMessage(error)}`
      );
      throw error;
    }
  }

  /**
   * Process units and their logs
   *
   * @param booklet - The booklet with units
   * @param existingBooklet - The persisted booklet entity
   * @param person - The person data
   * @param overwriteExistingLogs - Whether to overwrite existing logs
   * @param issues - Array to collect issues
   */
  async processUnits(
    booklet: TcMergeBooklet,
    existingBooklet: Booklet,
    person: Person,
    overwriteExistingLogs: boolean = true,
    issues?: TestResultsUploadIssueDto[]
  ): Promise<{ success: boolean; saved: number; skipped: number }> {
    let totalLogsSaved = 0;
    let totalLogsSkipped = 0;
    let success = true;

    for (const unit of booklet.units) {
      if (!unit || !unit.id) {
        this.logger.warn(
          `Skipping invalid unit in booklet ${booklet.id} for person ${person.group}-${person.login}-${person.code}`
        );
        issues?.push({
          level: 'warning',
          category: 'invalid_unit',
          message: `Skipping invalid unit in booklet "${booklet.id}" for person ${person.group}-${person.login}-${person.code}. Unit has no ID.`
        });
        continue;
      }

      let existingUnit = await this.manager.getRepository(Unit).findOne({
        where: {
          alias: unit.alias,
          name: unit.id,
          bookletid: existingBooklet.id
        }
      });

      if (!existingUnit && unit.alias !== unit.id) {
        existingUnit = await this.manager.getRepository(Unit).findOne({
          where: {
            alias: unit.id,
            name: unit.id,
            bookletid: existingBooklet.id
          }
        });
      }

      if (!existingUnit) {
        this.logger.warn(
          `Unit not found for alias: ${unit.alias}, name: ${unit.id} ${booklet.id} ${existingBooklet.id} ID${unit.id} ALIAS${unit.alias}`
        );
        issues?.push({
          level: 'warning',
          category: 'unit_not_found',
          message: `Unit not found in database: "${unit.id}" (alias: "${unit.alias}") in booklet "${booklet.id}". The unit may not have been imported with responses.`
        });
        continue;
      }

      const result = await this.saveUnitLogs(unit, existingUnit, overwriteExistingLogs);
      if (result.success) {
        totalLogsSaved += result.saved;
        totalLogsSkipped += result.skipped;
      } else {
        success = false;
        issues?.push({ level: 'error', category: 'other', message: `Logs für Unit ${unit.id} konnten nicht gespeichert werden.` });
      }
    }

    this.logger.log(
      `Processed unit logs for booklet ${booklet.id}: ` +
      `${totalLogsSaved} logs saved, ${totalLogsSkipped} logs skipped`
    );
    return { success, saved: totalLogsSaved, skipped: totalLogsSkipped };
  }

  /**
   * Save unit logs
   *
   * @param unit - The unit with logs
   * @param existingUnit - The persisted unit entity
   * @param overwriteExisting - Whether to overwrite existing logs
   * @returns Processing result with counts
   */
  async saveUnitLogs(
    unit: TcMergeUnit,
    existingUnit: Unit,
    overwriteExisting: boolean = true
  ): Promise<{ success: boolean; saved: number; skipped: number }> {
    if (!unit.logs || unit.logs.length === 0) {
      return { success: true, saved: 0, skipped: 0 };
    }

    try {
      const existingLogsCount = await this.manager.getRepository(UnitLog).count({
        where: { unitid: existingUnit.id }
      });

      if (existingLogsCount > 0 && !overwriteExisting) {
        this.logger.log(`Skipping ${unit.logs.length} logs for unit ${unit.id} (logs already exist)`);
        return { success: true, saved: 0, skipped: unit.logs.length };
      }

      if (existingLogsCount > 0 && overwriteExisting) {
        await this.manager.getRepository(UnitLog).delete({ unitid: existingUnit.id });
        this.logger.log(`Deleted ${existingLogsCount} existing logs for unit ${unit.id}`);
      }

      const unitLogEntries = unit.logs.map(log => ({
        key: log.key,
        parameter: log.parameter,
        unitid: existingUnit.id,
        ts: Number(log.ts)
      }));

      const BATCH_SIZE = 1000;
      for (let i = 0; i < unitLogEntries.length; i += BATCH_SIZE) {
        const batch = unitLogEntries.slice(i, i + BATCH_SIZE);
        await this.manager.getRepository(UnitLog).save(batch);
      }

      this.logger.log(`Saved ${unit.logs.length} logs for unit ${unit.id}`);
      return { success: true, saved: unit.logs.length, skipped: 0 };
    } catch (error) {
      if (this.mode === 'atomic') throw error;
      this.logger.error(
        `Failed to save logs for unit ${unit.id}: ${getErrorMessage(error)}`
      );
      return { success: false, saved: 0, skipped: unit.logs.length };
    }
  }
}
