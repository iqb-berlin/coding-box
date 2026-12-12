import type { TestResultsUploadJobData } from '../../../job-queue/job-queue.service';
import type { Log, Response } from '../shared';
import { statusStringToNumber } from '../../utils/response-status-converter';
import {
  TestResultsUploadIssueDto,
  TestResultsUploadResultDto,
  TestResultsUploadSummaryDto,
  TestResultsUploadStatsDto
} from '../../../../../../../api-dto/files/test-results-upload-result.dto';

type UploadSummaryAccumulator = {
  totalRows: number;
  responseRows: number;
  logRows: number;
  bookletLogRows: number;
  unitLogRows: number;
  savedResponses: number;
  deletedResponses: number;
  skippedExistingUnitIds: Set<number>;
  skippedExistingResponses: number;
  addedUnitIds: Set<number>;
  changedUnitIds: Set<number>;
  savedLogs: number;
  skippedRows: number;
  skippedLogs: number;
};

type LogRowWarningStats = {
  zeroTimestampRows: number;
};

/** Per-job accounting. The same instance spans every response batch. */
export class UploadSummary {
  readonly issues: TestResultsUploadIssueDto[] = [];
  readonly counts: UploadSummaryAccumulator = {
    totalRows: 0,
    responseRows: 0,
    logRows: 0,
    bookletLogRows: 0,
    unitLogRows: 0,
    savedResponses: 0,
    deletedResponses: 0,
    skippedExistingUnitIds: new Set<number>(),
    skippedExistingResponses: 0,
    addedUnitIds: new Set<number>(),
    changedUnitIds: new Set<number>(),
    savedLogs: 0,
    skippedRows: 0,
    skippedLogs: 0
  };

  private readonly expectedAgg = {
    persons: new Set<string>(),
    groups: new Set<string>(),
    booklets: new Set<string>(),
    units: new Set<string>(),
    responses: new Set<string>()
  };

  private readonly logMetricsAgg = {
    allBooklets: new Set<string>(),
    bookletsWithLogs: new Set<string>(),
    allUnits: new Set<string>(),
    unitsWithLogs: new Set<string>()
  };

  private readonly statusCounts: Record<string, number> = {};

  constructor(private readonly data: TestResultsUploadJobData) {}

  private recordIdentity(row: Log | Response): string {
    const { personMatchMode } = this.data;
    const { expectedAgg } = this;
    const groupname = row.groupname || '';
    const loginname = row.loginname || '';
    const code = row.code || '';
    const bookletname = row.bookletname || '';
    const unitKey = row.unitname || '';

    const personKey = personMatchMode === 'loose' ? `${loginname}@@${code}` : `${groupname}@@${loginname}@@${code}`;
    expectedAgg.persons.add(personKey);
    expectedAgg.groups.add(groupname);
    if (bookletname) {
      expectedAgg.booklets.add(bookletname);
    }
    if (unitKey) {
      expectedAgg.units.add(unitKey);
    }
    return `${personKey}@@${bookletname}@@${unitKey}`;
  }

  recordLogs(rowData: Log[]): void {
    const { file } = this.data;
    const { issues, counts, logMetricsAgg } = this;
    const bookletLogKeys = new Set(
      rowData
        .filter(row => row.unitname === '' && row.bookletname)
        .map(row => this.getLogPersonBookletKey(row))
    );
    const missingBookletLogWarnings = new Set<string>();
    const warningStats: LogRowWarningStats = {
      zeroTimestampRows: 0
    };

    rowData.forEach((row, rowIndex) => {
      this.recordIdentity(row);
      const isBookletLog = row.unitname === '';
      counts.totalRows += 1;
      counts.logRows += 1;
      if (isBookletLog) {
        counts.bookletLogRows += 1;
      } else {
        counts.unitLogRows += 1;
      }

      if (this.addLogRowWarnings(
        row,
        rowIndex,
        file.originalname,
        issues,
        bookletLogKeys,
        missingBookletLogWarnings,
        warningStats
      )) {
        counts.skippedRows += 1;
      }

      if (row.bookletname) {
        logMetricsAgg.allBooklets.add(row.bookletname);
      }
      const unitKey = row.unitname || '';

      if (row.bookletname && row.unitname === '') {
        logMetricsAgg.bookletsWithLogs.add(row.bookletname);
      } else if (row.bookletname && row.unitname) {
        const uKey = `${row.bookletname}@@@${unitKey}`;
        logMetricsAgg.allUnits.add(uKey);
        logMetricsAgg.unitsWithLogs.add(uKey);
      }
    });
    this.addAggregatedLogRowWarnings(file.originalname, issues, warningStats);
  }

