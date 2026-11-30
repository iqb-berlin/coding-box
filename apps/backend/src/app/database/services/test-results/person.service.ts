import { Injectable, Logger } from '@nestjs/common';
import { getErrorMessage, getErrorStack } from '../../../utils/error.util';
import {
  Chunk,
  Log,
  Person,
  TcMergeBooklet,
  TcMergeLastState,
  TcMergeResponse,
  TcMergeSubForms,
  TcMergeUnit, Response
} from '../shared';
import {
  TestResultsUploadIssueDto,
  TestResultsUploadStatsDto
} from '../../../../../../../api-dto/files/test-results-upload-result.dto';
import { PersonQueryService } from './person-query.service';
import {
  PersonPersistenceService,
  TestResultsImportAuditContext
} from './person-persistence.service';
import { TestResultsMutationSummary } from './response-import-mutations';

@Injectable()
export class PersonService {
  constructor(
    private readonly personQueryService: PersonQueryService,
    private readonly personPersistenceService: PersonPersistenceService
  ) {
  }

  logger = new Logger(PersonService.name);

  async getWorkspaceGroups(workspaceId: number): Promise<string[]> {
    return this.personQueryService.getWorkspaceGroups(workspaceId);
  }

  async getWorkspaceUploadStats(workspaceId: number): Promise<TestResultsUploadStatsDto> {
    return this.personQueryService.getWorkspaceUploadStats(workspaceId);
  }

  async getWorkspaceGroupCodingStats(
    workspaceId: number
  ): Promise<{ groupName: string; testPersonCount: number; responsesToCode: number }[]> {
    return this.personQueryService.getWorkspaceGroupCodingStats(workspaceId);
  }

  async hasBookletLogsForGroup(workspaceId: number, groupName: string): Promise<boolean> {
    return this.personQueryService.hasBookletLogsForGroup(workspaceId, groupName);
  }

  async getGroupsWithBookletLogs(
    workspaceId: number,
    workspaceGroups?: string[]
  ): Promise<Map<string, boolean>> {
    return this.personQueryService.getGroupsWithBookletLogs(
      workspaceId,
      workspaceGroups
    );
  }

  async markPersonsAsNotConsidered(workspaceId: number, logins: string[]): Promise<boolean> {
    return this.personPersistenceService.markPersonsAsNotConsidered(workspaceId, logins);
  }

  async markPersonsAsConsidered(workspaceId: number, logins: string[]): Promise<boolean> {
    return this.personPersistenceService.markPersonsAsConsidered(workspaceId, logins);
  }

  async getImportStatistics(workspaceId: number): Promise<{
    persons: number;
    booklets: number;
    units: number;
  }> {
    return this.personQueryService.getImportStatistics(workspaceId);
  }

  async getLogCoverageStats(workspaceId: number): Promise<{
    bookletsWithLogs: number;
    totalBooklets: number;
    unitsWithLogs: number;
    totalUnits: number;
    bookletDetails?: { name: string; hasLog: boolean }[];
    unitDetails?: { bookletName: string; unitKey: string; hasLog: boolean }[];
  }> {
    return this.personQueryService.getLogCoverageStats(workspaceId);
  }

  async createPersonList(rows: Array<{ groupname: string; loginname: string; code: string }>, workspace_id: number): Promise<Person[]> {
    if (!Array.isArray(rows)) {
      this.logger.error('Invalid input: rows must be an array');
    }

    if (typeof workspace_id !== 'number' || workspace_id <= 0) {
      this.logger.error('Invalid input: workspace_id must be a positive number');
    }
    const personMap = new Map<string, Person>();
    rows.forEach((row, index) => {
      try {
        // Allow empty values for groupname, loginname, and code
        // Use empty string as fallback for missing values
        const groupname = row.groupname || '';
        const loginname = row.loginname || '';
        const code = row.code || '';

        const mapKey = `${groupname}-${loginname}-${code}`;
        if (!personMap.has(mapKey)) {
          personMap.set(mapKey, {
            workspace_id,
            group: groupname,
            login: loginname,
            code: code,
            booklets: []
          });
        }
      } catch (error) {
        this.logger.error(`Error processing row at index ${index}: ${getErrorMessage(error)}`);
      }
    });

    if (personMap.size === 0) {
      this.logger.warn('No valid persons were created from the input rows');
    }

    return Array.from(personMap.values());
  }

  filterLogRowsForPerson(rows: Log[], person: Pick<Person, 'group' | 'login' | 'code'>): Log[] {
    if (!Array.isArray(rows)) {
      return [];
    }

    return rows.filter(row => row.groupname === person.group &&
      row.loginname === person.login &&
      row.code === person.code);
  }

