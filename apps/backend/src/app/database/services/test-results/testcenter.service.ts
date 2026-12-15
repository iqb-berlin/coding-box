import {
  ConflictException, Injectable, Logger, Optional, ServiceUnavailableException
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { DataSource } from 'typeorm';
import * as https from 'https';
import { ConfigService } from '@nestjs/config';
import { resolveTestcenterBaseUrl } from './testcenter-target';
import { authenticateTestcenter } from './testcenter-authentication';
import { TestcenterInstancesService } from '../../../testcenter/testcenter-instances.service';
import { getErrorMessage } from '../../../utils/error.util';
import { Person, Response, Log } from '../shared';

import { TestGroupsInfoDto } from '../../../../../../../api-dto/files/test-groups-info.dto';
import { PersonService } from './person.service';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import { TestResultsUploadIssueDto } from '../../../../../../../api-dto/files/test-results-upload-result.dto';
import {
  ImportOptionsDto as ImportOptions,
  type ImportResultDto as Result,
  TestResultsOverwriteMode
} from '../../../../../../../api-dto/files/import-options.dto';

import type { TestFilesUploadResultDto } from '../../../../../../../api-dto/files/test-files-upload-result.dto';
import {
  planTestcenterFiles, ServerFilesResponse, TestcenterFile, TestcenterFileGroup, TestcenterFileResults
} from './testcenter-file-import';
import {
  ImportWorkspaceFilesProgressDto,
  ImportWorkspaceOptionKey,
  TestcenterImportPhase
} from '../../../../../../../api-dto/files/import-workspace-progress.dto';
import { TestGroupsLoadProgressDto } from '../../../../../../../api-dto/files/test-groups-load-progress.dto';
import { CacheService } from '../../../cache/cache.service';
import { WorkspaceTestResultsService } from './workspace-test-results.service';
import { CodingFreshnessService } from '../coding/coding-freshness.service';
import { CodingAnalysisService } from '../coding/coding-analysis.service';
import {
  createMutationSummary, hasResponseChanges, invalidateResponseCaches, mergeMutationSummary,
  TestResultsMutationSummary, updateResponseFreshness
} from './response-import-mutations';
import { TestResultsImportAuditContext } from './person-persistence.service';
import { JournalService } from '../shared/journal.service';
import { withWorkspaceTestcenterImportLock, WorkspaceTestcenterImportBusyError } from '../shared/workspace-test-results-lock.util';
import { TestcenterImportRun } from '../../entities/testcenter-import-run.entity';

export type { Result };

const agent = new https.Agent({
  rejectUnauthorized: true
});
const TESTCENTER_REQUEST_TIMEOUT_MS = 120000;

interface GroupReportRows {
  response: Response;
  log: Log;
}

interface WorkspaceImport {
  workspaceId: string;
  tcWorkspace: string;
  server: string;
  url: string;
  authToken: string;
  importOptions: ImportOptions;
  testGroups: string[];
  overwriteExistingLogs: boolean;
  overwriteFileIds?: string[];
  importRunId?: string;
  responseOverwriteMode: TestResultsOverwriteMode;
  audit: TestResultsImportAuditContext;
}

function appendIssues(result: Result, issues?: TestResultsUploadIssueDto[]): void {
  if (!issues?.length) return;
  result.issues ??= [];
  result.issues.push(...issues);
}

@Injectable()
export class TestcenterService {
  private readonly logger = new Logger(TestcenterService.name);

  constructor(
    private readonly personService: PersonService,
    private readonly httpService: HttpService,
    private workspaceFilesService: WorkspaceFilesService,
    private cacheService: CacheService,
    private readonly workspaceTestResultsService: WorkspaceTestResultsService,
    private readonly connection: DataSource,
    @Optional()
    private readonly codingFreshnessService?: CodingFreshnessService,
    @Optional()
    private readonly codingAnalysisService?: CodingAnalysisService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly instances?: TestcenterInstancesService
  ) {}

  persons: Person[] = [];

  async authenticate(credentials: {
    username: string;
    password: string;
    server: string;
    url: string;
  }): Promise<Record<string, unknown>> {
    const baseUrl = await this.testcenterBaseUrl(credentials.server, credentials.server ? '' : credentials.url);
    return authenticateTestcenter(this.httpService, baseUrl, credentials, {
      httpsAgent: agent, timeout: TESTCENTER_REQUEST_TIMEOUT_MS
    }, async () => { await this.testcenterBaseUrl(credentials.server, credentials.server ? '' : credentials.url); });
  }

  async getTestgroups(
    workspace_id: string,
    tc_workspace: string,
    server: string,
    url: string,
    authToken: string,
    importRunId?: string
  ): Promise<TestGroupsInfoDto[]> {
    const headersRequest = {
      Authtoken: authToken
    };
    try {
      await this.updateTestGroupsLoadProgress(workspace_id, importRunId, {
        status: 'running',
        phase: 'fetching-testcenter-groups',
        totalGroups: 0,
        processedGroups: 0,
        existingGroups: 0,
        groupsWithLogs: 0,
        message: 'Testgruppen werden vom Testcenter abgerufen.'
      });

      const response = await this.httpService.axiosRef.get<TestGroupsInfoDto[]>(
        `${await this.testcenterBaseUrl(server, url)}/api/workspace/${tc_workspace}/results`,
        {
          httpsAgent: agent,
          timeout: TESTCENTER_REQUEST_TIMEOUT_MS,
          maxRedirects: 0,
          headers: headersRequest
        }
      );
      if (!Array.isArray(response.data)) {
        throw new Error('Unexpected Testcenter response: expected a list of test groups.');
      }
      const testGroups = response.data;

      await this.updateTestGroupsLoadProgress(workspace_id, importRunId, {
        phase: 'checking-workspace-groups',
        totalGroups: testGroups.length,
        processedGroups: 0,
        message: `${testGroups.length} Testgruppen geladen. Vorhandene Gruppen werden geprüft.`
      });

      const existingGroups = await this.personService.getWorkspaceGroups(
        Number(workspace_id)
      );

      await this.updateTestGroupsLoadProgress(workspace_id, importRunId, {
        phase: 'checking-booklet-logs',
        existingGroups: existingGroups.length,
        message: 'Vorhandene Booklet-Logs werden geprüft.'
      });

      const groupsWithLogs = await this.personService.getGroupsWithBookletLogs(
        Number(workspace_id),
        existingGroups
      );
      const existingGroupsSet = new Set(existingGroups);
      const groupsWithLogsCount = Array.from(groupsWithLogs.values())
        .filter(Boolean).length;

      await this.updateTestGroupsLoadProgress(workspace_id, importRunId, {
        phase: 'annotating-groups',
        groupsWithLogs: groupsWithLogsCount,
        message: 'Testgruppen werden für die Auswahl vorbereitet.'
      });

      const annotatedGroups = await this.annotateTestGroupsWithProgress(
        workspace_id,
        importRunId,
        testGroups,
        existingGroupsSet,
        groupsWithLogs
      );

      await this.updateTestGroupsLoadProgress(workspace_id, importRunId, {
        status: 'completed',
        phase: 'annotating-groups',
        totalGroups: testGroups.length,
        processedGroups: testGroups.length,
        message: `${testGroups.length} Testgruppen wurden abgerufen.`
      });

      return annotatedGroups;
    } catch (error) {
      this.logger.error(`Error fetching test groups: ${getErrorMessage(error)}`);
      await this.updateTestGroupsLoadProgress(workspace_id, importRunId, {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Unknown error',
        message: 'Testgruppen konnten nicht abgerufen werden.'
      });
      throw new Error(
        `Failed to retrieve test groups from Testcenter: ${
          getErrorMessage(error) || 'Unknown error'
        }`
      );
    }
  }

  private testGroupsLoadProgressKey(
    workspaceId: string,
    importRunId: string
  ): string {
    return `testcenter_test_groups_progress:${workspaceId}:${importRunId}`;
  }

  private createInitialTestGroupsLoadProgress(
    importRunId: string
  ): TestGroupsLoadProgressDto {
    return {
      importRunId,
      status: 'running',
      phase: 'fetching-testcenter-groups',
      totalGroups: 0,
      processedGroups: 0,
      existingGroups: 0,
      groupsWithLogs: 0,
      message: 'Testgruppen werden vom Testcenter abgerufen.',
      updatedAt: Date.now()
    };
  }

  private async loadTestGroupsLoadProgress(
    workspaceId: string,
    importRunId?: string
  ): Promise<TestGroupsLoadProgressDto | null> {
    if (!importRunId) return null;
    return this.cacheService.get<TestGroupsLoadProgressDto>(
      this.testGroupsLoadProgressKey(workspaceId, importRunId)
    );
  }

  private async saveTestGroupsLoadProgress(
    workspaceId: string,
    importRunId: string,
    progress: TestGroupsLoadProgressDto
  ): Promise<void> {
    progress.updatedAt = Date.now();
    await this.cacheService.set(
      this.testGroupsLoadProgressKey(workspaceId, importRunId),
      progress,
      3600
    );
  }

  async getTestGroupsLoadProgress(
    workspaceId: string,
    importRunId: string
  ): Promise<TestGroupsLoadProgressDto> {
    const progress = await this.loadTestGroupsLoadProgress(
      workspaceId,
      importRunId
    );
    if (progress) return progress;

    return {
      importRunId,
      status: 'unknown',
      totalGroups: 0,
      processedGroups: 0,
      existingGroups: 0,
      groupsWithLogs: 0,
      updatedAt: Date.now()
    };
  }

  private async updateTestGroupsLoadProgress(
    workspaceId: string,
    importRunId: string | undefined,
    patch: Partial<Omit<TestGroupsLoadProgressDto, 'importRunId' | 'updatedAt'>>
  ): Promise<void> {
    if (!importRunId) return;
    const current = await this.loadTestGroupsLoadProgress(
      workspaceId,
      importRunId
    );
    const progress = {
      ...this.createInitialTestGroupsLoadProgress(importRunId),
      ...(current || {}),
      ...patch,
      importRunId
    };
    await this.saveTestGroupsLoadProgress(workspaceId, importRunId, progress);
  }

  private async annotateTestGroupsWithProgress(
    workspaceId: string,
    importRunId: string | undefined,
    testGroups: TestGroupsInfoDto[],
    existingGroups: Set<string>,
    groupsWithLogs: Map<string, boolean>
  ): Promise<TestGroupsInfoDto[]> {
    const annotatedGroups: TestGroupsInfoDto[] = [];
    const chunkSize = 250;

    for (let index = 0; index < testGroups.length; index += chunkSize) {
      const chunk = testGroups.slice(index, index + chunkSize);
      annotatedGroups.push(
        ...chunk.map(group => ({
          ...group,
          existsInDatabase: existingGroups.has(group.groupName),
          hasBookletLogs: groupsWithLogs.get(group.groupName) || false
        }))
      );

      const processedGroups = Math.min(index + chunk.length, testGroups.length);
      await this.updateTestGroupsLoadProgress(workspaceId, importRunId, {
        phase: 'annotating-groups',
        totalGroups: testGroups.length,
        processedGroups,
        message:
          `${processedGroups}/${testGroups.length} Testgruppen vorbereitet.`
      });
    }

    return annotatedGroups;
  }

  private createHeaders(authToken: string): { Authtoken: string } {
    return { Authtoken: authToken };
  }

  private async fetchGroupReport<K extends keyof GroupReportRows>(
    context: WorkspaceImport, group: string, type: K
  ): Promise<GroupReportRows[K][]> {
    const {
      workspaceId, tcWorkspace, server, url, authToken, importRunId
    } = context;
    await this.updateResultImportPhase(workspaceId, importRunId, type === 'response' ? 'fetching-responses' : 'fetching-logs');
    const base = await this.testcenterBaseUrl(server, url);
    const endpoint = `${base}/api/workspace/${tcWorkspace}/report/${type}?dataIds=${encodeURIComponent(group)}`;
    try {
      const { data } = await this.httpService.axiosRef.get<unknown>(endpoint, {
        httpsAgent: agent,
        timeout: TESTCENTER_REQUEST_TIMEOUT_MS,
        maxRedirects: 0,
        headers: this.createHeaders(authToken)
      });
      if (!Array.isArray(data)) {
        throw new Error(type === 'response' ?
          'Das Testcenter hat keine gültige Antwortliste geliefert.' :
          'Das Testcenter hat keine gültige Logliste geliefert.');
      }
      return data;
    } catch (error) {
      this.logger.error(`Error fetching ${type} chunk: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  private async prepareResponseBatches(
    workspaceId: number, rawResponses: Response[], issues: TestResultsUploadIssueDto[]
  ): Promise<Person[][]> {
    const PERSON_BATCH_SIZE = 50;
    const persons = await this.personService.createPersonList(
      rawResponses,
      workspaceId
    );

    const responsesByPerson = new Map<string, Response[]>();
    rawResponses.forEach(row => {
      const key = `${row.groupname || ''}@@${row.loginname || ''}@@${row.code || ''}`;
      const rows = responsesByPerson.get(key) || [];
      rows.push(row);
      responsesByPerson.set(key, rows);
    });

    let personList: Person[] = [];
    const personBatches: Person[][] = [];
    for (const person of persons) {
      const personKey = `${person.group || ''}@@${person.login || ''}@@${person.code || ''}`;
      const personRows = responsesByPerson.get(personKey) || [];
      if (!personRows.length) continue;

      const personWithBooklets =
        await this.personService.assignBookletsToPerson(
          person,
          personRows,
          issues
        );
      const personWithUnits = await this.personService.assignUnitsToBookletAndPerson(
        personWithBooklets,
        personRows,
        issues
      );
      personList.push(personWithUnits);

      if (personList.length >= PERSON_BATCH_SIZE) {
        personBatches.push(personList);
        personList = [];
      }
    }

    if (personList.length > 0) {
      personBatches.push(personList);
    }

    return personBatches;
  }

  private async importResponses(context: WorkspaceImport): Promise<TestResultsUploadIssueDto[]> {
    const {
      workspaceId, testGroups, importRunId, responseOverwriteMode, audit
    } = context;
    this.logger.log('Import response data from TC');
    const issues: TestResultsUploadIssueDto[] = [];
    for (const group of testGroups) {
      const rows = await this.fetchGroupReport(context, group, 'response');
      if (!rows.length) continue;
      const personBatches = await this.prepareResponseBatches(audit.workspaceId, rows, issues);
      if (!personBatches.length) continue;

      await this.updateResultImportPhase(workspaceId, importRunId, 'saving-responses');
      const mutationSummary = createMutationSummary();
      try {
        for (const personBatch of personBatches) {
          const batchSummary = await this.personService.processPersonBooklets(
            personBatch, audit.workspaceId, responseOverwriteMode, 'person', issues, audit
          );
          mergeMutationSummary(mutationSummary, batchSummary);
        }
      } finally {
        await this.finalizeResponseImport(audit.workspaceId, mutationSummary, issues);
      }
    }
    return issues;
  }

  private async importLogs(context: WorkspaceImport): Promise<TestResultsUploadIssueDto[]> {
    const {
      workspaceId, tcWorkspace, testGroups, importRunId, overwriteExistingLogs, audit
    } = context;
    this.logger.log('Import logs data from TC');
    const allLogData: Log[] = [];
    const importIssues: TestResultsUploadIssueDto[] = [];
    for (const group of testGroups) {
      const rows = await this.fetchGroupReport(context, group, 'log');
      allLogData.push(...rows);
    }

    try {
      const { bookletLogs, unitLogs } = this.separateLogsByType(allLogData);
      const filename = `Testcenter:${tcWorkspace}:${testGroups}`;

      const persons = await Promise.all(
        (await this.personService.createPersonList(
          allLogData,
          audit.workspaceId
        )).map(async p => {
          const personWithBooklets = this.personService.assignBookletLogsToPerson(p, bookletLogs, importIssues, filename);
          const personUnitLogs = this.personService.filterLogRowsForPerson(unitLogs, p);
          this.personService.ensureBookletsForUnitLogs(personWithBooklets, personUnitLogs);
          personWithBooklets.booklets = personWithBooklets.booklets.map(b => this.personService.assignUnitLogsToBooklet(b, personUnitLogs, importIssues, filename)
          );
          return personWithBooklets;
        })
      );

      await this.updateResultImportPhase(workspaceId, importRunId, 'saving-logs');
      const result = await this.personService.processPersonLogs(
        persons,
        unitLogs,
        bookletLogs,
        overwriteExistingLogs,
        audit
      );

      if (result.issues) {
        importIssues.push(...result.issues);
      }
      if (result.success === false) {
        importIssues.push({ level: 'error', category: 'other', message: 'Die Logs wurden nicht vollständig gespeichert. Bereits gespeicherte Antworten bleiben erhalten.' });
      }

      this.logger.log(`Logs import result: ${JSON.stringify(result)}`);
    } catch (error) {
      this.logger.error(
        `Error processing consolidated log data: ${getErrorMessage(error)}`
      );
      throw error;
    }

    return importIssues;
  }

  private separateLogsByType(logData: Log[]): {
    bookletLogs: Log[];
    unitLogs: Log[];
  } {
    return logData.reduce(
      (acc, row) => {
        row.unitname === '' ?
          acc.bookletLogs.push(row) :
          acc.unitLogs.push(row);
        return acc;
      },
      { bookletLogs: [] as Log[], unitLogs: [] as Log[] }
    );
  }

  private importProgressKey(workspaceId: string, importRunId: string): string {
    return `testcenter_import_progress:${workspaceId}:${importRunId}`;
  }

  private createInitialProgress(
    importRunId: string,
    groups: TestcenterFileGroup[] = []
  ): ImportWorkspaceFilesProgressDto {
    const options = groups.map(
      ({ optionKey, files }) => ({
        optionKey,
        planned: files.length,
        processed: 0,
        uploaded: 0,
        failed: 0,
        status: 'pending' as const
      })
    );

    return {
      importRunId,
      status: 'running',
      totalPlanned: options.reduce((sum, option) => sum + option.planned, 0),
      totalProcessed: 0,
      totalUploaded: 0,
      totalFailed: 0,
      options,
      updatedAt: Date.now()
    };
  }

  private async loadProgress(
    workspaceId: string,
    importRunId?: string
  ): Promise<ImportWorkspaceFilesProgressDto | null> {
    if (!importRunId) return null;
    const run = await this.connection.getRepository(TestcenterImportRun).findOneBy({
      workspace_id: Number(workspaceId), import_run_id: importRunId
    });
    if (run?.progress.result && run.progress.status !== 'running') return run.progress;
    const cached = await this.cacheService.get<ImportWorkspaceFilesProgressDto>(
      this.importProgressKey(workspaceId, importRunId)
    );
    if (cached?.result && cached.status !== 'running') return cached;
    return run?.progress || cached;
  }

  private async saveResultImportProgress(workspaceId: string, importRunId: string, progress: ImportWorkspaceFilesProgressDto): Promise<void> {
    progress.updatedAt = Date.now();
    const updated = await this.connection.getRepository(TestcenterImportRun).update({
      workspace_id: Number(workspaceId), import_run_id: importRunId
    }, { progress });
    if (updated.affected !== 1) throw new Error('Der gespeicherte Importlauf wurde nicht gefunden.');
  }

  private async cacheResultImportProgress(workspaceId: string, importRunId: string, progress: ImportWorkspaceFilesProgressDto): Promise<void> {
    const cached = await this.cacheService.set(this.importProgressKey(workspaceId, importRunId), progress, 3600);
    if (!cached) this.logger.warn(`Testcenter import ${importRunId}: progress cache unavailable; using durable run status`);
  }

  private async publishFileProgress(
    workspaceId: string,
    progress: ImportWorkspaceFilesProgressDto
  ): Promise<void> {
    const key = this.importProgressKey(workspaceId, progress.importRunId);
    const snapshot = { ...progress, updatedAt: Date.now() };
    // Later snapshots include missed updates. Only the final one needs a retry.
    const attempts = progress.status === 'running' ? 1 : 2;
    let reason = 'cache unavailable';
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        if (await this.cacheService.set(key, snapshot, 3600)) return;
      } catch (error) {
        reason = getErrorMessage(error);
      }
    }
    this.logger.warn(`Could not publish Testcenter file progress ${progress.importRunId}: ${reason}`);
  }

  async getImportWorkspaceFilesProgress(
    workspaceId: string,
    importRunId: string
  ): Promise<ImportWorkspaceFilesProgressDto> {
    const progress = await this.loadProgress(workspaceId, importRunId);
    return progress ?? { ...this.createInitialProgress(importRunId), status: 'unknown' };
  }

  private async setCurrentFileProgress(
    workspaceId: string,
    progress: ImportWorkspaceFilesProgressDto | undefined,
    optionKey: ImportWorkspaceOptionKey,
    fileName: string
  ): Promise<void> {
    if (!progress) return;

    progress.currentOption = optionKey;
    progress.currentFile = fileName;
    progress.options = progress.options.map(option => {
      if (option.optionKey !== optionKey) return option;
      return {
        ...option,
        currentFile: fileName,
        status: 'active'
      };
    });
    await this.publishFileProgress(workspaceId, progress);
  }

  private async applyFileResultProgress(
    workspaceId: string,
    progress: ImportWorkspaceFilesProgressDto | undefined,
    optionKey: ImportWorkspaceOptionKey,
    uploadedDelta: number,
    failedDelta: number
  ): Promise<void> {
    if (!progress) return;

    progress.totalProcessed += 1;
    progress.totalUploaded += uploadedDelta;
    progress.totalFailed += failedDelta;

    progress.options = progress.options.map(option => {
      if (option.optionKey !== optionKey) return option;
      const processed = option.processed + 1;
      const updated = {
        ...option,
        processed,
        uploaded: option.uploaded + uploadedDelta,
        failed: option.failed + failedDelta,
        currentFile: undefined
      };
      updated.status =
        processed >= updated.planned ? 'completed' : 'pending';
      return updated;
    });

    progress.currentFile = undefined;
    progress.currentOption = undefined;
    await this.publishFileProgress(workspaceId, progress);
  }

  private async importFiles(context: WorkspaceImport) {
    const {
      workspaceId, tcWorkspace, server, url, authToken, importOptions, overwriteFileIds, importRunId
    } = context;
    // This serial file loop owns the counts. Progress polling must never gate a file write.
    let progress: ImportWorkspaceFilesProgressDto | undefined;
    const filesEndpoint = `${await this.testcenterBaseUrl(server, url)}/api/workspace/${tcWorkspace}/files`;
    try {
      const { data } = await this.httpService.axiosRef.get<ServerFilesResponse>(filesEndpoint, {
        httpsAgent: agent,
        timeout: TESTCENTER_REQUEST_TIMEOUT_MS,
        maxRedirects: 0,
        headers: this.createHeaders(authToken)
      });
      const { groups, counts } = planTestcenterFiles(data, importOptions, overwriteFileIds);
      if (importRunId) {
        progress = this.createInitialProgress(importRunId, groups);
        await this.publishFileProgress(workspaceId, progress);
      }

      const results = new TestcenterFileResults();
      for (const { optionKey, files } of groups) {
        for (const file of files) {
          await this.setCurrentFileProgress(workspaceId, progress, optionKey, file.name);
          const outcome = await this.importSingleFile(file, context);
          const { uploaded, failed } = results.add(file, outcome);
          await this.applyFileResultProgress(workspaceId, progress, optionKey, uploaded, failed);
        }
      }
      await this.finishFileProgress(workspaceId, progress);
      const uploadResult = results.summary();
      return {
        ...counts, success: uploadResult.uploaded > 0, testFiles: uploadResult.uploaded, uploadResult
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error('Error fetching Testcenter files');
      if (!progress && importRunId) progress = this.createInitialProgress(importRunId);
      await this.finishFileProgress(workspaceId, progress, reason);
      const uploadResult: TestFilesUploadResultDto = {
        total: 0,
        uploaded: 0,
        failed: 0,
        uploadedFiles: [],
        failedFiles: [{ filename: 'Testcenter import', reason }]
      };
      return {
        success: false,
        testFiles: 0,
        filesPlayer: 0,
        filesUnits: 0,
        filesDefinitions: 0,
        filesCodings: 0,
        filesBooklets: 0,
        filesTestTakers: 0,
        filesMetadata: 0,
        uploadResult
      };
    }
  }

  private async importSingleFile(
    file: TestcenterFile,
    context: WorkspaceImport
  ): Promise<TestFilesUploadResultDto> {
    try {
      const {
        server, tcWorkspace, authToken, url, workspaceId, overwriteFileIds
      } = context;
      const fetched = await this.getFile(file, server, tcWorkspace, authToken, url);
      return await this.workspaceFilesService.testCenterImport([{
        filename: fetched.name,
        file_id: fetched.id,
        file_type: fetched.type,
        file_size: fetched.size,
        workspace_id: workspaceId,
        data: fetched.data
      }], overwriteFileIds);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Failed to fetch file';
      return {
        total: 1, uploaded: 0, failed: 1, failedFiles: [{ filename: file.name, reason }]
      };
    }
  }

  private async finishFileProgress(
    workspaceId: string,
    progress: ImportWorkspaceFilesProgressDto | undefined,
    error?: string
  ): Promise<void> {
    if (!progress) return;
    progress.currentFile = undefined;
    progress.currentOption = undefined;
    if (error !== undefined) {
      progress.status = 'failed';
      progress.error = error;
    } else {
      progress.status = 'completed';
      progress.options = progress.options.map(option => ({
        ...option,
        currentFile: undefined,
        status: option.processed >= option.planned ? 'completed' : option.status
      }));
    }
    await this.publishFileProgress(workspaceId, progress);
  }

  async importWorkspaceFiles(
    workspace_id: string,
    tc_workspace: string,
    server: string,
    url: string,
    authToken: string,
    importOptions: ImportOptions,
    groups: string | string[],
    overwriteExistingLogs: boolean = true,
    overwriteFileIds?: string[],
    importRunId?: string,
    responseOverwriteMode: TestResultsOverwriteMode = 'skip',
    actorUserId?: number
  ): Promise<Result> {
    const testGroups = typeof groups === 'string' ? groups.split(',') : groups;
    const audit: TestResultsImportAuditContext = {
      workspaceId: Number(workspace_id),
      actorUserId,
      actorType: actorUserId ? 'user' : 'system',
      correlationId: importRunId,
      source: 'testcenter'
    };
    const context: WorkspaceImport = {
      workspaceId: workspace_id,
      tcWorkspace: tc_workspace,
      server,
      url,
      authToken,
      importOptions,
      testGroups,
      overwriteExistingLogs,
      overwriteFileIds,
      importRunId,
      responseOverwriteMode,
      audit
    };
    if (importOptions.responses !== 'true' && importOptions.logs !== 'true') {
      return this.executeWorkspaceImport(context);
    }
    const cached = await this.loadProgress(workspace_id, importRunId);
    if (cached?.result && cached.status !== 'running') return cached.result;

    return withWorkspaceTestcenterImportLock(this.connection, Number(workspace_id), async () => {
      // Check again after acquiring the cross-process lock to avoid replaying a finished run.
      const previous = await this.loadProgress(workspace_id, importRunId);
      if (previous?.result && previous.status !== 'running') return previous.result;
      if (previous?.status === 'running') {
        throw new ConflictException({
          message: 'Für diese Lauf-ID liegt noch kein bestätigter Abschluss vor. Prüfen Sie den Status; starten Sie den Import nicht erneut.'
        });
      }
      let progress: ImportWorkspaceFilesProgressDto | undefined;
      if (importRunId) {
        const now = Date.now();
        progress = {
          importRunId,
          status: 'running',
          totalPlanned: 1,
          totalProcessed: 0,
          totalUploaded: 0,
          totalFailed: 0,
          options: [],
          startedAt: now,
          updatedAt: now,
          phaseStartedAt: now,
          currentGroup: testGroups.join(',')
        };
        try {
          await this.connection.getRepository(TestcenterImportRun).insert({
            workspace_id: Number(workspace_id), import_run_id: importRunId, progress
          });
        } catch (error) {
          this.logger.error(`Could not register Testcenter import ${importRunId}: ${getErrorMessage(error)}`);
          throw new ServiceUnavailableException({
            importNotStarted: true,
            message: 'Der Importstatus kann nicht gespeichert werden. Es wurden keine Testdaten importiert.'
          });
        }
        await this.cacheResultImportProgress(workspace_id, importRunId, progress);
      }
      const result = await this.executeWorkspaceImport(context);
      if (importRunId && progress) await this.finishResultImport(workspace_id, importRunId, result, progress);
      return result;
    }).catch(error => {
      if (error instanceof WorkspaceTestcenterImportBusyError) {
        throw new ConflictException({ importNotStarted: true, message: error.message });
      }
      throw error;
    });
  }

  private async updateResultImportPhase(workspaceId: string, importRunId: string | undefined, phase: TestcenterImportPhase): Promise<void> {
    if (!importRunId) return;
    try {
      const progress = await this.loadProgress(workspaceId, importRunId);
      if (!progress) return;
      progress.phase = phase;
      progress.phaseStartedAt = Date.now();
      await this.saveResultImportProgress(workspaceId, importRunId, progress);
      await this.cacheResultImportProgress(workspaceId, importRunId, progress);
      this.logger.log(`Testcenter import ${importRunId}, workspace ${workspaceId}: ${phase}`);
    } catch (error) {
      this.logger.warn(`Could not update Testcenter import ${importRunId} phase: ${getErrorMessage(error)}`);
    }
  }

  private async recordImportSummary(audit: TestResultsImportAuditContext, result: Result): Promise<void> {
    try {
      await this.connection.transaction(manager => JournalService.recordEventInTransaction(manager, {
        workspaceId: audit.workspaceId,
        actorUserId: audit.actorUserId,
        actorType: audit.actorType,
        correlationId: audit.correlationId,
        eventType: 'TEST_RESULTS_IMPORTED',
        entityType: 'workspace',
        entityId: audit.workspaceId,
        result: result.success ? 'success' : 'failure',
        summary: 'Testcenter import finished',
        details: { source: audit.source, phase: 'summary', issueCount: result.issues?.length || 0 }
      }));
    } catch (error) {
      this.logger.warn(`Could not record Testcenter import summary: ${getErrorMessage(error)}`);
      appendIssues(result, [{ level: 'warning', category: 'other', message: 'Import summary could not be recorded in the audit journal.' }]);
    }
  }

  private async completeResultStep(
    result: Result, step: 'responses' | 'logs', issues: TestResultsUploadIssueDto[], workspaceId: number
  ): Promise<void> {
    appendIssues(result, issues);
    if (issues.some(issue => issue.level === 'error')) {
      throw new Error(step === 'responses' ?
        'Antworten wurden nicht vollständig importiert. Die betroffene Gruppe kann bereits Teildaten enthalten.' :
        'Logs wurden nicht vollständig importiert. Bereits gespeicherte Antworten bleiben erhalten.');
    }
    result.completedSteps?.push(step);
    try {
      if (step === 'responses') {
        const stats = await this.personService.getImportStatistics(workspaceId);
        result.persons = stats.persons || 0;
        result.booklets = stats.booklets || 0;
        result.units = stats.units || 0;
      } else {
        Object.assign(result, await this.personService.getLogCoverageStats(workspaceId));
      }
    } catch (error) {
      this.logger.warn(`Could not get ${step} import statistics: ${getErrorMessage(error)}`);
    }
  }

  private async executeWorkspaceImport(context: WorkspaceImport): Promise<Result> {
    const {
      workspaceId, tcWorkspace, importOptions, testGroups, importRunId, audit
    } = context;
    const { responses, logs } = importOptions;
    const importsResults = responses === 'true' || logs === 'true';
    const result: Result = {
      success: false,
      testFiles: 0,
      responses: 0,
      logs: 0,
      booklets: 0,
      units: 0,
      persons: 0,
      importedGroups: [],
      completedSteps: []
    };

    try {
      if (responses === 'true') {
        // This field counts requested reports, even if a later batch fails.
        result.responses = 1;
        const issues = await this.importResponses(context);
        await this.completeResultStep(result, 'responses', issues, audit.workspaceId);
      }
      if (logs === 'true') {
        const issues = await this.importLogs(context);
        result.logs = 1;
        await this.completeResultStep(result, 'logs', issues, audit.workspaceId);
      }

      const shouldImportFiles = this.shouldImportFiles(importOptions);
      if (shouldImportFiles) {
        const { uploadResult, ...counts } = await this.importFiles(context);
        Object.assign(result, counts, { testFilesUploadResult: uploadResult });
        appendIssues(result, uploadResult.issues);
      }

      if (responses === 'true') {
        await this.updateResultImportPhase(workspaceId, importRunId, 'finalizing');
        await this.attachCodingFreshnessSummary(audit.workspaceId, result);
      }
      if (importsResults) {
        await this.invalidateWorkspaceOverviewCache(workspaceId, result);
      }
      result.success = !result.issues?.some(issue => issue.level === 'error') &&
        (!shouldImportFiles || result.success);
      if (result.success) result.importedGroups = testGroups.map(g => g.trim()).filter(Boolean);
      return result;
    } catch (error) {
      this.logger.error(
        `Error during importWorkspaceFiles for workspace ${workspaceId}, tcWorkspace ${tcWorkspace}: ${
          getErrorMessage(error) || error
        }`
      );
      appendIssues(result, [{ level: 'error', category: 'other', message: getErrorMessage(error) || 'Testcenter-Import fehlgeschlagen.' }]);
      result.success = false;
      if (importsResults) {
        await this.invalidateWorkspaceOverviewCache(workspaceId, result);
      } else if (importRunId) {
        await this.finishFileProgress(workspaceId, this.createInitialProgress(importRunId), getErrorMessage(error));
      }
      return result;
    } finally {
      if (importsResults) await this.recordImportSummary(audit, result);
    }
  }

  private async finishResultImport(workspaceId: string, importRunId: string, result: Result, initialProgress: ImportWorkspaceFilesProgressDto): Promise<void> {
    let progress = initialProgress;
    try {
      progress = await this.loadProgress(workspaceId, importRunId) || initialProgress;
    } catch (error) {
      this.logger.warn(`Could not read Testcenter import ${importRunId} before finalizing: ${getErrorMessage(error)}`);
    }
    progress.status = result.success ? 'completed' : 'failed';
    progress.totalProcessed = 1;
    progress.totalUploaded = result.success ? 1 : 0;
    progress.totalFailed = result.success ? 0 : 1;
    progress.error = result.issues?.find(issue => issue.level === 'error')?.message;
    // Keep reconnect results compact; coverage details describe the whole workspace.
    progress.result = { ...result, bookletDetails: undefined, unitDetails: undefined };
    let persisted = false;
    for (let attempt = 0; attempt < 3 && !persisted; attempt += 1) {
      try {
        await this.saveResultImportProgress(workspaceId, importRunId, progress);
        persisted = true;
      } catch (error) {
        this.logger.error(`Could not store Testcenter import ${importRunId} outcome (attempt ${attempt + 1}): ${getErrorMessage(error)}`);
        if (attempt < 2) await new Promise(resolve => { setTimeout(resolve, 100); });
      }
    }
    if (!persisted) {
      result.issues = [...(result.issues || []), {
        level: 'warning',
        category: 'other',
        message: 'Das Importergebnis konnte nicht dauerhaft gespeichert werden. Bereits importierte Daten bleiben erhalten. Starten Sie diesen Lauf nicht erneut; prüfen Sie den Status oder wenden Sie sich mit der Lauf-ID an die Administration.'
      }];
      progress.result = { ...result, bookletDetails: undefined, unitDetails: undefined };
    }
    await this.cacheResultImportProgress(workspaceId, importRunId, progress);
    this.logger.log(`Testcenter import ${importRunId}: ${progress.status}, outcome persisted: ${persisted}, elapsed ${Date.now() - (progress.startedAt || Date.now())} ms`);
  }

  private async invalidateWorkspaceOverviewCache(
    workspaceId: string,
    result: Result
  ): Promise<void> {
    try {
      await this.workspaceTestResultsService.invalidateWorkspaceStatsCache(
        Number(workspaceId)
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not invalidate workspace overview cache after Testcenter import: ${detail}`);
      if (!result.issues) result.issues = [];
      result.issues.push({
        level: 'warning',
        category: 'other',
        message:
          'Der Testcenter-Import wurde verarbeitet, aber der Übersichtscache konnte nicht zuverlässig aktualisiert werden. Die Übersicht kann sich nach Aktualisierung noch ändern.'
      });
    }
  }

  private async invalidateCodingCachesAfterResponsesImport(
    workspaceId: number,
    issues: TestResultsUploadIssueDto[]
  ): Promise<void> {
    try {
      await invalidateResponseCaches(workspaceId, this.workspaceTestResultsService, this.codingAnalysisService);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not invalidate coding caches after Testcenter response import: ${detail}`);
      issues.push({
        level: 'warning',
        category: 'other',
        message:
          'Der Testcenter-Import wurde verarbeitet, aber Kodierstatistiken, Antwort-Analyse oder verfügbare Fälle konnten nicht zuverlässig aktualisiert werden. Die Werte können sich nach Aktualisierung noch ändern.'
      });
    }
  }

  private async updateCodingFreshnessAfterResponseImport(
    workspaceId: number,
    mutationSummary: TestResultsMutationSummary,
    issues: TestResultsUploadIssueDto[]
  ): Promise<void> {
    if (!this.codingFreshnessService || !Number.isFinite(workspaceId) || workspaceId <= 0) {
      return;
    }

    const addedUnitIds = this.uniquePositiveIds(mutationSummary.addedUnitIds);
    const changedUnitIds = this.uniquePositiveIds(mutationSummary.changedUnitIds);
    const addedResponseIds = this.uniquePositiveIds(mutationSummary.addedResponseIds || []);
    if (addedUnitIds.length === 0 && changedUnitIds.length === 0 && addedResponseIds.length === 0) {
      return;
    }

    try {
      await updateResponseFreshness(workspaceId, {
        ...mutationSummary, addedUnitIds, changedUnitIds, addedResponseIds
      }, this.codingFreshnessService);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not update coding freshness after Testcenter import: ${detail}`);
      issues.push({
        level: 'warning',
        category: 'other',
        message:
          'Der Testcenter-Import wurde verarbeitet, aber der Kodierungsstatus konnte nicht zuverlässig aktualisiert werden.'
      });
    }
  }

  private async attachCodingFreshnessSummary(
    workspaceId: number,
    result: Result
  ): Promise<void> {
    if (!this.codingFreshnessService || !Number.isFinite(workspaceId) || workspaceId <= 0) {
      return;
    }

    try {
      result.codingFreshness = await this.codingFreshnessService.getSummary(workspaceId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not load coding freshness after Testcenter import: ${detail}`);
      if (!result.issues) result.issues = [];
      result.issues.push({
        level: 'warning',
        category: 'other',
        message:
          'Der Testcenter-Import wurde verarbeitet, aber der Kodierungsstatus konnte nicht geladen werden.'
      });
    }
  }

  private uniquePositiveIds(ids: number[]): number[] {
    return Array.from(
      new Set(
        (ids || [])
          .map(id => Number(id))
          .filter(id => Number.isInteger(id) && id > 0)
      )
    );
  }

  private shouldImportFiles(importOptions: ImportOptions): boolean {
    const {
      definitions, player, units, codings, testTakers, booklets, metadata
    } =
      importOptions;
    return (
      definitions === 'true' ||
      player === 'true' ||
      units === 'true' ||
      codings === 'true' ||
      testTakers === 'true' ||
      booklets === 'true' ||
      metadata === 'true'
    );
  }

  async getFile(
    file: TestcenterFile,
    server: string,
    tcWorkspace: string,
    authToken: string,
    url?: string
  ): Promise<{
    data: TestcenterFile;
    name: string;
    type: string;
    size: number;
    id: string;
  }> {
    const headersRequest = this.createHeaders(authToken);
    const requestUrl = await this.buildFileRequestUrl(file, server, tcWorkspace, url);

    try {
      const response = await this.httpService.axiosRef.get<TestcenterFile>(requestUrl, {
        httpsAgent: agent,
        timeout: TESTCENTER_REQUEST_TIMEOUT_MS,
        maxRedirects: 0,
        headers: headersRequest
      });

      return {
        data: response.data,
        name: file.name,
        type: file.type,
        size: file.size,
        id: file.id
      };
    } catch (error) {
      this.logger.error(`Failed to fetch file: ${file.name} ${error}`);
      throw new Error('Unable to fetch the file from server.');
    }
  }

  private async finalizeResponseImport(workspaceId: number, summary: TestResultsMutationSummary, issues: TestResultsUploadIssueDto[]): Promise<void> {
    const mutated = hasResponseChanges(summary);
    try {
      await this.updateCodingFreshnessAfterResponseImport(workspaceId, summary, issues);
    } finally {
      if (mutated) await this.invalidateCodingCachesAfterResponsesImport(workspaceId, issues);
    }
  }

  private async testcenterBaseUrl(server: string, url?: string): Promise<string> {
    return this.instances ? this.instances.resolve(server, url) :
      resolveTestcenterBaseUrl(server, url, this.configService?.get<string>('TESTCENTER_ALLOWED_URLS'));
  }

  private async buildFileRequestUrl(
    file: TestcenterFile,
    server: string,
    tcWorkspace: string,
    url?: string
  ): Promise<string> {
    return `${await this.testcenterBaseUrl(server, url)}/api/workspace/${tcWorkspace}/file/${file.type}/${file.name}`;
  }
}