  recordResponses(rowData: Response[]): void {
    const { issues, counts } = this;
    const { file } = this.data;
    rowData.forEach((row, rowIndex) => {
      counts.totalRows += 1;
      counts.responseRows += 1;

      const key = this.recordIdentity(row);
      try {
        const chunks = typeof row.responses === 'string' ? JSON.parse(row.responses) : row.responses;
        if (Array.isArray(chunks)) chunks.forEach(chunk => this.recordChunk(chunk, key, rowIndex));
      } catch {
        counts.skippedRows += 1;
        issues.push({
          level: 'warning',
          message: 'Malformed responses JSON',
          fileName: file.originalname,
          rowIndex
        });
      }
    });
  }

  private recordChunk(chunk: unknown, key: string, rowIndex: number): void {
    const { file } = this.data;
    const { issues, statusCounts, expectedAgg } = this;
    if (!chunk || typeof chunk !== 'object') return;
    const subForm = (chunk as { subForm?: string }).subForm || '';
    const content = (chunk as { content?: string }).content;
    if (!content || typeof content !== 'string') return;
    try {
      const chunkResponses = JSON.parse(content) as Array<{ id?: string; status?: string }>;
      if (!Array.isArray(chunkResponses)) return;
      chunkResponses.forEach(r => {
        const responseId = r?.id || '';
        if (!responseId) return;
        const uniqueKey = `${key}@@${subForm}@@${responseId}`;
        expectedAgg.responses.add(uniqueKey);

        let status = r?.status;
        if (!status) {
          status = 'INVALID';
          issues.push({
            level: 'warning',
            message: `Missing status (defaulting to INVALID) in response for ${uniqueKey}`,
            fileName: file.originalname,
            rowIndex,
            category: 'missing_status'
          });
        } else if (statusStringToNumber(status) === null) {
          issues.push({
            level: 'warning',
            message: `Invalid status '${status}' (defaulting to INVALID) in response for ${uniqueKey}`,
            fileName: file.originalname,
            rowIndex,
            category: 'invalid_status'
          });
          status = 'INVALID';
        }

        statusCounts[status] = (statusCounts[status] || 0) + 1;
      });
    } catch {
      issues.push({
        level: 'warning',
        message: 'Malformed chunk content JSON',
        fileName: file.originalname,
        rowIndex
      });
    }
  }

  private getLogPersonBookletKey(row: Log): string {
    return [
      row.groupname || '',
      row.loginname || '',
      row.code || '',
      row.bookletname || ''
    ].join('@@');
  }

