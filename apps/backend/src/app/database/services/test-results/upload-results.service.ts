import {
  Injectable, Logger, Inject, Optional
} from '@nestjs/common';
import 'multer';
import * as csv from 'fast-csv';
import { Readable } from 'stream';
import * as fs from 'fs';
import { open, unlink } from 'fs/promises';
import { Job } from 'bullmq';
import { DataSource } from 'typeorm';
import { requireJobId } from '../../../job-queue/job-queue.util';
import { getErrorMessage, toError } from '../../../utils/error.util';
import { UploadSummary } from './upload-summary';
import { FileIo } from '../../../admin/workspace/file-io.interface';
import { Log, Person, Response } from '../shared';
import { PersonService } from './person.service';
import { UploadProgress } from './upload-progress';
import {
  TestResultsUploadIssueDto,
  TestResultsUploadResultDto,
  TestResultsUploadStatsDto
} from '../../../../../../../api-dto/files/test-results-upload-result.dto';
import { TestResultsUploadJobDto } from '../../../../../../../api-dto/files/test-results-upload-job.dto';
import { JobQueueService, TestResultsUploadJobData, UploadQueueOptions } from '../../../job-queue/job-queue.service';
import { WorkspaceTestResultsService } from './workspace-test-results.service';
import { CodingFreshnessService } from '../coding/coding-freshness.service';
import { CodingAnalysisService } from '../coding/coding-analysis.service';
import { withWorkspaceTestResultsMutationLock } from '../shared/workspace-test-results-lock.util';
import { JournalService } from '../shared/journal.service';

type PersonWithoutBooklets = Omit<Person, 'booklets'>;

@Injectable()
export class UploadResultsService {
  private readonly logger = new Logger(UploadResultsService.name);
  person: PersonWithoutBooklets[] = [];
  constructor(
    private readonly personService: PersonService,
    @Inject(JobQueueService)
    private readonly jobQueueService: JobQueueService,
    private readonly workspaceTestResultsService: WorkspaceTestResultsService,
    private readonly connection: DataSource,
    @Optional()
    private readonly codingFreshnessService?: CodingFreshnessService,
    @Optional()
    private readonly codingAnalysisService?: CodingAnalysisService
  ) {
  }

  private emptyUploadStats(): TestResultsUploadStatsDto {
    return {
      testPersons: 0,
      testGroups: 0,
      uniqueBooklets: 0,
      uniqueUnits: 0,
      uniqueResponses: 0
    };
  }

  private async readWorkspaceUploadStats(
    workspaceId: number,
    phase: 'before' | 'after',
    issues: TestResultsUploadIssueDto[]
  ): Promise<{ stats: TestResultsUploadStatsDto; failed: boolean }> {
    try {
      return {
        stats: await this.personService.getWorkspaceUploadStats(workspaceId),
        failed: false
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not read upload stats ${phase} import: ${detail}`);
      issues.push({
        level: 'warning',
        category: 'other',
        message:
          'Die Datenbankstatistik konnte nicht zuverlässig gelesen werden. Die Übersicht kann sich nach Aktualisierung noch ändern.'
      });

      return {
        stats: this.emptyUploadStats(),
        failed: true
      };
    }
  }

  private async invalidateWorkspaceOverviewCache(
    workspaceId: number,
    issues: TestResultsUploadIssueDto[]
  ): Promise<boolean> {
    try {
      await this.workspaceTestResultsService.invalidateWorkspaceStatsCache(workspaceId);
      return false;
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not invalidate workspace overview cache after import: ${detail}`);
      issues.push({
        level: 'warning',
        category: 'other',
        message:
          'Die Ergebnisdaten wurden verarbeitet, aber der Übersichtscache konnte nicht zuverlässig aktualisiert werden. Die Übersicht kann sich nach Aktualisierung noch ändern.'
      });
      return true;
    }
  }

