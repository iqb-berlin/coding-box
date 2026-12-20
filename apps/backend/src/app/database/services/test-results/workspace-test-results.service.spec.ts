import { Repository, DataSource } from 'typeorm';
import { Logger } from '@nestjs/common';
import { PassThrough } from 'stream';
import { TestResultsFilterOptionsService } from './test-results-filter-options.service';
import { parseStoredResponseValue } from './test-results.util';
import { responseMatchesChunkCondition } from './test-results-deletion.util';
import { createWorkspaceTestResultsFixture } from './workspace-test-results-test.factory';
import { WorkspaceStatsCacheService } from '../workspace/workspace-stats-cache.service';
import { WorkspaceTestResultsService } from './workspace-test-results.service';
import { ResponseManagementService } from './response-management.service';
import Persons from '../../entities/persons.entity';
import { Unit } from '../../entities/unit.entity';
import { Booklet } from '../../entities/booklet.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { UnitLastState } from '../../entities/unitLastState.entity';
import { ChunkEntity } from '../../entities/chunk.entity';
import { UnitTag } from '../../entities/unitTag.entity';
import { UnitNote } from '../../entities/unitNote.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CoderTrainingDiscussionResult } from '../../entities/coder-training-discussion-result.entity';
import { UnitTagService } from '../workspace/unit-tag.service';
import { JournalService } from '../shared';
import { CacheService } from '../../../cache/cache.service';
import { CodingListService } from '../coding/coding-list.service';
import { CodingValidationService } from '../coding/coding-validation.service';
import { CodingStatisticsService } from '../coding/coding-statistics.service';
import { WorkspaceCoreService } from '../workspace/workspace-core.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { getEffectiveCodingStatusExpression } from '../../utils/effective-coding-status-expression.util';
import { ReplayResourceNotFoundError } from './replay-resource-not-found.error';

const mockQueryBuilder = () => ({
  select: jest.fn().mockReturnThis(),
  addSelect: jest.fn().mockReturnThis(),
  from: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  groupBy: jest.fn().mockReturnThis(),
  innerJoin: jest.fn().mockReturnThis(),
  innerJoinAndSelect: jest.fn().mockReturnThis(),
  leftJoin: jest.fn().mockReturnThis(),
  leftJoinAndSelect: jest.fn().mockReturnThis(),
  getRawMany: jest.fn().mockResolvedValue([]),
  getCount: jest.fn().mockResolvedValue(0),
  getExists: jest.fn().mockResolvedValue(false),
  getMany: jest.fn().mockResolvedValue([]),
  getRawAndEntities: jest.fn().mockResolvedValue({ entities: [], raw: [] }),
  orderBy: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  take: jest.fn().mockReturnThis(),
  getManyAndCount: jest.fn(),
  stream: jest.fn(),
  getRawOne: jest.fn().mockResolvedValue({}),
  clone: jest.fn().mockReturnThis(),
  getQueryAndParameters: jest.fn().mockReturnValue([
    'SELECT DISTINCT "bookletEntity"."id" AS "bookletId" FROM response',
    []
  ]),
  setParameter: jest.fn().mockReturnThis(),
  setParameters: jest.fn().mockReturnThis(),
  setQueryRunner: jest.fn().mockReturnThis(),
  getParameters: jest.fn().mockReturnValue({ workspaceId: 1, consider: true, searchText: '%needle%' }),
  getQuery: jest.fn().mockReturnValue('SELECT "matchingPerson"."group" FROM persons "matchingPerson"'),
  addGroupBy: jest.fn().mockReturnThis(),
  addOrderBy: jest.fn().mockReturnThis(),
  offset: jest.fn().mockReturnThis(),
  limit: jest.fn().mockReturnThis(),
  distinct: jest.fn().mockReturnThis(),
  delete: jest.fn().mockReturnThis(),
  execute: jest.fn().mockResolvedValue({ affected: 0 })
});

type WorkspaceTestResultsServiceWithLogAnomalyLookup = {
  findLogAnomaliesForBooklets: (
    bookletIds: number[],
    thresholds: unknown,
    exclusions?: unknown
  ) => Promise<Map<number, unknown[]>>;
};