  private addLogRowWarnings(
    row: Log,
    rowIndex: number,
    fileName: string,
    issues: TestResultsUploadIssueDto[],
    bookletLogKeys: Set<string>,
    missingBookletLogWarnings: Set<string>,
    warningStats: LogRowWarningStats
  ): boolean {
    let rowCannotBeImported = false;
    const missingIdentityFields = [
      !row.groupname ? 'groupname' : '',
      !row.loginname ? 'loginname' : ''
    ].filter(Boolean);

    if (missingIdentityFields.length > 0) {
      issues.push({
        level: 'warning',
        category: 'missing_identity',
        message: `Missing ${missingIdentityFields.join(', ')} in log row; person assignment may be incomplete.`,
        fileName,
        rowIndex
      });
    }

    if (!row.bookletname) {
      rowCannotBeImported = true;
      issues.push({
        level: 'warning',
        category: 'missing_booklet',
        message: 'Missing bookletname in log row; the row cannot be assigned to a booklet.',
        fileName,
        rowIndex
      });
    }

    if (!row.logentry) {
      rowCannotBeImported = true;
      issues.push({
        level: 'warning',
        category: 'log_format',
        message: 'Missing logentry in log row; the row cannot be imported as a log entry.',
        fileName,
        rowIndex
      });
    }

    const timestamp = String(row.timestamp ?? '').trim();
    if (!timestamp) {
      issues.push({
        level: 'warning',
        category: 'timestamp',
        message: 'Missing timestamp in log row.',
        fileName,
        rowIndex
      });
    } else if (Number(timestamp) === 0) {
      warningStats.zeroTimestampRows += 1;
    }

    if (row.unitname && row.bookletname) {
      const personBookletKey = this.getLogPersonBookletKey(row);
      if (!bookletLogKeys.has(personBookletKey) && !missingBookletLogWarnings.has(personBookletKey)) {
        missingBookletLogWarnings.add(personBookletKey);
        issues.push({
          level: 'warning',
          category: 'missing_booklet_log',
          message: `Unit logs for booklet "${row.bookletname}" have no matching booklet-level log row in this import; they will be imported as unit logs only.`,
          fileName,
          rowIndex
        });
      }
    }

    return rowCannotBeImported;
  }

  private addAggregatedLogRowWarnings(
    fileName: string,
    issues: TestResultsUploadIssueDto[],
    warningStats: LogRowWarningStats
  ): void {
    if (warningStats.zeroTimestampRows > 0) {
      const plural = warningStats.zeroTimestampRows === 1 ? 'entry has' : 'entries have';
      issues.push({
        level: 'warning',
        category: 'timestamp',
        message: `${warningStats.zeroTimestampRows} log ${plural} timestamp 0; chronological replay views may place these entries at the Unix epoch.`,
        fileName
      });
    }
  }

  private countIssues(issues: TestResultsUploadIssueDto[]): TestResultsUploadSummaryDto['issueCounts'] | undefined {
    if (issues.length === 0) {
      return undefined;
    }

    return issues.reduce<NonNullable<TestResultsUploadSummaryDto['issueCounts']>>((acc, issue) => {
      const category = issue.category || 'uncategorized';
      acc[category] = (acc[category] || 0) + 1;
      return acc;
    }, {});
  }

  private hasResponseSummary(summary: UploadSummaryAccumulator): boolean {
    return summary.responseRows > 0 ||
      summary.savedResponses > 0 ||
      summary.deletedResponses > 0 ||
      summary.skippedExistingUnitIds.size > 0 ||
      summary.skippedExistingResponses > 0 ||
      summary.addedUnitIds.size > 0 ||
      summary.changedUnitIds.size > 0;
  }

