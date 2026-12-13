import { Test, TestingModule } from '@nestjs/testing';
import { Job } from 'bullmq';
import { createMock } from '@golevelup/ts-jest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { DataSource, Repository } from 'typeorm';
import { UploadResultsService } from './upload-results.service';
import { responseImportCases } from './response-import-test.factory';
import { PersonService } from './person.service';
import { PersonQueryService } from './person-query.service';
import { PersonPersistenceService } from './person-persistence.service';
import { JobQueueService, TestResultsUploadJobData } from '../../../job-queue/job-queue.service';
import { FileIo } from '../../../admin/workspace/file-io.interface';
import { WorkspaceTestResultsService } from './workspace-test-results.service';
import { CodingFreshnessService } from '../coding/coding-freshness.service';
import { CodingAnalysisService } from '../coding/coding-analysis.service';
import { CodingStatisticsService } from '../coding/coding-statistics.service';
import { getCodingStatisticsCacheKey } from '../coding/coding-statistics-cache-key.util';
import Persons from '../../entities/persons.entity';
import { Booklet } from '../../entities/booklet.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLastState } from '../../entities/unitLastState.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { ChunkEntity } from '../../entities/chunk.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { Person } from '../shared';
import { JournalService } from '../shared/journal.service';

describe('UploadResultsService', () => {
  let service: UploadResultsService;
  let fixtureDirectory: string;
  let personService: PersonService;
  let workspaceTestResultsService: WorkspaceTestResultsService;
  let codingFreshnessService: CodingFreshnessService;
  let codingAnalysisService: CodingAnalysisService;

  beforeEach(async () => {
    fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-results-test-'));
    jest.spyOn(JournalService, 'recordEventInTransaction').mockResolvedValue({} as never);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UploadResultsService,
        {
          provide: PersonService,
          useValue: createMock<PersonService>({
            getWorkspaceUploadStats: jest.fn().mockResolvedValue({
              testPersons: 0,
              testGroups: 0,
              uniqueBooklets: 0,
              uniqueUnits: 0,
              uniqueResponses: 0
            }),
            createPersonList: jest.fn().mockResolvedValue([]),
            filterLogRowsForPerson: jest.fn((rows, person) => (rows || []).filter(row => row.groupname === person.group &&
              row.loginname === person.login &&
              row.code === person.code)),
            ensureBookletsForUnitLogs: jest.fn(person => person),
            processPersonLogs: jest.fn().mockResolvedValue({
              issues: []
            })
          })
        },
        {
          provide: JobQueueService,
          useValue: createMock<JobQueueService>()
        },
        {
          provide: WorkspaceTestResultsService,
          useValue: createMock<WorkspaceTestResultsService>({
            invalidateWorkspaceStatsCache: jest.fn().mockResolvedValue(undefined),
            invalidateCodingStatisticsCache: jest.fn().mockResolvedValue(undefined),
            invalidateCodingAvailabilityCache: jest.fn().mockResolvedValue(undefined)
          })
        },
        {
          provide: CodingFreshnessService,
          useValue: createMock<CodingFreshnessService>({
            markUnitsPendingAfterImport: jest.fn().mockResolvedValue(undefined),
            markResponsesPendingAfterImport: jest.fn().mockResolvedValue(undefined),
            markUnitsStaleAfterResultChange: jest.fn().mockResolvedValue(undefined)
          })
        },
        {
          provide: CodingAnalysisService,
          useValue: createMock<CodingAnalysisService>({
            invalidateCache: jest.fn().mockResolvedValue(undefined)
          })
        },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn(callback => callback({})),
            createQueryRunner: jest.fn().mockReturnValue({
              connect: jest.fn().mockResolvedValue(undefined),
              query: jest.fn().mockResolvedValue([]),
              release: jest.fn().mockResolvedValue(undefined)
            })
          }
        }
      ]
    }).compile();

    service = module.get<UploadResultsService>(UploadResultsService);
    personService = module.get<PersonService>(PersonService);
    workspaceTestResultsService = module.get<WorkspaceTestResultsService>(
      WorkspaceTestResultsService
    );
    codingFreshnessService = module.get<CodingFreshnessService>(CodingFreshnessService);
    codingAnalysisService = module.get<CodingAnalysisService>(CodingAnalysisService);
  });

  afterEach(() => fs.rmSync(fixtureDirectory, { recursive: true, force: true }));

  it('enqueues the complete batch with trusted provenance and without file buffers', async () => {
    const queue = (service as unknown as { jobQueueService: JobQueueService }).jobQueueService;
    jest.mocked(queue.addUploadJobs).mockResolvedValue([{ id: '123' }, { id: '124' }] as never);
    const files = ['one.csv', 'two.csv'].map(originalname => ({
      buffer: Buffer.from('raw answers'), originalname
    } as FileIo));
    const jobIdForFile = (file: { originalname: string }) => `multipart-${file.originalname}`;
    await expect(service.uploadTestResults(3, files, 'responses', false, 'strict', 'skip', 'person', undefined, 7, { jobIdForFile }))
      .resolves.toEqual([{ jobId: '123' }, { jobId: '124' }]);
    expect(queue.addUploadJobs).toHaveBeenCalledTimes(1);
    expect(queue.addUploadJobs).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 3, requestedByUserId: 7 }),
      [{ originalname: 'one.csv' }, { originalname: 'two.csv' }],
      { jobIdForFile }
    );
  });

  it('records failed import outcomes with trusted provenance and no file contents or names', async () => {
    jest.mocked(JournalService.recordEventInTransaction).mockClear();
    await service.processUpload({
      id: '123',
      data: {
        workspaceId: 3,
        requestedByUserId: 7,
        resultType: 'responses',
        overwriteExisting: false,
        file: { mimetype: 'application/invalid', originalname: 'private-person.csv' }
      }
    } as never);
    expect(JournalService.recordEventInTransaction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      workspaceId: 3,
      actorUserId: 7,
      actorType: 'job',
      jobId: '123',
      eventType: 'TEST_RESULTS_IMPORTED',
      result: 'failure',
      details: expect.objectContaining({ source: 'upload', savedResponses: 0, savedLogs: 0 })
    }));
    expect(JSON.stringify(jest.mocked(JournalService.recordEventInTransaction).mock.calls)).not.toContain('private-person.csv');
  });

  describe('uploadTestResults', () => {
    it('should ignore originalUnitId when counting expected unique units for logs', async () => {
      // Arrange
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry
test-group;test-user;code;booklet1;unit1;id1;123456789;KEY:VALUE
test-group;test-user;code;booklet1;unit1;id2;123456789;KEY:VALUE`;

      const filePath = path.join(fixtureDirectory, 'test-logs.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      // Act
      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      // Assert
      expect(result.expected.uniqueUnits).toBe(1);
      expect(result.importSummary).toMatchObject({
        totalRows: 2,
        logRows: 2,
        unitLogRows: 2
      });
      expect(
        workspaceTestResultsService.invalidateWorkspaceStatsCache
      ).toHaveBeenCalledWith(1);
    });

    it('imports Source19 quoted log CSV without changing embedded JSON or multiline cells', async () => {
      const columns = ['groupname', 'loginname', 'code', 'bookletname', 'unitname', 'originalUnitId', 'timestamp', 'logentry'];
      const entries = [
        `EVENT = ${JSON.stringify({
          text: 'A;B\nC', empty: '', quoted: 'say "yes"', values: ['', 'A']
        })}`,
        '"QUOTED:KEY" : "first; second"\nthird line'
      ];
      const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
      const content = `\uFEFF${[columns, ...entries.map((entry, index) => ['G', 'P', '', 'B', 'U', 'original', String(100 + index), entry])]
        .map(row => row.map(quote).join(';')).join('\n')}`;
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quoted-log-csv-'));
      const filePath = path.join(directory, 'source19.csv');
      fs.writeFileSync(filePath, content);
      try {
        const file: FileIo = {
          buffer: Buffer.from(content),
          originalname: 'source19.csv',
          mimetype: 'text/csv',
          size: Buffer.byteLength(content),
          fieldname: 'files',
          encoding: 'utf-8',
          path: filePath
        };
        const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
          id: 'quoted-source19', data: { workspaceId: 1, file, resultType: 'logs' }
        }));
        expect(result.issues?.filter(issue => issue.level === 'error') || []).toEqual([]);
        expect(result.importSummary).toMatchObject({ logRows: 2, totalRows: 2 });
        const rows = jest.mocked(personService.createPersonList).mock.calls[0][0];
        expect(rows).toEqual(entries.map(logentry => expect.objectContaining({ logentry })));
        expect(rows.map(row => row.loginname)).toEqual(['P', 'P']);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('should report missing CSV columns before importing rows', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;timestamp
test-group;test-user;code;booklet1;unit1;123456789`;

      const filePath = path.join(fixtureDirectory, 'test-missing-log-columns.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(personService.createPersonList).not.toHaveBeenCalled();
      expect(result.issues).toEqual([
        expect.objectContaining({
          level: 'error',
          category: 'csv_columns',
          message: expect.stringContaining('logentry')
        })
      ]);
      expect(result.importSummary).toMatchObject({
        totalRows: 0,
        issueCounts: { csv_columns: 1 }
      });
    });

    it('should summarize log rows and warn about suspicious log data', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry
;test-user;code1;booklet1;unit1;id1;0;KEY=VALUE
test-group;test-user;code2;;unit2;id2;;KEY=VALUE
test-group;test-user;code3;booklet3;;id3;123456789;`;

      const filePath = path.join(fixtureDirectory, 'test-log-warnings.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      jest.spyOn(personService, 'processPersonLogs').mockResolvedValue({
        success: true,
        totalBooklets: 0,
        totalLogsSaved: 4,
        totalLogsSkipped: 2,
        issues: []
      });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(result.importSummary).toMatchObject({
        totalRows: 3,
        logRows: 3,
        bookletLogRows: 1,
        unitLogRows: 2,
        savedLogs: 4,
        skippedRows: 2,
        skippedLogs: 2
      });
      expect(result.importSummary?.issueCounts).toEqual(expect.objectContaining({
        missing_identity: 1,
        missing_booklet: 1,
        timestamp: 2,
        log_format: 1,
        missing_booklet_log: 1
      }));
      expect(result.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ category: 'missing_identity', rowIndex: 0 }),
        expect.objectContaining({ category: 'timestamp', rowIndex: 1 }),
        expect.objectContaining({
          category: 'timestamp',
          message: expect.stringContaining('1 log entry has timestamp 0')
        }),
        expect.objectContaining({ category: 'missing_booklet', rowIndex: 1 }),
        expect.objectContaining({ category: 'log_format', rowIndex: 2 }),
        expect.objectContaining({ category: 'missing_booklet_log', rowIndex: 0 })
      ]));
    });

    it('should not warn about missing code when group and login identify the imported person', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry
test-group;test-user;;booklet1;;id1;123456789;KEY=VALUE`;

      const filePath = path.join(fixtureDirectory, 'test-empty-code-log.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      jest.spyOn(personService, 'processPersonLogs').mockResolvedValue({
        success: true,
        totalBooklets: 1,
        totalLogsSaved: 1,
        totalLogsSkipped: 0,
        issues: []
      });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(result.issues || []).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ category: 'missing_identity' })
      ]));
      expect(result.importSummary?.issueCounts?.missing_identity).toBeUndefined();
    });

    it('should add a clear warning when log rows were read but no logs were saved', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry
test-group;test-user;code;booklet1;;id1;123456789;KEY=VALUE`;

      const filePath = path.join(fixtureDirectory, 'test-no-logs-saved.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      jest.spyOn(personService, 'processPersonLogs').mockResolvedValue({
        success: true,
        totalBooklets: 0,
        totalLogsSaved: 0,
        totalLogsSkipped: 1,
        issues: []
      });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(result.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({
          category: 'no_logs_saved',
          message: expect.stringContaining('keine Logs gespeichert')
        })
      ]));
      expect(result.importSummary).toMatchObject({
        totalRows: 1,
        logRows: 1,
        skippedLogs: 1,
        issueCounts: expect.objectContaining({
          no_logs_saved: 1
        })
      });
    });

    it('should pass only unit log rows into unit log assignment', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry
test-group;test-user;code;booklet1;; ;123456788;BOOKLET : value
test-group;test-user;code;booklet1;unit1;id1;123456789;KEY=VALUE`;

      const filePath = path.join(fixtureDirectory, 'test-separated-logs.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const booklet = {
        id: 'booklet1',
        logs: [],
        units: [],
        sessions: []
      };
      const person = {
        workspace_id: 1,
        group: 'test-group',
        login: 'test-user',
        code: 'code',
        booklets: [booklet]
      };

      jest.spyOn(personService, 'createPersonList').mockResolvedValue([person]);
      jest.spyOn(personService, 'assignBookletLogsToPerson').mockReturnValue(person);
      jest.spyOn(personService, 'assignUnitLogsToBooklet').mockReturnValue(booklet);
      jest.spyOn(personService, 'processPersonLogs').mockResolvedValue({
        issues: []
      } as never);

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(personService.assignUnitLogsToBooklet).toHaveBeenCalledWith(
        booklet,
        [expect.objectContaining({ unitname: 'unit1', originalUnitId: 'id1' })],
        expect.any(Array),
        'test.csv'
      );
      expect(personService.assignBookletLogsToPerson).toHaveBeenCalledWith(
        person,
        [expect.objectContaining({ unitname: '' })],
        expect.any(Array),
        'test.csv'
      );
    });

    it('should pass only the current person unit logs into unit log assignment', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry
group-a;login-a;code-a;booklet1;unit1;id1;111;KEY=A
group-b;login-b;code-b;booklet1;unit1;id1;222;KEY=B`;

      const filePath = path.join(fixtureDirectory, 'test-person-scoped-unit-logs.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const bookletA = {
        id: 'booklet1',
        logs: [],
        units: [],
        sessions: []
      };
      const bookletB = {
        id: 'booklet1',
        logs: [],
        units: [],
        sessions: []
      };
      const personA = {
        workspace_id: 1,
        group: 'group-a',
        login: 'login-a',
        code: 'code-a',
        booklets: [bookletA]
      };
      const personB = {
        workspace_id: 1,
        group: 'group-b',
        login: 'login-b',
        code: 'code-b',
        booklets: [bookletB]
      };

      jest.spyOn(personService, 'createPersonList').mockResolvedValue([personA, personB]);
      jest.spyOn(personService, 'assignBookletLogsToPerson').mockImplementation(person => person);
      jest.spyOn(personService, 'assignUnitLogsToBooklet').mockImplementation(booklet => booklet);
      jest.spyOn(personService, 'processPersonLogs').mockResolvedValue({
        issues: []
      } as never);

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(personService.assignUnitLogsToBooklet).toHaveBeenCalledTimes(2);
      expect(personService.assignUnitLogsToBooklet).toHaveBeenNthCalledWith(
        1,
        bookletA,
        [expect.objectContaining({ loginname: 'login-a', timestamp: '111' })],
        expect.any(Array),
        'test.csv'
      );
      expect(personService.assignUnitLogsToBooklet).toHaveBeenNthCalledWith(
        2,
        bookletB,
        [expect.objectContaining({ loginname: 'login-b', timestamp: '222' })],
        expect.any(Array),
        'test.csv'
      );
    });

    it('should process log CSV files once instead of persisting per 500-row batch', async () => {
      const rows = Array.from({ length: 501 }, (_, index) => (
        `test-group;test-user;code;booklet1;unit1;id1;${index + 1};PLAYER=RUNNING`
      ));
      const fileContent = [
        'groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry',
        ...rows
      ].join('\n');

      const filePath = path.join(fixtureDirectory, 'test-large-logs.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const booklet = {
        id: 'booklet1',
        logs: [],
        units: [],
        sessions: []
      };
      const person = {
        workspace_id: 1,
        group: 'test-group',
        login: 'test-user',
        code: 'code',
        booklets: [booklet]
      };

      jest.spyOn(personService, 'createPersonList').mockResolvedValue([person]);
      jest.spyOn(personService, 'assignBookletLogsToPerson').mockReturnValue(person);
      jest.spyOn(personService, 'assignUnitLogsToBooklet').mockReturnValue(booklet);
      jest.spyOn(personService, 'processPersonLogs').mockResolvedValue({
        issues: []
      } as never);

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(personService.processPersonLogs).toHaveBeenCalledTimes(1);
      expect(personService.assignUnitLogsToBooklet).toHaveBeenCalledWith(
        booklet,
        expect.arrayContaining([
          expect.objectContaining({ timestamp: '1' }),
          expect.objectContaining({ timestamp: '501' })
        ]),
        expect.any(Array),
        'test.csv'
      );
    });

    it('should normalize quoted log CSV fields without stripping quotes from logentry payloads', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry
"test-group";"test-user";"code";"booklet1";"";"";"123456788";TESTLETS_TIMELEFT : "{""BM"":40}"`;

      const filePath = path.join(fixtureDirectory, 'test-quoted-logs.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const person = {
        workspace_id: 1,
        group: 'test-group',
        login: 'test-user',
        code: 'code',
        booklets: []
      };

      jest.spyOn(personService, 'createPersonList').mockResolvedValue([person]);
      jest.spyOn(personService, 'assignBookletLogsToPerson').mockReturnValue(person);
      jest.spyOn(personService, 'processPersonLogs').mockResolvedValue({
        issues: []
      } as never);

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'logs'
        }
      }));

      expect(personService.createPersonList).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            groupname: 'test-group',
            loginname: 'test-user',
            code: 'code',
            logentry: 'TESTLETS_TIMELEFT : "{""BM"":40}"'
          })
        ],
        1
      );
    });

    it('should ignore originalUnitId when counting expected unique units for responses', async () => {
      // Arrange
      const fileContent = `groupname;loginname;code;bookletname;unitname;originalUnitId;responses;laststate
test-group;test-user;code;booklet1;unit1;id1;[];""
test-group;test-user;code;booklet1;unit1;id2;[];""`;

      const filePath = path.join(fixtureDirectory, 'test-responses.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      // Act
      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses'
        }
      }));

      // Assert
      expect(result.expected.uniqueUnits).toBe(1);
    });

    it('should report invalid statuses as INVALID and add an issue', async () => {
      // Arrange
      // response content: [{"id":"var1","status":"UNKNOWN"}]
      // chunk content: [{"content":"[{\"id\":\"var1\",\"status\":\"UNKNOWN\"}]"}]
      const fileContent = `groupname;loginname;code;bookletname;unitname;responses;laststate
test-group;test-user;code;booklet1;unit1;"[{""content"":""[{\\""id\\"":\\""var1\\"",\\""status\\"":\\""UNKNOWN\\""}]""}]";""`;

      const filePath = path.join(fixtureDirectory, 'test-invalid.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      // Act
      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses'
        }
      }));

      // Assert
      expect(result.responseStatusCounts?.INVALID).toBe(1);
      expect(result.responseStatusCounts?.UNKNOWN).toBeUndefined();
      expect(result.issues?.some(i => i.category === 'invalid_status')).toBe(true);
    });

    it('invalidates the overview and marks it pending even when the initial statistics are unavailable', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;responses;laststate
test-group;test-user;code;booklet1;unit1;[];""`;

      const filePath = path.join(fixtureDirectory, 'test-stats-failure.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      jest.spyOn(personService, 'getWorkspaceUploadStats').mockRejectedValue(new Error('DB Error'));

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses'
        }
      }));

      expect(workspaceTestResultsService.invalidateWorkspaceStatsCache).toHaveBeenCalledWith(1);
      expect(result.overviewPending).toBe(true);
      expect(result.overviewMessage).toContain('aggregierten Datenbankzahlen');
      expect(result.issues?.some(issue => issue.category === 'other')).toBe(true);
    });

    it('should merge a new person into an existing test group and report the follow-up state', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;responses;laststate
existing-group;new-login;new-code;booklet1;unit1;"[{""subForm"":"""",""content"":""[{\\""id\\"":\\""VAR_1\\"",\\""status\\"":\\""VALUE_CHANGED\\""}]""}]";""`;

      const filePath = path.join(fixtureDirectory, 'test-merge-new-person-existing-group.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      jest.spyOn(personService, 'getWorkspaceUploadStats')
        .mockResolvedValueOnce({
          testPersons: 1,
          testGroups: 1,
          uniqueBooklets: 1,
          uniqueUnits: 1,
          uniqueResponses: 1
        })
        .mockResolvedValueOnce({
          testPersons: 2,
          testGroups: 1,
          uniqueBooklets: 1,
          uniqueUnits: 2,
          uniqueResponses: 2
        });

      const newPerson = {
        workspace_id: 1,
        group: 'existing-group',
        login: 'new-login',
        code: 'new-code',
        booklets: []
      };
      const newPersonWithBooklets = {
        ...newPerson,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            units: [],
            sessions: []
          }
        ]
      };
      const newPersonWithUnits = {
        ...newPersonWithBooklets,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            sessions: [],
            units: [
              {
                id: 'unit1',
                alias: 'unit1',
                laststate: [],
                chunks: [],
                subforms: [],
                logs: []
              }
            ]
          }
        ]
      };

      jest.spyOn(personService, 'createPersonList').mockResolvedValue([newPerson]);
      jest.spyOn(personService, 'assignBookletsToPerson').mockResolvedValue(newPersonWithBooklets);
      jest.spyOn(personService, 'assignUnitsToBookletAndPerson').mockResolvedValue(newPersonWithUnits);
      jest.spyOn(personService, 'processPersonBooklets').mockResolvedValue({
        addedUnitIds: [101],
        changedUnitIds: [],
        addedResponseCount: 1,
        changedResponseCount: 0
      });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses',
          overwriteMode: 'merge',
          scope: 'person'
        }
      }));

      expect(personService.processPersonBooklets).toHaveBeenCalledWith(
        [newPersonWithUnits],
        1,
        'merge',
        'person',
        expect.any(Array),
        expect.objectContaining({ workspaceId: 1, actorType: 'job', source: 'upload' })
      );
      expect(result.expected).toMatchObject({
        testPersons: 1,
        testGroups: 1,
        uniqueBooklets: 1,
        uniqueUnits: 1,
        uniqueResponses: 1
      });
      expect(result.delta).toEqual({
        testPersons: 1,
        testGroups: 0,
        uniqueBooklets: 0,
        uniqueUnits: 1,
        uniqueResponses: 1
      });
      expect(codingFreshnessService.markUnitsPendingAfterImport).toHaveBeenCalledWith(1, [101], 1);
      expect(codingFreshnessService.markUnitsStaleAfterResultChange).toHaveBeenCalledWith(
        1,
        [],
        'RESULT_UPDATED'
      );
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingStatisticsCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingAvailabilityCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateWorkspaceStatsCache).toHaveBeenCalledWith(1);
    });

    it('should merge a new unit for an existing person and refresh coding follow-up state', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;responses;laststate
existing-group;existing-login;existing-code;booklet1;unit2;"[{""subForm"":"""",""content"":""[{\\""id\\"":\\""VAR_1\\"",\\""status\\"":\\""VALUE_CHANGED\\""}]""}]";""`;

      const filePath = path.join(fixtureDirectory, 'test-merge-new-unit-existing-person.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      jest.spyOn(personService, 'getWorkspaceUploadStats')
        .mockResolvedValueOnce({
          testPersons: 1,
          testGroups: 1,
          uniqueBooklets: 1,
          uniqueUnits: 1,
          uniqueResponses: 1
        })
        .mockResolvedValueOnce({
          testPersons: 1,
          testGroups: 1,
          uniqueBooklets: 1,
          uniqueUnits: 2,
          uniqueResponses: 2
        });

      const existingPerson = {
        workspace_id: 1,
        group: 'existing-group',
        login: 'existing-login',
        code: 'existing-code',
        booklets: []
      };
      const existingPersonWithBooklets = {
        ...existingPerson,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            units: [],
            sessions: []
          }
        ]
      };
      const existingPersonWithNewUnit = {
        ...existingPersonWithBooklets,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            sessions: [],
            units: [
              {
                id: 'unit2',
                alias: 'unit2',
                laststate: [],
                chunks: [],
                subforms: [],
                logs: []
              }
            ]
          }
        ]
      };

      jest.spyOn(personService, 'createPersonList').mockResolvedValue([existingPerson]);
      jest.spyOn(personService, 'assignBookletsToPerson').mockResolvedValue(existingPersonWithBooklets);
      jest.spyOn(personService, 'assignUnitsToBookletAndPerson').mockResolvedValue(existingPersonWithNewUnit);
      jest.spyOn(personService, 'processPersonBooklets').mockResolvedValue({
        addedUnitIds: [202],
        changedUnitIds: [],
        addedResponseCount: 1,
        changedResponseCount: 0,
        savedResponseCount: 1,
        deletedResponseCount: 0,
        skippedExistingResponseCount: 0
      });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses',
          overwriteMode: 'merge',
          scope: 'person'
        }
      }));

      expect(personService.processPersonBooklets).toHaveBeenCalledWith(
        [existingPersonWithNewUnit],
        1,
        'merge',
        'person',
        expect.any(Array),
        expect.objectContaining({ workspaceId: 1, actorType: 'job', source: 'upload' })
      );
      expect(result.delta).toEqual({
        testPersons: 0,
        testGroups: 0,
        uniqueBooklets: 0,
        uniqueUnits: 1,
        uniqueResponses: 1
      });
      expect(codingFreshnessService.markUnitsPendingAfterImport).toHaveBeenCalledWith(1, [202], 1);
      expect(codingFreshnessService.markUnitsStaleAfterResultChange).toHaveBeenCalledWith(
        1,
        [],
        'RESULT_UPDATED'
      );
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingStatisticsCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingAvailabilityCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateWorkspaceStatsCache).toHaveBeenCalledWith(1);
    });

    it('should parse a merge upload and persist a new unit through the real person services', async () => {
      const personsRepository = createMock<Repository<Persons>>();
      const bookletRepository = createMock<Repository<Booklet>>();
      const unitRepository = createMock<Repository<Unit>>();
      const unitLastStateRepository = createMock<Repository<UnitLastState>>();
      const bookletInfoRepository = createMock<Repository<BookletInfo>>();
      const responseRepository = createMock<Repository<ResponseEntity>>();
      const chunkRepository = createMock<Repository<ChunkEntity>>();
      const bookletLogRepository = createMock<Repository<BookletLog>>();
      const sessionRepository = createMock<Repository<Session>>();
      const unitLogRepository = createMock<Repository<UnitLog>>();
      const realWorkspaceService = createMock<WorkspaceTestResultsService>({
        invalidateWorkspaceStatsCache: jest.fn().mockResolvedValue(undefined),
        invalidateCodingStatisticsCache: jest.fn().mockResolvedValue(undefined),
        invalidateCodingAvailabilityCache: jest.fn().mockResolvedValue(undefined)
      });
      const realCodingFreshnessService = createMock<CodingFreshnessService>({
        markUnitsPendingAfterImport: jest.fn().mockResolvedValue(undefined),
        markResponsesPendingAfterImport: jest.fn().mockResolvedValue(undefined),
        markUnitsStaleAfterResultChange: jest.fn().mockResolvedValue(undefined)
      });
      const realCodingAnalysisService = createMock<CodingAnalysisService>({
        invalidateCache: jest.fn().mockResolvedValue(undefined)
      });

      let persistedPersons: Persons[] = [];
      const personQueryBuilder = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockImplementation(async () => persistedPersons)
      };

      jest.spyOn(personsRepository, 'upsert').mockImplementation(async input => {
        const batch = (Array.isArray(input) ? input : [input]) as Person[];
        persistedPersons = batch.map(person => ({
          ...person,
          id: 11,
          workspace_id: 1
        } as unknown as Persons));
        return {} as never;
      });
      jest.spyOn(personsRepository, 'createQueryBuilder').mockReturnValue(personQueryBuilder as never);
      jest.spyOn(bookletInfoRepository, 'findOne').mockResolvedValue({
        id: 101,
        name: 'booklet1'
      } as unknown as BookletInfo);
      jest.spyOn(bookletRepository, 'findOne').mockResolvedValue({
        id: 201,
        personid: 11,
        infoid: 101
      } as unknown as Booklet);
      jest.spyOn(unitRepository, 'findOne').mockResolvedValue(null);
      jest.spyOn(unitRepository, 'create').mockImplementation(entity => entity as Unit);
      jest.spyOn(unitRepository, 'save').mockResolvedValue({
        id: 202,
        alias: 'original-unit2',
        name: 'unit2',
        bookletid: 201
      } as unknown as Unit);
      jest.spyOn(unitLastStateRepository, 'find').mockResolvedValue([]);
      jest.spyOn(unitLastStateRepository, 'insert').mockResolvedValue({} as never);
      jest.spyOn(chunkRepository, 'delete').mockResolvedValue({} as never);
      jest.spyOn(chunkRepository, 'insert').mockResolvedValue({} as never);
      jest.spyOn(responseRepository, 'find').mockResolvedValue([]);
      jest.spyOn(responseRepository, 'save').mockResolvedValue([] as never);

      const transactionRepositories = new Map<unknown, unknown>([
        [Unit, unitRepository], [UnitLastState, unitLastStateRepository],
        [ChunkEntity, chunkRepository], [ResponseEntity, responseRepository],
        [Persons, personsRepository], [Booklet, bookletRepository], [BookletInfo, bookletInfoRepository],
        [BookletLog, bookletLogRepository], [Session, sessionRepository], [UnitLog, unitLogRepository]
      ]);
      jest.spyOn(unitRepository.manager, 'query').mockResolvedValue([]);
      jest.spyOn(unitRepository.manager, 'getRepository')
        .mockImplementation(entity => transactionRepositories.get(entity) as never);
      jest.spyOn(unitRepository.manager, 'transaction').mockImplementation((async callback => callback({
        query: jest.fn().mockResolvedValue([]), getRepository: entity => transactionRepositories.get(entity)
      })) as never);
      jest.spyOn(personsRepository.manager, 'transaction').mockImplementation((async callback => callback({
        query: jest.fn().mockResolvedValue([]), getRepository: entity => transactionRepositories.get(entity)
      })) as never);

      const realPersonService = new PersonService(
        createMock<PersonQueryService>({
          getWorkspaceUploadStats: jest.fn()
            .mockResolvedValueOnce({
              testPersons: 1,
              testGroups: 1,
              uniqueBooklets: 1,
              uniqueUnits: 1,
              uniqueResponses: 1
            })
            .mockResolvedValueOnce({
              testPersons: 1,
              testGroups: 1,
              uniqueBooklets: 1,
              uniqueUnits: 2,
              uniqueResponses: 2
            })
        }),
        new PersonPersistenceService(
          personsRepository,
          bookletRepository,
          unitRepository,
          unitLastStateRepository,
          bookletInfoRepository,
          responseRepository,
          chunkRepository,
          bookletLogRepository,
          sessionRepository,
          unitLogRepository
        )
      );
      const realUploadService = new UploadResultsService(
        realPersonService,
        createMock<JobQueueService>(),
        realWorkspaceService,
        {
          transaction: jest.fn(callback => callback({})),
          createQueryRunner: jest.fn().mockReturnValue({
            connect: jest.fn().mockResolvedValue(undefined),
            query: jest.fn().mockResolvedValue([]),
            release: jest.fn().mockResolvedValue(undefined)
          })
        } as unknown as DataSource,
        realCodingFreshnessService,
        realCodingAnalysisService
      );

      const csvField = (value: string): string => `"${value.replace(/"/g, '""')}"`;
      const responses = JSON.stringify([
        {
          subForm: '',
          content: JSON.stringify([
            {
              id: 'VAR_1',
              status: 'VALUE_CHANGED',
              value: 'answer-new'
            }
          ])
        }
      ]);
      const laststate = JSON.stringify({ unitState: 'new' });
      const fileContent = [
        'groupname;loginname;code;bookletname;unitname;originalUnitId;responses;laststate',
        [
          'existing-group',
          'existing-login',
          'existing-code',
          'booklet1',
          'unit2',
          'original-unit2',
          csvField(responses),
          csvField(laststate)
        ].join(';')
      ].join('\n');
      const filePath = path.join(fixtureDirectory, 'test-merge-new-unit-real-person-services.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await realUploadService.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses',
          overwriteMode: 'merge',
          scope: 'person'
        }
      }));

      expect(unitRepository.findOne).toHaveBeenCalledWith({
        where: { alias: 'original-unit2', name: 'unit2', bookletid: 201 }
      });
      expect(unitRepository.save).toHaveBeenCalledWith(expect.objectContaining({
        alias: 'original-unit2',
        name: 'unit2',
        bookletid: 201
      }));
      expect(responseRepository.find).not.toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          unitid: 202,
          subform: '',
          variableid: expect.anything()
        })
      }));
      expect(responseRepository.save).toHaveBeenCalledWith([
        expect.objectContaining({
          unitid: 202,
          variableid: 'VAR_1',
          value: 'answer-new',
          subform: ''
        })
      ]);
      expect(result.delta).toEqual({
        testPersons: 0,
        testGroups: 0,
        uniqueBooklets: 0,
        uniqueUnits: 1,
        uniqueResponses: 1
      });
      expect(result.importSummary).toMatchObject({
        overwriteMode: 'merge',
        scope: 'person',
        responseRows: 1,
        savedResponses: 1,
        addedUnits: 1
      });
      expect(realCodingFreshnessService.markUnitsPendingAfterImport).toHaveBeenCalledWith(1, [202], 1);
      expect(realCodingFreshnessService.markUnitsStaleAfterResultChange).toHaveBeenCalledWith(
        1,
        [],
        'RESULT_UPDATED'
      );
      expect(realCodingAnalysisService.invalidateCache).toHaveBeenCalledWith(1);
      expect(realWorkspaceService.invalidateCodingStatisticsCache).toHaveBeenCalledWith(1);
      expect(realWorkspaceService.invalidateCodingAvailabilityCache).toHaveBeenCalledWith(1);
    });

    it('should mark freshness and invalidate response-analysis, coding-statistics, and availability caches after importing responses', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;responses;laststate
test-group;test-user;code;booklet1;unit1;[];""`;

      const filePath = path.join(fixtureDirectory, 'test-response-cache-invalidation.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const person = {
        workspace_id: 1,
        group: 'test-group',
        login: 'test-user',
        code: 'code',
        booklets: []
      };
      const personWithBooklets = {
        ...person,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            units: [],
            sessions: []
          }
        ]
      };
      const personWithUnits = {
        ...personWithBooklets,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            sessions: [],
            units: [
              {
                id: 'unit1',
                alias: 'unit1',
                laststate: [],
                chunks: [],
                subforms: [],
                logs: []
              }
            ]
          }
        ]
      };
      jest.spyOn(personService, 'createPersonList').mockResolvedValue([person]);
      jest.spyOn(personService, 'assignBookletsToPerson').mockResolvedValue(personWithBooklets);
      jest.spyOn(personService, 'assignUnitsToBookletAndPerson').mockResolvedValue(personWithUnits);
      jest.spyOn(personService, 'processPersonBooklets').mockResolvedValue({
        addedUnitIds: [101],
        changedUnitIds: [202],
        addedResponseIds: [303],
        addedResponseCount: 1,
        changedResponseCount: 1
      });
      const codingStatisticsCache = new Map<string, unknown>([
        [getCodingStatisticsCacheKey(1, 'v1'), {
          totalResponses: 1,
          baseResponseCount: 1,
          derivedResponseCount: 0,
          derivedVariableCount: 0,
          derivedStatusCounts: {},
          statusCounts: { 5: 1 }
        }]
      ]);
      const statisticsCacheService = {
        get: jest.fn(async (key: string) => codingStatisticsCache.get(key)),
        set: jest.fn(async (key: string, value: unknown) => {
          codingStatisticsCache.set(key, value);
          return true;
        }),
        delete: jest.fn(async (key: string) => {
          codingStatisticsCache.delete(key);
          return true;
        })
      };
      const statisticsRepository = {
        query: jest.fn().mockResolvedValue([
          { statusValue: 5, isDerived: false, count: '2' }
        ])
      };
      const codingStatisticsAfterImportService = new CodingStatisticsService(statisticsRepository as never,
        statisticsCacheService as never,
        {} as never,
        {
          resolveExclusionsForQueries: jest.fn().mockResolvedValue({
            globalIgnoredUnits: [],
            ignoredBooklets: [],
            testletIgnoredUnits: []
          })
        } as never,
        {
          getUnitVariableMap: jest.fn().mockResolvedValue(
            new Map([['unit1', new Set(['VAR_1'])]])
          ),
          getDerivedVariableMap: jest.fn().mockResolvedValue(new Map())
        } as never
      );
      jest.spyOn(workspaceTestResultsService, 'invalidateCodingStatisticsCache')
        .mockImplementation(async workspaceId => {
          await codingStatisticsAfterImportService.invalidateCache(workspaceId);
        });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses',
          overwriteMode: 'merge'
        }
      }));
      const statisticsAfterMerge =
        await codingStatisticsAfterImportService.getCodingStatistics(1);

      expect(codingFreshnessService.markUnitsPendingAfterImport).toHaveBeenCalledWith(1, [101], 1);
      expect(codingFreshnessService.markResponsesPendingAfterImport).toHaveBeenCalledWith(1, [303]);
      expect(codingFreshnessService.markUnitsStaleAfterResultChange).toHaveBeenCalledWith(
        1,
        [202],
        'RESULT_UPDATED'
      );
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingStatisticsCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingAvailabilityCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateWorkspaceStatsCache).toHaveBeenCalledWith(1);
      expect(statisticsAfterMerge.totalResponses).toBe(2);
      expect(statisticsRepository.query).toHaveBeenCalledTimes(1);
      expect(
        (workspaceTestResultsService.invalidateCodingStatisticsCache as jest.Mock)
          .mock.invocationCallOrder[0]
      ).toBeLessThan(statisticsRepository.query.mock.invocationCallOrder[0]);
    });

    it.each(responseImportCases())('updates all coding caches consistently for $name', async ({ mode, summary, invalidate }) => {
      const content = 'groupname;loginname;code;bookletname;unitname;responses;laststate\ng1;p1;c;b;u;[];""';
      const filePath = path.join(fixtureDirectory, 'responses.csv');
      fs.writeFileSync(filePath, content, { flag: 'wx', mode: 0o600 });
      const person = {
        workspace_id: 1, group: 'g1', login: 'p1', code: 'c', booklets: []
      };
      jest.mocked(personService.createPersonList).mockResolvedValue([person]);
      jest.mocked(personService.assignBookletsToPerson).mockResolvedValue(person);
      jest.mocked(personService.assignUnitsToBookletAndPerson).mockResolvedValue(person);
      jest.mocked(personService.processPersonBooklets).mockResolvedValue(summary);
      const file = {
        path: filePath,
        originalname: 'responses.csv',
        size: content.length,
        mimetype: 'text/csv',
        fieldname: 'file',
        encoding: 'utf-8',
        buffer: Buffer.from(content)
      };
      await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1, file, resultType: 'responses', overwriteMode: mode, scope: 'person'
        }
      }));

      expect(personService.processPersonBooklets).toHaveBeenCalledTimes(1);
      const expected = invalidate ? 1 : 0;
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledTimes(expected);
      expect(workspaceTestResultsService.invalidateCodingStatisticsCache).toHaveBeenCalledTimes(expected);
      expect(workspaceTestResultsService.invalidateCodingAvailabilityCache).toHaveBeenCalledTimes(expected);
    });

    it('should report response skip mode counts without treating skipped units as mutations', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;responses;laststate
test-group;test-user;code;booklet1;unit1;[];""`;

      const filePath = path.join(fixtureDirectory, 'test-response-skip-summary.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const person = {
        workspace_id: 1,
        group: 'test-group',
        login: 'test-user',
        code: 'code',
        booklets: []
      };
      const personWithBooklets = {
        ...person,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            units: [],
            sessions: []
          }
        ]
      };
      const personWithUnits = {
        ...personWithBooklets,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            sessions: [],
            units: [
              {
                id: 'unit1',
                alias: 'unit1',
                laststate: [],
                chunks: [],
                subforms: [],
                logs: []
              }
            ]
          }
        ]
      };
      jest.spyOn(personService, 'createPersonList').mockResolvedValue([person]);
      jest.spyOn(personService, 'assignBookletsToPerson').mockResolvedValue(personWithBooklets);
      jest.spyOn(personService, 'assignUnitsToBookletAndPerson').mockResolvedValue(personWithUnits);
      jest.spyOn(personService, 'processPersonBooklets').mockResolvedValue({
        addedUnitIds: [],
        changedUnitIds: [],
        skippedExistingUnitIds: [40],
        addedResponseCount: 0,
        changedResponseCount: 0,
        savedResponseCount: 0,
        deletedResponseCount: 0,
        skippedExistingResponseCount: 2
      });

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses',
          overwriteMode: 'skip',
          scope: 'person'
        }
      }));

      expect(personService.processPersonBooklets).toHaveBeenCalledWith(
        [personWithUnits],
        1,
        'skip',
        'person',
        expect.any(Array),
        expect.objectContaining({ workspaceId: 1, actorType: 'job', source: 'upload' })
      );
      expect(result.importSummary).toMatchObject({
        totalRows: 1,
        responseRows: 1,
        overwriteMode: 'skip',
        scope: 'person',
        savedResponses: 0,
        skippedExistingUnits: 1,
        skippedExistingResponses: 2
      });
      expect(codingAnalysisService.invalidateCache).not.toHaveBeenCalled();
      expect(workspaceTestResultsService.invalidateCodingStatisticsCache).not.toHaveBeenCalled();
      expect(workspaceTestResultsService.invalidateCodingAvailabilityCache).not.toHaveBeenCalled();
    });

    it('should invalidate response-analysis, coding-statistics, and availability caches after a post-write freshness failure', async () => {
      const fileContent = `groupname;loginname;code;bookletname;unitname;responses;laststate
test-group;test-user;code;booklet1;unit1;[];""`;

      const filePath = path.join(fixtureDirectory, 'test-response-cache-invalidation-after-error.csv');
      fs.writeFileSync(filePath, fileContent, { flag: 'wx', mode: 0o600 });

      const person = {
        workspace_id: 1,
        group: 'test-group',
        login: 'test-user',
        code: 'code',
        booklets: []
      };
      const personWithBooklets = {
        ...person,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            units: [],
            sessions: []
          }
        ]
      };
      const personWithUnits = {
        ...personWithBooklets,
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            sessions: [],
            units: [
              {
                id: 'unit1',
                alias: 'unit1',
                laststate: [],
                chunks: [],
                subforms: [],
                logs: []
              }
            ]
          }
        ]
      };
      jest.spyOn(personService, 'createPersonList').mockResolvedValue([person]);
      jest.spyOn(personService, 'assignBookletsToPerson').mockResolvedValue(personWithBooklets);
      jest.spyOn(personService, 'assignUnitsToBookletAndPerson').mockResolvedValue(personWithUnits);
      jest.spyOn(personService, 'processPersonBooklets').mockResolvedValue({
        addedUnitIds: [101],
        changedUnitIds: [],
        addedResponseCount: 1,
        changedResponseCount: 0
      });
      jest.spyOn(codingFreshnessService, 'markUnitsPendingAfterImport')
        .mockRejectedValueOnce(new Error('freshness failed'));

      const file: FileIo = {
        buffer: Buffer.from(fileContent),
        originalname: 'test.csv',
        mimetype: 'text/csv',
        size: fileContent.length,
        fieldname: 'file',
        encoding: 'utf-8',
        path: filePath
      };

      const result = await service.processUpload(createMock<Job<TestResultsUploadJobData>>({
        id: '1',
        data: {
          workspaceId: 1,
          file,
          resultType: 'responses',
          overwriteMode: 'merge'
        }
      }));

      expect(codingFreshnessService.markUnitsPendingAfterImport).toHaveBeenCalledWith(1, [101], 1);
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingStatisticsCache).toHaveBeenCalledWith(1);
      expect(workspaceTestResultsService.invalidateCodingAvailabilityCache).toHaveBeenCalledWith(1);
      expect(result.issues?.some(issue => issue.message.includes('freshness failed'))).toBe(true);
    });
  });
});