  async assignBookletsToPerson(person: Person, rows: Response[], issues: TestResultsUploadIssueDto[] = []): Promise<Person> {
    const logger = new Logger('assignBookletsToPerson');
    const bookletIds = new Set<string>();
    const booklets: TcMergeBooklet[] = [];

    for (const row of rows) {
      try {
        if (row.groupname === person.group && row.loginname === person.login && row.code === person.code) {
          if (!row.bookletname) {
            const msg = `Missing booklet name for Group: ${row.groupname}, Login: ${row.loginname}, Code: ${row.code}, Unit: ${row.unitname || row.originalUnitId}`;
            logger.warn(msg);
            issues.push({ level: 'warning', message: msg, category: 'missing_booklet' });
            continue;
          }
          if (!bookletIds.has(row.bookletname)) {
            bookletIds.add(row.bookletname);
            booklets.push({
              id: row.bookletname,
              logs: [],
              units: [],
              sessions: []
            });
          }
        }
      } catch (error) {
        const msg = `Error processing a row [Group: ${row.groupname}, Login: ${row.loginname}, Code: ${row.code}]: ${getErrorMessage(error)}`;
        logger.error(msg);
        issues.push({ level: 'error', message: msg, category: 'other' });
      }
    }
    person.booklets = booklets;
    logger.debug(`Assigned ${booklets.length} booklets to person ${person.login}.`);
    return person;
  }

  assignBookletLogsToPerson(person: Person, rows: Log[], issues?: TestResultsUploadIssueDto[], filename?: string): Person {
    const booklets: TcMergeBooklet[] = [];
    const bookletMap = new Map<string, TcMergeBooklet>();

    rows.forEach((row, index) => {
      try {
        if (row.unitname) {
          return;
        }

        if (
          row.groupname === person.group &&
          row.loginname === person.login &&
          row.code === person.code
        ) {
          const { bookletname, timestamp, logentry } = row;

          if (!bookletname || !logentry) {
            this.logger.warn(
              `Skipping incomplete log entry at index ${index} for person: ${person.login}`
            );
            return;
          }

          const parsedLog = this.parseLogEntry(logentry);

          if (!parsedLog) {
            this.logger.warn(
              `Invalid log entry format at index ${index} for person: ${person.login}: ${logentry}`
            );
            issues?.push({
              level: 'warning',
              category: 'log_format',
              message: `Invalid log entry format: "${logentry}". Expected format: KEY:VALUE or KEY=VALUE (e.g., "CONTROLLER:RUNNING" or "CURRENT_UNIT_ID:u1"). Keys and values may be quoted.`,
              rowIndex: index,
              fileName: filename
            });
            return;
          }

          const { key, value } = parsedLog;

          let booklet = bookletMap.get(bookletname);
          if (!booklet) {
            booklet = {
              id: bookletname,
              logs: [],
              units: [],
              sessions: []
            };
            booklets.push(booklet);
            bookletMap.set(bookletname, booklet);
          }

          if (key === 'LOADCOMPLETE' && value) {
            const parsedResult = this.parseLoadCompleteLog(value);
            if (parsedResult) {
              booklet.sessions.push({
                browser: `${parsedResult.browserName} ${parsedResult.browserVersion}`.trim(),
                os: parsedResult.osName,
                screen: `${parsedResult.screenSizeWidth} x ${parsedResult.screenSizeHeight}`,
                ts: timestamp,
                loadCompleteMS: parsedResult.loadTime
              });
            } else {
              this.logger.warn(
                `Failed to parse LOADCOMPLETE entry at index ${index} for person: ${person.login}`
              );
              issues?.push({
                level: 'warning',
                message: `Failed to parse LOADCOMPLETE entry: ${value}`,
                rowIndex: index,
                fileName: filename
              });
            }
          }
          if (key !== 'LOADCOMPLETE') {
            booklet.logs.push({
              ts: timestamp,
              key: key || 'UNKNOWN',
              parameter: value || ''
            });
          }
        }
      } catch (error) {
        this.logger.error(
          `Error processing log row at index ${index} for person: ${person.login}. Data: ${JSON.stringify(
            row
          )}. Error: ${getErrorMessage(error)}`
        );
      }
    });

    person.booklets = booklets;
    return person;
  }

