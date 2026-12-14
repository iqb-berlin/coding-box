import { Test, TestingModule } from '@nestjs/testing';
import { createMock, DeepMocked } from '@golevelup/ts-jest';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { DataSource, Repository } from 'typeorm';
import * as https from 'https';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { AddressInfo } from 'net';
import { from, of, throwError } from 'rxjs';
import { TestGroupsInfoDto } from '../../../../../../../api-dto/files/test-groups-info.dto';
import { ImportOptionsDto } from '../../../../../../../api-dto/files/import-options.dto';
import type { ImportWorkspaceFilesProgressDto } from '../../../../../../../api-dto/files/import-workspace-progress.dto';
import { TestcenterService } from './testcenter.service';
import { responseImportCases } from './response-import-test.factory';
import { PersonService } from './person.service';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import { Person, Response, Log } from '../shared';
import { CacheService } from '../../../cache/cache.service';
import { WorkspaceTestResultsService } from './workspace-test-results.service';
import { CodingFreshnessService } from '../coding/coding-freshness.service';
import { CodingAnalysisService } from '../coding/coding-analysis.service';
import { TestcenterImportRun } from '../../entities/testcenter-import-run.entity';
import { JournalService } from '../shared/journal.service';

describe('TestCenterService', () => {
  let service: TestcenterService;
  let httpService: { put: jest.Mock; axiosRef: { get: jest.Mock } };
  let personService: DeepMocked<PersonService>;
  let workspaceFilesService: DeepMocked<WorkspaceFilesService>;
  let cacheService: DeepMocked<CacheService>;
  let workspaceTestResultsService: DeepMocked<WorkspaceTestResultsService>;
  let codingFreshnessService: DeepMocked<CodingFreshnessService>;
  let codingAnalysisService: DeepMocked<CodingAnalysisService>;
  let connection: DataSource;
  let targetConfig: ConfigService;
  let importRunRepository: DeepMocked<Repository<TestcenterImportRun>>;

  beforeEach(async () => {
    targetConfig = new ConfigService({ TESTCENTER_ALLOWED_URLS: 'https://custom.testcenter.de' });
    const runs = new Map<string, TestcenterImportRun>();
    const runKey = (run: { workspace_id?: number; import_run_id?: string }) => `${run.workspace_id}:${run.import_run_id}`;
    importRunRepository = createMock<Repository<TestcenterImportRun>>({
      findOneBy: jest.fn().mockImplementation(async key => structuredClone(runs.get(runKey(key)) || null)),
      insert: jest.fn().mockImplementation(async run => {
        if (runs.has(runKey(run))) throw new Error('Duplicate run');
        runs.set(runKey(run), structuredClone(run));
        return { identifiers: [], generatedMaps: [], raw: [] };
      }),
      update: jest.fn().mockImplementation(async (key, patch) => {
        const previous = runs.get(runKey(key));
        if (!previous) return { affected: 0, generatedMaps: [], raw: [] };
        runs.set(runKey(key), structuredClone({ ...previous, ...patch }));
        return { affected: 1, generatedMaps: [], raw: [] };
      })
    });
    jest.spyOn(JournalService, 'recordEventInTransaction').mockResolvedValue({} as never);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TestcenterService,
        { provide: ConfigService, useValue: targetConfig },
        {
          provide: HttpService,
          useValue: {
            put: jest.fn(),
            axiosRef: {
              get: jest.fn()
            }
          }
        },
        {
          provide: PersonService,
          useValue: createMock<PersonService>()
        },
        {
          provide: WorkspaceFilesService,
          useValue: createMock<WorkspaceFilesService>()
        },
        {
          provide: CacheService,
          useValue: createMock<CacheService>({
            get: jest.fn().mockResolvedValue(null),
            set: jest.fn().mockResolvedValue(true)
          })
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
          provide: DataSource,
          useValue: {
            getRepository: jest.fn().mockReturnValue(importRunRepository),
            transaction: jest.fn(callback => callback({})),
            createQueryRunner: jest.fn().mockReturnValue({
              connect: jest.fn().mockResolvedValue(undefined),
              query: jest.fn().mockResolvedValue([{ locked: true }]),
              release: jest.fn().mockResolvedValue(undefined)
            })
          }
        },
        {
          provide: CodingFreshnessService,
          useValue: createMock<CodingFreshnessService>({
            markUnitsPendingAfterImport: jest.fn().mockResolvedValue(undefined),
            markResponsesPendingAfterImport: jest.fn().mockResolvedValue(undefined),
            markUnitsStaleAfterResultChange: jest.fn().mockResolvedValue(undefined),
            getSummary: jest.fn().mockResolvedValue({
              workspaceId: 123,
              currentRevision: 1,
              items: []
            })
          })
        },
        {
          provide: CodingAnalysisService,
          useValue: createMock<CodingAnalysisService>({
            invalidateCache: jest.fn().mockResolvedValue(undefined)
          })
        }
      ]
    }).compile();

    service = module.get<TestcenterService>(TestcenterService);
    httpService = module.get(HttpService);
    personService = module.get(PersonService);
    workspaceFilesService = module.get(WorkspaceFilesService);
    cacheService = module.get(CacheService);
    workspaceTestResultsService = module.get(WorkspaceTestResultsService);
    codingFreshnessService = module.get(CodingFreshnessService);
    codingAnalysisService = module.get(CodingAnalysisService);
    connection = module.get(DataSource);
    personService.filterLogRowsForPerson.mockImplementation((rows, person) => (
      (rows || []).filter(row => row.groupname === person.group &&
        row.loginname === person.login &&
        row.code === person.code)
    ));
    personService.getLogCoverageStats.mockResolvedValue({
      bookletsWithLogs: 0,
      totalBooklets: 0,
      unitsWithLogs: 0,
      totalUnits: 0,
      bookletDetails: [],
      unitDetails: []
    });
  });

  afterEach(() => {
    for (const [url, , config] of httpService.put.mock.calls) {
      if (String(url).includes('iqb-testcenter')) expect(new URL(url).protocol).toBe('https:');
      expect(config.httpsAgent.options.rejectUnauthorized).toBe(true);
      expect(config.timeout).toBe(120000);
    }
    for (const [url, config] of httpService.axiosRef.get.mock.calls) {
      if (String(url).includes('iqb-testcenter')) expect(new URL(url).protocol).toBe('https:');
      expect(config.httpsAgent.options.rejectUnauthorized).toBe(true);
      expect(config.timeout).toBe(120000);
    }
    jest.clearAllMocks();
  });

  it('ends a stalled group request at its deadline and records failed progress', async () => {
    jest.useFakeTimers();
    try {
      httpService.axiosRef.get.mockImplementation((_url, config) => new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('Testcenter request timed out')), config.timeout);
      }));
      let settled = false;
      const outcome = service.getTestgroups('123', 'tc', '1', '', 'token', 'timeout-run')
        .catch(error => { settled = true; return error; });

      await jest.advanceTimersByTimeAsync(119999);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await expect(outcome).resolves.toBeInstanceOf(Error);
      await expect(outcome).resolves.toMatchObject({ message: expect.stringContaining('Testcenter request timed out') });
      expect(personService.getWorkspaceGroups).not.toHaveBeenCalled();
      expect(cacheService.set).toHaveBeenLastCalledWith(
        'testcenter_test_groups_progress:123:timeout-run',
        expect.objectContaining({ status: 'failed', error: 'Testcenter request timed out' }),
        3600
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects an untrusted Testcenter certificate and supports a trusted private CA', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'testcenter-tls-'));
    let server: https.Server | undefined;
    let agent: https.Agent | undefined;
    let requests = 0;
    try {
      execFileSync('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
        '-keyout', path.join(directory, 'key.pem'), '-out', path.join(directory, 'cert.pem')
      ], { stdio: 'ignore' });
      const cert = fs.readFileSync(path.join(directory, 'cert.pem'));
      server = https.createServer({ key: fs.readFileSync(path.join(directory, 'key.pem')), cert }, (_req, res) => {
        requests += 1;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ token: 'trusted-testcenter-token' }));
      });
      await new Promise<void>(resolve => {
        server!.listen(0, '127.0.0.1', resolve);
      });
      httpService.put.mockImplementation((url, data, config) => {
        agent = config.httpsAgent;
        return from(axios.put(url, data, { ...config, proxy: false }));
      });
      const credentials = {
        username: 'admin',
        password: 'test-password',
        server: '',
        url: `https://127.0.0.1:${(server.address() as AddressInfo).port}`
      };
      targetConfig.set('TESTCENTER_ALLOWED_URLS', credentials.url);
      await expect(service.authenticate(credentials)).rejects.toMatchObject({ status: 503, cause: expect.objectContaining({ message: expect.stringMatching(/self.signed certificate/i) }) });
      expect(requests).toBe(0);
      expect(agent!.options.rejectUnauthorized).toBe(true);

      agent!.options.ca = cert;
      await expect(service.authenticate(credentials)).resolves.toEqual({ token: 'trusted-testcenter-token' });
      expect(requests).toBe(1);

      agent!.options.servername = 'different-testcenter.example';
      await expect(service.authenticate(credentials)).rejects.toMatchObject({ status: 503, cause: expect.objectContaining({ message: expect.stringMatching(/does not match certificate/i) }) });
      expect(requests).toBe(1);
    } finally {
      if (agent) {
        delete agent.options.ca;
        delete agent.options.servername;
        agent.destroy();
      }
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close(error => (error ? reject(error) : resolve()));
        });
      }
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  describe('Testcenter data import', () => {
    describe('authenticate', () => {
      const mockCredentials = {
        username: 'admin',
        password: 'secret',
        server: '1',
        url: ''
      };

      it('should authenticate successfully with server name', async () => {
        const mockResponse: AxiosResponse = {
          data: { token: 'auth-token-123', user: 'admin' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config: {} as InternalAxiosRequestConfig
        };
        httpService.put.mockReturnValue(of(mockResponse) as never);

        const result = await service.authenticate(mockCredentials);

        expect(result).toEqual(mockResponse.data);
      });

      it('should authenticate successfully with custom URL', async () => {
        const credentialsWithUrl = {
          ...mockCredentials,
          url: 'https://custom.testcenter.de',
          server: ''
        };
        const mockResponse: AxiosResponse = {
          data: { token: 'auth-token-456' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config: {} as InternalAxiosRequestConfig
        };
        httpService.put.mockReturnValue(of(mockResponse) as never);

        const result = await service.authenticate(credentialsWithUrl);

        expect(result).toEqual(mockResponse.data);
      });

      it.each(['https://custom.testcenter.de', 'https://unapproved.test', 'invalid retained URL'])(
        'uses the selected numbered server instead of a retained custom URL: %s', async url => {
          httpService.put.mockReturnValue(of({ data: { token: 'numbered-server-token' } }) as never);

          await expect(service.authenticate({ ...mockCredentials, url })).resolves.toEqual({ token: 'numbered-server-token' });

          expect(httpService.put).toHaveBeenCalledWith(
            'https://iqb-testcenter1.de/api/session/admin',
            { name: mockCredentials.username, password: mockCredentials.password },
            expect.objectContaining({ maxRedirects: 0 })
          );
        }
      );

      it('should throw error on authentication failure', async () => {
        httpService.put.mockReturnValue(
          throwError(() => new Error('Invalid credentials')) as never
        );

        await expect(service.authenticate(mockCredentials)).rejects.toThrow(
          'Testcenter authentication is unavailable'
        );
      });
    });

    describe('getTestgroups', () => {
      const mockAuthToken = 'test-token';
      const mockWorkspaceId = '123';
      const mockTcWorkspace = 'ws-456';

      it('should fetch test groups successfully', async () => {
        const mockGroups: TestGroupsInfoDto[] = [
          {
            groupName: 'group1',
            groupLabel: 'Group 1',
            bookletsStarted: 10,
            numUnitsMin: 5,
            numUnitsMax: 10,
            numUnitsTotal: 50,
            numUnitsAvg: 7.5,
            lastChange: Date.now()
          }
        ];

        httpService.axiosRef.get.mockResolvedValue({
          data: mockGroups
        } as AxiosResponse);
        personService.getWorkspaceGroups.mockResolvedValue([]);
        personService.getGroupsWithBookletLogs.mockResolvedValue(new Map());

        const result = await service.getTestgroups(
          mockWorkspaceId,
          mockTcWorkspace,
          '1',
          '',
          mockAuthToken
        );

        expect(result).toHaveLength(1);
        expect(result[0].groupName).toBe('group1');
        expect(result[0].existsInDatabase).toBe(false);
        expect(personService.getGroupsWithBookletLogs)
          .toHaveBeenCalledWith(123, []);
      });

      it('should mark groups as existing in database', async () => {
        const mockGroups: TestGroupsInfoDto[] = [
          {
            groupName: 'existing-group',
            groupLabel: 'Existing Group',
            bookletsStarted: 5,
            numUnitsMin: 3,
            numUnitsMax: 8,
            numUnitsTotal: 25,
            numUnitsAvg: 5.5,
            lastChange: Date.now()
          }
        ];

        httpService.axiosRef.get.mockResolvedValue({
          data: mockGroups
        } as AxiosResponse);
        personService.getWorkspaceGroups.mockResolvedValue(['existing-group']);
        personService.getGroupsWithBookletLogs.mockResolvedValue(new Map());

        const result = await service.getTestgroups(
          mockWorkspaceId,
          mockTcWorkspace,
          '1',
          '',
          mockAuthToken
        );

        expect(result[0].existsInDatabase).toBe(true);
        expect(personService.getGroupsWithBookletLogs)
          .toHaveBeenCalledWith(123, ['existing-group']);
      });

      it('should record progress while fetching and preparing test groups', async () => {
        const mockGroups: TestGroupsInfoDto[] = [
          {
            groupName: 'existing-group',
            groupLabel: 'Existing Group',
            bookletsStarted: 5,
            numUnitsMin: 3,
            numUnitsMax: 8,
            numUnitsTotal: 25,
            numUnitsAvg: 5.5,
            lastChange: Date.now()
          }
        ];

        httpService.axiosRef.get.mockResolvedValue({
          data: mockGroups
        } as AxiosResponse);
        personService.getWorkspaceGroups.mockResolvedValue(['existing-group']);
        personService.getGroupsWithBookletLogs.mockResolvedValue(
          new Map([['existing-group', true]])
        );

        const result = await service.getTestgroups(
          mockWorkspaceId,
          mockTcWorkspace,
          '1',
          '',
          mockAuthToken,
          'run-1'
        );

        expect(result[0]).toEqual(expect.objectContaining({
          existsInDatabase: true,
          hasBookletLogs: true
        }));
        expect(cacheService.set).toHaveBeenCalledWith(
          'testcenter_test_groups_progress:123:run-1',
          expect.objectContaining({
            importRunId: 'run-1',
            status: 'completed',
            totalGroups: 1,
            processedGroups: 1
          }),
          3600
        );
      });

      it('should surface API errors when fetching test groups fails', async () => {
        httpService.axiosRef.get.mockRejectedValue(new Error('Network error'));
        await expect(service.getTestgroups(
          mockWorkspaceId,
          mockTcWorkspace,
          '1',
          '',
          mockAuthToken
        )).rejects.toThrow('Failed to retrieve test groups from Testcenter');
      });

      it('should reject malformed test group responses', async () => {
        httpService.axiosRef.get.mockResolvedValue({
          data: { groups: [] }
        } as AxiosResponse);

        await expect(service.getTestgroups(
          mockWorkspaceId,
          mockTcWorkspace,
          '1',
          '',
          mockAuthToken
        )).rejects.toThrow('Unexpected Testcenter response');
      });
    });

    describe('importWorkspaceFiles', () => {
      const fileOptions: ImportOptionsDto = {
        responses: 'false',
        logs: 'false',
        definitions: 'true',
        units: 'false',
        player: 'false',
        codings: 'false',
        testTakers: 'false',
        booklets: 'false',
        metadata: 'false'
      };

      it('continues a selective retry after a failed write and completes progress exactly once per file', async () => {
        const cache = new Map<string, unknown>();
        cacheService.get.mockImplementation(async key => cache.get(key) as never || null);
        cacheService.set.mockImplementation(async (key, value) => {
          cache.set(key, structuredClone(value));
          return true;
        });
        const resources = ['skip', 'bad', 'ok'].map(id => ({
          id, name: `${id}.voud`, size: 12, type: 'Resource'
        }));
        httpService.axiosRef.get
          .mockResolvedValueOnce({ data: { Resource: resources } })
          .mockResolvedValueOnce({ data: 'first' })
          .mockResolvedValueOnce({ data: 'second' });
        workspaceFilesService.testCenterImport
          .mockRejectedValueOnce(new Error('write failed'))
          .mockResolvedValueOnce({ total: 1, uploaded: 1, failed: 0 });

        const result = await service.importWorkspaceFiles(
          '123', 'tc', '1', '', 'test-token', fileOptions, 'g1', true, ['bad', 'ok'], 'files-1'
        );

        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(3);
        expect(workspaceFilesService.testCenterImport).toHaveBeenNthCalledWith(
          2, [expect.objectContaining({ file_id: 'ok', workspace_id: '123', data: 'second' })], ['bad', 'ok']
        );
        expect(result).toMatchObject({
          filesDefinitions: 3,
          testFiles: 1,
          testFilesUploadResult: {
            total: 2,
            uploaded: 1,
            failed: 1,
            failedFiles: [{ filename: 'bad.voud', reason: 'write failed' }],
            uploadedFiles: [{ filename: 'ok.voud' }]
          }
        });
        const progress = await service.getImportWorkspaceFilesProgress('123', 'files-1');
        expect(progress).toMatchObject({
          status: 'completed', totalPlanned: 2, totalProcessed: 2, totalUploaded: 1, totalFailed: 1
        });
        expect(progress.options.find(option => option.optionKey === 'definitions')).toMatchObject({
          planned: 2, processed: 2, uploaded: 1, failed: 1, status: 'completed'
        });
      });

      describe('file progress outages', () => {
        let cached: ImportWorkspaceFilesProgressDto | null;

        beforeEach(() => {
          cached = null;
          cacheService.get.mockImplementation(async () => structuredClone(cached) as never);
          cacheService.set.mockImplementation(async (key, value) => {
            cached = structuredClone(value) as ImportWorkspaceFilesProgressDto;
            return true;
          });
          const resources = ['a', 'b'].map(id => ({
            id, name: `${id}.voud`, size: 2, type: 'Resource'
          }));
          httpService.axiosRef.get
            .mockResolvedValueOnce({ data: { Resource: resources } })
            .mockResolvedValue({ data: '{}' });
          workspaceFilesService.testCenterImport.mockResolvedValue({ total: 1, uploaded: 1, failed: 0 });
        });

        async function expectBothFilesOnce() {
          const result = await service.importWorkspaceFiles(
            '123', 'tc', '1', '', 'test-token', fileOptions, [], false, undefined, 'files-2'
          );
          expect(workspaceFilesService.testCenterImport.mock.calls.map(([files]) => files[0].filename))
            .toEqual(['a.voud', 'b.voud']);
          expect(result).toMatchObject({
            success: true,
            testFiles: 2,
            testFilesUploadResult: {
              total: 2,
              uploaded: 2,
              failed: 0,
              failedFiles: [],
              uploadedFiles: [{ filename: 'a.voud' }, { filename: 'b.voud' }]
            }
          });
        }

        function expectCompletedProgress() {
          expect(cached).toMatchObject({
            importRunId: 'files-2',
            status: 'completed',
            totalPlanned: 2,
            totalProcessed: 2,
            totalUploaded: 2,
            totalFailed: 0,
            options: expect.arrayContaining([expect.objectContaining({
              optionKey: 'definitions', planned: 2, processed: 2, uploaded: 2, failed: 0, status: 'completed'
            })])
          });
        }

        it('keeps importing when progress reads become unavailable after the first write', async () => {
          workspaceFilesService.testCenterImport.mockImplementationOnce(async () => {
            importRunRepository.findOneBy.mockRejectedValueOnce(new Error('progress read timed out'));
            return { total: 1, uploaded: 1, failed: 0 };
          });
          await expectBothFilesOnce();
          expect(importRunRepository.findOneBy).not.toHaveBeenCalled();
          expect(cacheService.get).not.toHaveBeenCalled();
          expectCompletedProgress();
        });

        it.each(['intermediate', 'terminal'])('recovers a lost %s snapshot without replaying files', async phase => {
          const save = cacheService.set.getMockImplementation();
          let lost = false;
          cacheService.set.mockImplementation(async (key, value, ttl) => {
            const progress = value as ImportWorkspaceFilesProgressDto;
            if (!lost && (phase === 'terminal' ? progress.status === 'completed' : progress.totalProcessed === 1)) {
              lost = true;
              if (phase === 'terminal') return false;
              throw new Error('progress write timed out');
            }
            return save(key, value, ttl);
          });
          await expectBothFilesOnce();
          expect(lost).toBe(true);
          expectCompletedProgress();
        });

        it('keeps the import result even if the cache is unavailable throughout', async () => {
          cacheService.set.mockRejectedValue(new Error('cache offline'));
          await expectBothFilesOnce();
          expect(cached).toBeNull();
        });

        it('reports an actual listing error even if no file progress has been published yet', async () => {
          httpService.axiosRef.get.mockReset().mockRejectedValue(new Error('listing failed'));
          const result = await service.importWorkspaceFiles(
            '123', 'tc', '1', '', 'test-token', fileOptions, [], false, undefined, 'files-2'
          );
          expect(result.success).toBe(false);
          expect(workspaceFilesService.testCenterImport).not.toHaveBeenCalled();
          expect(cached).toMatchObject({ status: 'failed', totalProcessed: 0, error: 'listing failed' });
        });
      });

      it('should forward test file upload issues from Testcenter imports', async () => {
        const codingFreshnessIssue = {
          level: 'warning' as const,
          category: 'coding_freshness' as const,
          message: 'Kodierstand konnte nicht aktualisiert werden.'
        };
        const testcenterFile = {
          name: 'definition.voud',
          size: 123,
          modificationTime: Date.now(),
          type: 'Resource',
          id: 'file-1',
          report: [],
          info: {
            label: 'Definition',
            description: ''
          },
          data: ''
        };
        httpService.axiosRef.get
          .mockResolvedValueOnce({
            data: {
              Booklet: [],
              Resource: [testcenterFile],
              Unit: [],
              Testtakers: []
            }
          } as AxiosResponse)
          .mockResolvedValueOnce({ data: testcenterFile } as AxiosResponse);
        workspaceFilesService.testCenterImport.mockResolvedValue({
          total: 1,
          uploaded: 1,
          failed: 0,
          uploadedFiles: [{
            fileId: 'file-1',
            filename: 'definition.voud',
            fileType: 'Resource'
          }],
          failedFiles: [],
          conflicts: [],
          issues: [codingFreshnessIssue]
        });

        const result = await service.importWorkspaceFiles(
          '123',
          'ws-456',
          '1',
          '',
          'test-token',
          {
            responses: 'false',
            logs: 'false',
            definitions: 'true',
            units: 'false',
            player: 'false',
            codings: 'false',
            testTakers: 'false',
            booklets: 'false',
            metadata: 'false'
          },
          'group1'
        );

        expect(result.testFilesUploadResult?.issues).toEqual([
          codingFreshnessIssue
        ]);
        expect(result.issues).toEqual([codingFreshnessIssue]);
      });
    });
  });

  describe('Booklet/unit creation', () => {
    const mockImportOptions: ImportOptionsDto = {
      responses: 'true',
      logs: 'false',
      definitions: 'false',
      units: 'false',
      player: 'false',
      codings: 'false',
      testTakers: 'false',
      booklets: 'false',
      metadata: 'false'
    };

    describe('recoverable run status', () => {
      beforeEach(() => {
        const cache = new Map<string, unknown>();
        cacheService.get.mockImplementation(async key => cache.get(key) as never || null);
        cacheService.set.mockImplementation(async (key, value) => { cache.set(key, structuredClone(value)); return true; });
        httpService.axiosRef.get.mockResolvedValue({ data: [] });
        personService.createPersonList.mockResolvedValue([]);
        personService.getImportStatistics.mockResolvedValue({ persons: 0, booklets: 0, units: 0 });
        personService.processPersonLogs.mockResolvedValue({
          success: true, totalBooklets: 0, totalLogsSaved: 0, totalLogsSkipped: 0
        });
      });

      it('stores the terminal result and returns it without reimporting the same run', async () => {
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-1');
        const progress = await service.getImportWorkspaceFilesProgress('123', 'run-1');
        expect(progress).toMatchObject({
          status: 'completed', currentGroup: 'g1', result, totalUploaded: 1
        });
        expect(progress.startedAt).toEqual(expect.any(Number));
        expect(result.completedSteps).toEqual(['responses']);
        expect(httpService.axiosRef.get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ timeout: 120000 }));
        const recovered = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-1');
        expect(recovered).toEqual(result);
        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['response', 'fetching-responses', 'Antwortliste'],
        ['log', 'fetching-logs', 'Logliste']
      ] as const)('rejects a malformed %s report before starting the next step', async (report, phase, message) => {
        httpService.axiosRef.get.mockResolvedValueOnce({ data: {} });
        const options = { ...mockImportOptions, responses: report === 'response' ? 'true' : 'false', logs: 'true' };
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', options, ['A&B', 'C'], true, undefined, 'bad-report');
        expect(result).toMatchObject({ success: false, completedSteps: [], importedGroups: [] });
        expect(result.issues).toContainEqual(expect.objectContaining({ level: 'error', message: expect.stringContaining(message) }));
        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(1);
        expect(httpService.axiosRef.get).toHaveBeenCalledWith(
          expect.stringContaining(`/report/${report}?dataIds=A%26B`), expect.anything()
        );
        expect(personService.createPersonList).not.toHaveBeenCalled();
        expect(await service.getImportWorkspaceFilesProgress('123', 'bad-report')).toMatchObject({ status: 'failed', phase });
      });

      it('finishes every response group before fetching logs and keeps report counts independent of group count', async () => {
        const options = { ...mockImportOptions, logs: 'true' };
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', options, ['A', 'B']);
        expect(httpService.axiosRef.get.mock.calls.map(([url]) => url.split('/report/')[1])).toEqual([
          'response?dataIds=A', 'response?dataIds=B', 'log?dataIds=A', 'log?dataIds=B'
        ]);
        expect(result).toMatchObject({
          success: true,
          responses: 1,
          logs: 1,
          completedSteps: ['responses', 'logs'],
          importedGroups: ['A', 'B']
        });
      });

      it('preserves completed responses when the log persistence reports failure', async () => {
        personService.processPersonLogs.mockResolvedValue({
          success: false, totalBooklets: 1, totalLogsSaved: 0, totalLogsSkipped: 0
        });
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', { ...mockImportOptions, logs: 'true' }, 'g1', true, undefined, 'run-2');
        expect(result.success).toBe(false);
        expect(result.completedSteps).toEqual(['responses']);
        expect(result.importedGroups).toEqual([]);
        expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'error', message: expect.stringContaining('Logs') })]));
        expect(await service.getImportWorkspaceFilesProgress('123', 'run-2')).toMatchObject({ status: 'failed', phase: 'saving-logs', result });
        expect(workspaceTestResultsService.invalidateWorkspaceStatsCache).toHaveBeenCalledWith(123);
      });

      it('keeps full log coverage details in the HTTP result but not in the reconnect cache', async () => {
        personService.getLogCoverageStats.mockResolvedValue({
          bookletsWithLogs: 1,
          totalBooklets: 1,
          unitsWithLogs: 1,
          totalUnits: 1,
          bookletDetails: [{ name: 'B', hasLog: true }],
          unitDetails: [{ bookletName: 'B', unitKey: 'U', hasLog: true }]
        });
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', { ...mockImportOptions, responses: 'false', logs: 'true' }, 'g1', true, undefined, 'run-compact');
        const progress = await service.getImportWorkspaceFilesProgress('123', 'run-compact');
        expect(result.unitDetails).toHaveLength(1);
        expect(progress.result).toMatchObject({ success: true, unitsWithLogs: 1 });
        expect(progress.result.unitDetails).toBeUndefined();
        expect(progress.result.bookletDetails).toBeUndefined();
      });

      it('does not report success for swallowed response persistence errors', async () => {
        const person = {
          workspace_id: 123, group: 'g1', login: 'l', code: 'c', booklets: []
        };
        httpService.axiosRef.get.mockResolvedValue({ data: [{ groupname: 'g1', loginname: 'l', code: 'c' }] });
        personService.createPersonList.mockResolvedValue([person]);
        personService.assignBookletsToPerson.mockResolvedValue(person);
        personService.assignUnitsToBookletAndPerson.mockResolvedValue(person);
        personService.processPersonBooklets.mockImplementation(async (_persons, _workspace, _mode, _scope, issues) => {
          issues.push({ level: 'error', message: 'Database write failed' });
          return {
            addedUnitIds: [], changedUnitIds: [], addedResponseCount: 0, changedResponseCount: 0
          };
        });
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-3');
        expect(result.success).toBe(false);
        expect(result.completedSteps).toEqual([]);
        expect(await service.getImportWorkspaceFilesProgress('123', 'run-3')).toMatchObject({ status: 'failed', result });
      });

      it('rejects a concurrent import before fetching or saving any data', async () => {
        const queryRunner = connection.createQueryRunner();
        jest.spyOn(queryRunner, 'query').mockResolvedValueOnce([{ locked: false }]);
        await expect(service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-busy'))
          .rejects.toMatchObject({ response: { importNotStarted: true }, status: 409 });
        expect(httpService.axiosRef.get).not.toHaveBeenCalled();
        expect(cacheService.set).not.toHaveBeenCalled();
        expect(queryRunner.release).toHaveBeenCalled();
      });

      it('fails closed if the durable run cannot be registered', async () => {
        importRunRepository.insert.mockRejectedValue(new Error('Database unavailable'));
        await expect(service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-db'))
          .rejects.toMatchObject({ response: { importNotStarted: true }, status: 503 });
        expect(httpService.axiosRef.get).not.toHaveBeenCalled();
      });

      it('recovers the completed result from Postgres when the cache is unavailable', async () => {
        cacheService.set.mockResolvedValue(false);
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-cache');
        cacheService.get.mockResolvedValue(null);
        expect(await service.getImportWorkspaceFilesProgress('123', 'run-cache')).toMatchObject({ status: 'completed', result });
        const restartedService = new TestcenterService(personService, httpService as unknown as HttpService, workspaceFilesService, cacheService, workspaceTestResultsService, connection, codingFreshnessService, codingAnalysisService);
        expect(await restartedService.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-cache')).toEqual(result);
        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(1);
      });

      it('prefers a durable terminal result over stale running progress in the cache', async () => {
        const cacheSet = cacheService.set.getMockImplementation();
        cacheService.set.mockImplementation(async (key, value, ttl) => (
          (value as { status: string }).status === 'running' ? cacheSet(key, value, ttl) : false
        ));
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-stale');
        expect((await cacheService.get('testcenter_import_progress:123:run-stale') as { status: string }).status).toBe('running');
        expect(await service.getImportWorkspaceFilesProgress('123', 'run-stale')).toMatchObject({ status: 'completed', result });
        await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-stale');
        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(1);
      });

      it('retries a transient terminal write without replaying data persistence', async () => {
        const update = importRunRepository.update.getMockImplementation();
        let failTerminal = true;
        importRunRepository.update.mockImplementation(async (key, patch) => {
          if ((patch.progress as { status: string }).status === 'completed' && failTerminal) {
            failTerminal = false;
            throw new Error('Temporary database failure');
          }
          return update(key, patch);
        });
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-retry');
        expect(result.success).toBe(true);
        expect(await service.getImportWorkspaceFilesProgress('123', 'run-retry')).toMatchObject({ status: 'completed', result });
        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(1);
      });

      it('reports failed terminal storage and refuses to replay an unconfirmed run after a restart', async () => {
        const update = importRunRepository.update.getMockImplementation();
        importRunRepository.update.mockImplementation(async (key, patch) => {
          if ((patch.progress as { status: string }).status !== 'running') throw new Error('Database failure');
          return update(key, patch);
        });
        cacheService.set.mockResolvedValue(false);
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-unconfirmed');
        expect(result.success).toBe(true);
        expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'warning', message: expect.stringContaining('nicht dauerhaft gespeichert') })]));
        cacheService.get.mockResolvedValue(null);
        const restartedService = new TestcenterService(personService, httpService as unknown as HttpService, workspaceFilesService, cacheService, workspaceTestResultsService, connection, codingFreshnessService, codingAnalysisService);
        await expect(restartedService.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-unconfirmed'))
          .rejects.toMatchObject({ status: 409 });
        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(1);
      });

      it('does not start a new run when the durable status cannot be read', async () => {
        importRunRepository.findOneBy.mockRejectedValue(new Error('Database unavailable'));
        await expect(service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'run-unreadable'))
          .rejects.toThrow('Database unavailable');
        expect(httpService.axiosRef.get).not.toHaveBeenCalled();
        expect(importRunRepository.insert).not.toHaveBeenCalled();
      });
    });

    describe('import summary audit', () => {
      beforeEach(() => {
        httpService.axiosRef.get.mockResolvedValue({ data: [] });
        personService.createPersonList.mockResolvedValue([]);
        personService.getImportStatistics.mockResolvedValue({ persons: 0, booklets: 0, units: 0 });
      });

      it('records trusted actor and correlation without credentials', async () => {
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'secret-token', mockImportOptions, 'g1', true, undefined, 'run-1', 'skip', 7);
        expect(result.success).toBe(true);
        expect(JournalService.recordEventInTransaction).toHaveBeenCalledTimes(1);
        expect(JournalService.recordEventInTransaction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
          workspaceId: 123, actorUserId: 7, actorType: 'user', eventType: 'TEST_RESULTS_IMPORTED', correlationId: 'run-1', result: 'success'
        }));
        expect(JSON.stringify(jest.mocked(JournalService.recordEventInTransaction).mock.calls)).not.toContain('secret-token');
      });

      it('preserves the committed result when only the summary audit fails', async () => {
        jest.mocked(JournalService.recordEventInTransaction).mockRejectedValueOnce(new Error('audit unavailable'));
        const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1');
        expect(result.success).toBe(true);
        expect(result.issues).toContainEqual(expect.objectContaining({ level: 'warning', message: expect.stringContaining('audit journal') }));
        expect(httpService.axiosRef.get).toHaveBeenCalledTimes(1);
      });
    });

    it.each(responseImportCases())('updates all coding caches consistently for $name', async ({ mode, summary, invalidate }) => {
      const person = {
        workspace_id: 123, group: 'g1', login: 'p1', code: 'c', booklets: []
      };
      httpService.axiosRef.get.mockResolvedValue({ data: [{ groupname: 'g1', loginname: 'p1', code: 'c' }] });
      personService.createPersonList.mockResolvedValue([person]);
      personService.assignBookletsToPerson.mockResolvedValue(person);
      personService.assignUnitsToBookletAndPerson.mockResolvedValue(person);
      personService.processPersonBooklets.mockResolvedValue(summary);
      personService.getImportStatistics.mockResolvedValue({ persons: 1, booklets: 1, units: 1 });

      const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, undefined, mode);

      expect(result.success).toBe(true);
      expect(personService.processPersonBooklets).toHaveBeenCalledTimes(1);
      const expected = invalidate ? 1 : 0;
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledTimes(expected);
      expect(workspaceTestResultsService.invalidateCodingStatisticsCache).toHaveBeenCalledTimes(expected);
      expect(workspaceTestResultsService.invalidateCodingAvailabilityCache).toHaveBeenCalledTimes(expected);
    });

    it('updates freshness and caches for committed batches when a later audit fails', async () => {
      const persons = Array.from({ length: 51 }, (_, index) => ({
        workspace_id: 123, group: 'g1', login: `p${index}`, code: 'c', booklets: []
      }));
      httpService.axiosRef.get.mockResolvedValue({
        data: persons.map(person => ({
          groupname: person.group, loginname: person.login, code: person.code
        }))
      });
      personService.createPersonList.mockResolvedValue(persons);
      personService.assignBookletsToPerson.mockImplementation(async person => person);
      personService.assignUnitsToBookletAndPerson.mockImplementation(async person => person);
      personService.processPersonBooklets
        .mockResolvedValueOnce({
          addedUnitIds: [10], changedUnitIds: [], addedResponseCount: 1, changedResponseCount: 0
        })
        .mockRejectedValueOnce(new Error('batch audit unavailable'));

      const result = await service.importWorkspaceFiles('123', 'tc', '1', '', 'token', mockImportOptions, 'g1', true, undefined, 'partial-run', 'skip', 7);

      expect(result.success).toBe(false);
      expect(personService.processPersonBooklets).toHaveBeenCalledTimes(2);
      expect(personService.processPersonBooklets).toHaveBeenCalledWith(expect.any(Array), 123, 'skip', 'person', expect.any(Array), expect.objectContaining({ actorUserId: 7, correlationId: 'partial-run' }));
      expect(codingFreshnessService.markUnitsPendingAfterImport).toHaveBeenCalledWith(123, [10], 1);
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(123);
      expect(JournalService.recordEventInTransaction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ result: 'failure', actorUserId: 7 }));
    });

    it('should import responses and create persons/booklets/units', async () => {
      const mockResponses: Response[] = [
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'booklet1',
          unitname: 'unit1',
          originalUnitId: 'unit-1-id',
          responses: '[]',
          laststate: '{}'
        }
      ];
      httpService.axiosRef.get.mockResolvedValue({
        data: mockResponses
      } as AxiosResponse);
      const mockPersons: Person[] = [
        {
          workspace_id: 123,
          group: 'group1',
          login: 'user1',
          code: 'code1',
          booklets: []
        }
      ];
      personService.createPersonList.mockResolvedValue(mockPersons);
      personService.assignBookletsToPerson.mockResolvedValue(mockPersons[0]);
      personService.assignUnitsToBookletAndPerson.mockResolvedValue(
        mockPersons[0]
      );
      personService.processPersonBooklets.mockResolvedValue({
        addedUnitIds: [10],
        changedUnitIds: [20],
        addedResponseCount: 2,
        changedResponseCount: 1
      });
      personService.getImportStatistics.mockResolvedValue({
        persons: 1,
        booklets: 1,
        units: 1
      });
      const result = await service.importWorkspaceFiles(
        '123',
        'ws-456',
        '1',
        '',
        'token',
        mockImportOptions,
        'group1'
      );
      expect(result.success).toBe(true);
      expect(result.persons).toBe(1);
      expect(result.booklets).toBe(1);
      expect(result.units).toBe(1);
      expect(connection.createQueryRunner).toHaveBeenCalledTimes(1);
      expect(
        workspaceTestResultsService.invalidateWorkspaceStatsCache
      ).toHaveBeenCalledWith(123);
      expect(codingAnalysisService.invalidateCache).toHaveBeenCalledWith(123);
      expect(
        workspaceTestResultsService.invalidateCodingStatisticsCache
      ).toHaveBeenCalledWith(123);
      expect(
        workspaceTestResultsService.invalidateCodingAvailabilityCache
      ).toHaveBeenCalledWith(123);
      expect(
        codingFreshnessService.markUnitsPendingAfterImport
      ).toHaveBeenCalledWith(123, [10], 2);
      expect(
        codingFreshnessService.markUnitsStaleAfterResultChange
      ).toHaveBeenCalledWith(123, [20], 'RESULT_UPDATED');
      expect(codingFreshnessService.getSummary).toHaveBeenCalledWith(123);
      expect(result.codingFreshness).toEqual({
        workspaceId: 123,
        currentRevision: 1,
        items: []
      });
      expect(personService.processPersonBooklets).toHaveBeenCalledWith(
        expect.any(Array),
        123,
        'skip',
        'person',
        expect.any(Array),
        expect.objectContaining({ workspaceId: 123, source: 'testcenter', actorType: 'system' })
      );
    });

    it('should pass the selected response overwrite mode to person processing', async () => {
      const mockResponses: Response[] = [
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'booklet1',
          unitname: 'unit1',
          originalUnitId: 'unit-1-id',
          responses: '[]',
          laststate: '{}'
        }
      ];
      const mockPersons: Person[] = [
        {
          workspace_id: 123,
          group: 'group1',
          login: 'user1',
          code: 'code1',
          booklets: []
        }
      ];

      httpService.axiosRef.get.mockResolvedValue({
        data: mockResponses
      } as AxiosResponse);
      personService.createPersonList.mockResolvedValue(mockPersons);
      personService.assignBookletsToPerson.mockResolvedValue(mockPersons[0]);
      personService.assignUnitsToBookletAndPerson.mockResolvedValue(
        mockPersons[0]
      );
      personService.processPersonBooklets.mockResolvedValue({
        addedUnitIds: [10],
        changedUnitIds: [],
        addedResponseCount: 1,
        changedResponseCount: 0
      });
      personService.getImportStatistics.mockResolvedValue({
        persons: 1,
        booklets: 1,
        units: 1
      });

      await service.importWorkspaceFiles(
        '123',
        'ws-456',
        '1',
        '',
        'token',
        mockImportOptions,
        'group1',
        true,
        undefined,
        undefined,
        'merge'
      );

      expect(personService.processPersonBooklets).toHaveBeenCalledWith(
        expect.any(Array),
        123,
        'merge',
        'person',
        expect.any(Array),
        expect.objectContaining({ workspaceId: 123, source: 'testcenter', actorType: 'system' })
      );
    });

    it('should keep Testcenter response imports successful when coding cache invalidation fails', async () => {
      const mockResponses: Response[] = [
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'booklet1',
          unitname: 'unit1',
          originalUnitId: 'unit-1-id',
          responses: '[]',
          laststate: '{}'
        }
      ];
      httpService.axiosRef.get.mockResolvedValue({
        data: mockResponses
      } as AxiosResponse);
      const mockPersons: Person[] = [
        {
          workspace_id: 123,
          group: 'group1',
          login: 'user1',
          code: 'code1',
          booklets: []
        }
      ];
      personService.createPersonList.mockResolvedValue(mockPersons);
      personService.assignBookletsToPerson.mockResolvedValue(mockPersons[0]);
      personService.assignUnitsToBookletAndPerson.mockResolvedValue(
        mockPersons[0]
      );
      personService.processPersonBooklets.mockResolvedValue({
        addedUnitIds: [10],
        changedUnitIds: [],
        addedResponseCount: 1,
        changedResponseCount: 0
      });
      personService.getImportStatistics.mockResolvedValue({
        persons: 1,
        booklets: 1,
        units: 1
      });
      workspaceTestResultsService.invalidateCodingStatisticsCache
        .mockRejectedValueOnce(new Error('statistics cache failed'));

      const result = await service.importWorkspaceFiles(
        '123',
        'ws-456',
        '1',
        '',
        'token',
        mockImportOptions,
        'group1'
      );

      expect(result.success).toBe(true);
      expect(result.issues).toEqual([
        expect.objectContaining({
          level: 'warning',
          category: 'other',
          message: expect.stringContaining('Kodierstatistiken')
        })
      ]);
    });
  });

  describe('Log processing', () => {
    it('should wait for response import before importing logs', async () => {
      const order: string[] = [];
      const mockResponses: Response[] = [
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'booklet1',
          unitname: 'unit1',
          originalUnitId: 'unit-1-id',
          responses: '[]',
          laststate: '{}'
        }
      ];
      const mockLogs: Log[] = [
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'booklet1',
          unitname: 'unit1',
          originalUnitId: 'unit-1-id',
          timestamp: '2024-01-01T00:01:00Z',
          logentry: '{}'
        }
      ];
      const responsePerson: Person = {
        workspace_id: 123,
        group: 'group1',
        login: 'user1',
        code: 'code1',
        booklets: []
      };
      const logPerson: Person = {
        workspace_id: 123,
        group: 'group1',
        login: 'user1',
        code: 'code1',
        booklets: [
          {
            id: 'booklet1',
            logs: [],
            units: [],
            sessions: []
          }
        ]
      };
      httpService.axiosRef.get
        .mockResolvedValueOnce({ data: mockResponses } as AxiosResponse)
        .mockResolvedValueOnce({ data: mockLogs } as AxiosResponse);
      personService.createPersonList
        .mockResolvedValueOnce([responsePerson])
        .mockResolvedValueOnce([logPerson]);
      personService.assignBookletsToPerson.mockResolvedValue(responsePerson);
      personService.assignUnitsToBookletAndPerson.mockResolvedValue(responsePerson);
      personService.processPersonBooklets.mockImplementation(async () => {
        order.push('responses-start');
        await Promise.resolve();
        order.push('responses-complete');
        return {
          addedUnitIds: [10],
          changedUnitIds: [],
          addedResponseCount: 1,
          changedResponseCount: 0
        };
      });
      personService.getImportStatistics.mockResolvedValue({
        persons: 1,
        booklets: 1,
        units: 1
      });
      personService.assignBookletLogsToPerson.mockReturnValue(logPerson);
      personService.assignUnitLogsToBooklet.mockReturnValue(logPerson.booklets[0]);
      personService.processPersonLogs.mockImplementation(async () => {
        order.push('logs-start');
        return {
          success: true,
          totalBooklets: 1,
          totalLogsSaved: 1,
          totalLogsSkipped: 0,
          issues: []
        };
      });
      const importOptions: ImportOptionsDto = {
        responses: 'true',
        logs: 'true',
        definitions: 'false',
        units: 'false',
        player: 'false',
        codings: 'false',
        testTakers: 'false',
        booklets: 'false',
        metadata: 'false'
      };

      const result = await service.importWorkspaceFiles(
        '123',
        'ws-456',
        '1',
        '',
        'token',
        importOptions,
        'group1',
        true
      );

      expect(result.success).toBe(true);
      expect(order).toEqual([
        'responses-start',
        'responses-complete',
        'logs-start'
      ]);
    });

    it('should import logs and separate by type', async () => {
      const mockLogs: Log[] = [
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'booklet1',
          unitname: '',
          originalUnitId: '',
          timestamp: '2024-01-01T00:00:00Z',
          logentry: '{}'
        },
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'booklet1',
          unitname: 'unit1',
          originalUnitId: 'unit-1-id',
          timestamp: '2024-01-01T00:01:00Z',
          logentry: '{}'
        }
      ];
      httpService.axiosRef.get.mockResolvedValue({
        data: mockLogs
      } as AxiosResponse);
      const mockPersons: Person[] = [
        {
          workspace_id: 123,
          group: 'group1',
          login: 'user1',
          code: 'code1',
          booklets: [
            {
              id: 'booklet1',
              logs: [],
              units: [],
              sessions: []
            }
          ]
        }
      ];
      personService.createPersonList.mockResolvedValue(mockPersons);
      personService.assignBookletLogsToPerson.mockReturnValue(mockPersons[0]);
      personService.assignUnitLogsToBooklet.mockReturnValue(
        mockPersons[0].booklets[0]
      );
      personService.processPersonLogs.mockResolvedValue({
        success: true,
        totalBooklets: 1,
        totalLogsSaved: 2,
        totalLogsSkipped: 0,
        issues: []
      });
      personService.getLogCoverageStats.mockResolvedValue({
        bookletsWithLogs: 1,
        totalBooklets: 1,
        unitsWithLogs: 1,
        totalUnits: 1,
        bookletDetails: [{ name: 'booklet1', hasLog: true }],
        unitDetails: [
          { bookletName: 'booklet1', unitKey: 'unit1', hasLog: true }
        ]
      });
      const importOptions: ImportOptionsDto = {
        responses: 'false',
        logs: 'true',
        definitions: 'false',
        units: 'false',
        player: 'false',
        codings: 'false',
        testTakers: 'false',
        booklets: 'false',
        metadata: 'false'
      };
      const result = await service.importWorkspaceFiles(
        '123',
        'ws-456',
        '1',
        '',
        'token',
        importOptions,
        'group1',
        true
      );
      expect(result.success).toBe(true);
      expect(result.logs).toBe(1);
      expect(result.bookletDetails).toEqual([{ name: 'booklet1', hasLog: true }]);
      expect(result.unitDetails).toEqual([
        { bookletName: 'booklet1', unitKey: 'unit1', hasLog: true }
      ]);
      expect(personService.assignUnitLogsToBooklet).toHaveBeenCalledWith(
        mockPersons[0].booklets[0],
        [mockLogs[1]],
        expect.any(Array),
        'Testcenter:ws-456:group1'
      );
      expect(personService.assignBookletLogsToPerson).toHaveBeenCalledWith(
        mockPersons[0],
        [mockLogs[0]],
        expect.any(Array),
        'Testcenter:ws-456:group1'
      );
      expect(
        workspaceTestResultsService.invalidateWorkspaceStatsCache
      ).toHaveBeenCalledWith(123);
    });
  });

  describe('Duplicate handling', () => {
    it('should handle duplicate persons in import', async () => {
      const mockResponses: Response[] = [
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'b1',
          unitname: 'u1',
          originalUnitId: 'id1',
          responses: '[]',
          laststate: '{}'
        },
        {
          groupname: 'group1',
          loginname: 'user1',
          code: 'code1',
          bookletname: 'b1',
          unitname: 'u2',
          originalUnitId: 'id2',
          responses: '[]',
          laststate: '{}'
        }
      ];
      httpService.axiosRef.get.mockResolvedValue({
        data: mockResponses
      } as AxiosResponse);
      const mockPersons: Person[] = [
        {
          workspace_id: 123,
          group: 'group1',
          login: 'user1',
          code: 'code1',
          booklets: []
        }
      ];
      personService.createPersonList.mockResolvedValue(mockPersons);
      personService.assignBookletsToPerson.mockResolvedValue(mockPersons[0]);
      personService.assignUnitsToBookletAndPerson.mockResolvedValue(
        mockPersons[0]
      );
      personService.processPersonBooklets.mockResolvedValue({
        addedUnitIds: [],
        changedUnitIds: [],
        addedResponseCount: 0,
        changedResponseCount: 0
      });
      personService.getImportStatistics.mockResolvedValue({
        persons: 1,
        booklets: 1,
        units: 2
      });
      const importOptions: ImportOptionsDto = {
        responses: 'true',
        logs: 'false',
        definitions: 'false',
        units: 'false',
        player: 'false',
        codings: 'false',
        testTakers: 'false',
        booklets: 'false',
        metadata: 'false'
      };
      const result = await service.importWorkspaceFiles(
        '123',
        'ws-456',
        '1',
        '',
        'token',
        importOptions,
        'group1'
      );
      expect(result.persons).toBe(1);
      expect(result.units).toBe(2);
      expect(codingAnalysisService.invalidateCache).not.toHaveBeenCalled();
      expect(
        workspaceTestResultsService.invalidateCodingStatisticsCache
      ).not.toHaveBeenCalled();
      expect(
        workspaceTestResultsService.invalidateCodingAvailabilityCache
      ).not.toHaveBeenCalled();
    });
  });

  describe('Workspace validation', () => {
    it('should return success when no import options are selected', async () => {
      const importOptions: ImportOptionsDto = {
        responses: 'false',
        logs: 'false',
        definitions: 'false',
        units: 'false',
        player: 'false',
        codings: 'false',
        testTakers: 'false',
        booklets: 'false',
        metadata: 'false'
      };
      const result = await service.importWorkspaceFiles(
        '123',
        'ws-456',
        '1',
        '',
        'token',
        importOptions,
        'group1'
      );
      expect(result.success).toBe(true);
      expect(result.responses).toBe(0);
      expect(result.logs).toBe(0);
    });
  });
});