  private buildImportSummary(
    resultType: 'logs' | 'responses',
    summary: UploadSummaryAccumulator,
    issues: TestResultsUploadIssueDto[],
    overwriteMode: 'skip' | 'merge' | 'replace' = 'skip',
    scope: 'person' | 'workspace' | 'group' | 'booklet' | 'unit' | 'response' = 'person'
  ): TestResultsUploadSummaryDto | undefined {
    const issueCounts = this.countIssues(issues);
    const hasResponseSummary = resultType === 'responses' && this.hasResponseSummary(summary);
    if (summary.totalRows === 0 && !issueCounts && !hasResponseSummary) {
      return undefined;
    }

    const baseSummary: TestResultsUploadSummaryDto = {
      totalRows: summary.totalRows,
      skippedRows: summary.skippedRows || undefined,
      issueCounts
    };

    if (resultType === 'logs') {
      return {
        ...baseSummary,
        logRows: summary.logRows,
        bookletLogRows: summary.bookletLogRows,
        unitLogRows: summary.unitLogRows,
        savedLogs: summary.savedLogs || undefined,
        skippedLogs: summary.skippedLogs || undefined
      };
    }

    return {
      ...baseSummary,
      overwriteMode,
      scope,
      responseRows: summary.responseRows,
      savedResponses: summary.savedResponses,
      deletedResponses: summary.deletedResponses || undefined,
      skippedExistingUnits: overwriteMode === 'skip' ?
        summary.skippedExistingUnitIds.size :
        undefined,
      skippedExistingResponses: summary.skippedExistingResponses || undefined,
      addedUnits: summary.addedUnitIds.size || undefined,
      changedUnits: summary.changedUnitIds.size || undefined
    };
  }

  result(before: TestResultsUploadStatsDto, after: TestResultsUploadStatsDto, overviewPending: boolean): TestResultsUploadResultDto {
    const {
      file, resultType, overwriteMode, scope
    } = this.data;
    const {
      expectedAgg, issues, logMetricsAgg, statusCounts, counts
    } = this;
    const expected: TestResultsUploadStatsDto = {
      testPersons: expectedAgg.persons.size,
      testGroups: expectedAgg.groups.size,
      uniqueBooklets: expectedAgg.booklets.size,
      uniqueUnits: expectedAgg.units.size,
      uniqueResponses: expectedAgg.responses.size
    };

    const delta: TestResultsUploadStatsDto = {
      testPersons: after.testPersons - before.testPersons,
      testGroups: after.testGroups - before.testGroups,
      uniqueBooklets: after.uniqueBooklets - before.uniqueBooklets,
      uniqueUnits: after.uniqueUnits - before.uniqueUnits,
      uniqueResponses: after.uniqueResponses - before.uniqueResponses
    };

    const logMetrics = resultType === 'logs' ? {
      bookletsWithLogs: logMetricsAgg.bookletsWithLogs.size,
      totalBooklets: logMetricsAgg.allBooklets.size,
      unitsWithLogs: logMetricsAgg.unitsWithLogs.size,
      totalUnits: logMetricsAgg.allUnits.size,
      bookletDetails: Array.from(logMetricsAgg.allBooklets).map(name => ({
        name,
        hasLog: logMetricsAgg.bookletsWithLogs.has(name)
      })),
      unitDetails: Array.from(logMetricsAgg.allUnits).map(key => {
        const [bookletName, unitKey] = key.split('@@@');
        return {
          bookletName,
          unitKey,
          hasLog: logMetricsAgg.unitsWithLogs.has(key)
        };
      })
    } : undefined;

    if (
      resultType === 'logs' &&
      counts.logRows > 0 &&
      counts.savedLogs === 0
    ) {
      issues.push({
        level: 'warning',
        category: 'no_logs_saved',
        fileName: file.originalname,
        message:
          'Es wurden Log-Zeilen gelesen, aber keine Logs gespeichert. Prüfen Sie, ob die zugehörigen Testergebnisse bereits importiert sind.'
      });
    }

    return {
      expected,
      before,
      after,
      delta,
      responseStatusCounts: Object.keys(statusCounts).length ? statusCounts : undefined,
      issues: issues.length ? issues : undefined,
      importSummary: this.buildImportSummary(resultType, counts, issues, overwriteMode, scope),
      logMetrics,
      importedLogs: resultType === 'logs',
      importedResponses: resultType === 'responses',
      overviewPending: overviewPending || undefined,
      overviewMessage: overviewPending ?
        'Die Daten wurden verarbeitet, aber die aggregierten Datenbankzahlen konnten noch nicht zuverlässig gelesen werden.' :
        undefined
    };
  }
}