  ensureBookletsForUnitLogs(person: Person, rows: Log[]): Person {
    const bookletIds = new Set((person.booklets || []).map(booklet => booklet.id));

    rows.forEach(row => {
      if (
        row.unitname &&
        row.bookletname &&
        row.groupname === person.group &&
        row.loginname === person.login &&
        row.code === person.code &&
        !bookletIds.has(row.bookletname)
      ) {
        person.booklets.push({
          id: row.bookletname,
          logs: [],
          units: [],
          sessions: []
        });
        bookletIds.add(row.bookletname);
      }
    });

    return person;
  }

  private normalizeQuotedLogPart(value: string): string {
    const trimmed = value.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const decoded: unknown = JSON.parse(trimmed);
        if (typeof decoded === 'string') return decoded;
      } catch {
        // Some legacy imports retain a CSV field's outer quotes.
        if (/^"(?:[^"]|"")*"$/.test(trimmed)) {
          return trimmed.substring(1, trimmed.length - 1).replace(/""/g, '"');
        }
        if (/^"[[{]/.test(trimmed) && /[\]}]"$/.test(trimmed)) {
          // Legacy LOADCOMPLETE payloads may contain unquoted object keys.
          return trimmed.substring(1, trimmed.length - 1);
        }
      }
    }
    // JSON objects and arrays already contain meaningful quotes and escapes.
    return trimmed;
  }

  private parseLogEntry(logentry: string): { key: string; value: string } | null {
    const normalizedLogEntry = this.normalizeQuotedLogPart(logentry || '');
    if (!normalizedLogEntry) return null;

    let separatorIndex = -1;
    let quoted = false;
    for (let i = 0; i < normalizedLogEntry.length; i++) {
      const char = normalizedLogEntry[i];
      if (quoted && char === '\\') {
        i += 1;
      } else if (char === '"') {
        quoted = !quoted;
      } else if (!quoted && (char === ':' || char === '=')) {
        separatorIndex = i;
        break;
      }
    }
    if (separatorIndex === -1) {
      const key = this.normalizeQuotedLogPart(normalizedLogEntry);
      if (!key) return null;

      return {
        key,
        value: ''
      };
    }

    const key = this.normalizeQuotedLogPart(normalizedLogEntry.substring(0, separatorIndex));
    const value = this.normalizeQuotedLogPart(normalizedLogEntry.substring(separatorIndex + 1));
    if (!key) return null;

    return { key, value };
  }

  private parseLoadCompleteLog(logEntry: string): {
    browserVersion: string,
    browserName: string,
    osName: string,
    device: string,
    screenSizeWidth: number,
    screenSizeHeight: number,
    loadTime: number
  } | null {
    try {
      const normalizedLogEntry = this.normalizeQuotedLogPart(logEntry);

      try {
        const parsedJson = JSON.parse(normalizedLogEntry) as Record<string, string | number | null | undefined>;
        const stringValue = (
          key: string,
          fallback: string
        ): string => {
          const value = parsedJson[key];
          return value === undefined || value === null ? fallback : value.toString();
        };

        return {
          browserVersion: stringValue('browserVersion', 'Unknown'),
          browserName: stringValue('browserName', 'Unknown'),
          osName: stringValue('osName', 'Unknown'),
          device: stringValue('device', 'Unknown'),
          screenSizeWidth: Number(parsedJson.screenSizeWidth) || 0,
          screenSizeHeight: Number(parsedJson.screenSizeHeight) || 0,
          loadTime: Number(parsedJson.loadTime) || 0
        };
      } catch {
        // Fall back to legacy Testcenter log payloads with unquoted keys.
      }

      const keyValues = normalizedLogEntry.slice(1, -1).split(',');
      const parsedResult: { [key: string]: string | number | null | undefined } = {};
      keyValues.forEach(pair => {
        const [key, value] = pair.split(':', 2).map(part => this.normalizeQuotedLogPart(part));
        parsedResult[key] = value === undefined ? undefined : value;
      });
      const stringValue = (
        key: string,
        fallback: string
      ): string => {
        const value = parsedResult[key];
        return value === undefined || value === null ? fallback : value.toString();
      };

      return {
        browserVersion: stringValue('browserVersion', 'Unknown'),
        browserName: stringValue('browserName', 'Unknown'),
        osName: stringValue('osName', 'Unknown'),
        device: stringValue('device', 'Unknown'),
        screenSizeWidth: Number(parsedResult.screenSizeWidth) || 0,
        screenSizeHeight: Number(parsedResult.screenSizeHeight) || 0,
        loadTime: Number(parsedResult.loadTime) || 0
      };
    } catch (error) {
      this.logger.error(`Failed to parse LOADCOMPLETE log entry: ${logEntry} - ${getErrorMessage(error)}`);
      return null;
    }
  }

  async assignUnitsToBookletAndPerson(person: Person, rows: Response[], issues: TestResultsUploadIssueDto[] = []): Promise<Person> {
    for (const row of rows) {
      try {
        if (!this.doesRowMatchPerson(row, person)) continue;

        const booklet = person.booklets.find(b => b.id === row.bookletname);
        if (!booklet) {
          // Warning: Booklet not found for unit (should have been assigned)
          // However, assignBookletsToPerson runs first. If booklet is missing there, it won't be here.
          // But if row refers to a booklet not in the list (filtered out?), then...
          // We can add a warning if we think it's notable, but maybe noisy.
          continue;
        }

        const parsedResponses = this.parseResponses(row.responses);
        const subforms = this.extractSubforms(parsedResponses);
        const variables = this.extractVariablesFromSubforms(subforms);
        const laststate = this.parseLastState(row.laststate, row, issues);

        person.booklets = person.booklets.map(b => (b.id === booklet.id ?
          { ...b, units: [...b.units, this.createUnit(row, laststate, subforms, variables, parsedResponses)] } :
          b)
        );
      } catch (error) {
        const msg = `Error processing row for person ${person.login}: ${getErrorMessage(error)}`;
        this.logger.error(msg, getErrorStack(error));
        issues.push({ level: 'error', message: msg, category: 'other' });
      }
    }
    return person;
  }

  private doesRowMatchPerson(row: Response, person: Person): boolean {
    return row.groupname === person.group &&
      row.loginname === person.login &&
      row.code === person.code;
  }

  private parseResponses(responses: string | Chunk[]): Chunk[] {
    if (Array.isArray(responses)) return responses;

    try {
      return JSON.parse(responses);
    } catch (error) {
      this.logger.error(`Error parsing responses: ${getErrorMessage(error)}`);
      return [];
    }
  }

  private extractSubforms(parsedResponses: Chunk[]): TcMergeSubForms[] {
    return parsedResponses
      .map(chunk => {
        try {
          const chunkContent: TcMergeResponse[] = JSON.parse(chunk.content);
          return { id: chunk.subForm || chunk.id || '', responses: chunkContent };
        } catch (error) {
          this.logger.error(`Error parsing chunk content for chunk ID ${chunk.id}: ${getErrorMessage(error)}`);
          return { id: chunk.subForm || chunk.id || '', responses: [] };
        }
      });
  }

  private extractVariablesFromSubforms(subforms: TcMergeSubForms[]): Set<string> {
    const variables = new Set<string>();
    subforms.forEach(subform => subform.responses.forEach(response => variables.add(response.id))
    );
    return variables;
  }

  private parseLastState(laststate: string, row: Response, issues: TestResultsUploadIssueDto[]): TcMergeLastState[] {
    try {
      if (!laststate || typeof laststate !== 'string' || laststate.trim() === '') {
        const msg = `Last state is empty for person: ${row.groupname}-${row.loginname}-${row.code}, unit: ${row.unitname}, booklet: ${row.bookletname}`;
        this.logger.warn(msg);
        issues.push({
          level: 'warning',
          message: msg,
          category: 'laststate'
        });
        return [];
      }

      const parsed = JSON.parse(laststate);

      if (
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        parsed === null
      ) {
        const msg = `Last state is invalid (not an object) for person: ${row.groupname}-${row.loginname}-${row.code}, unit: ${row.unitname}, booklet: ${row.bookletname}`;
        this.logger.error(msg);
        issues.push({
          level: 'warning',
          message: msg,
          category: 'laststate'
        });
        return [];
      }

      return Object.entries(parsed).map(([key, value]) => ({
        key,
        value: String(value)
      }));
    } catch (error) {
      const msg = `Error parsing last state: ${getErrorMessage(error)} for person: ${row.groupname}-${row.loginname}-${row.code}, unit: ${row.unitname}, booklet: ${row.bookletname}`;
      this.logger.error(msg);
      issues.push({
        level: 'warning',
        message: msg,
        category: 'laststate'
      });
      return [];
    }
  }

  private createUnit(
    row: Response,
    laststate: TcMergeLastState[],
    subforms: TcMergeSubForms[],
    variables: Set<string>,
    parsedResponses: Chunk[]
  ): TcMergeUnit {
    const chunks = parsedResponses
      .map(chunk => {
        const chunkId = String(chunk.id || chunk.subForm || '').trim();
        const chunkType = String(chunk.responseType || '').trim();
        const chunkTs = Number(chunk.ts) || 0;
        let chunkVariables: string[] = [];

        try {
          const chunkContent: TcMergeResponse[] = JSON.parse(chunk.content);
          if (Array.isArray(chunkContent)) {
            chunkVariables = Array.from(new Set(
              chunkContent
                .map(response => String(response?.id || '').trim())
                .filter(Boolean)
            ));
          }
        } catch (error) {
          this.logger.error(`Error parsing variables for chunk ID ${chunk.id}: ${getErrorMessage(error)}`);
        }

        // Keep backward compatibility: if there is only one chunk, keep the old
        // variable-source behavior to avoid writing empty chunk variables.
        if (chunkVariables.length === 0 && parsedResponses.length === 1 && variables.size > 0) {
          chunkVariables = Array.from(new Set(
            Array.from(variables)
              .map(variable => String(variable || '').trim())
              .filter(Boolean)
          ));
        }

        return {
          id: chunkId,
          type: chunkType,
          ts: chunkTs,
          variables: chunkVariables
        };
      })
      .filter(chunk => chunk.id || chunk.type || chunk.ts || chunk.variables.length > 0);

    return {
      id: row.unitname,
      alias: row.originalUnitId || row.unitname,
      laststate,
      subforms,
      chunks,
      logs: []
    };
  }

  async processPersonBooklets(
    personList: Person[],
    workspace_id: number,
    overwriteMode: 'skip' | 'merge' | 'replace' = 'skip',
    scope: 'person' | 'workspace' = 'person',
    issues: TestResultsUploadIssueDto[] = [],
    audit?: TestResultsImportAuditContext
  ): Promise<TestResultsMutationSummary> {
    return this.personPersistenceService.processPersonBooklets(personList, workspace_id, overwriteMode, scope, issues, audit);
  }

  assignUnitLogsToBooklet(booklet: TcMergeBooklet, rows: Log[], issues?: TestResultsUploadIssueDto[], filename?: string): TcMergeBooklet {
    if (!booklet || !Array.isArray(booklet.units)) {
      this.logger.error("Invalid booklet provided. Booklet must contain a valid 'units' array.");
    }

    if (!Array.isArray(rows)) {
      this.logger.error('Invalid rows provided. Expecting an array of Log items.');
    }

    const unitMap = new Map<string, TcMergeUnit>();
    booklet.units.forEach(unit => {
      if (unit && unit.id) {
        unitMap.set(unit.id, { ...unit, logs: Array.isArray(unit.logs) ? [...unit.logs] : [] });
      } else {
        this.logger.warn("Skipping invalid unit without 'id' in booklet units.");
      }
    });

    rows.forEach((row, index) => {
      try {
        if (!row || typeof row.bookletname !== 'string' || typeof row.unitname !== 'string') {
          return;
        }

        if (booklet.id !== row.bookletname) return;

        const parsedLog = this.parseLogEntry(row.logentry || '');
        if (!parsedLog) {
          this.logger.warn(`Skipping invalid log entry in row at index ${index}: ${row.logentry}`);
          issues?.push({
            level: 'warning',
            category: 'log_format',
            message: `Invalid unit log entry format: "${row.logentry}". Expected format: KEY:VALUE or KEY=VALUE (e.g., "unitState:PRESENTED" or "FOCUS=IN"). Keys and values may be quoted.`,
            rowIndex: index,
            fileName: filename
          });
          return;
        }

        const log = {
          ts: row.timestamp.toString(),
          key: parsedLog.key || 'UNKNOWN',
          parameter: parsedLog.value || ''
        };

        const existingUnit = unitMap.get(row.unitname);
        if (existingUnit) {
          existingUnit.logs.push(log);
        } else {
          const newUnit: TcMergeUnit = {
            id: row.unitname,
            alias: row.originalUnitId || row.unitname,
            laststate: [],
            subforms: [],
            chunks: [],
            logs: [log]
          };
          unitMap.set(row.unitname, newUnit);
        }
      } catch (error) {
        this.logger.error(`Error processing row at index ${index}: ${getErrorMessage(error)}`, row);
      }
    });

    booklet.units = Array.from(unitMap.values());
    return booklet;
  }

  async processPersonLogs(
    persons: Person[],
    unitLogs: Log[],
    bookletLogs: Log[],
    overwriteExistingLogs: boolean = true,
    audit?: TestResultsImportAuditContext
  ): Promise<{
    success: boolean;
    totalBooklets: number;
    totalLogsSaved: number;
    totalLogsSkipped: number;
    issues?: TestResultsUploadIssueDto[];
  }> {
    return this.personPersistenceService.processPersonLogs(persons, unitLogs, bookletLogs, overwriteExistingLogs, audit);
  }
}