describe('WorkspaceTestResultsService', () => {
  let fixture: ReturnType<typeof createWorkspaceTestResultsFixture>;
  let service: WorkspaceTestResultsService;
  let responseManagementService: ResponseManagementService;
  let workspaceCoreService: WorkspaceCoreService;
  let workspaceExclusionService: WorkspaceExclusionService;
  let unitTagService: UnitTagService;
  let journalService: JournalService;
  let personsRepository: Repository<Persons>;
  let unitRepository: Repository<Unit>;
  let bookletRepository: Repository<Booklet>;
  let bookletInfoRepository: Repository<BookletInfo>;
  let responseRepository: Repository<ResponseEntity>;
  let sessionRepository: Repository<Session>;
  let bookletLogRepository: Repository<BookletLog>;
  let unitLogRepository: Repository<UnitLog>;
  let chunkRepository: Repository<ChunkEntity>;
  let codingListService: {
    getVariablePageMap: jest.Mock;
    getValidVariablePairKeys: jest.Mock;
  };
  let codingValidationService: CodingValidationService;
  let codingStatisticsService: CodingStatisticsService;
  let cacheService: {
    generateUnitResponseCacheKey: jest.Mock;
    get: jest.Mock;
    set: jest.Mock;
    delete: jest.Mock;
    deleteByPattern: jest.Mock;
    incr: jest.Mock;
  };
  let dataSource: DataSource;

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    responseManagementService = {
      resolveDuplicateResponses: jest.fn().mockResolvedValue({ resolvedCount: 1, success: true }),
      deleteResponse: jest.fn(),
      updateResponsesInDatabase: jest.fn()
    } as unknown as ResponseManagementService;

    workspaceCoreService = {
      getIgnoredUnits: jest.fn().mockResolvedValue([])
    } as unknown as WorkspaceCoreService;

    workspaceExclusionService = {
      getExclusions: jest.fn().mockResolvedValue({ ignoredTestlets: [] }),
      resolveExclusionsForQueries: jest.fn().mockResolvedValue({ globalIgnoredUnits: [], ignoredBooklets: [], testletIgnoredUnits: [] })
    } as unknown as WorkspaceExclusionService;

    unitTagService = {
      findAllByUnitIds: jest.fn().mockResolvedValue([])
    } as unknown as UnitTagService;

    codingValidationService = {
      invalidateIncompleteVariablesCache: jest.fn().mockResolvedValue(undefined)
    } as unknown as CodingValidationService;

    codingStatisticsService = {
      invalidateCache: jest.fn().mockResolvedValue(undefined)
    } as unknown as CodingStatisticsService;

    journalService = {
      createEntry: jest.fn().mockResolvedValue(undefined),
      recordEvent: jest.fn().mockResolvedValue(undefined)
    } as unknown as JournalService;

    cacheService = {
      generateUnitResponseCacheKey: jest.fn((workspaceId: number, connector: string, unitId: string) => `${workspaceId}:${connector}:${unitId}`),
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
      deleteByPattern: jest.fn().mockResolvedValue(undefined),
      incr: jest.fn().mockResolvedValue(1)
    };

    personsRepository = {
      count: jest.fn(),
      findOne: jest.fn().mockResolvedValue({ id: 11 }),
      createQueryBuilder: jest.fn(() => mockQueryBuilder())
    } as unknown as Repository<Persons>;

    unitRepository = {
      manager: { getRepository: () => ({ find: async () => [] }) },
      createQueryBuilder: jest.fn(() => mockQueryBuilder())
    } as unknown as Repository<Unit>;

    bookletRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 31 }),
      createQueryBuilder: jest.fn(() => mockQueryBuilder())
    } as unknown as Repository<Booklet>;

    bookletInfoRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 21 })
    } as unknown as Repository<BookletInfo>;

    responseRepository = {
      createQueryBuilder: jest.fn(() => mockQueryBuilder()),
      findAndCount: jest.fn()
    } as unknown as Repository<ResponseEntity>;

    sessionRepository = {
      createQueryBuilder: jest.fn(() => mockQueryBuilder())
    } as unknown as Repository<Session>;

    bookletLogRepository = {
      createQueryBuilder: jest.fn(() => mockQueryBuilder())
    } as unknown as Repository<BookletLog>;

    unitLogRepository = {
      createQueryBuilder: jest.fn(() => mockQueryBuilder())
    } as unknown as Repository<UnitLog>;

    chunkRepository = {
      createQueryBuilder: jest.fn(() => mockQueryBuilder()),
      find: jest.fn().mockResolvedValue([])
    } as unknown as Repository<ChunkEntity>;

    codingListService = {
      getVariablePageMap: jest.fn().mockResolvedValue(new Map()),
      getValidVariablePairKeys: jest.fn().mockResolvedValue(['Unit1\u001Fvar1', 'Unit2\u001Fvar2'])
    };

    dataSource = {
      createQueryRunner: jest.fn().mockReturnValue({
        connect: jest.fn().mockResolvedValue(undefined),
        startTransaction: jest.fn().mockResolvedValue(undefined),
        query: jest.fn((sql: string) => Promise.resolve(sql.startsWith('WITH matches') ? [{ ids: [], total: '0' }] : [])),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        rollbackTransaction: jest.fn().mockResolvedValue(undefined),
        release: jest.fn().mockResolvedValue(undefined)
      }),
      createQueryBuilder: jest.fn(() => mockQueryBuilder()),
      getRepository: jest.fn().mockReturnValue({
        createQueryBuilder: jest.fn(() => mockQueryBuilder())
      }),
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn((_isolation, work) => work({ queryRunner: dataSource.createQueryRunner() }))
    } as unknown as DataSource;

    fixture = createWorkspaceTestResultsFixture(personsRepository,
      unitRepository,
      bookletRepository,
      responseRepository,
      bookletInfoRepository,
      bookletLogRepository,
      sessionRepository,
      unitLogRepository,
      chunkRepository,
      dataSource,
      unitTagService,
      journalService,
      cacheService as unknown as CacheService,
      codingListService as unknown as CodingListService,
      codingValidationService,
      responseManagementService,
      workspaceCoreService,
      workspaceExclusionService,
      new WorkspaceStatsCacheService((cacheService as unknown as CacheService) as never),
      undefined,
      codingStatisticsService
    );
    service = fixture.facade;
  });

  describe('page-independent deletion targets', () => {
    it.each(['filteredPersons', 'filteredGroups', 'groups'] as const)(
      'resolves all 130 targets for %s without pagination', async scope => {
        const matching = mockQueryBuilder();
        const target = mockQueryBuilder();
        const ids = Array.from({ length: 130 }, (_, index) => index + 1);
        (personsRepository.createQueryBuilder as jest.Mock)
          .mockReturnValueOnce(scope === 'filteredGroups' ? matching : target)
          .mockReturnValue(target);
        target.getMany.mockResolvedValue(ids.map(id => ({ id })));
        const result = await service.previewDeleteTestResults(1, {
          scope, searchText: 'needle', groups: ['G1']
        });
        expect(target.where).toHaveBeenCalledWith('person.workspace_id = :workspaceId', { workspaceId: 1 });
        expect(target.andWhere).toHaveBeenCalledWith('person.consider = :consider', { consider: true });
        expect(target.skip).not.toHaveBeenCalled();
        expect(target.take).not.toHaveBeenCalled();
        expect(target.limit).not.toHaveBeenCalled();
        expect(result.scope).toBe(scope);
        expect(result.label).toContain('berücksichtigte');
        const countQueries = (dataSource.createQueryBuilder as jest.Mock).mock.results;
        expect(countQueries[0].value.where).toHaveBeenCalledWith('person.id = ANY(:ids)', { ids });
        if (scope === 'filteredGroups') {
          expect(matching.andWhere).toHaveBeenCalledWith(
            expect.stringContaining('matchingPerson.code ILIKE :searchText'), { searchText: '%needle%' }
          );
          expect(target.andWhere).toHaveBeenCalledWith(expect.stringContaining('person.group IN (SELECT'));
          expect(target.setParameters).toHaveBeenCalledWith(matching.getParameters());
          expect(matching.skip).not.toHaveBeenCalled();
          expect(matching.take).not.toHaveBeenCalled();
        }
      }
    );
  });

  describe('complete deletion group counts', () => {
    it.each(['array', 'text'])('retains all 40 groups from %s metadata while limiting other detail lists', async format => {
      const ids = Array.from({ length: 80 }, (_, index) => index + 1);
      const groups = Array.from({ length: 40 }, (_, index) => `G${index + 1}`);
      const target = mockQueryBuilder();
      target.getMany.mockResolvedValue(ids.map(id => ({ id })));
      (personsRepository.createQueryBuilder as jest.Mock).mockReturnValue(target);
      const personsCount = mockQueryBuilder();
      personsCount.getRawOne.mockResolvedValue({ count: '80' });
      const metadata = mockQueryBuilder();
      metadata.getRawOne.mockResolvedValue({
        groups: format === 'array' ? groups : `{${groups.join(',')}}`,
        bookletNames: groups,
        unitNames: groups
      });
      (dataSource.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(personsCount)
        .mockReturnValueOnce(mockQueryBuilder())
        .mockReturnValueOnce(mockQueryBuilder())
        .mockReturnValueOnce(mockQueryBuilder())
        .mockReturnValueOnce(metadata);
      const preview = await service.previewDeleteTestResults(1, { scope: 'filteredGroups' });
      expect(preview.persons).toBe(80);
      expect(preview.groups).toEqual(groups);
      expect(preview.bookletNames).toHaveLength(30);
      expect(preview.unitNames).toHaveLength(30);
    });
  });

  it('retains all affected groups for response cleanup previews', async () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
      responseId: index + 1,
      personId: index + 1,
      personCode: `P${index}`,
      personLogin: 'login',
      personGroup: `G${index}`,
      bookletId: index + 1,
      bookletName: `B${index}`,
      unitId: index + 1,
      unitName: `U${index}`,
      variableId: 'V1',
      subform: null,
      value: 'answer',
      answeredAt: 1600000000000,
      timestampSource: 'chunk'
    }));
    const privateService = fixture.deletionQuery as unknown as {
      getResponseCleanupRows: jest.Mock;
      countResponseCleanupUnknownTimestamps: jest.Mock;
    };
    const read = jest.spyOn(privateService, 'getResponseCleanupRows').mockResolvedValue(rows);
    const unknownCount = jest.spyOn(privateService, 'countResponseCleanupUnknownTimestamps').mockResolvedValue(0);
    try {
      const preview = await service.previewDeleteTestResultResponses(1, {
        unitNames: rows.map(row => row.unitName), answeredBefore: 1767225600000
      });
      expect(preview.groups).toEqual(rows.map(row => row.personGroup));
      expect(preview.bookletNames).toHaveLength(30);
      expect(preview.unitNames).toHaveLength(30);
    } finally {
      read.mockRestore();
      unknownCount.mockRestore();
    }
  });

  it('answers a scoped person search without executing the answer-value scans', async () => {
    const person = mockQueryBuilder();
    const response = mockQueryBuilder();
    person.getCount.mockResolvedValue(1);
    person.getRawMany.mockResolvedValue([{ personId: 11, personLogin: 'sample-login' }]);
    (personsRepository.createQueryBuilder as jest.Mock).mockReturnValue(person);
    (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(response);

    await expect(service.quickSearchTestResults(1, 'sample-login', 8, 'person')).resolves.toMatchObject({
      persons: [{ personLogin: 'sample-login' }],
      totals: {
        person: 1, booklet: 0, unit: 0, response: 0
      }
    });
    expect(person.setParameter).toHaveBeenCalledWith('exactLogin', 'sample-login');
    expect(response.getCount).not.toHaveBeenCalled();
    expect(response.getRawMany).not.toHaveBeenCalled();
  });

  it('loads one extra response for the preview without computing an exact count or sorting the matches', async () => {
    const response = mockQueryBuilder();
    response.getRawMany.mockResolvedValue([
      { responseId: 101, variableId: '01' },
      { responseId: 102, variableId: '001' },
      { responseId: 103, variableId: '01a' }
    ]);
    (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(response);

    await expect(service.quickSearchTestResults(1, '01', 2, 'response', true))
      .resolves.toMatchObject({
        responses: [{ id: 101 }, { id: 102 }],
        totals: { response: 2 },
        hasMoreResponses: true
      });
    expect(response.getCount).not.toHaveBeenCalled();
    expect(response.orderBy).not.toHaveBeenCalled();
    expect(response.limit).toHaveBeenCalledWith(3);
  });

  describe('hasGeogebraResponses', () => {
    it.each([true, false])('returns %s from an existence query without counting matches', async exists => {
      const qb = mockQueryBuilder();
      qb.getExists.mockResolvedValue(exists);
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);

      await expect(service.hasGeogebraResponses(42)).resolves.toBe(exists);

      expect(qb.where).toHaveBeenCalledWith('person.workspace_id = :workspaceId', { workspaceId: 42 });
      expect(qb.andWhere).toHaveBeenCalledWith('person.consider = :consider', { consider: true });
      expect(qb.andWhere).toHaveBeenCalledWith(
        "(response.value LIKE 'UEsD%' OR response.value ILIKE 'data:%;base64,UEsD%')"
      );
      expect(qb.getCount).not.toHaveBeenCalled();
    });

    it('keeps unit, booklet and testlet exclusions on the existence query', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      (workspaceExclusionService.resolveExclusionsForQueries as jest.Mock).mockResolvedValue({
        globalIgnoredUnits: ['ignored.xml'],
        ignoredBooklets: ['ignored-booklet'],
        testletIgnoredUnits: [{ bookletId: 'testlet', unitId: 'unit.xml' }]
      });

      await service.hasGeogebraResponses(42);

      expect(qb.andWhere).toHaveBeenCalledWith(expect.any(String), { workspaceExclusionIgnoredUnits: ['IGNORED'] });
      expect(qb.andWhere).toHaveBeenCalledWith(expect.any(String), { workspaceExclusionIgnoredBooklets: ['IGNORED-BOOKLET'] });
      expect(qb.andWhere).toHaveBeenCalledWith(expect.any(String), {
        workspaceExclusionBooklet0: 'TESTLET', workspaceExclusionUnit0: 'UNIT'
      });
      expect(qb.getExists).toHaveBeenCalledTimes(1);
    });
  });

  describe('previewDeleteTestResults', () => {
    it('uses overview-compatible counts for bulk deletion previews', async () => {
      const workspaceId = 1;
      const targetQb = mockQueryBuilder();
      const personsCountQb = mockQueryBuilder();
      const bookletsCountQb = mockQueryBuilder();
      const unitsCountQb = mockQueryBuilder();
      const responsesCountQb = mockQueryBuilder();
      const metadataQb = mockQueryBuilder();

      (personsRepository.createQueryBuilder as jest.Mock).mockReturnValue(targetQb);
      targetQb.getMany.mockResolvedValue([{ id: 10 }, { id: 11 }]);
      (dataSource.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(personsCountQb)
        .mockReturnValueOnce(bookletsCountQb)
        .mockReturnValueOnce(unitsCountQb)
        .mockReturnValueOnce(responsesCountQb)
        .mockReturnValueOnce(metadataQb);
      (workspaceExclusionService.resolveExclusionsForQueries as jest.Mock).mockResolvedValue({
        globalIgnoredUnits: ['IGNORED_UNIT.XML'],
        ignoredBooklets: ['IGNORED_BOOKLET'],
        testletIgnoredUnits: []
      });

      personsCountQb.getRawOne.mockResolvedValue({ count: '2' });
      bookletsCountQb.getRawOne.mockResolvedValue({ count: '4' });
      unitsCountQb.getRawOne.mockResolvedValue({ count: '33' });
      responsesCountQb.getRawOne.mockResolvedValue({ count: '10725' });
      metadataQb.getRawOne.mockResolvedValue({
        groups: ['G1'],
        bookletNames: ['BOOKLET_1'],
        unitNames: ['UNIT_1']
      });

      const result = await service.previewDeleteTestResults(workspaceId, {
        scope: 'filteredPersons'
      });

      expect(result).toMatchObject({
        persons: 2,
        booklets: 4,
        units: 33,
        responses: 10725
      });
      expect(bookletsCountQb.select).toHaveBeenCalledWith(
        'COUNT(DISTINCT bookletinfo.name)',
        'count'
      );
      expect(unitsCountQb.select).toHaveBeenCalledWith(
        'COUNT(DISTINCT COALESCE(unit.alias, unit.name))',
        'count'
      );
      expect(bookletsCountQb.andWhere).toHaveBeenCalledWith(
        'UPPER(bookletinfo.name) NOT IN (:...ignoredBookletsOnly)',
        { ignoredBookletsOnly: ['IGNORED_BOOKLET'] }
      );
      expect(unitsCountQb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("REGEXP_REPLACE(UPPER(unit.name), '\\.XML$', '', 'i') NOT IN"),
        expect.objectContaining({ workspaceExclusionIgnoredUnits: ['IGNORED_UNIT'] })
      );
      expect(responsesCountQb.andWhere).toHaveBeenCalledWith(
        'response.is_autocoder_generated IS NOT TRUE'
      );
    });
  });

  describe('bulk deletion safety', () => {
    it('previews log deletion with log-specific counts', async () => {
      const privateService = fixture.deletionQuery as unknown as {
        resolveDeleteTargets: jest.Mock;
        collectLogDeleteSnapshot: jest.Mock;
        getLogDeleteCounts: jest.Mock;
      };
      const resolveSpy = jest
        .spyOn(privateService, 'resolveDeleteTargets')
        .mockResolvedValue({
          kind: 'booklets',
          ids: [20],
          preview: {
            scope: 'booklets',
            label: 'Testheft(e): BOOKLET_1',
            persons: 1,
            booklets: 1,
            units: 3,
            responses: 9,
            groups: ['G1'],
            bookletNames: ['BOOKLET_1'],
            unitNames: ['UNIT_1'],
            warnings: []
          }
        });
      const snapshotSpy = jest
        .spyOn(privateService, 'collectLogDeleteSnapshot')
        .mockResolvedValue({
          bookletIds: [20],
          unitIds: [30, 31, 32]
        });
      const countsSpy = jest
        .spyOn(privateService, 'getLogDeleteCounts')
        .mockResolvedValue({
          bookletLogs: 4,
          unitLogs: 12,
          sessions: 1
        });

      const result = await service.previewDeleteTestLogs(1, {
        scope: 'booklets',
        bookletNames: ['BOOKLET_1']
      });

      expect(result).toMatchObject({
        targetType: 'logs',
        bookletLogs: 4,
        unitLogs: 12,
        sessions: 1,
        responses: 9
      });

      resolveSpy.mockRestore();
      snapshotSpy.mockRestore();
      countsSpy.mockRestore();
    });

    it('deletes only log and session tables for log deletion jobs', async () => {
      const deletedFrom: unknown[] = [];
      const manager = {
        createQueryBuilder: jest.fn(() => {
          const qb = {} as {
            delete: jest.Mock;
            from: jest.Mock;
            where: jest.Mock;
            execute: jest.Mock;
          };
          qb.delete = jest.fn(() => qb);
          qb.from = jest.fn((entity: unknown) => {
            deletedFrom.push(entity);
            return qb;
          });
          qb.where = jest.fn(() => qb);
          qb.execute = jest.fn().mockResolvedValue({ affected: 1 });
          return qb;
        })
      };
      const privateService = fixture.deletionQuery as unknown as {
        resolveDeleteTargets: jest.Mock;
        buildLogDeletePreview: jest.Mock;
        collectLogDeleteSnapshot: jest.Mock;
      };
      const completion = fixture.mutation as unknown as { assertLogDeleteCompleted: jest.Mock };
      const resolveSpy = jest
        .spyOn(privateService, 'resolveDeleteTargets')
        .mockResolvedValue({
          kind: 'persons',
          ids: [10],
          preview: {
            scope: 'persons',
            label: '1 ausgewählte Testperson(en)',
            persons: 1,
            booklets: 1,
            units: 2,
            responses: 8,
            groups: [],
            bookletNames: [],
            unitNames: [],
            warnings: []
          }
        });
      const previewSpy = jest
        .spyOn(privateService, 'buildLogDeletePreview')
        .mockResolvedValue({
          targetType: 'logs',
          scope: 'persons',
          label: '1 ausgewählte Testperson(en)',
          persons: 1,
          booklets: 1,
          units: 2,
          responses: 8,
          bookletLogs: 2,
          unitLogs: 3,
          sessions: 1,
          groups: [],
          bookletNames: [],
          unitNames: [],
          warnings: []
        });
      const snapshotSpy = jest
        .spyOn(privateService, 'collectLogDeleteSnapshot')
        .mockResolvedValue({
          bookletIds: [20],
          unitIds: [30, 31]
        });
      const assertSpy = jest
        .spyOn(completion, 'assertLogDeleteCompleted')
        .mockResolvedValue(undefined);

      (dataSource.transaction as jest.Mock).mockImplementation(cb => cb(manager));

      const result = await service.deleteTestLogsByRequest(
        1,
        { scope: 'persons', personIds: [10] },
        'user-1'
      );

      expect(deletedFrom).toEqual([UnitLog, BookletLog, Session]);
      expect(deletedFrom).not.toContain(ResponseEntity);
      expect(deletedFrom).not.toContain(Booklet);
      expect(result).toMatchObject({
        targetType: 'logs',
        deletedBookletLogs: 1,
        deletedUnitLogs: 1,
        deletedSessions: 1,
        deletedTargetCount: 3
      });
      expect(cacheService.delete).toHaveBeenCalledWith(
        'workspace-overview-stats-1'
      );
      expect(journalService.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 1,
          actorUserId: 'user-1',
          eventType: 'TEST_LOGS_DELETED',
          entityType: 'test-logs',
          result: 'success',
          summary: 'Test logs deleted',
          details: expect.objectContaining({
            deletedTargetCount: 3
          })
        }),
        manager
      );

      resolveSpy.mockRestore();
      previewSpy.mockRestore();
      snapshotSpy.mockRestore();
      assertSpy.mockRestore();
    });

    it('deletes response rows and direct coding dependents for response cleanup jobs', async () => {
      const deletedFrom: unknown[] = [];
      const manager = {
        createQueryBuilder: jest.fn(() => {
          const qb = {} as {
            delete: jest.Mock;
            from: jest.Mock;
            where: jest.Mock;
            execute: jest.Mock;
          };
          qb.delete = jest.fn(() => qb);
          qb.from = jest.fn((entity: unknown) => {
            deletedFrom.push(entity);
            return qb;
          });
          qb.where = jest.fn(() => qb);
          qb.execute = jest.fn().mockResolvedValue({ affected: 2 });
          return qb;
        })
      };
      const preview = {
        targetType: 'responses',
        scope: 'units',
        label: 'Aufgabe(n): UNIT_1 vor 01.01.2026',
        persons: 1,
        booklets: 1,
        units: 1,
        responses: 2,
        groups: [],
        bookletNames: ['BOOKLET_1'],
        unitNames: ['UNIT_1'],
        warnings: [],
        responseCleanup: {
          answeredBefore: 1767222000000,
          variableIds: [],
          subforms: [],
          timestampSourceCounts: {
            chunk: 2,
            unknown: 0
          },
          unknownTimestampResponses: 0,
          samples: []
        }
      };
      const privateService = fixture.deletionQuery as unknown as {
        resolveResponseCleanupTargets: jest.Mock;
      };
      const completion = fixture.mutation as unknown as { assertResponseCleanupCompleted: jest.Mock };
      const resolveSpy = jest
        .spyOn(privateService, 'resolveResponseCleanupTargets')
        .mockResolvedValue({
          responseIds: [501, 502],
          unitIds: [301],
          preview
        });
      const assertSpy = jest
        .spyOn(completion, 'assertResponseCleanupCompleted')
        .mockResolvedValue(undefined);

      (dataSource.transaction as jest.Mock).mockImplementation(cb => cb(manager));

      const result = await service.deleteTestResultResponsesByRequest(
        1,
        {
          unitNames: ['UNIT_1'],
          answeredBefore: 1767222000000
        },
        'user-1'
      );

      expect(deletedFrom).toEqual([
        CodingJobUnit,
        CoderTrainingDiscussionResult,
        ResponseEntity
      ]);
      expect(deletedFrom).not.toContain(Unit);
      expect(deletedFrom).not.toContain(Booklet);
      expect(deletedFrom).not.toContain(Persons);
      expect(assertSpy).toHaveBeenCalledWith([501, 502]);
      expect(result).toMatchObject({
        targetType: 'responses',
        deletedTargetCount: 2
      });
      expect(cacheService.delete).toHaveBeenCalledWith(
        'workspace-overview-stats-1'
      );
      expect(journalService.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 1,
          actorUserId: 'user-1',
          eventType: 'TEST_RESULT_RESPONSES_DELETED',
          entityType: 'responses',
          result: 'success',
          summary: 'Test result response deletion batch committed',
          details: expect.objectContaining({
            deletedTargetCount: 2,
            batchNumber: 1,
            batchCount: 1
          })
        }),
        manager
      );

      resolveSpy.mockRestore();
      assertSpy.mockRestore();
    });

    it('matches response cleanup chunks by exact variable list before using the subform fallback', () => {
      const privateClass = { responseMatchesChunkCondition } as unknown as {
        responseMatchesChunkCondition: (
          chunkAlias: string,
          responseAlias: string
        ) => string;
      };

      const condition = privateClass.responseMatchesChunkCondition(
        'cleanup_chunk',
        'response'
      );

      expect(condition).toContain(
        "response.variableid = ANY(string_to_array(COALESCE(cleanup_chunk.variables, ''), ','))"
      );
      expect(condition).toContain("COALESCE(cleanup_chunk.variables, '') = ''");
      expect(condition).toContain(
        "COALESCE(cleanup_chunk.key, '') = COALESCE(response.subform, '')"
      );
      expect(condition).not.toContain('LIKE');
    });

    it('explicitly deletes known unit dependents before removing unit targets', async () => {
      const deletedFrom: unknown[] = [];
      const manager = {
        createQueryBuilder: jest.fn(() => {
          const qb = {} as {
            delete: jest.Mock;
            from: jest.Mock;
            where: jest.Mock;
            execute: jest.Mock;
          };
          qb.delete = jest.fn(() => qb);
          qb.from = jest.fn((entity: unknown) => {
            deletedFrom.push(entity);
            return qb;
          });
          qb.where = jest.fn(() => qb);
          qb.execute = jest.fn().mockResolvedValue({ affected: 1 });
          return qb;
        })
      };
      const privateService = fixture.mutation as unknown as {
        deleteKnownDeleteDependents: (
          managerArg: unknown,
          kind: 'units',
          snapshot: {
            bookletIds: number[];
            unitIds: number[];
            responseIds: number[];
            bookletInfoIds: number[];
          }
        ) => Promise<void>;
      };

      await privateService.deleteKnownDeleteDependents(manager, 'units', {
        bookletIds: [],
        unitIds: [100],
        responseIds: [500],
        bookletInfoIds: []
      });

      expect(deletedFrom).toEqual([
        CodingJobUnit,
        CoderTrainingDiscussionResult,
        ResponseEntity,
        UnitNote,
        UnitTag,
        UnitLog,
        UnitLastState,
        ChunkEntity
      ]);
      expect(deletedFrom).not.toContain(Unit);
    });

    it('does not complete when a known dependent row remains', async () => {
      (dataSource.createQueryBuilder as jest.Mock).mockImplementation(() => {
        const qb = mockQueryBuilder();
        let selectedEntity: unknown;
        qb.from.mockImplementation((entity: unknown) => {
          selectedEntity = entity;
          return qb;
        });
        qb.getRawOne.mockImplementation(() => Promise.resolve({
          count: selectedEntity === UnitNote ? '1' : '0'
        }));
        return qb;
      });
      const privateService = fixture.mutation as unknown as {
        assertDeleteCompleted: (
          kind: 'units',
          targetIds: number[],
          snapshot: {
            bookletIds: number[];
            unitIds: number[];
            responseIds: number[];
            bookletInfoIds: number[];
          }
        ) => Promise<void>;
      };

      await expect(privateService.assertDeleteCompleted('units', [100], {
        bookletIds: [],
        unitIds: [100],
        responseIds: [],
        bookletInfoIds: []
      })).rejects.toThrow('Unit-Notiz');
    });
  });

  describe('resolveDuplicateResponses', () => {
    it('should delegate to ResponseManagementService', async () => {
      const workspaceId = 1;
      const resolutionMap = { key: 123 };
      const userId = 'user-1';

      const result = await service.resolveDuplicateResponses(workspaceId, resolutionMap, userId);

      expect(responseManagementService.resolveDuplicateResponses).toHaveBeenCalledWith(workspaceId, resolutionMap, userId);
      expect(result).toEqual({ resolvedCount: 1, success: true });
    });
  });

  describe('findFlatResponseFilterOptions', () => {
    it('keeps scoped option predicates and derives log options from filtered booklets', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      const booklets = mockQueryBuilder();
      (dataSource.createQueryBuilder as jest.Mock).mockReturnValue(booklets);
      qb.getRawMany.mockResolvedValueOnce([{ id: 5 }]);
      (dataSource.query as jest.Mock).mockResolvedValueOnce([{ v: 'Kurz' }, { v: 'Lang' }]);
      booklets.getRawMany.mockResolvedValue([{ v: 'complete' }, { v: 'incomplete' }]);

      const filterOptions = new TestResultsFilterOptionsService(responseRepository, dataSource, workspaceExclusionService);
      const result = await filterOptions.findFlatResponseFilterOptions(1, {
        responseValue: 'needle',
        unit: '"quoted"',
        longLoading: 'yes',
        sessionIds: '42'
      });

      expect(qb.where).toHaveBeenCalledWith(
        'person.workspace_id = :workspaceId',
        { workspaceId: 1 }
      );
      expect(qb.where).not.toHaveBeenCalledWith('unitTag.tag IS NOT NULL');
      expect(qb.where).not.toHaveBeenCalledWith('session.browser IS NOT NULL');
      expect(qb.where).not.toHaveBeenCalledWith('session.os IS NOT NULL');
      expect(qb.where).not.toHaveBeenCalledWith('session.screen IS NOT NULL');
      expect(qb.where).not.toHaveBeenCalledWith('session.id IS NOT NULL');
      expect(qb.andWhere).toHaveBeenCalledWith('unitTag.tag IS NOT NULL');
      expect(booklets.andWhere).toHaveBeenCalledWith('session.browser IS NOT NULL');
      expect(booklets.andWhere).toHaveBeenCalledWith('session.os IS NOT NULL');
      expect(booklets.andWhere).toHaveBeenCalledWith('session.screen IS NOT NULL');
      expect(booklets.andWhere).toHaveBeenCalledWith('session.id IS NOT NULL');
      expect(qb.andWhere).toHaveBeenCalledWith(
        'LEFT(response.value, 2000) ILIKE :responseValue',
        { responseValue: '%needle%' }
      );

      expect(qb.andWhere).toHaveBeenCalledWith('(unit.alias ILIKE :unit OR unit.name ILIKE :unit)', { unit: '%"quoted"%' });
      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('ul.unitid = unit.id'), { longLoadingThresholdMs: 30000 });
      const filterSql = qb.andWhere.mock.calls.map(([condition]) => condition).join('\n');
      expect(filterSql).toContain('ul.unitid = unit.id');
      expect(filterSql).not.toContain('s.id IN (:...sessionIds)');

      expect(booklets.andWhere).toHaveBeenCalledWith('bookletEntity.id = ANY(:bookletIds)', { bookletIds: [5] });
      expect(dataSource.query).toHaveBeenCalledTimes(1);
      expect((dataSource.query as jest.Mock).mock.calls[0][0]).toContain(
        'LEFT JOIN LATERAL'
      );
      expect((dataSource.query as jest.Mock).mock.calls[0][0]).toContain(
        'duration_ms < $2'
      );
      expect((dataSource.query as jest.Mock).mock.calls[0][1]).toEqual([
        [5],
        60000
      ]);
      expect(booklets.select).toHaveBeenCalledWith(expect.stringContaining('CURRENT_UNIT_ID'), 'v');
      expect(result.processingDurations).toEqual(['Kurz', 'Lang']);
      expect(result.unitProgresses).toEqual([
        'Navigationsmeldung für alle berücksichtigten Aufgaben',
        'Navigationsmeldung fehlt'
      ]);
    });
  });

  describe('searchResponses', () => {
    it('skips coding metadata only when an exact code has no considered workspace person', async () => {
      const existsBy = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      (dataSource.getRepository as jest.Mock).mockReturnValue({ existsBy });
      const filters = { responseSource: 'all' as const, code: 'Person-A' };

      await expect(service.searchResponses(23, filters)).resolves.toEqual({ data: [], total: 0 });
      expect(existsBy).toHaveBeenCalledWith({ workspace_id: 23, code: 'Person-A', consider: true });
      expect(codingListService.getValidVariablePairKeys).not.toHaveBeenCalled();

      const qb = mockQueryBuilder();
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      await expect(service.searchResponses(23, filters)).resolves.toEqual({ data: [], total: 0 });
      expect(codingListService.getValidVariablePairKeys).toHaveBeenCalledWith(23);
      expect(qb.andWhere).toHaveBeenCalledWith('person.code = :code', { code: 'Person-A' });
    });

    it('should filter by autocoder-generated responses when derivedOnly is set', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      const result = await service.searchResponses(
        1,
        { derivedOnly: true },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.is_autocoder_generated = :derivedOnly',
        { derivedOnly: true }
      );
      expect(qb.andWhere).toHaveBeenCalledWith('response.status_v1 IS NOT NULL');
      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.status_v1 NOT IN (:...ignoredDerivedCodingStatuses)',
        { ignoredDerivedCodingStatuses: [0, 1, 2, 3, 10] }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'CONCAT(unit.name, CHR(31), response.variableid) IN (:...validVariablePairKeys)',
        { validVariablePairKeys: ['Unit1\u001Fvar1', 'Unit2\u001Fvar2'] }
      );
      expect(result).toEqual({ data: [], total: 0 });
    });

    it('should exclude autocoder-generated responses from default response searches', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        {},
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.is_autocoder_generated IS NOT TRUE'
      );
    });

    it('should filter variable IDs by contains search by default', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { variableId: '01' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.variableid ILIKE :variableId',
        { variableId: '%01%' }
      );
    });

    it('should filter selected response fields with regex when requested', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        {
          variableId: '^VAR_\\d+$',
          unitName: '^Unit',
          bookletName: 'Booklet-[AB]',
          group: '^G[12]$',
          code: '^P-',
          personLogin: 'user-[0-9]+',
          regexSearch: true
        },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.variableid ~ :variableIdRegex',
        { variableIdRegex: '^VAR_\\d+$' }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'unit.name ~ :unitNameRegex',
        { unitNameRegex: '^Unit' }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'bookletinfo.name ~ :bookletNameRegex',
        { bookletNameRegex: 'Booklet-[AB]' }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'person.group ~ :groupRegex',
        { groupRegex: '^G[12]$' }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'person.code ~ :codeRegex',
        { codeRegex: '^P-' }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'person.login ~ :personLoginRegex',
        { personLoginRegex: 'user-[0-9]+' }
      );
    });

    it.each([{ geogebra: true }, { unitName: 'Unit1' }, { code: 'Person-A' }])('uses individual job lookups for a narrowed manual status search', async filter => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);
      await service.searchResponses(1, { version: 'v2', codedStatus: '5', ...filter });
      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('effective_status_cju.response_id = response.id'), { codedStatus: 5 });
    });

    it.each([{}, {
      unitName: '  ',
      value: 'answer',
      codingCode: '1',
      score: '2'
    }])(
      'does not apply the regex timeout to a status search without a pattern (%j)', async filters => {
        const qb = mockQueryBuilder();
        (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
        qb.getRawMany.mockResolvedValue([{ total: '0' }]);

        await service.searchResponses(23, {
          version: 'v1',
          codedStatus: '5',
          responseSource: 'all',
          regexSearch: true,
          ...filters
        });

        expect(dataSource.transaction).toHaveBeenCalledWith('REPEATABLE READ', expect.any(Function));
        const runner = (dataSource.createQueryRunner as jest.Mock).mock.results[0].value;
        expect(runner.query).not.toHaveBeenCalledWith("SET LOCAL statement_timeout = '3000ms'");
      }
    );

    it.each([
      { variableId: '  VAR_01  ', condition: 'strpos(response.variableid', timeout: false },
      {
        variableId: '^VAR_01$', condition: 'response.variableid =', timeout: true, operand: 'VAR_01'
      },
      {
        variableId: 'VAR_01', unitName: '^UNIT', condition: 'strpos(response.variableid', timeout: true
      }
    ])('selects SQL and timeout together for $variableId (timeout: $timeout)', async ({
      variableId, unitName, condition, timeout, operand
    }) => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(23, {
        codedStatus: '5', regexSearch: true, variableId, unitName
      });

      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining(condition), { variableIdRegex: operand ?? variableId.trim() });
      const runner = (dataSource.createQueryRunner as jest.Mock).mock.results[0].value;
      if (timeout) expect(runner.query).toHaveBeenCalledWith("SET LOCAL statement_timeout = '3000ms'");
      else expect(runner.query).not.toHaveBeenCalled();
    });

    it('retains the invalid-pattern response for an oversized literal variable ID', async () => {
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(mockQueryBuilder());
      await expect(service.searchResponses(23, { variableId: 'x'.repeat(257), regexSearch: true }))
        .rejects.toMatchObject({ response: { statusCode: 400, code: 'INVALID_REGEX', field: 'variableId' } });
    });

    it.each(['variableId', 'unitName', 'bookletName', 'group', 'code', 'personLogin'])(
      'keeps the timeout and regex error for a pattern in %s', async field => {
        const qb = mockQueryBuilder();
        (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
        qb.getRawMany.mockRejectedValue(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));

        await expect(service.searchResponses(23, { regexSearch: true, [field]: '^A' }))
          .rejects.toThrow('Regular expression search timed out after 3000 ms');
        const runner = (dataSource.createQueryRunner as jest.Mock).mock.results[0].value;
        expect(runner.query).toHaveBeenCalledWith("SET LOCAL statement_timeout = '3000ms'");
        expect(runner.startTransaction).toHaveBeenCalledWith('REPEATABLE READ');
      }
    );

    it('preserves the database timeout reason when a normal status search is cancelled', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockRejectedValue(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
      await expect(service.searchResponses(1, { version: 'v2', codedStatus: '5', regexSearch: true }))
        .rejects.toThrow('canceling statement due to statement timeout');
    });

    it('should convert PostgreSQL invalid regex errors into bad request errors', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockRejectedValue({
        code: '2201B',
        message: 'invalid regular expression: brackets [] not balanced'
      });

      await expect(service.searchResponses(
        1,
        { variableId: '[', regexSearch: true },
        { page: 1, limit: 100 }
      )).rejects.toThrow('Invalid regular expression');
    });

    it('should filter variable IDs exactly when wrapped in double quotes', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { variableId: ' "01_unique" ' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'CASE WHEN person.workspace_id = :workspaceId THEN LOWER(response.variableid) = LOWER(:variableId) END',
        { variableId: '01_unique' }
      );
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        'response.variableid ILIKE :variableId',
        expect.objectContaining({ variableId: expect.stringContaining('%') })
      );
    });

    it('should filter response value by contains search', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { value: 'answer' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'CASE WHEN person.workspace_id = :workspaceId THEN response.value ILIKE :value END',
        { value: '%answer%' }
      );
    });

    it('should filter coding code and score on the selected version', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { codingCode: '7', score: '1', version: 'v2' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.code_v2 = :codingCode',
        { codingCode: 7 }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.score_v2 = :score',
        { score: 1 }
      );
    });

    it('should return no response search results for invalid coding code filters', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { codingCode: 'abc' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith('1=0');
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        expect.stringContaining('response.code_'),
        expect.any(Object)
      );
    });

    it('should filter GeoGebra searches by raw and data-uri ggb response values', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { geogebra: true },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        "(response.value LIKE 'UEsD%' OR response.value ILIKE 'data:%;base64,UEsD%')"
      );
    });

    it('should sort response searches by requested column before pagination', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { responseSource: 'all', version: 'v3' },
        {
          page: 2,
          limit: 100,
          sortBy: 'person_login',
          sortDirection: 'desc'
        }
      );

      expect(qb.orderBy).toHaveBeenCalledWith('person.login', 'DESC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('response.id', 'ASC');
      expect(qb.skip).not.toHaveBeenCalled();
    });

    it('should normalize invalid version values before building response search sort expressions', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        {
          responseSource: 'all',
          version: 'v2); DROP TABLE response; --' as unknown as 'v1'
        },
        {
          page: 1,
          limit: 100,
          sortBy: 'code',
          sortDirection: 'desc'
        }
      );

      expect(qb.andWhere).toHaveBeenCalledWith('response.status_v1 IS NOT NULL');
      expect(qb.orderBy).toHaveBeenCalledWith('response.code_v1', 'DESC');
    });

    it('should sort codedStatus response searches through a selected alias before pagination', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { responseSource: 'all', version: 'v3' },
        {
          page: 1,
          limit: 100,
          sortBy: 'codedstatus',
          sortDirection: 'asc'
        }
      );

      expect(qb.orderBy).toHaveBeenCalledWith('effective_coding_status_output', 'ASC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('response.id', 'ASC');
    });

    it('should keep the GeoGebra default ordering when no explicit sort is requested', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { geogebra: true, version: 'v2' },
        { page: 1, limit: 100 }
      );

      expect(qb.orderBy).toHaveBeenCalledWith('response.code_v2', 'ASC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('person.code', 'ASC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('response.id', 'ASC');
    });

    it('should treat GeoGebra all-source searches as base responses', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { geogebra: true, responseSource: 'all' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.is_autocoder_generated IS NOT TRUE'
      );
      expect(qb.andWhere).not.toHaveBeenCalledWith('response.status_v1 IS NOT NULL');
    });

    it('should include base and derived responses with kodierstatistical statuses when responseSource is all', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { responseSource: 'all' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith('response.status_v1 IS NOT NULL');
      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.status_v1 NOT IN (:...ignoredDerivedCodingStatuses)',
        { ignoredDerivedCodingStatuses: [0, 1, 2, 3, 10] }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'CONCAT(unit.name, CHR(31), response.variableid) IN (:...validVariablePairKeys)',
        { validVariablePairKeys: ['Unit1\u001Fvar1', 'Unit2\u001Fvar2'] }
      );
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        'response.is_autocoder_generated IS NOT TRUE'
      );
    });

    it('should apply codedStatus through the effective version status expression', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { codedStatus: 'CODING_COMPLETE', version: 'v3', responseSource: 'all' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('COALESCE(response.status_v3'),
        { codedStatus: 5 }
      );
    });

    it.each(['v1', 'v2'] as const)('returns the effective %s status alongside the stored v1 status', async version => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '1', firstId: 1 }]);
      qb.getRawAndEntities.mockResolvedValue({
        entities: [{
          id: 1,
          variableid: '01',
          value: 'answer',
          status: 5,
          status_v1: 8,
          status_v2: null,
          status_v3: null,
          code_v1: null,
          code_v2: null,
          code_v3: null,
          score_v1: null,
          score_v2: null,
          score_v3: null,
          unit: {
            id: 2,
            name: 'Unit1',
            alias: null,
            booklet: {
              id: 3,
              bookletinfo: { name: 'Booklet1' },
              person: {
                id: 4,
                login: 'login',
                code: 'code',
                group: 'group'
              }
            }
          }
        }],
        raw: [{ effective_coding_status_output: '8' }]
      });

      const result = await service.searchResponses(
        1,
        { version, responseSource: 'all' },
        { page: 1, limit: 100 }
      );

      expect(qb.addSelect).toHaveBeenCalledWith(
        `(${getEffectiveCodingStatusExpression(version)})`,
        'effective_coding_status_output'
      );
      expect(qb.select).toHaveBeenCalledWith('COUNT(*)', 'total');
      expect(qb.andWhere).toHaveBeenCalledWith('response.id >= :firstId', { firstId: 1 });
      expect(dataSource.transaction).toHaveBeenCalledWith('REPEATABLE READ', expect.any(Function));
      expect(qb.setQueryRunner).toHaveBeenCalledWith((dataSource.createQueryRunner as jest.Mock).mock.results[0].value);
      const [columns] = qb.select.mock.calls[0];
      expect(columns.filter((column: string) => column.startsWith('person.'))).toEqual([
        'person.id', 'person.login', 'person.code', 'person.group'
      ]);
      expect(qb.innerJoinAndSelect).not.toHaveBeenCalled();
      expect(qb.offset).toHaveBeenCalledWith(0);
      expect(qb.limit).toHaveBeenCalledWith(100);
      expect(result.data[0]).toMatchObject({
        codedStatus: 'CODING_INCOMPLETE',
        status_v1: 'CODING_INCOMPLETE',
        status_v2: 'UNSET'
      });
    });

    it.each(['5', 'CODING_COMPLETE'])('starts the default v1 page at the first matching ID for %s', async codedStatus => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '250', firstId: 42000 }]);
      qb.getRawAndEntities.mockResolvedValue({ entities: [], raw: [] });

      await service.searchResponses(23, { version: 'v1', codedStatus, responseSource: 'all' }, { page: 2, limit: 100 });

      expect(qb.addSelect).toHaveBeenCalledWith('MIN(response.id)', 'firstId');
      expect(qb.andWhere).toHaveBeenCalledWith('response.id >= :firstId', { firstId: 42000 });
      expect(qb.orderBy).toHaveBeenCalledWith('response.id', 'ASC');
      expect(qb.offset).toHaveBeenCalledWith(100);
      expect(dataSource.transaction).toHaveBeenCalledWith('REPEATABLE READ', expect.any(Function));
    });

    it('keeps explicitly sorted v1 status pages independent of the minimum ID', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(23, { version: 'v1', codedStatus: '5' }, { sortBy: 'unitname' });

      expect(qb.addSelect).not.toHaveBeenCalledWith('MIN(response.id)', 'firstId');
      expect(qb.orderBy).toHaveBeenCalledWith('unit.name', 'ASC');
    });

    it('should apply DERIVE_ERROR codedStatus filters numerically', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { codedStatus: 'DERIVE_ERROR', version: 'v1', responseSource: 'all' },
        { page: 1, limit: 100 }
      );

      expect(qb.addSelect).not.toHaveBeenCalledWith('MIN(response.id)', 'firstId');
      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.status_v1 = :codedStatus',
        { codedStatus: 4 }
      );
    });

    it('should return no response search results for invalid codedStatus filters', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { codedStatus: 'NOPE', responseSource: 'all' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith('1=0');
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        expect.stringContaining(' = :codedStatus'),
        expect.any(Object)
      );
    });

    it('should apply the v3 effective status expression for derived-only searches', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { derivedOnly: true, version: 'v3' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('COALESCE(response.status_v3'),
        { ignoredDerivedCodingStatuses: [0, 1, 2, 3, 10] }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('NOT IN (:...ignoredDerivedCodingStatuses)'),
        { ignoredDerivedCodingStatuses: [0, 1, 2, 3, 10] }
      );
    });

    it('should return no derived/all coding responses when no valid coding variables exist', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      codingListService.getValidVariablePairKeys.mockResolvedValue([]);
      qb.getRawMany.mockResolvedValue([{ total: '0' }]);

      await service.searchResponses(
        1,
        { responseSource: 'all' },
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith('1 = 0');
    });
  });

  describe('getResponsesByStatus', () => {
    it('should filter details to visible coding status and valid coding variables', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getManyAndCount.mockResolvedValue([[], 2180]);

      const result = await service.getResponsesByStatus(
        1,
        '5',
        'v1',
        { page: 1, limit: 100 }
      );

      expect(qb.where).toHaveBeenCalledWith(
        'response.status IN (:...codingResponseStatuses)',
        { codingResponseStatuses: [1, 2, 3] }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.status_v1 = :statusParam',
        { statusParam: 5 }
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'CONCAT(unit.name, CHR(31), response.variableid) IN (:...validVariablePairKeys)',
        { validVariablePairKeys: ['Unit1\u001Fvar1', 'Unit2\u001Fvar2'] }
      );
      expect(result).toEqual([[], 2180]);
    });

    it('should use the selected coding version for status filtering', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getManyAndCount.mockResolvedValue([[], 0]);

      await service.getResponsesByStatus(
        1,
        'CODING_COMPLETE',
        'v3',
        { page: 1, limit: 100 }
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('COALESCE(response.status_v3'),
        { statusParam: 5 }
      );
    });

    it('should return no details for ignored raw statistics statuses', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);

      const result = await service.getResponsesByStatus(
        1,
        'NOT_REACHED',
        'v1',
        { page: 1, limit: 100 }
      );

      expect(result).toEqual([[], 0]);
      expect(qb.getManyAndCount).not.toHaveBeenCalled();
    });
  });

  describe('getWorkspaceTestResultsOverview', () => {
    it('should return correct statistics', async () => {
      const workspaceId = 1;

      (personsRepository.count as jest.Mock).mockResolvedValue(10);

      const personQb = mockQueryBuilder();
      (personsRepository.createQueryBuilder as jest.Mock).mockReturnValue(personQb);
      personQb.getRawMany.mockResolvedValue([{ group: 'group1' }, { group: 'group2' }]);
      personQb.getRawOne.mockResolvedValue({ count: 2 });

      const bookletQb = mockQueryBuilder();
      (bookletRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletQb);
      bookletQb.getRawMany.mockResolvedValue([{ name: 'booklet1' }]);
      bookletQb.getRawOne.mockResolvedValue({ count: 1 });

      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getRawMany.mockResolvedValue(['unit1', 'unit2']);
      unitQb.getRawOne.mockResolvedValue({ count: 2 });

      const responseStatusQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseStatusQb);
      responseStatusQb.getRawMany.mockResolvedValue([
        { status: '0', count: '5' },
        { status: '1', count: '10' },
        { status: '99', count: '3' }
      ]);

      const sessionBrowserQb = mockQueryBuilder();
      const sessionOsQb = mockQueryBuilder();
      const sessionScreenQb = mockQueryBuilder();
      (sessionRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(sessionBrowserQb)
        .mockReturnValueOnce(sessionOsQb)
        .mockReturnValueOnce(sessionScreenQb);

      sessionBrowserQb.getRawMany.mockResolvedValue([{ value: 'Chrome', count: 20 }]);
      sessionOsQb.getRawMany.mockResolvedValue([{ value: 'Windows', count: 20 }]);
      sessionScreenQb.getRawMany.mockResolvedValue([{ value: '1920x1080', count: 20 }]);

      const result = await service.getWorkspaceTestResultsOverview(workspaceId);

      expect(result.testPersons).toBe(10);
      expect(result.testGroups).toBe(2);
      expect(result.uniqueBooklets).toBe(1); // 1 booklet row mock
      expect(result.uniqueUnits).toBe(2);
      expect(result.uniqueResponses).toBe(18);
      expect(result.responseStatusCounts).toEqual({ UNSET: 5, NOT_REACHED: 10, 99: 3 });
      expect(result.sessionBrowserCounts).toEqual({ Chrome: 20 });
      expect(responseRepository.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(responseStatusQb.getCount).not.toHaveBeenCalled();
      expect(responseStatusQb.andWhere).toHaveBeenCalledWith(
        'response.is_autocoder_generated IS NOT TRUE'
      );
    });

    it('should handle ignored units correctly', async () => {
      const workspaceId = 1;

      (workspaceExclusionService.resolveExclusionsForQueries as jest.Mock).mockResolvedValue({
        globalIgnoredUnits: ['unit1.xml'],
        ignoredBooklets: [],
        testletIgnoredUnits: []
      });
      (personsRepository.count as jest.Mock).mockResolvedValue(5);

      // default mocks for the rest to avoid errors
      const qb = mockQueryBuilder();
      qb.getRawMany.mockResolvedValue([]);
      qb.getCount.mockResolvedValue(0);
      (personsRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      (bookletRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);

      // Mock specific unit query for inspection
      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getRawMany.mockResolvedValue([]);

      // Mock response qb for inspection
      const responseQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseQb);
      responseQb.getCount.mockResolvedValue(0);
      responseQb.getRawMany.mockResolvedValue([]);

      (sessionRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);

      const emptyOverview = await service.getWorkspaceTestResultsOverview(workspaceId);
      expect(emptyOverview.uniqueResponses).toBe(0);

      expect(unitQb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("REGEXP_REPLACE(UPPER(unit.name), '\\.XML$', '', 'i') NOT IN"),
        expect.objectContaining({ workspaceExclusionIgnoredUnits: ['UNIT1'] }) // .XML stripped and uppercase
      );
    });
  });

  describe('findPersonTestResults', () => {
    it('matches booklet search for global and booklet-specific exclusions without losing aliases or response IDs', async () => {
      jest.mocked(workspaceExclusionService.resolveExclusionsForQueries).mockResolvedValue({
        ignoredBooklets: [],
        globalIgnoredUnits: [' global.XML '],
        testletIgnoredUnits: [{ bookletId: ' a ', unitId: 'LOCAL.xml' }]
      });
      const response = {
        id: 11, unitid: 3, variableid: 'v', status: 3, value: 'answer'
      };
      const units = [
        { id: 1, name: 'Global', bookletid: 10 },
        { id: 2, name: ' Local ', bookletid: 10 },
        {
          id: 3, name: 'Local.XML', bookletid: 20, alias: 'A', responses: [response, response]
        },
        { id: 4, name: ' Global.xml ', bookletid: 20 }
      ];
      const person = {
        id: 7, login: 'user', group: 'group', code: 'code'
      };
      const booklets = [
        {
          id: 10, bookletinfo: { name: 'A' }, person, units: units.slice(0, 2)
        },
        {
          id: 20, bookletinfo: { name: 'B' }, person, units: units.slice(2)
        }
      ];
      const bookletQuery = mockQueryBuilder();
      bookletQuery.getMany.mockResolvedValue(booklets);
      bookletQuery.getRawMany.mockResolvedValue(booklets.map(booklet => ({
        id: booklet.id, name: booklet.bookletinfo.name, navigationStatus: 'no_logs', shortestRunDurationMs: null
      })));
      bookletQuery.getCount.mockResolvedValue(2);
      (bookletRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletQuery);
      const unitQuery = mockQueryBuilder();
      unitQuery.getMany.mockResolvedValue(units);
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQuery);
      jest.mocked(unitTagService.findAllByUnitIds).mockResolvedValue([]);

      const results = await service.findPersonTestResults(7, 1);
      const search = await service.findBookletsByName(1, 'a');
      expect(results.map(b => b.units.map(u => u.id))).toEqual([[], [3]]);
      expect(search.data.map(b => b.units.map(u => u.unitId))).toEqual([[], [3]]);
      expect(results[1].units[0]).toMatchObject({ alias: 'A', results: [{ id: 11, value: 'answer' }] });
    });

    it('should aggregate test results correctly', async () => {
      const personId = 123;
      const workspaceId = 1;

      (workspaceCoreService.getIgnoredUnits as jest.Mock).mockResolvedValue([]);

      const bookletQb = mockQueryBuilder();
      (bookletRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletQb);
      bookletQb.getRawMany.mockResolvedValue([
        {
          id: 10, name: 'Booklet 1', navigationStatus: 'incomplete', shortestRunDurationMs: null
        }
      ]);

      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getMany.mockResolvedValue([
        {
          id: 101,
          name: 'Unit 1',
          alias: 'U1',
          bookletid: 10,
          responses: [
            {
              id: 1001,
              unitid: 101,
              variableid: 'var1',
              status: 3, // DISPLAYED
              value: 'val1',
              subform: 'sf',
              code_v1: 1,
              score_v1: 2,
              status_v1: 2 // SOURCE_MISSING (example)
            }
          ]
        }
      ]);

      const bookletLogQb = mockQueryBuilder();
      (bookletLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletLogQb);
      bookletLogQb.getMany.mockResolvedValue([
        {
          id: 50, bookletid: 10, ts: 1000, parameter: 'p', key: 'k'
        },
        {
          id: 51, bookletid: 10, ts: null, parameter: null, key: 'missing-time'
        }
      ]);

      (unitTagService.findAllByUnitIds as jest.Mock).mockResolvedValue([
        { unitId: 101, tag: 'tag1', color: 'red' }
      ]);

      const result = await service.findPersonTestResults(personId, workspaceId);

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Booklet 1');

      expect(result[0].logs).toMatchObject([
        { key: 'k', ts: '1000', parameter: 'p' },
        { key: 'missing-time', ts: '', parameter: '' }
      ]);

      expect(result[0].units).toHaveLength(1);
      expect(result[0].units[0].name).toBe('Unit 1');

      expect(result[0].units[0].results).toHaveLength(1);
      expect(result[0].units[0].results[0].status).toBe('VALUE_CHANGED');
      expect(result[0].units[0].results[0].code).toBe(1);

      expect(result[0].units[0].tags).toHaveLength(1);
      expect(result[0].units[0].tags[0].tag).toBe('tag1');
    });
  });

  describe('findFlatResponses', () => {
    it('should filter responses correctly', async () => {
      const workspaceId = 1;
      const options = {
        page: 1,
        limit: 10,
        code: 'abc',
        processingDurationMin: '01:00'
      };

      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getManyAndCount.mockResolvedValue([[], 0]);
      (workspaceCoreService.getIgnoredUnits as jest.Mock).mockResolvedValue([]);

      await service.findFlatResponses(workspaceId, options);

      expect(qb.where).toHaveBeenCalledWith('person.workspace_id = :workspaceId', { workspaceId });
      expect(qb.andWhere).toHaveBeenCalledWith('person.code ILIKE :code', { code: '%abc%' });
    });

    it('should filter variable IDs exactly when wrapped in double quotes', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb)
        .mockReturnValueOnce(countQb);

      await service.findFlatResponses(1, {
        page: 1,
        limit: 10,
        response: ' "01_unique" '
      });

      [dataQb, countQb].forEach(qb => {
        expect(qb.andWhere).toHaveBeenCalledWith(
          'LOWER(response.variableid) = LOWER(:responseExact)',
          { responseExact: '01_unique' }
        );
        expect(qb.andWhere).not.toHaveBeenCalledWith(
          'CASE WHEN person.workspace_id = :workspaceId THEN response.variableid ILIKE :response END',
          expect.anything()
        );
      });
    });

    it('should keep the default variable ID contains search', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb)
        .mockReturnValueOnce(countQb);

      await service.findFlatResponses(1, {
        page: 1,
        limit: 10,
        response: '01'
      });

      [dataQb, countQb].forEach(qb => {
        expect(qb.andWhere).toHaveBeenCalledWith(
          'CASE WHEN person.workspace_id = :workspaceId THEN response.variableid ILIKE :response END',
          { response: '%01%' }
        );
      });
    });

    it('should apply regex filters identically to data and count queries', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb)
        .mockReturnValueOnce(countQb);

      await service.findFlatResponses(1, {
        page: 2,
        limit: 10,
        code: '^P-',
        group: '^G[12]$',
        login: 'user-[0-9]+',
        booklet: 'Booklet-[AB]',
        unit: '^Unit',
        response: '^VAR_\\d+$',
        regexSearch: true
      });

      [dataQb, countQb].forEach(qb => {
        expect(qb.andWhere).toHaveBeenCalledWith(
          'person.code ~ :codeRegex',
          { codeRegex: '^P-' }
        );
        expect(qb.andWhere).toHaveBeenCalledWith(
          'person.group ~ :groupRegex',
          { groupRegex: '^G[12]$' }
        );
        expect(qb.andWhere).toHaveBeenCalledWith(
          'person.login ~ :loginRegex',
          { loginRegex: 'user-[0-9]+' }
        );
        expect(qb.andWhere).toHaveBeenCalledWith(
          'bookletinfo.name ~ :bookletRegex',
          { bookletRegex: 'Booklet-[AB]' }
        );
        expect(qb.andWhere).toHaveBeenCalledWith(
          '(unit.alias ~ :unitRegex OR unit.name ~ :unitRegex)',
          { unitRegex: '^Unit' }
        );
        expect(qb.andWhere).toHaveBeenCalledWith(
          'response.variableid ~ :responseRegex',
          { responseRegex: '^VAR_\\d+$' }
        );
      });

      const queryRunner = (dataSource.createQueryRunner as jest.Mock).mock.results[0].value;
      expect(responseRepository.createQueryBuilder).toHaveBeenNthCalledWith(
        1,
        'response',
        queryRunner
      );
      expect(responseRepository.createQueryBuilder).toHaveBeenNthCalledWith(
        2,
        'response',
        queryRunner
      );
      expect(queryRunner.query).toHaveBeenCalledWith(
        "SET LOCAL statement_timeout = '3000ms'"
      );
      expect(queryRunner.query).toHaveBeenCalledWith(
        'SELECT \'\'::text ~ $1::text AS "isValid"',
        ['^P-']
      );
      expect(queryRunner.query).toHaveBeenCalledWith(
        'SELECT \'\'::text ~ $1::text AS "isValid"',
        ['^VAR_\\d+$']
      );
    });

    it('rejects a PostgreSQL-invalid pattern during preflight', async () => {
      const queryRunner = (dataSource.createQueryRunner as jest.Mock)();
      queryRunner.query.mockImplementation((sql: string) => {
        if (sql.startsWith('SELECT')) {
          return Promise.reject(Object.assign(
            new Error('invalid regular expression: quantifier operand invalid'),
            { code: '2201B' }
          ));
        }
        return Promise.resolve([]);
      });
      (dataSource.createQueryRunner as jest.Mock).mockReturnValue(queryRunner);

      await expect(service.findFlatResponses(1, {
        page: 1,
        limit: 10,
        response: '(?<name>a)',
        regexSearch: true
      })).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'INVALID_REGEX',
          field: 'response'
        })
      });

      expect(responseRepository.createQueryBuilder).not.toHaveBeenCalled();
      expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
    });

    it('should not apply the regex timeout without a regex text filter', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb)
        .mockReturnValueOnce(countQb);

      await service.findFlatResponses(1, {
        page: 1,
        limit: 10,
        regexSearch: true,
        responseStatus: 'VALUE_CHANGED'
      });

      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
      expect(responseRepository.createQueryBuilder).toHaveBeenNthCalledWith(
        1,
        'response',
        undefined
      );
      expect(responseRepository.createQueryBuilder).toHaveBeenNthCalledWith(
        2,
        'response',
        undefined
      );
    });

    it('should apply a timeout and search the displayed response value prefix', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb)
        .mockReturnValueOnce(countQb);

      await service.findFlatResponses(1, {
        page: 2,
        limit: 10,
        responseValue: 'needle'
      });

      const queryRunner = (dataSource.createQueryRunner as jest.Mock)
        .mock.results[0].value;
      expect(queryRunner.query).toHaveBeenCalledWith(
        "SET LOCAL statement_timeout = '15000ms'"
      );
      expect(responseRepository.createQueryBuilder).toHaveBeenNthCalledWith(
        1,
        'response',
        queryRunner
      );
      [dataQb, countQb].forEach(qb => {
        expect(qb.andWhere).toHaveBeenCalledWith(
          'LEFT(response.value, 2000) ILIKE :responseValue',
          { responseValue: '%needle%' }
        );
        expect(qb.andWhere).not.toHaveBeenCalledWith(
          expect.stringContaining('LENGTH(response.value)'),
          expect.anything()
        );
      });
      expect(countQb.select).toHaveBeenCalledWith(
        'COUNT(response.id)',
        'cnt'
      );
    });

    it.each([
      [{ hasValue: 'yes' }, 'BTRIM(SUBSTRING(response.value', undefined],
      [{ processingDurationMin: '01:15' }, '>= :processingDurationMinMs', { processingDurationMinMs: 75000, processingDurationMaxMs: null }],
      [{ processingDurationMax: '02:30' }, '<= :processingDurationMaxMs', { processingDurationMinMs: null, processingDurationMaxMs: 150000 }],
      [{ sessionIds: '5, invalid, -1, 8' }, 's.id IN (:...sessionIds)', { sessionIds: [5, 8] }]
    ])('applies %j to both result rows and their total', async (filter, condition, parameters) => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      countQb.getRawOne.mockResolvedValue({ cnt: '3' });
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb).mockReturnValueOnce(countQb);

      const [, total] = await service.findFlatResponses(1, { page: 1, limit: 10, ...filter });

      expect(total).toBe(3);
      for (const qb of [dataQb, countQb]) {
        const matches = qb.andWhere.mock.calls.filter(([sql]) => String(sql).includes(String(condition)));
        expect(matches).toHaveLength(1);
        if (parameters !== undefined) expect(matches[0][1]).toMatchObject(parameters);
      }
    });

    it('uses the same predicates for combined response, duration and session filters', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb).mockReturnValueOnce(countQb);

      await service.findFlatResponses(1, {
        page: 2,
        limit: 15,
        responseStatus: 'VALUE_CHANGED',
        geogebra: '1',
        audioLow: 'yes',
        hasValue: 'true',
        shortProcessing: 'true',
        processingDurations: 'Kurz,Lang',
        processingDurationMin: '00:05',
        processingDurationMax: '10:00',
        longLoading: 'true',
        unitProgress: 'vollständig,unvollständig',
        sessionBrowsers: 'Firefox',
        sessionOs: 'Linux',
        sessionScreens: '1920x1080',
        sessionIds: '5,8'
      });

      expect(countQb.andWhere.mock.calls).toEqual(dataQb.andWhere.mock.calls);
      expect(dataQb.offset).toHaveBeenCalledWith(15);
      expect(dataQb.limit).toHaveBeenCalledWith(15);
      expect(countQb.offset).not.toHaveBeenCalled();
      expect(countQb.limit).not.toHaveBeenCalled();
    });

    it('should filter tags in the count query without multiplying rows', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb)
        .mockReturnValueOnce(countQb);

      await service.findFlatResponses(1, {
        page: 1,
        limit: 10,
        tags: 'review'
      });

      expect(countQb.leftJoin).not.toHaveBeenCalledWith('unit.tags', 'unitTag');
      expect(countQb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('FROM unit_tag matching_tag'),
        { tags: '%review%' }
      );
      expect(countQb.select).toHaveBeenCalledWith(
        'COUNT(response.id)',
        'cnt'
      );
    });

    it('should reject overlong regex filters as bad requests', async () => {
      await expect(service.findFlatResponses(1, {
        page: 1,
        limit: 10,
        response: 'a'.repeat(257),
        regexSearch: true
      })).rejects.toThrow('pattern must not exceed 256 characters');
    });

    it('should convert PostgreSQL regex timeouts into bad request errors', async () => {
      const dataQb = mockQueryBuilder();
      const countQb = mockQueryBuilder();
      dataQb.getRawMany.mockRejectedValue({
        code: '57014',
        message: 'canceling statement due to statement timeout'
      });
      (responseRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(dataQb)
        .mockReturnValueOnce(countQb);

      await expect(service.findFlatResponses(1, {
        page: 1,
        limit: 10,
        response: '(a+)+$',
        regexSearch: true
      })).rejects.toThrow('Regular expression search timed out');
    });

    it('should not calculate log anomaly summaries for rows by default', async () => {
      const workspaceId = 1;
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getManyAndCount.mockResolvedValue([[], 0]);
      (workspaceCoreService.getIgnoredUnits as jest.Mock).mockResolvedValue([]);
      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      const anomalySpy = jest.spyOn(
        serviceWithLogAnomalyLookup,
        'findLogAnomaliesForBooklets'
      );

      await service.findFlatResponses(workspaceId, { page: 1, limit: 10 });

      expect(anomalySpy).not.toHaveBeenCalled();
    });

    it('should calculate log anomaly summaries for rows when explicitly requested', async () => {
      const workspaceId = 1;
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getManyAndCount.mockResolvedValue([[], 0]);
      (workspaceCoreService.getIgnoredUnits as jest.Mock).mockResolvedValue([]);
      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      const anomalySpy = jest.spyOn(
        serviceWithLogAnomalyLookup,
        'findLogAnomaliesForBooklets'
      ).mockResolvedValue(new Map());

      await service.findFlatResponses(workspaceId, {
        page: 1,
        limit: 10,
        includeLogAnomalies: 'true'
      });

      expect(anomalySpy).toHaveBeenCalled();
    });
  });

  describe('findFlatResponseFrequencies', () => {
    it('should return response-value frequencies as proportions', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany
        .mockResolvedValueOnce([{
          unitKey: 'Unit A',
          variableId: 'variable-1',
          total: '10'
        }])
        .mockResolvedValueOnce([{
          unitKey: 'Unit A',
          variableId: 'variable-1',
          value: 'answer-a',
          count: '2'
        }]);

      const result = await service.findFlatResponseFrequencies(1, [{
        unitKey: 'Unit A',
        variableId: 'variable-1',
        values: ['answer-a']
      }]);

      expect(result['Unit%20A:variable-1']).toEqual({
        total: 10,
        values: [{
          value: 'answer-a',
          count: 2,
          p: 0.2
        }]
      });
    });
  });

  describe('findLogAnomaliesForBooklets', () => {
    const thresholds = {
      longLoadingThresholdMs: 5000,
      focusLostThresholdMs: 300000,
      sessionSpanThresholdMs: 86400000,
      repeatedStartThreshold: 2
    };

    it('keeps every event in a large log batch and handles repeated unit starts', async () => {
      const bookletLogQb = mockQueryBuilder();
      const unitQb = mockQueryBuilder();
      const unitLogQb = mockQueryBuilder();
      (bookletLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletLogQb);
      (sessionRepository.createQueryBuilder as jest.Mock).mockReturnValue(mockQueryBuilder());
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      (unitLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitLogQb);
      const eventCount = 200000;
      bookletLogQb.getRawMany.mockResolvedValue(Array.from({ length: eventCount }, (_, index) => ({
        bookletid: 1, key: 'CONNECTION', parameter: 'LOST', ts: index + 1
      })));
      unitQb.getMany.mockResolvedValue([{ id: 11, bookletid: 1 }]);
      unitLogQb.getRawMany.mockResolvedValue(Array.from({ length: 800 }, (_, index) => ({
        unitid: 11, key: index < 400 ? 'STARTED' : 'ENDED', ts: 1000 + index * 10
      })));

      const result = await fixture.anomalies.findLogAnomaliesForBooklets([1], thresholds);
      expect(result.get(1)).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'connection_lost', count: eventCount }),
        expect.objectContaining({ code: 'unit_duration_long', count: 1, evidence: expect.stringContaining('7990 ms') })
      ]));
    });

    it('should split booklet-scoped log anomaly lookups into batches', async () => {
      const bookletIds = Array.from({ length: 1001 }, (_, index) => index + 1);
      const bookletLogQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];
      const sessionQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];
      const unitQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];
      (bookletLogRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          bookletLogQbs.push(qb);
          return qb;
        });
      (sessionRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          sessionQbs.push(qb);
          return qb;
        });
      (unitRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          unitQbs.push(qb);
          return qb;
        });

      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      await serviceWithLogAnomalyLookup.findLogAnomaliesForBooklets(
        bookletIds,
        thresholds
      );

      expect(bookletLogQbs).toHaveLength(2);
      expect(sessionQbs).toHaveLength(2);
      expect(unitQbs).toHaveLength(2);
      expect(bookletLogQbs[0].where.mock.calls[0][1].bookletIds)
        .toHaveLength(1000);
      expect(bookletLogQbs[1].where.mock.calls[0][1].bookletIds)
        .toEqual([1001]);
    });

    it('should fully process each booklet batch before starting the next', async () => {
      const bookletIds = Array.from({ length: 2001 }, (_, index) => index + 1);
      let resolveFirstBookletBatch: ((rows: BookletLog[]) => void) | undefined;
      const firstBookletBatch = new Promise<BookletLog[]>(resolve => {
        resolveFirstBookletBatch = resolve;
      });
      const bookletLogQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];
      const sessionQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];
      const unitQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];

      (bookletLogRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          if (bookletLogQbs.length === 0) {
            qb.getRawMany.mockReturnValue(firstBookletBatch);
          }
          bookletLogQbs.push(qb);
          return qb;
        });
      (sessionRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          sessionQbs.push(qb);
          return qb;
        });
      (unitRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          unitQbs.push(qb);
          return qb;
        });

      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      const resultPromise =
        serviceWithLogAnomalyLookup.findLogAnomaliesForBooklets(
          bookletIds,
          thresholds
        );
      await Promise.resolve();

      expect(bookletLogQbs).toHaveLength(1);
      expect(sessionQbs).toHaveLength(1);
      expect(unitQbs).toHaveLength(1);

      resolveFirstBookletBatch?.([]);
      await resultPromise;

      expect(bookletLogQbs).toHaveLength(3);
      expect(sessionQbs).toHaveLength(3);
      expect(unitQbs).toHaveLength(3);
      expect(bookletLogQbs[2].where.mock.calls[0][1].bookletIds)
        .toEqual([2001]);
    });

    it('should stop after a failed batch and log its context', async () => {
      const bookletIds = Array.from({ length: 2001 }, (_, index) => index + 1);
      const failure = new Error('database unavailable');
      const bookletLogQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];
      const loggerError = jest.mocked(Logger.prototype.error);
      loggerError.mockClear();

      (bookletLogRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          if (bookletLogQbs.length === 1) {
            qb.getRawMany.mockRejectedValue(failure);
          }
          bookletLogQbs.push(qb);
          return qb;
        });

      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      await expect(
        serviceWithLogAnomalyLookup.findLogAnomaliesForBooklets(
          bookletIds,
          thresholds
        )
      ).rejects.toBe(failure);

      expect(bookletLogQbs).toHaveLength(2);
      expect(loggerError).toHaveBeenCalledWith(
        expect.stringContaining(
          'Log anomaly batch 2/3 failed for 1000 booklet(s) during load-and-analysis'
        ),
        expect.any(String)
      );
    });

    it('should aggregate the summary from completed batches', async () => {
      const bookletQb = mockQueryBuilder();
      const bookletRows = Array.from({ length: 2001 }, (_, index) => ({
        id: index + 1
      }));
      (bookletRepository.createQueryBuilder as jest.Mock)
        .mockReturnValue(bookletQb);
      bookletQb.getRawMany.mockResolvedValue(bookletRows);

      const batchService = fixture.anomalies as unknown as {
        findLogAnomaliesForBookletBatch: (
          bookletIds: number[],
          logThresholds: typeof thresholds,
          exclusions?: unknown
        ) => Promise<Map<number, Array<{
          code: string;
          severity: 'critical' | 'warning' | 'info';
          label: string;
          evidence: string;
          count: number;
        }>>>;
      };
      jest.spyOn(batchService, 'findLogAnomaliesForBookletBatch')
        .mockResolvedValueOnce(new Map([[1, [{
          code: 'controller_error',
          severity: 'critical',
          label: 'Controller-Fehler',
          evidence: 'error',
          count: 1
        }]]]))
        .mockResolvedValueOnce(new Map([[1001, [{
          code: 'connection_lost',
          severity: 'critical',
          label: 'Verbindung verloren',
          evidence: 'lost',
          count: 3
        }]]]))
        .mockResolvedValueOnce(new Map([[2001, [{
          code: 'orphan_logs',
          severity: 'info',
          label: 'Logs ohne Start',
          evidence: 'orphan',
          count: 1
        }]]]));

      await expect(service.getLogAnomalySummary(1)).resolves.toEqual({
        totalBooklets: 2001,
        bookletsWithLogs: 3,
        affectedBooklets: 2,
        reviewWithResponses: 0,
        criticalBooklets: 2,
        warningBooklets: 0,
        infoBooklets: 1,
        totalAnomalyRules: 3,
        totalAnomalyEvents: 5,
        byCode: {
          controller_error: 1,
          connection_lost: 1,
          orphan_logs: 1
        }
      });
      expect(batchService.findLogAnomaliesForBookletBatch)
        .toHaveBeenCalledTimes(3);
    });

    it('loads one scoped booklet without a unit or visible answers', async () => {
      const query = mockQueryBuilder();
      (bookletRepository.createQueryBuilder as jest.Mock).mockReturnValue(query);
      query.getRawOne.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ navigationStatus: 'no_logs' });
      await expect(service.findBookletLogs(7, 42)).rejects.toThrow('Booklet not found.');
      expect(query.where).toHaveBeenCalledWith('person.workspace_id = :workspaceId', { workspaceId: 7 });
      expect(query.andWhere).toHaveBeenCalledWith('person.consider = TRUE');
      expect(bookletLogRepository.createQueryBuilder).not.toHaveBeenCalled();
      await expect(service.findBookletLogs(7, 42)).resolves.toEqual({
        bookletId: 42, logs: [], sessions: [], units: [], navigationStatus: 'no_logs'
      });
    });

    it('pages a dense unit and resolves tied events across pages', async () => {
      const qb = mockQueryBuilder();
      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getMany.mockResolvedValue([{ id: 11, bookletid: 1 }]);
      (unitLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getRawMany.mockResolvedValueOnce(Array.from({ length: 25000 }, (_, i) => ({
        unitid: 11, id: i + 1, key: 'PLAYER', parameter: 'LOADING', ts: 1
      }))).mockResolvedValueOnce([{
        unitid: 11, id: 25001, key: 'PLAYER', parameter: 'RUNNING', ts: 1
      }]);
      const result = await fixture.anomalies.findLogAnomaliesForBooklets([1], thresholds);
      expect(qb.limit).toHaveBeenCalledWith(25000);
      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('lastUnit'), { lastUnit: 11, lastId: 25000 });
      expect(result.get(1)?.map(item => item.code)).toContain('player_run_unclear');
    });

    it('should split unit log lookups into batches', async () => {
      const bookletLogQb = mockQueryBuilder();
      const sessionQb = mockQueryBuilder();
      const unitQb = mockQueryBuilder();
      const unitLogQbs: Array<ReturnType<typeof mockQueryBuilder>> = [];
      (bookletLogRepository.createQueryBuilder as jest.Mock)
        .mockReturnValue(bookletLogQb);
      (sessionRepository.createQueryBuilder as jest.Mock)
        .mockReturnValue(sessionQb);
      (unitRepository.createQueryBuilder as jest.Mock)
        .mockReturnValue(unitQb);
      (unitLogRepository.createQueryBuilder as jest.Mock)
        .mockImplementation(() => {
          const qb = mockQueryBuilder();
          unitLogQbs.push(qb);
          return qb;
        });
      unitQb.getMany.mockResolvedValue(
        Array.from({ length: 1001 }, (_, index) => ({
          id: index + 1,
          bookletid: 1,
          name: `unit-${index + 1}.xml`,
          alias: `unit-${index + 1}`
        }))
      );

      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      await serviceWithLogAnomalyLookup.findLogAnomaliesForBooklets(
        [1],
        thresholds
      );

      expect(unitLogQbs).toHaveLength(2);
      expect(unitLogQbs[0].where.mock.calls[0][1].unitIds)
        .toHaveLength(1000);
      expect(unitLogQbs[1].where.mock.calls[0][1].unitIds)
        .toEqual([1001]);
    });

    it('should ignore unit STARTED/ENDED as a resource loading measurement', async () => {
      const bookletLogQb = mockQueryBuilder();
      const sessionQb = mockQueryBuilder();
      const unitQb = mockQueryBuilder();
      const unitLogQb = mockQueryBuilder();
      (bookletLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletLogQb);
      (sessionRepository.createQueryBuilder as jest.Mock).mockReturnValue(sessionQb);
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      (unitLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitLogQb);
      bookletLogQb.getRawMany.mockResolvedValue([]);
      sessionQb.getRawMany.mockResolvedValue([]);
      unitQb.getMany.mockResolvedValue([
        {
          id: 11,
          bookletid: 1,
          name: 'unit-a.xml',
          alias: 'unit-a'
        }
      ]);
      unitLogQb.getRawMany.mockResolvedValue([
        {
          id: 1,
          unitid: 11,
          key: 'STARTED',
          parameter: null,
          ts: 1000
        },
        {
          id: 2,
          unitid: 11,
          key: 'ENDED',
          parameter: null,
          ts: 8000
        }
      ]);

      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      const anomaliesByBooklet =
        await serviceWithLogAnomalyLookup.findLogAnomaliesForBooklets(
          [1],
          thresholds
        );
      const anomalies = anomaliesByBooklet.get(1) as Array<{
        code: string;
        evidence: string;
        count: number;
      }>;

      expect(anomalies).toContainEqual(expect.objectContaining({ code: 'unit_duration_long', count: 1 }));
      expect(anomalies || []).not.toContainEqual(expect.objectContaining({ code: 'long_loading' }));
    });

    it('should not report long loading from null unit STARTED timestamps', async () => {
      const bookletLogQb = mockQueryBuilder();
      const sessionQb = mockQueryBuilder();
      const unitQb = mockQueryBuilder();
      const unitLogQb = mockQueryBuilder();
      (bookletLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletLogQb);
      (sessionRepository.createQueryBuilder as jest.Mock).mockReturnValue(sessionQb);
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      (unitLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitLogQb);
      bookletLogQb.getRawMany.mockResolvedValue([]);
      sessionQb.getRawMany.mockResolvedValue([]);
      unitQb.getMany.mockResolvedValue([
        {
          id: 11,
          bookletid: 1,
          name: 'unit-a.xml',
          alias: 'unit-a'
        }
      ]);
      unitLogQb.getRawMany.mockResolvedValue([
        {
          id: 1,
          unitid: 11,
          key: 'STARTED',
          parameter: null,
          ts: null
        },
        {
          id: 2,
          unitid: 11,
          key: 'ENDED',
          parameter: null,
          ts: 8000
        }
      ]);

      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      const anomaliesByBooklet =
        await serviceWithLogAnomalyLookup.findLogAnomaliesForBooklets(
          [1],
          thresholds
        );
      const anomalies = (anomaliesByBooklet.get(1) || []) as Array<{
        code: string;
      }>;

      expect(
        anomalies.some(anomaly => anomaly.code === 'long_loading')
      ).toBe(false);
    });

    it('should ignore unit-based anomalies for globally ignored units', async () => {
      const bookletNameQb = mockQueryBuilder();
      const bookletLogQb = mockQueryBuilder();
      const sessionQb = mockQueryBuilder();
      const unitQb = mockQueryBuilder();
      const unitLogQb = mockQueryBuilder();
      (bookletRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletNameQb);
      (bookletLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(bookletLogQb);
      (sessionRepository.createQueryBuilder as jest.Mock).mockReturnValue(sessionQb);
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      (unitLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitLogQb);
      bookletNameQb.getRawMany.mockResolvedValue([
        { id: 1, name: 'booklet-a' }
      ]);
      bookletLogQb.getRawMany.mockResolvedValue([]);
      sessionQb.getRawMany.mockResolvedValue([]);
      unitQb.getMany.mockResolvedValue([
        {
          id: 11,
          bookletid: 1,
          name: 'ignored-unit.xml',
          alias: 'ignored-unit'
        }
      ]);
      unitLogQb.getRawMany.mockResolvedValue([
        {
          id: 1,
          unitid: 11,
          key: 'PLAYER',
          parameter: 'LOADING',
          ts: 1000
        }
      ]);

      const serviceWithLogAnomalyLookup =
        fixture.anomalies as unknown as WorkspaceTestResultsServiceWithLogAnomalyLookup;
      const anomaliesByBooklet =
        await serviceWithLogAnomalyLookup.findLogAnomaliesForBooklets(
          [1],
          thresholds,
          {
            globalIgnoredUnits: ['ignored-unit.xml'],
            ignoredBooklets: [],
            testletIgnoredUnits: []
          }
        );

      expect(anomaliesByBooklet.get(1)).toEqual([expect.objectContaining({ code: 'booklet_logs_missing' })]);
      expect(unitLogRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('applies the same exclusions to filtered IDs as to the summary', async () => {
      const names = mockQueryBuilder();
      const units = mockQueryBuilder();
      names.getRawMany.mockResolvedValue([{ id: 1, name: 'BOOKLET-A' }]);
      units.getMany.mockResolvedValue([
        {
          id: 1, bookletid: 1, name: 'A', alias: 'ignored-unit.xml'
        },
        {
          id: 2, bookletid: 1, name: 'testlet-unit.xml', alias: 'B'
        }
      ]);
      (bookletRepository.createQueryBuilder as jest.Mock).mockReturnValue(names);
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(units);
      (bookletLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(mockQueryBuilder());
      (sessionRepository.createQueryBuilder as jest.Mock).mockReturnValue(mockQueryBuilder());
      await expect(fixture.anomalies.filterBookletIds([1], ['unit_progress_incomplete'], thresholds, {
        globalIgnoredUnits: ['IGNORED-UNIT'],
        ignoredBooklets: [],
        testletIgnoredUnits: [{ bookletId: 'BOOKLET-A', unitId: 'TESTLET-UNIT' }]
      })).resolves.toEqual([]);
      expect(unitLogRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('uses the last session for an open focus interval and the full log span in table filters', async () => {
      const logs = mockQueryBuilder();
      const sessions = mockQueryBuilder();
      (bookletLogRepository.createQueryBuilder as jest.Mock).mockReturnValue(logs);
      (sessionRepository.createQueryBuilder as jest.Mock).mockReturnValue(sessions);
      logs.getRawMany.mockResolvedValue([
        {
          bookletid: 1, ts: 1000, key: 'FOCUS', parameter: 'HAS_NOT'
        },
        {
          bookletid: 2, ts: 0, key: 'FOCUS', parameter: 'HAS_NOT'
        },
        {
          bookletid: 3, ts: 1000, key: 'FOCUS', parameter: 'HAS_NOT'
        },
        {
          bookletid: 3, ts: 2000, key: 'FOCUS', parameter: 'HAS'
        }
      ]);
      sessions.getRawMany.mockResolvedValue([1, 2, 3].map(bookletid => ({ bookletid, ts: 86401000 })));
      const filter = (key: string) => fixture.anomalies.filterBookletIds([1, 2, 3], [key], thresholds);
      await expect(filter('focus')).resolves.toEqual([1]);
      await expect(filter('span')).resolves.toEqual([1, 3]);
      expect(unitRepository.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('findWorkspaceResponses', () => {
    it('scopes response list to the workspace and applies exclusions', async () => {
      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      qb.getManyAndCount.mockResolvedValue([[], 0]);
      (workspaceExclusionService.resolveExclusionsForQueries as jest.Mock).mockResolvedValue({
        globalIgnoredUnits: ['UNIT1'],
        ignoredBooklets: ['BOOKLET1'],
        testletIgnoredUnits: []
      });

      await service.findWorkspaceResponses(1, { page: 1, limit: 10 });

      expect(qb.where).toHaveBeenCalledWith('person.workspace_id = :workspace_id', { workspace_id: 1 });
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("REGEXP_REPLACE(UPPER(unit.name), '\\.XML$', '', 'i') NOT IN"),
        expect.objectContaining({ workspaceExclusionIgnoredUnits: ['UNIT1'] })
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('UPPER(bookletinfo.name) NOT IN'),
        expect.objectContaining({ workspaceExclusionIgnoredBooklets: ['BOOKLET1'] })
      );
    });
  });

  describe('findUnitResponse', () => {
    const expectReplayError = async (
      promise: Promise<unknown>,
      code: string
    ): Promise<void> => {
      try {
        await promise;
        throw new Error('Expected ReplayResourceNotFoundError');
      } catch (error) {
        expect(error).toBeInstanceOf(ReplayResourceNotFoundError);
        expect((error as ReplayResourceNotFoundError).code).toBe(code);
      }
    };

    it('rebuilds legacy cached responses with named player statuses and reuses the updated result', async () => {
      const connector = 'login@code@group@booklet';
      const rows = [
        {
          variableid: 'answer', value: 'text', status: 3, subform: 'elementCodes'
        },
        {
          variableid: 'seen', value: null, status: 2, subform: 'elementCodes'
        },
        {
          variableid: 'empty', value: null, status: 0, subform: 'elementCodes'
        },
        {
          variableid: 'unknown', value: null, status: 99, subform: 'elementCodes'
        }
      ];
      const cached = new Map<string, { responses: { id: string; content: string }[] }>();
      cached.set(`1:${connector}:unit:v7`, {
        responses: [{
          id: 'elementCodes',
          content: JSON.stringify([{ id: 'answer', value: 'text', status: 3 }])
        }]
      });
      cacheService.get.mockImplementation(key => cached.get(key));
      cacheService.set.mockImplementation((key, result) => cached.set(key, result));
      const unitQb = mockQueryBuilder();
      unitQb.getRawOne.mockResolvedValue({ unitId: 77 });
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      const responseQb = mockQueryBuilder();
      responseQb.getRawMany.mockResolvedValue(rows);
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseQb);

      const result = await service.findUnitResponse(1, connector, 'unit');

      expect(result.responses).toHaveLength(1);
      expect(result.responses[0].id).toBe('elementCodes');
      expect(JSON.parse(result.responses[0].content)).toEqual([
        { id: 'answer', value: 'text', status: 'VALUE_CHANGED' },
        { id: 'seen', value: null, status: 'DISPLAYED' },
        { id: 'empty', value: null, status: 'UNSET' },
        { id: 'unknown', value: null, status: 'UNSET' }
      ]);
      await expect(service.findUnitResponse(1, connector, 'unit')).resolves.toEqual(result);
      expect(responseQb.getRawMany).toHaveBeenCalledTimes(1);
    });

    it('returns no replay responses for an ignored booklet without looking up the unit', async () => {
      (workspaceExclusionService.resolveExclusionsForQueries as jest.Mock).mockResolvedValue({
        globalIgnoredUnits: [],
        ignoredBooklets: ['BOOKLET-A'],
        testletIgnoredUnits: []
      });

      const result = await service.findUnitResponse(
        1,
        'login-a@code-a@group-a@BOOKLET-A',
        'unit-original-id'
      );

      expect(result).toEqual({ responses: [] });
      expect(unitRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('should look up replay units by alias or name in one query and prefer aliases', async () => {
      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getRawOne.mockResolvedValue({ unitId: 77 });

      const responseQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseQb);
      responseQb.getRawMany.mockResolvedValue([]);

      const result = await service.findUnitResponse(
        1,
        'login-a@code-a@group-a@booklet-a',
        'unit-original-id'
      );

      expect(result).toEqual({ responses: [] });
      expect(unitQb.andWhere).toHaveBeenCalledWith(
        '(unit.alias = :unitId OR unit.name = :unitId)',
        {
          unitId: 'unit-original-id'
        }
      );
      expect(unitQb.orderBy).toHaveBeenCalledWith(
        'CASE WHEN unit.alias = :unitId THEN 0 ELSE 1 END',
        'ASC'
      );
      expect(unitQb.limit).toHaveBeenCalledWith(1);
      expect(unitRepository.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it('should keep an empty replay code segment when looking up a unit', async () => {
      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getRawOne.mockResolvedValue({ unitId: 77 });

      const responseQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseQb);
      responseQb.getRawMany.mockResolvedValue([]);

      await service.findUnitResponse(
        1,
        'login-a@@group-a@booklet-a',
        'unit-original-id'
      );

      expect(unitQb.where).toHaveBeenCalledWith('person.login = :login', {
        login: 'login-a'
      });
      expect(unitQb.andWhere).toHaveBeenCalledWith('person.code = :code', {
        code: ''
      });
      expect(unitQb.andWhere).toHaveBeenCalledWith('person.group = :group', {
        group: 'group-a'
      });
    });

    it('should accept a visible unit name when no alias matches', async () => {
      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getRawOne.mockResolvedValue({ unitId: 77 });

      const responseQb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseQb);
      responseQb.getRawMany.mockResolvedValue([]);

      const result = await service.findUnitResponse(
        1,
        'login-a@code-a@group-a@booklet-a',
        'unit-visible-id'
      );

      expect(result).toEqual({ responses: [] });
      expect(unitQb.andWhere).toHaveBeenCalledWith(
        '(unit.alias = :unitId OR unit.name = :unitId)',
        {
          unitId: 'unit-visible-id'
        }
      );
      expect(unitRepository.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it('should type a missing replay person', async () => {
      (personsRepository.findOne as jest.Mock).mockResolvedValueOnce(null);

      await expectReplayError(
        service.findUnitResponse(
          1,
          'login-a@code-a@group-a@booklet-a',
          'missing-unit'
        ),
        'REPLAY_PERSON_NOT_FOUND'
      );
    });

    it('should type a missing replay booklet definition', async () => {
      (bookletInfoRepository.findOne as jest.Mock).mockResolvedValueOnce(null);

      await expectReplayError(
        service.findUnitResponse(
          1,
          'login-a@code-a@group-a@booklet-a',
          'missing-unit'
        ),
        'REPLAY_BOOKLET_NOT_FOUND'
      );
    });

    it('should type a missing person-booklet assignment', async () => {
      (bookletRepository.findOne as jest.Mock).mockResolvedValueOnce(null);

      await expectReplayError(
        service.findUnitResponse(
          1,
          'login-a@code-a@group-a@booklet-a',
          'missing-unit'
        ),
        'REPLAY_BOOKLET_NOT_FOUND'
      );
    });

    it('should type a missing replay unit', async () => {
      await expectReplayError(
        service.findUnitResponse(
          1,
          'login-a@code-a@group-a@booklet-a',
          'missing-unit'
        ),
        'REPLAY_UNIT_NOT_FOUND'
      );
      expect(personsRepository.findOne).toHaveBeenCalledWith({
        select: { id: true },
        where: {
          code: 'code-a', login: 'login-a', workspace_id: 1, consider: true, group: 'group-a'
        }
      });
      expect(bookletRepository.findOne).toHaveBeenCalledWith(expect.objectContaining({
        select: { id: true },
        loadEagerRelations: false
      }));
    });
  });

  describe('exportTestResultsToStream', () => {
    const collectStream = (stream: PassThrough): Promise<string> => new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
      stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      stream.on('error', reject);
    });

    it('should attempt to fetch data for export', async () => {
      const workspaceId = 1;
      const resStream = new PassThrough();

      const qb = mockQueryBuilder();
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(qb);
      // Mock stream to return async iterator or getRawMany if implementations uses it.
      const unitQb = mockQueryBuilder();
      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getMany.mockResolvedValueOnce([{
        id: 1,
        booklet: {
          person: { group: 'g', login: 'l', code: 'c' },
          bookletinfo: { name: 'b' }
        }
      }]); // Return one unit to enter loop
      unitQb.getCount.mockResolvedValue(1);

      qb.stream = jest.fn().mockReturnValue({
        on: jest.fn((event, cb) => {
          if (event === 'end') cb();
          return this;
        }),
        pause: jest.fn(),
        resume: jest.fn()
      });

      // We might trigger an error if stream logic isn't fully mocked.
      await service.exportTestResultsToStream(workspaceId, resStream, {});

      expect(qb.getMany).toHaveBeenCalled();
      expect(qb.andWhere).toHaveBeenCalledWith(
        'response.is_autocoder_generated IS NOT TRUE'
      );
    });

    it('should keep legacy headers when log anomalies are not requested', async () => {
      const resStream = new PassThrough();
      const outputPromise = collectStream(resStream);
      const unitQb = mockQueryBuilder();
      const responseQb = mockQueryBuilder();
      const chunkQb = mockQueryBuilder();
      const lastStateQb = mockQueryBuilder();
      const unit = {
        id: 1,
        name: 'unit-a',
        alias: 'unit-original-a',
        booklet: {
          id: 10,
          person: { group: 'group-a', login: 'login-a', code: 'code-a' },
          bookletinfo: { name: 'booklet-a' }
        }
      };

      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getCount.mockResolvedValue(1);
      unitQb.getMany
        .mockResolvedValueOnce([unit])
        .mockResolvedValueOnce([]);
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseQb);
      responseQb.getMany.mockResolvedValue([]);
      (chunkRepository.createQueryBuilder as jest.Mock).mockReturnValue(chunkQb);
      chunkQb.getMany.mockResolvedValue([]);
      (dataSource.getRepository as jest.Mock).mockReturnValue({
        createQueryBuilder: jest.fn(() => lastStateQb)
      });
      lastStateQb.getMany.mockResolvedValue([]);

      await service.exportTestResultsToStream(1, resStream, {});

      const output = await outputPromise;
      const [header] = output.trim().split('\n');

      expect(header).toBe(
        'groupname;loginname;code;bookletname;unitname;responses;laststate;originalUnitId'
      );
      expect(header).not.toContain('log_anomaly_');
    });

    it('should add log anomaly columns when requested', async () => {
      const workspaceId = 1;
      const resStream = new PassThrough();
      const outputPromise = collectStream(resStream);
      const unitQb = mockQueryBuilder();
      const responseQb = mockQueryBuilder();
      const chunkQb = mockQueryBuilder();
      const lastStateQb = mockQueryBuilder();
      const unit = {
        id: 1,
        name: 'unit-a',
        alias: 'unit-original-a',
        booklet: {
          id: 10,
          person: { group: 'group-a', login: 'login-a', code: 'code-a' },
          bookletinfo: { name: 'booklet-a' }
        }
      };
      const anomalyService = fixture.anomalies as unknown as {
        findLogAnomaliesForBooklets: (
          bookletIds: number[],
          thresholds: unknown
        ) => Promise<Map<number, Array<{
          code: string;
          severity: 'critical' | 'warning' | 'info';
          label: string;
          evidence: string;
          count: number;
        }>>>;
      };

      (unitRepository.createQueryBuilder as jest.Mock).mockReturnValue(unitQb);
      unitQb.getCount.mockResolvedValue(5);
      unitQb.getMany
        .mockResolvedValueOnce([unit, { ...unit, id: 2, booklet: { ...unit.booklet, id: 11 } },
          { ...unit, id: 3, booklet: { ...unit.booklet, id: 12 } },
          { ...unit, id: 4, booklet: { ...unit.booklet, id: 13 } },
          { ...unit, id: 5, booklet: { ...unit.booklet, id: 14 } }])
        .mockResolvedValueOnce([]);
      (responseRepository.createQueryBuilder as jest.Mock).mockReturnValue(responseQb);
      responseQb.getMany.mockResolvedValue([]);
      (chunkRepository.createQueryBuilder as jest.Mock).mockReturnValue(chunkQb);
      chunkQb.getMany.mockResolvedValue([]);
      (dataSource.getRepository as jest.Mock).mockReturnValue({
        createQueryBuilder: jest.fn(() => lastStateQb)
      });
      lastStateQb.getMany.mockResolvedValue([]);
      jest
        .spyOn(anomalyService, 'findLogAnomaliesForBooklets')
        .mockResolvedValue(new Map([
          [
            10,
            [
              {
                code: 'controller_error',
                severity: 'critical',
                label: 'Controller error',
                evidence: '',
                count: 2
              },
              {
                code: 'connection_lost',
                severity: 'warning',
                label: 'Connection lost',
                evidence: '',
                count: 2
              }
            ]
          ],
          [11, []],
          [12, [{
            code: 'booklet_logs_missing', severity: 'info', label: 'No logs', evidence: '', count: 1, noLogs: true
          }]],
          [13, [{
            code: 'controller_error_earlier', severity: 'info', label: 'Earlier', evidence: '', count: 2
          }]],
          [14, [{
            code: 'controller_error_unclear', severity: 'info', label: 'Unclear', evidence: '', count: 1
          }]]
        ]));

      await service.exportTestResultsToStream(
        workspaceId,
        resStream,
        { includeLogAnomalies: true }
      );

      const output = await outputPromise;
      const [header, row, covered, absent, earlier, unclear] = output.trim().split('\n');

      expect(header).toContain(
        'log_anomaly_scope;log_availability;log_rule_count;controller_error_event_count;log_anomaly_max_severity;log_anomaly_codes;log_anomaly_labels'
      );
      expect(earlier).toContain('person_booklet;imported;1;2;info;controller_error_earlier;Earlier');
      expect(unclear).toContain('person_booklet;imported;1;1;info;controller_error_unclear;Unclear');
      expect(covered).toContain('person_booklet;imported;0;0;;;');
      expect(absent).toContain('person_booklet;no_logs;;;;;');
      expect(row).toContain(
        '2;2;critical;"controller_error|connection_lost";"Controller error|Connection lost"'
      );
    });
  });

  describe('exportTestLogsToStream', () => {
    const collectStream = (stream: PassThrough): Promise<string> => new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
      stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      stream.on('error', reject);
    });

    it('should write headers when no test logs are available', async () => {
      const resStream = new PassThrough();
      const outputPromise = collectStream(resStream);

      await service.exportTestLogsToStream(1, resStream);

      await expect(outputPromise).resolves.toBe(
        'groupname;loginname;code;bookletname;unitname;originalUnitId;timestamp;logentry'
      );
    });
  });

  describe('deletion methods', () => {
    it('deleteTestPersons should invalidate cache', async () => {
      const workspaceId = 1;
      const testPersonIds = '1,2';
      const userId = 'user1';

      const personQb = mockQueryBuilder();
      personQb.getMany.mockResolvedValue([{ id: 1, login: 'l1' }, { id: 2, login: 'l2' }]);
      (personsRepository.createQueryBuilder as jest.Mock).mockReturnValue(personQb);
      // Mock transaction
      (dataSource.transaction as jest.Mock).mockImplementation(cb => cb({
        createQueryBuilder: jest.fn(() => ({
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 1, login: 'l1' }, { id: 2, login: 'l2' }]),
          delete: jest.fn().mockReturnThis(),
          from: jest.fn().mockReturnThis(),
          execute: jest.fn().mockResolvedValue({})
        }))
      }));

      await service.deleteTestPersons(workspaceId, testPersonIds, userId);

      expect(codingValidationService.invalidateIncompleteVariablesCache).toHaveBeenCalledWith(workspaceId);
      expect(codingStatisticsService.invalidateCache).toHaveBeenCalledWith(workspaceId);
      expect(cacheService.delete).toHaveBeenCalledWith(`workspace-overview-stats-${workspaceId}`);
      expect(cacheService.deleteByPattern).toHaveBeenCalledWith(`flat-frequencies-${workspaceId}-*`);
      expect(cacheService.incr).toHaveBeenCalledWith(`coding_readiness:v2:version:${workspaceId}`);
      expect(cacheService.deleteByPattern).toHaveBeenCalledWith(`coding_readiness:v2:${workspaceId}:*`);
    });

    it('deleteUnit should invalidate cache', async () => {
      const workspaceId = 1;
      const unitId = 101;
      const userId = 'user1';

      (dataSource.transaction as jest.Mock).mockImplementation(cb => cb({
        createQueryBuilder: jest.fn(() => ({
          leftJoinAndSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getOne: jest.fn().mockResolvedValue({ id: 101, name: 'U1' }),
          delete: jest.fn().mockReturnThis(),
          from: jest.fn().mockReturnThis(),
          execute: jest.fn().mockResolvedValue({})
        }))
      }));

      await service.deleteUnit(workspaceId, unitId, userId);

      expect(codingValidationService.invalidateIncompleteVariablesCache).toHaveBeenCalledWith(workspaceId);
      expect(codingStatisticsService.invalidateCache).toHaveBeenCalledWith(workspaceId);
      expect(cacheService.delete).toHaveBeenCalledWith(`workspace-overview-stats-${workspaceId}`);
      expect(cacheService.deleteByPattern).toHaveBeenCalledWith(`flat-frequencies-${workspaceId}-*`);
      expect(cacheService.incr).toHaveBeenCalledWith(`coding_readiness:v2:version:${workspaceId}`);
      expect(cacheService.deleteByPattern).toHaveBeenCalledWith(`coding_readiness:v2:${workspaceId}:*`);
    });

    it('deleteResponse should invalidate cache', async () => {
      const workspaceId = 1;
      const responseId = 500;
      const userId = 'user1';

      (responseManagementService.deleteResponse as jest.Mock).mockResolvedValue({ success: true });

      await service.deleteResponse(workspaceId, responseId, userId);

      expect(codingValidationService.invalidateIncompleteVariablesCache).toHaveBeenCalledWith(workspaceId);
      expect(codingStatisticsService.invalidateCache).toHaveBeenCalledWith(workspaceId);
    });

    it('deleteBooklet should invalidate cache', async () => {
      const workspaceId = 1;
      const bookletId = 202;
      const userId = 'user1';

      (dataSource.transaction as jest.Mock).mockImplementation(cb => cb({
        createQueryBuilder: jest.fn(() => ({
          leftJoinAndSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getOne: jest.fn().mockResolvedValue({ id: 202, bookletinfo: { name: 'B1' } }),
          delete: jest.fn().mockReturnThis(),
          from: jest.fn().mockReturnThis(),
          execute: jest.fn().mockResolvedValue({})
        }))
      }));

      await service.deleteBooklet(workspaceId, bookletId, userId);

      expect(codingValidationService.invalidateIncompleteVariablesCache).toHaveBeenCalledWith(workspaceId);
      expect(codingStatisticsService.invalidateCache).toHaveBeenCalledWith(workspaceId);
      expect(cacheService.delete).toHaveBeenCalledWith(`workspace-overview-stats-${workspaceId}`);
      expect(cacheService.deleteByPattern).toHaveBeenCalledWith(`flat-frequencies-${workspaceId}-*`);
      expect(cacheService.incr).toHaveBeenCalledWith(`coding_readiness:v2:version:${workspaceId}`);
      expect(cacheService.deleteByPattern).toHaveBeenCalledWith(`coding_readiness:v2:${workspaceId}:*`);
    });
  });

  describe('parseStoredResponseValue', () => {
    const parse = (value: string | null, variableId?: string) => parseStoredResponseValue(value, variableId);

    it('should normalize flat marking tokens to nested arrays', () => {
      const parsed = parse('["2-2-#f9f871","4-4-#f9f871"]', 'marking-panel_1');
      expect(parsed).toEqual([['2-2-#f9f871', '4-4-#f9f871']]);
    });

    it('should return empty array for non-array marking-panel payloads', () => {
      const parsed = parse('{"unexpected":true}', 'marking-panel_1');
      expect(parsed).toEqual([]);
    });

    it('should keep non-json primitive strings for non-marking variables', () => {
      const parsed = parse('false', 'image_1');
      expect(parsed).toBe('false');
    });

    it('should parse JSON arrays for non-marking variables', () => {
      const parsed = parse('[true,false,true]', 'hotspot-image_1');
      expect(parsed).toEqual([true, false, true]);
    });

    it('should keep JSON objects as strings for non-marking variables', () => {
      const parsed = parse('{"k":"v"}', 'text_1');
      expect(parsed).toBe('{"k":"v"}');
    });

    it('should keep arrays of objects as strings for non-marking variables', () => {
      const parsed = parse('[{"k":"v"}]', 'text_1');
      expect(parsed).toBe('[{"k":"v"}]');
    });
  });
});