  private async invalidateCodingCachesAfterResponsesImport(
    workspaceId: number,
    issues: TestResultsUploadIssueDto[]
  ): Promise<void> {
    try {
      await Promise.all([
        this.codingAnalysisService?.invalidateCache(workspaceId),
        this.workspaceTestResultsService.invalidateCodingStatisticsCache(workspaceId),
        this.workspaceTestResultsService.invalidateCodingAvailabilityCache(workspaceId)
      ]);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Could not invalidate coding caches after responses import: ${detail}`);
      issues.push({
        level: 'warning',
        category: 'other',
        message:
          'Die Ergebnisdaten wurden verarbeitet, aber Kodierstatistiken, Antwort-Analyse oder verfügbare Fälle konnten nicht zuverlässig aktualisiert werden. Die Werte können sich nach Aktualisierung noch ändern.'
      });
    }
  }

  private responseImportMutatedTestResults(mutationSummary: {
    addedUnitIds?: number[];
    changedUnitIds?: number[];
    addedResponseIds?: number[];
    addedResponseCount?: number;
    changedResponseCount?: number;
    savedResponseCount?: number;
  }): boolean {
    return (mutationSummary.addedUnitIds?.length || 0) > 0 ||
      (mutationSummary.changedUnitIds?.length || 0) > 0 ||
      (mutationSummary.addedResponseIds?.length || 0) > 0 ||
      (mutationSummary.addedResponseCount || 0) > 0 ||
      (mutationSummary.changedResponseCount || 0) > 0 ||
      (mutationSummary.savedResponseCount || 0) > 0;
  }

  private normalizeCsvHeader(header: string): string {
    return String(header || '').replace(/^\uFEFF/, '').trim();
  }

  private expectedCsvHeaders(resultType: 'logs' | 'responses'): string[] {
    return resultType === 'logs' ?
      ['groupname', 'loginname', 'code', 'bookletname', 'unitname', 'timestamp', 'logentry'] :
      ['groupname', 'loginname', 'code', 'bookletname', 'unitname', 'responses', 'laststate'];
  }

  private validateCsvHeaders(
    headers: string[],
    resultType: 'logs' | 'responses',
    fileName: string,
    issues: TestResultsUploadIssueDto[]
  ): boolean {
    const normalizedHeaders = new Set(headers.map(header => this.normalizeCsvHeader(header)));
    const missingHeaders = this.expectedCsvHeaders(resultType)
      .filter(header => !normalizedHeaders.has(header));

    if (missingHeaders.length === 0) {
      return true;
    }

    issues.push({
      level: 'error',
      category: 'csv_columns',
      fileName,
      message: `Missing required CSV column(s): ${missingHeaders.join(', ')}`
    });

    return false;
  }

  private filterImportedPersons(
    persons: Person[],
    scope: 'person' | 'workspace' | 'group' | 'booklet' | 'unit' | 'response',
    filters?: { groupName?: string; bookletName?: string; unitNameOrAlias?: string; variableId?: string; subform?: string }
  ): Person[] {
    if (!Array.isArray(persons) || persons.length === 0) {
      return [];
    }

    const groupName = (filters?.groupName || '').trim();
    const bookletName = (filters?.bookletName || '').trim();
    const unitNameOrAlias = (filters?.unitNameOrAlias || '').trim();
    const variableId = (filters?.variableId || '').trim();
    const subform = (filters?.subform || '').trim();

    let filtered = persons;

    if (scope === 'group') {
      if (!groupName) {
        return [];
      }
      filtered = filtered.filter(p => (p.group || '') === groupName);
    }

    if (scope === 'booklet' || scope === 'unit' || scope === 'response') {
      if (scope === 'booklet' && !bookletName) return [];
      if (scope === 'unit' && !unitNameOrAlias) return [];
      if (scope === 'response' && (!variableId || subform === undefined)) return [];

      filtered = filtered.map(p => ({
        ...p,
        booklets: (p.booklets || [])
          .filter(b => {
            if (scope === 'booklet') {
              return (b.id || '') === bookletName;
            }
            return true;
          })
          .map(b => ({
            ...b,
            units: (b.units || [])
              .filter(u => {
                if (scope === 'unit') {
                  return (u.id || '') === unitNameOrAlias || (u.alias || '') === unitNameOrAlias;
                }
                return true;
              })
              .map(u => {
                if (scope !== 'response') {
                  return u;
                }
                return {
                  ...u,
                  subforms: (u.subforms || []).map(sf => {
                    if ((sf.id || '') !== subform) {
                      return { ...sf, responses: [] };
                    }
                    return {
                      ...sf,
                      responses: (sf.responses || []).filter(r => (r.id || '') === variableId)
                    };
                  })
                };
              })
          }))
      }));

      // Clean empty structures
      filtered = filtered
        .map(p => ({
          ...p,
          booklets: (p.booklets || [])
            .map(b => ({
              ...b,
              units: (b.units || []).filter(u => {
                if (scope !== 'response') return true;
                return (u.subforms || []).some(sf => (sf.responses || []).length > 0);
              })
            }))
            .filter(b => (b.units || []).length > 0)
        }))
        .filter(p => (p.booklets || []).length > 0);
    }

    return filtered;
  }

  async processUpload(
    job: Job<TestResultsUploadJobData>
  ): Promise<TestResultsUploadResultDto> {
    const { workspaceId, file } = job.data;
    const summary = new UploadSummary(job.data);
    const { issues } = summary;
    this.logger.log(`Processing upload job ${job.id} for workspace ${workspaceId}, file: ${file.originalname}`);

    const beforeStats = await this.readWorkspaceUploadStats(workspaceId, 'before', issues);
    const before = beforeStats.stats;
    let overviewPending = beforeStats.failed;
    const progress = new UploadProgress(async update => {
      try {
        await job.updateProgress(update);
      } catch (error) {
        this.logger.warn(`Failed to update upload progress: ${getErrorMessage(error)}`);
      }
    });
    try {
      await this.importCsv(job, summary, progress);
    } catch (e) {
      this.logger.error(`Error processing file ${file.originalname}: ${getErrorMessage(e)}`);
      issues.push({ level: 'error', message: `Processing error: ${getErrorMessage(e)}`, fileName: file.originalname });
    }

    await progress.setPhase('processing');

    await this.recordUpload(job, summary);
    overviewPending = overviewPending ||
      await this.invalidateWorkspaceOverviewCache(workspaceId, issues);

    const afterStats = await this.readWorkspaceUploadStats(workspaceId, 'after', issues);
    const after = afterStats.stats;
    overviewPending = overviewPending || afterStats.failed;
    return summary.result(before, after, overviewPending);
  }

  private async importCsv(job: Job<TestResultsUploadJobData>, summary: UploadSummary, progress: UploadProgress): Promise<void> {
    const { file, resultType } = job.data;
    const validMimeTypes = [
      'text/csv',
      'application/csv',
      'application/vnd.ms-excel',
      'text/plain',
      'text/x-csv',
      'application/x-csv',
      'text/comma-separated-values',
      'text/x-comma-separated-values'
    ];

    if (!validMimeTypes.includes(file.mimetype)) {
      summary.issues.push({ level: 'error', message: `Invalid mime type: ${file.mimetype}`, fileName: file.originalname });
      return;
    }
    if (!file.path) throw new Error('File path missing in job data');
    this.logger.log(`Reading from file: ${file.path}`);
    await progress.setPhase('reading');
    const quotedLogCsv = resultType === 'logs' && await this.hasQuotedLogHeader(file.path);
    const fileStream = fs.createReadStream(file.path);
    progress.track(fileStream, file.size);
    if (resultType === 'logs') {
      await this.handleCsvStream<Log>(
        fileStream, resultType, summary.issues, file.originalname, progress, rows => this.importLogs(job, summary, rows), quotedLogCsv
      );
    } else {
      await this.importResponses(job, summary, fileStream, progress);
    }
    try {
      if (fs.existsSync(file.path)) {
        await unlink(file.path);
      }
    } catch (e) {
      this.logger.warn(`Failed to delete temp file ${file.path}: ${getErrorMessage(e)}`);
    }
  }

  private async hasQuotedLogHeader(filePath: string): Promise<boolean> {
    // Source19 quotes every header and cell; legacy local exports use
    // unquoted headers and allow raw quote characters inside log data.
    // Inspect only a bounded prefix, retaining streaming for large files.
    const handle = await open(filePath, 'r');
    try {
      const prefix = Buffer.alloc(256);
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      return prefix.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '').trimStart()
        .startsWith('"');
    } finally {
      await handle.close();
    }
  }

  private async importLogs(job: Job<TestResultsUploadJobData>, summary: UploadSummary, rowData: Log[]): Promise<void> {
    const { workspaceId, file, overwriteExisting } = job.data;
    const { issues, counts } = summary;
    summary.recordLogs(rowData);
    const { bookletLogs, unitLogs } = rowData.reduce(
      (acc, row) => {
        row.unitname === '' ? acc.bookletLogs.push(row) : acc.unitLogs.push(row);
        return acc;
      },
      { bookletLogs: [] as Log[], unitLogs: [] as Log[] }
    );
    const personList = (await this.personService.createPersonList(rowData, workspaceId)).map(p => {
      const pWithBooklets = this.personService.assignBookletLogsToPerson(p, bookletLogs, issues, file.originalname);
      const personUnitLogs = this.personService.filterLogRowsForPerson(unitLogs, p);
      this.personService.ensureBookletsForUnitLogs(pWithBooklets, personUnitLogs);
      pWithBooklets.booklets = pWithBooklets.booklets.map(b => this.personService.assignUnitLogsToBooklet(b, personUnitLogs, issues, file.originalname)
      );
      return pWithBooklets;
    });
    const result = await this.personService.processPersonLogs(personList, unitLogs, bookletLogs, overwriteExisting, {
      workspaceId, actorUserId: job.data.requestedByUserId, actorType: 'job', jobId: job.id, source: 'upload'
    });
    counts.savedLogs += result.totalLogsSaved || 0;
    counts.skippedLogs += result.totalLogsSkipped || 0;
    if (result.issues) {
      issues.push(...result.issues);
    }
  }

  private async importResponses(
    job: Job<TestResultsUploadJobData>, summary: UploadSummary, fileStream: Readable, progress: UploadProgress
  ): Promise<void> {
    const { workspaceId, file } = job.data;
    const { issues } = summary;
    // Keep this flag across batches, including failures after a successful database write.
    const mutation = { changed: false };
    try {
      await this.handleCsvStream<Response>(
        fileStream, 'responses', issues, file.originalname, progress, rows => this.importResponseBatch(job, summary, rows, mutation)
      );
    } finally {
      if (mutation.changed) await this.invalidateCodingCachesAfterResponsesImport(workspaceId, issues);
    }
  }

  private async importResponseBatch(
    job: Job<TestResultsUploadJobData>, summary: UploadSummary, rowData: Response[], mutation: { changed: boolean }
  ): Promise<void> {
    const {
      workspaceId, scope, scopeFilters, overwriteMode
    } = job.data;
    const { issues, counts } = summary;
    summary.recordResponses(rowData);
    const basePersons = await this.personService.createPersonList(rowData, workspaceId);
    const personsWithUnits = await Promise.all(
      basePersons.map(async person => {
        const personWithBooklets = await this.personService.assignBookletsToPerson(person, rowData, issues);
        return this.personService.assignUnitsToBookletAndPerson(personWithBooklets, rowData, issues);
      })
    );

    const filteredPersons = this.filterImportedPersons(personsWithUnits, scope ?? 'workspace', scopeFilters);
    await withWorkspaceTestResultsMutationLock(this.connection, workspaceId, async () => {
      const mutationSummary = await this.personService.processPersonBooklets(
        filteredPersons,
        workspaceId,
        overwriteMode,
        scope === 'workspace' ? 'workspace' : 'person',
        issues,
        {
          workspaceId, actorUserId: job.data.requestedByUserId, actorType: 'job', jobId: job.id, source: 'upload'
        }
      ) || {
        addedUnitIds: [],
        changedUnitIds: [],
        addedResponseIds: [],
        addedResponseCount: 0,
        changedResponseCount: 0
      };
      mutation.changed = mutation.changed ||
        this.responseImportMutatedTestResults(mutationSummary);
      counts.savedResponses += mutationSummary.savedResponseCount || 0;
      counts.deletedResponses += mutationSummary.deletedResponseCount || 0;
      counts.skippedExistingResponses += mutationSummary.skippedExistingResponseCount || 0;
      (mutationSummary.skippedExistingUnitIds || [])
        .forEach(unitId => counts.skippedExistingUnitIds.add(unitId));
      (mutationSummary.addedUnitIds || [])
        .forEach(unitId => counts.addedUnitIds.add(unitId));
      (mutationSummary.changedUnitIds || [])
        .forEach(unitId => counts.changedUnitIds.add(unitId));
      await this.codingFreshnessService?.markUnitsPendingAfterImport(
        workspaceId,
        mutationSummary.addedUnitIds,
        mutationSummary.addedResponseCount
      );
      if ((mutationSummary.addedResponseIds?.length || 0) > 0) {
        await this.codingFreshnessService?.markResponsesPendingAfterImport?.(
          workspaceId,
          mutationSummary.addedResponseIds || []
        );
      }
      await this.codingFreshnessService?.markUnitsStaleAfterResultChange(
        workspaceId,
        mutationSummary.changedUnitIds,
        'RESULT_UPDATED'
      );
    });
  }

  private async recordUpload(job: Job<TestResultsUploadJobData>, summary: UploadSummary): Promise<void> {
    const {
      workspaceId, resultType, overwriteMode, scope
    } = job.data;
    const { issues, counts } = summary;
    try {
      await this.connection.transaction(manager => JournalService.recordEventInTransaction(manager, {
        workspaceId,
        actorUserId: job.data.requestedByUserId,
        actorType: 'job',
        eventType: 'TEST_RESULTS_IMPORTED',
        entityType: 'workspace',
        entityId: workspaceId,
        jobId: job.id,
        result: issues.some(issue => issue.level === 'error') ? 'failure' : 'success',
        summary: 'Test results upload processed',
        details: {
          source: 'upload',
          phase: 'summary',
          resultType,
          overwriteMode,
          scope,
          totalRows: counts.totalRows,
          savedResponses: counts.savedResponses,
          deletedResponses: counts.deletedResponses,
          savedLogs: counts.savedLogs,
          skippedRows: counts.skippedRows
        }
      }));
    } catch (error) {
      this.logger.error(`Could not record upload import summary: ${getErrorMessage(error)}`);
      issues.push({
        level: 'warning',
        category: 'other',
        message: 'Das abschließende Importereignis konnte nicht gespeichert werden. Die verarbeiteten Datenstapel sind separat protokolliert. Starten Sie diesen Lauf nicht erneut.'
      });
    }
  }

  async uploadTestResults(
    workspace_id: number,
    originalFiles: FileIo[],
    resultType: 'logs' | 'responses',
    overwriteExisting: boolean = true,
    personMatchMode?: 'strict' | 'loose',
    overwriteMode: 'skip' | 'merge' | 'replace' = 'skip',
    scope: 'person' | 'workspace' | 'group' | 'booklet' | 'unit' | 'response' = 'person',
    scopeFilters: { groupName?: string; bookletName?: string; unitNameOrAlias?: string; variableId?: string; subform?: string } | undefined = undefined,
    requestedByUserId?: number,
    options: UploadQueueOptions = {}
  ): Promise<TestResultsUploadJobDto[]> {
    if (!Array.isArray(originalFiles) || originalFiles.length === 0) {
      this.logger.error('The uploaded files parameter is not an array or is empty.');
      throw new Error('No files to upload');
    }

    this.logger.log(`Queueing upload jobs for workspace ${workspace_id} (files: ${originalFiles.length})`);

    await this.jobQueueService.assertNoDependencyConflicts('test-results-upload', workspace_id, options.manager);

    const MAX_FILES_LENGTH = 1000;
    if (originalFiles.length > MAX_FILES_LENGTH) {
      this.logger.error(`Too many files to upload: ${originalFiles.length}`);
      throw new Error(`Too many files: ${originalFiles.length}`);
    }

    const files = originalFiles.map(file => {
      const jobFile: TestResultsUploadJobData['file'] = { ...file };
      delete jobFile.buffer;
      return jobFile;
    });
    const jobs = await this.jobQueueService.addUploadJobs({
      workspaceId: workspace_id,
      requestedByUserId,
      resultType,
      overwriteExisting,
      personMatchMode: personMatchMode || 'strict',
      overwriteMode,
      scope,
      scopeFilters
    }, files, options);
    return jobs.map(job => ({ jobId: requireJobId(job) }));
  }

  private normalizeLogCsvValue(value: string, key?: string): string {
    const trimmed = value.trim();
    const normalizedValue = trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') ?
      trimmed
        .substring(1, trimmed.length - 1)
        .replace(/""/g, '"') :
      value;

    return key === 'logentry' ? normalizedValue : normalizedValue.trim();
  }

  private handleCsvStream<T extends object>(
    bufferStream: Readable,
    resultType: 'logs' | 'responses',
    issues: TestResultsUploadIssueDto[],
    fileName: string,
    progress: UploadProgress,
    onDataProcessed: (rowData: T[]) => Promise<void>,
    quotedLogCsv = false
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let batch: T[] = [];
      let headersValid = true;
      const BATCH_SIZE = 500;
      const processInBatches = resultType !== 'logs';
      this.logger.log(
        processInBatches ?
          `Processing CSV stream for ${resultType} with batch size ${BATCH_SIZE}` :
          `Processing CSV stream for ${resultType} in a single file pass`
      );

      const stream = csv.parseStream<T, T>(bufferStream, { headers: true, delimiter: ';', quote: resultType === 'logs' && !quotedLogCsv ? null : '"' })
        .on('headers', (headers: string[]) => {
          headersValid = this.validateCsvHeaders(headers, resultType, fileName, issues);
          if (!headersValid) {
            this.logger.warn(`Skipping CSV import for ${fileName} because required columns are missing.`);
          }
        })
        .transform((row: T) => {
          if (resultType === 'logs' && !quotedLogCsv) {
            const record = row as Record<string, unknown>;
            Object.keys(record).forEach(key => {
              if (typeof record[key] === 'string') {
                record[key] = this.normalizeLogCsvValue(record[key], key);
              }
            });
          }
          return row;
        })
        .on('error', error => {
          this.logger.error(`CSV Parsing Error: ${error.message}`);
          reject(error);
        })
        .on('data', async (row: T) => {
          if (!headersValid) {
            return;
          }
          batch.push(row);
          if (processInBatches && batch.length >= BATCH_SIZE) {
            stream.pause();
            try {
              await progress.setPhase('processing');
              await onDataProcessed(batch);
              batch = [];
              await progress.setPhase('reading');
            } catch (processError) {
              stream.destroy(toError(processError));
              reject(processError);
            }
            stream.resume();
          }
        })
        .on('end', async () => {
          try {
            if (!headersValid) {
              resolve();
              return;
            }
            if (batch.length > 0) {
              await progress.setPhase('processing');
              await onDataProcessed(batch);
            }
            resolve();
          } catch (processError) {
            reject(processError);
          }
        });
    });
  }
}
