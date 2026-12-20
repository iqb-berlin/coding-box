import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { createMock } from '@golevelup/ts-jest';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { TestResultsExportService } from './test-results-export.service';
import { PersonQueryService } from './person-query.service';
import { TestResultsQueryService } from './test-results-query.service';
import { UnitTagService } from '../workspace/unit-tag.service';
import { CacheService } from '../../../cache/cache.service';
import { findLongLoadingUnitIds } from './flat-response-filters';
import { TestResultsResponsesService } from './test-results-responses.service';
import { TestResultsSearchService } from './test-results-search.service';
import { TestResultsFrequenciesService } from './test-results-frequencies.service';
import { TestResultsFilterOptionsService } from './test-results-filter-options.service';
import { TestResultsAnomaliesService } from './test-results-anomalies.service';
import { FlatResponseOptions } from './workspace-test-results.types';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { CodingListService } from '../coding/coding-list.service';
import FileUpload from '../../entities/file_upload.entity';
import Workspace from '../../entities/workspace.entity';
import Persons from '../../entities/persons.entity';
import { Booklet } from '../../entities/booklet.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { Unit } from '../../entities/unit.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { Session } from '../../entities/session.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { UnitLastState } from '../../entities/unitLastState.entity';
import { ChunkEntity } from '../../entities/chunk.entity';
import { UnitTag } from '../../entities/unitTag.entity';
import { UnitNote } from '../../entities/unitNote.entity';

const describePostgres = process.env.POSTGRES_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('Flat response IDs and totals against PostgreSQL', () => {
  const schema = `flat_response_filters_${process.pid}_${Date.now()}`;
  let db: DataSource;
  let service: TestResultsResponsesService;
  let anomalies: TestResultsAnomaliesService;
  let exporter: TestResultsExportService;
  const globalIgnoredUnits = ['IGNORED'];
  const testletIgnoredUnits: { bookletId: string; unitId: string }[] = [];
  let importStatistics: PersonQueryService;
  let personResults: TestResultsQueryService;
  let frequencies: TestResultsFrequenciesService;
  let optionsService: TestResultsFilterOptionsService;
  let searchService: TestResultsSearchService;

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST || 'localhost',
      port: Number(process.env.POSTGRES_PORT || 5432),
      username: process.env.POSTGRES_USER || 'root',
      password: process.env.POSTGRES_PASSWORD || 'root-password',
      database: process.env.POSTGRES_DB || 'coding-box',
      schema,
      // Raw EXISTS fragments and ORM queries must see the same disposable schema.
      extra: { max: 2, options: `-c search_path=${schema},pg_catalog` },
      entities: [Workspace, FileUpload, Persons, Booklet, BookletInfo, Unit, ResponseEntity, Session,
        BookletLog, UnitLog, UnitLastState, ChunkEntity, UnitTag, UnitNote],
      synchronize: false
    });
    await db.initialize();
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`
      CREATE UNLOGGED TABLE "${schema}".file_upload (id INT PRIMARY KEY, workspace_id INT, file_type TEXT, file_id TEXT, data TEXT);
      INSERT INTO "${schema}".file_upload VALUES (1, 42, 'Booklet', 'BOOKLET_E',
        '<Booklet><Testlet id="ignored"><Unit id="ORIGINAL" alias="LEFT"/>
          <Testlet id="nested"><Unit id="ORIGINAL" alias="HIDDEN"/><Unit id="ORIGINAL" alias="SECOND"/></Testlet>
        </Testlet><Unit id="ORIGINAL" alias="RIGHT"/></Booklet>');
      CREATE UNLOGGED TABLE "${schema}".persons (
        id INT PRIMARY KEY, workspace_id INT, consider BOOLEAN, code TEXT, login TEXT, "group" TEXT);
      CREATE UNLOGGED TABLE "${schema}".bookletinfo (id INT PRIMARY KEY, name TEXT);
      CREATE UNLOGGED TABLE "${schema}".booklet (id INT PRIMARY KEY, personid INT, infoid INT);
      CREATE UNLOGGED TABLE "${schema}".unit (id INT PRIMARY KEY, bookletid INT, name TEXT, alias TEXT);
      CREATE UNLOGGED TABLE "${schema}".response (
        id INT PRIMARY KEY, unitid INT, variableid TEXT, status SMALLINT, value TEXT,
        is_autocoder_generated BOOLEAN DEFAULT false,
        status_v1 SMALLINT, status_v2 SMALLINT, status_v3 SMALLINT,
        code_v1 BIGINT, code_v2 BIGINT, code_v3 BIGINT, score_v1 BIGINT, score_v2 BIGINT, subform TEXT);
      CREATE UNLOGGED TABLE "${schema}".coding_job (id INT PRIMARY KEY, status TEXT, workspace_id INT);
      CREATE UNLOGGED TABLE "${schema}".coding_job_unit (response_id INT, coding_job_id INT, workspace_id INT);
      CREATE UNLOGGED TABLE "${schema}".unit_tag (id INT PRIMARY KEY, "unitId" INT, tag TEXT);
      CREATE UNLOGGED TABLE "${schema}".bookletlog (id INT PRIMARY KEY, bookletid INT, key TEXT, parameter TEXT, ts BIGINT);
      CREATE UNLOGGED TABLE "${schema}".session (
        id INT PRIMARY KEY, bookletid INT, browser TEXT, os TEXT, screen TEXT, loadcompletems BIGINT, ts BIGINT);
      CREATE UNLOGGED TABLE "${schema}".unitlaststate (id INT PRIMARY KEY, unitid INT, key TEXT, value TEXT);
      CREATE UNLOGGED TABLE "${schema}".chunk (id INT PRIMARY KEY, unitid INT, key TEXT, variables TEXT, type TEXT, ts BIGINT);
      CREATE UNLOGGED TABLE "${schema}".unitlog (id INT PRIMARY KEY, unitid INT, key TEXT, parameter TEXT, ts BIGINT);

      INSERT INTO "${schema}".persons VALUES
        (1, 42, true, 'A', 'person', 'group'), (2, 43, true, 'B', 'foreign', 'group'),
        (3, 42, false, 'C', 'excluded', 'group');
      INSERT INTO "${schema}".bookletinfo VALUES
        (1, 'BOOKLET_A'), (2, 'BOOKLET_B'), (3, 'BOOKLET_C'), (4, 'BOOKLET_D'),
        (5, 'BOOKLET_E'), (6, 'FOREIGN'), (7, 'NOT_CONSIDERED');
      INSERT INTO "${schema}".booklet VALUES
        (1, 1, 1), (2, 1, 2), (3, 1, 3), (4, 1, 4), (5, 1, 5), (6, 2, 6), (7, 3, 7);
      INSERT INTO "${schema}".unit VALUES
        (1, 1, 'UNIT_A', 'UNIT_A'), (2, 2, 'UNIT_B', 'UNIT_B'), (3, 3, 'UNIT_C', 'UNIT_C'),
        (4, 4, 'UNIT_D', 'UNIT_D'), (5, 5, 'UNIT_E', 'UNIT_E'), (6, 6, 'FOREIGN', 'FOREIGN'),
        (7, 7, 'NOT_CONSIDERED', 'NOT_CONSIDERED'), (8, 1, 'IGNORED', 'IGNORED');
      INSERT INTO "${schema}".response (id, unitid, variableid, status, value) VALUES
        (1, 1, 'A', 3, NULL), (2, 1, 'B', 3, '   '), (3, 1, 'C', 3, ' [] '), (4, 1, 'D', 3, 'answer A'),
        (5, 2, 'E', 3, 'answer B'), (6, 3, 'F', 3, 'answer C'), (7, 4, 'G', 3, '0'), (8, 5, 'H', 3, '[1]'),
        (10, 6, 'J', 3, 'foreign'), (11, 7, 'K', 3, 'not considered'), (12, 8, 'L', 3, 'ignored unit');
      INSERT INTO "${schema}".response (id, unitid, variableid, status, value, is_autocoder_generated)
        VALUES (9, 1, 'I', 3, 'generated', true);
      INSERT INTO "${schema}".unit_tag VALUES
        (1, 1, 'review-alpha'), (2, 1, 'review-beta'), (3, 2, 'review-alpha'), (4, 3, 'other');
      INSERT INTO "${schema}".bookletlog VALUES
        (1, 1, 'CONTROLLER', 'RUNNING', 1000), (2, 1, 'CONTROLLER', 'TERMINATED', 61000),
        (3, 2, 'CONTROLLER', 'RUNNING', 1000), (4, 2, 'CONTROLLER', 'TERMINATED', 60000),
        (5, 3, 'CONTROLLER', 'RUNNING', 1000), (6, 3, 'CONTROLLER', 'TERMINATED', 62000),
        (7, 4, 'CONTROLLER', 'RUNNING', 1000), (8, 4, 'CONTROLLER', 'TERMINATED', 121000),
        (9, 1, 'CONNECTION', 'LOST', 20000), (10, 6, 'CONNECTION', 'LOST', 30000);
      INSERT INTO "${schema}".session VALUES
        (101, 1, 'Firefox', 'Linux', '1920x1080', 100), (102, 1, 'Chrome', 'Windows', '1280x720', 100),
        (201, 2, 'Firefox', 'Mac', '1920x1080', 100), (301, 3, 'Chrome', 'Linux', '1920x1080', 100),
        (401, 4, 'Firefox', 'Windows', '1920x1080', 100), (501, 5, 'Safari', 'Linux', '1920x1080', 100);
      INSERT INTO "${schema}".unitlog (id, unitid, key, ts) VALUES
        (1, 2, 'STARTED', 1000), (2, 2, 'ENDED', 2000);
    `);
    await db.query(`
      ALTER TABLE booklet ADD COLUMN firstts BIGINT DEFAULT 1700000000000,
        ADD COLUMN lastts BIGINT DEFAULT 1700000000000`);
    const exclusions = createMock<WorkspaceExclusionService>({
      getExclusions: async () => ({ ignoredTestlets: [{ bookletId: 'BOOKLET_E', testletId: 'ignored' }] }),
      resolveExclusionsForQueries: async () => ({ globalIgnoredUnits, ignoredBooklets: [], testletIgnoredUnits })
    });
    anomalies = new TestResultsAnomaliesService(db.getRepository(Unit), db.getRepository(Booklet), db.getRepository(BookletLog), db.getRepository(Session), db.getRepository(UnitLog), exclusions);
    exporter = new TestResultsExportService(
      db.getRepository(Persons),
      db.getRepository(Unit),
      db.getRepository(Booklet),
      db.getRepository(ResponseEntity),
      db.getRepository(BookletLog),
      db.getRepository(Session),
      db.getRepository(UnitLog),
      db.getRepository(ChunkEntity),
      db,
      exclusions,
      anomalies
    );
    service = new TestResultsResponsesService(db.getRepository(ResponseEntity), db, exclusions, anomalies);
    importStatistics = new PersonQueryService(
      db.getRepository(Persons),
      db.getRepository(Booklet),
      db.getRepository(Unit),
      db.getRepository(ResponseEntity),
      db.getRepository(BookletLog),
      exclusions
    );
    personResults = new TestResultsQueryService(
      db.getRepository(Persons), db.getRepository(Unit), db.getRepository(Booklet), db.getRepository(ResponseEntity), db.getRepository(BookletLog), db.getRepository(Session), db.getRepository(UnitLog), createMock<UnitTagService>({ findAllByUnitIds: async () => [] }), createMock<CacheService>(), exclusions, service
    );
    frequencies = new TestResultsFrequenciesService(db.getRepository(ResponseEntity), createMock<CacheService>({
      get: async () => null, set: async () => undefined
    }), exclusions);
    optionsService = new TestResultsFilterOptionsService(db.getRepository(ResponseEntity), db, exclusions);
    searchService = new TestResultsSearchService(
      db.getRepository(ResponseEntity),
      db,
      createMock<CodingListService>({
        getVariablePageMap: async () => new Map(),
        getValidVariablePairKeys: async () => ['UNIT_A\u001FX_1', 'UNIT_B\u001Fother']
      }),
      exclusions
    );
  });

  afterAll(async () => {
    if (db?.isInitialized) {
      try { await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await db.destroy(); }
    }
  });

  async function expectResponses(filters: Partial<FlatResponseOptions>, ids: number[], total = ids.length) {
    const [rows, actualTotal] = await service.findFlatResponses(42, { page: 1, limit: 50, ...filters });
    expect(rows.map(row => row.responseId)).toEqual(ids);
    expect(actualTotal).toBe(total);
    return rows;
  }

  it('isolates ORM and raw SQL in the fixture and excludes foreign, ignored and generated responses', async () => {
    const [{ current_schema: currentSchema }] = await db.query('SELECT current_schema()');
    expect(currentSchema).toBe(schema);
    await expectResponses({}, [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('reuses the overview count only for the same unfiltered scope and snapshot', async () => {
    const exclusions = { globalIgnoredUnits: ['IGNORED'], ignoredBooklets: [], testletIgnoredUnits: [] };
    const groups = await service.getResponseStatusCounts(42, exclusions);
    expect(groups.reduce((sum, group) => sum + Number(group.count), 0)).toBe(8);
    const count = jest.spyOn(SelectQueryBuilder.prototype, 'getRawOne');
    try {
      await expectResponses({ limit: 2 }, [1, 2], 8);
      expect(count).not.toHaveBeenCalled();
      await expectResponses({ unit: 'UNIT_A', limit: 2 }, [1, 2], 4);
      await expectResponses({ unit: 'UNIT_B', limit: 2 }, [5], 1);
      const [foreign, total] = await service.findFlatResponses(43, { page: 1, limit: 2 });
      expect(foreign.map(row => row.responseId)).toEqual([10]);
      expect(total).toBe(1);
      expect(count).toHaveBeenCalledTimes(3);
      await db.query("INSERT INTO response (id, unitid, variableid, status) VALUES (98,5,'Z',3)");
      await expectResponses({ limit: 2 }, [1, 2], 9);
      expect(count).toHaveBeenCalledTimes(4);
      await expectResponses({ limit: 3 }, [1, 2, 3], 9);
      expect(count).toHaveBeenCalledTimes(4);
      await db.query('DELETE FROM response WHERE id = 98');
      await expectResponses({ limit: 2 }, [1, 2], 8);
      expect(count).toHaveBeenCalledTimes(5);
    } finally {
      count.mockRestore();
      await db.query('DELETE FROM response WHERE id = 98');
    }
  });

  it('does not use a count from different exclusions even without a database write', async () => {
    const otherScope = { globalIgnoredUnits: ['UNIT_A'], ignoredBooklets: ['BOOKLET_B'], testletIgnoredUnits: [] };
    const groups = await service.getResponseStatusCounts(42, otherScope);
    expect(groups.reduce((sum, group) => sum + Number(group.count), 0)).toBe(4);
    await expectResponses({ limit: 1 }, [1], 8);
  });

  // A prefix divisible by each tested page size puts the existing fixture on deep pages.
  const prefix = 48_000;
  const insertPrefix = () => db.query(`INSERT INTO response (id, unitid, variableid, status)
    SELECT 1000 + i, 1, '0', 3 FROM generate_series(1, $1::int) i`, [prefix]);

  it('reads full and partial deep pages with tags, ties and null aliases', async () => {
    await db.query(`INSERT INTO unit VALUES (21,1,'SECOND','UNIT_A'),(22,1,'FIRST',NULL);
      INSERT INTO response (id, unitid, variableid, status, value) VALUES
        (81,21,'D',3,'same variable'), (82,22,'A',3,'null alias');
      INSERT INTO unit_tag VALUES (21,21,'review-alpha'),(22,22,'review-beta'),(23,22,'hidden')`);
    try {
      const all = await expectResponses({}, [1, 2, 3, 4, 81, 82, 5, 6, 7, 8]);
      await insertPrefix();
      for (const limit of [2, 3, 4]) {
        for (let start = 0; start < all.length + limit; start += limit) {
          const page = (prefix + start) / limit + 1;
          const [rows, total] = await service.findFlatResponses(42, { page, limit });
          expect(total).toBe(prefix + all.length);
          expect(rows).toEqual(all.slice(start, start + limit));
        }
      }
      const tagged = await expectResponses({ page: prefix / 4 + 2, limit: 4, tags: 'review' }, [81, 82, 5], prefix + 7);
      expect(tagged[1]).toMatchObject({ unit: 'FIRST', tags: ['review-beta'] });
      await expectResponses({ page: 2, limit: 2, responseValue: 'answer' }, [6], 3);
      await db.query(`INSERT INTO response (id, unitid, variableid, status)
        SELECT 50000 + i, 5, 'Z', 3 FROM generate_series(1, $1::int) i`, [prefix]);
      await expectResponses({ page: prefix / 4 + 1, limit: 4 }, [1, 2, 3, 4], prefix * 2 + 10);
    } finally {
      await db.query(`DELETE FROM unit_tag WHERE id IN (21,22,23);
        DELETE FROM response WHERE id IN (81,82) OR id > 1000; DELETE FROM unit WHERE id IN (21,22)`);
    }
  });

  it('keeps the reverse offset stable when a row is appended after counting', async () => {
    await insertPrefix();
    const page = prefix / 3 + 3;
    const readCount = SelectQueryBuilder.prototype.getRawOne;
    const count = jest.spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementationOnce(async function appendRow(this: SelectQueryBuilder<ResponseEntity>) {
        const value = await readCount.call(this);
        await db.query("INSERT INTO response (id, unitid, variableid, status) VALUES (90,5,'Z',3)");
        return value;
      });
    try {
      await expectResponses({ page, limit: 3 }, [7, 8], prefix + 8);
      expect(count).toHaveBeenCalledTimes(1);
      await expectResponses({ page, limit: 3 }, [7, 8, 90], prefix + 9);
    } finally {
      count.mockRestore();
      await db.query('DELETE FROM response WHERE id = 90 OR id > 1000');
    }
  });

  it('can jump from the first to the last page without counting twice until a write commits', async () => {
    await insertPrefix();
    const last = { page: prefix / 3 + 3, limit: 3 };
    const count = jest.spyOn(SelectQueryBuilder.prototype, 'getRawOne');
    try {
      await expectResponses({ limit: 3 }, [1001, 1002, 1003], prefix + 8);
      expect(count).toHaveBeenCalledTimes(1);
      await expectResponses(last, [7, 8], prefix + 8);
      expect(count).toHaveBeenCalledTimes(1);
      await db.query("INSERT INTO response (id, unitid, variableid, status) VALUES (91,5,'Z',3)");
      await expectResponses(last, [7, 8, 91], prefix + 9);
      expect(count).toHaveBeenCalledTimes(2);
    } finally {
      count.mockRestore();
      await db.query('DELETE FROM response WHERE id = 91 OR id > 1000');
    }
  });

  it.each([false, true])('keeps count and page on the same snapshot with regexSearch=%s', async regexSearch => {
    await db.query('UPDATE response SET status_v2 = 5 WHERE id = 5');
    const getRawMany = SelectQueryBuilder.prototype.getRawMany;
    const count = jest.spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementationOnce(async function readCountAndChangeStatus(this: SelectQueryBuilder<ResponseEntity>) {
        const rows = await getRawMany.call(this);
        expect(rows).toEqual([{ total: '1', firstId: 5 }]);
        // This uses the other pool connection and commits before the page query.
        await db.query('UPDATE response SET status_v2 = CASE id WHEN 4 THEN 5 ELSE 8 END WHERE id IN (4, 5)');
        return rows;
      });
    try {
      const filters = {
        version: 'v2' as const, codedStatus: 'CODING_COMPLETE', variableId: regexSearch ? '[DE]' : undefined, regexSearch
      };
      await expect(searchService.searchResponses(42, filters)).resolves.toMatchObject({
        total: 1, data: [{ responseId: 5, codedStatus: 'CODING_COMPLETE' }]
      });
      await expect(searchService.searchResponses(42, filters)).resolves.toMatchObject({
        total: 1, data: [{ responseId: 4, codedStatus: 'CODING_COMPLETE' }]
      });
    } finally {
      count.mockRestore();
      await db.query('UPDATE response SET status_v2 = NULL WHERE id IN (4, 5)');
    }
  });

  it('combines a nonempty person code with matching tags without duplicating responses', async () => {
    const rows = await expectResponses({ code: 'A', tags: 'review' }, [1, 2, 3, 4, 5]);
    expect(rows[0].tags).toEqual(['review-alpha', 'review-beta']);
  });

  it('counts meaningful values while excluding NULL, whitespace and empty arrays', async () => {
    const rows = await expectResponses({ hasValue: 'yes' }, [4, 5, 6, 7, 8]);
    expect(rows.map(row => row.responseValue)).toContain('0');
  });

  it.each([
    [{ processingDurationMin: '01:00' }, [1, 2, 3, 4, 6, 7]],
    [{ processingDurationMax: '01:00' }, [1, 2, 3, 4, 5]],
    [{ processingDurationMin: '01:00', processingDurationMax: '01:00' }, [1, 2, 3, 4]],
    [{ processingDurationMin: '00:59', processingDurationMax: '01:01' }, [1, 2, 3, 4, 5, 6]]
  ])('applies inclusive duration bounds to IDs and total: %j', async (filters, ids) => {
    await expectResponses(filters, ids);
  });

  it('selects the same response IDs as the detail rules for every anomaly code', async () => {
    try {
      await db.query(`
        INSERT INTO bookletlog VALUES
          (20, 2, 'CONTROLLER', 'ERROR', 2000),
          (21, 2, 'CONTROLLER', 'LOADING', 3000),
          (22, 2, 'CONTROLLER', 'LOADING', 4000),
          (23, 2, 'TESTLETS_TIMELEFT', '{"unit":1}', 5000),
          (24, 2, 'FOCUS', 'HAS_NOT', 6000),
          (25, 2, 'FOCUS', 'HAS', 306000),
          (26, 2, 'command executed', 'DEBUG', 86401000),
          (27, 3, 'CURRENT_UNIT_ID', ' UNIT_C ', 4000),
          (28, 5, 'CONNECTION', 'LOST', 0);
        UPDATE bookletlog SET parameter = 'RUNNING' WHERE id = 8;
        INSERT INTO unitlog VALUES
          (20, 2, 'PLAYER', 'LOADING', 5000),
          (21, 2, 'PRESENTATION_PROGRESS', 'pending', 6000),
          (22, 2, 'ENDED', NULL, 7000),
          (23, 8, 'PLAYER', 'LOADING', 0);
      `);
      const options = { page: 1, limit: 50, includeLogAnomalies: 'true' };
      const [all] = await service.findFlatResponses(42, options);
      const logAnomalyCodes = new Set(all.flatMap(row => row.logAnomalies.map(item => item.code)));
      expect(logAnomalyCodes.size).toBeGreaterThanOrEqual(10);
      for (const code of logAnomalyCodes) {
        const ids = all.filter(row => row.logAnomalies.some(finding => finding.code === code)).map(row => row.responseId);
        expect({ code, hasExample: ids.length > 0 }).toEqual({ code, hasExample: true });
        const [rows, total] = await service.findFlatResponses(42, { ...options, logAnomalies: code });
        expect({ code, ids: rows.map(row => row.responseId), total }).toEqual({ code, ids, total: ids.length });
      }
    } finally {
      await db.query(`
        DELETE FROM bookletlog WHERE id BETWEEN 20 AND 28;
        DELETE FROM unitlog WHERE id BETWEEN 20 AND 23;
        UPDATE bookletlog SET parameter = 'TERMINATED' WHERE id = 8;
      `);
    }
  });

  it('filters by the same positive log and session timestamps as the detail view', async () => {
    const options = { unit: 'UNIT_B', includeLogAnomalies: 'true' };
    const start = 1700000000000;
    const day = 86400000;
    try {
      await db.query("INSERT INTO bookletlog VALUES (15, 2, 'CURRENT_UNIT_ID', 'UNIT_B', $1)", [start + 1]);
      await db.query('UPDATE bookletlog SET ts = $1 WHERE id = 3', [start]);
      await db.query('UPDATE bookletlog SET ts = $1 WHERE id = 4', [start + day - 1]);
      await db.query('UPDATE session SET ts = 0 WHERE id = 201');
      await db.query('UPDATE unitlog SET ts = $1 WHERE unitid = 2', [start]);
      await db.query(`INSERT INTO unitlog VALUES
        (91, 2, 'PRESENTATION_PROGRESS', 'complete', $1), (92, 2, 'RESPONSE_PROGRESS', 'complete', $1)`, [start]);
      const [below] = await expectResponses(options, [5]);
      expect(below.logAnomalies).toEqual([]);
      await expectResponses({ ...options, logAnomalies: 'any' }, []);

      await db.query('UPDATE bookletlog SET ts = $1 WHERE id = 4', [start + day]);
      const [atLimit] = await expectResponses({ ...options, logAnomalies: 'any' }, [5]);
      expect(atLimit.logAnomalies.map(a => a.code)).toEqual(['session_span_long']);

      await db.query('UPDATE bookletlog SET ts = $1 WHERE id = 4', [start + 1]);
      await db.query('UPDATE session SET ts = $1 WHERE id = 201', [start + day + 1]);
      const [above] = await expectResponses({ ...options, logAnomalies: 'span' }, [5]);
      expect(above.logAnomalies.map(a => a.code)).toEqual(['session_span_long']);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id IN (91,92); UPDATE unitlog SET ts = id * 1000 WHERE unitid = 2');
      await db.query('DELETE FROM bookletlog WHERE id = 15; UPDATE session SET ts = NULL WHERE id = 201');
      await db.query('UPDATE bookletlog SET ts = 1000 WHERE id = 3; UPDATE bookletlog SET ts = 60000 WHERE id = 4');
    }
  });

  it('ends an open focus interval at the last valid event, including sessions', async () => {
    const options = { unit: 'UNIT_B', includeLogAnomalies: 'true', logAnomalies: 'focus' };
    try {
      await db.query(`INSERT INTO bookletlog VALUES
        (16, 2, 'FOCUS', 'HAS_NOT', 0), (17, 2, 'FOCUS', 'HAS_NOT', 50000)`);
      await db.query('UPDATE session SET ts = 85000 WHERE id = 201');
      const [row] = await expectResponses({ ...options, focusLostThresholdMs: 35000 }, [5]);
      expect(row.logAnomalies.map(a => a.code)).toContain('focus_interval_open');
      await expectResponses({ ...options, focusLostThresholdMs: 35001 }, []);
      await db.query("INSERT INTO bookletlog VALUES (18, 2, 'FOCUS', 'HAS', 55000)");
      await expectResponses({ ...options, focusLostThresholdMs: 5001 }, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id IN (16, 17, 18); UPDATE session SET ts = NULL WHERE id = 201');
    }
  });

  it('ignores blank occurrence names and trims both sides of visited-unit comparisons', async () => {
    const options = { unit: 'UNIT_B', includeLogAnomalies: 'true' };
    try {
      await db.query("INSERT INTO bookletlog VALUES (15, 2, 'CURRENT_UNIT_ID', ' UNIT_B', 2100)");
      await db.query("INSERT INTO unit VALUES (52, 2, '   ', 'BLANK')");
      await db.query("UPDATE unit SET name = 'UNIT_B  ', alias = 'ORIGINAL' WHERE id = 2");
      const [row] = await expectResponses(options, [5]);
      expect(row.logAnomalies.map(a => a.code)).toEqual(['progress_missing']);
      await expectResponses({ ...options, logAnomalies: 'incomplete' }, []);
      await expectResponses({ ...options, unitProgress: 'complete' }, [5]);

      await db.query("UPDATE bookletlog SET parameter = 'UNIT_C' WHERE id = 15");
      const [missing] = await expectResponses({ ...options, logAnomalies: 'unit_progress_incomplete' }, [5]);
      expect(missing.logAnomalies.map(a => a.code)).toEqual(expect.arrayContaining(['navigation_not_recorded', 'progress_missing']));
      await expectResponses({ ...options, unitProgress: 'incomplete' }, [5]);
    } finally {
      await db.query("DELETE FROM bookletlog WHERE id = 15; DELETE FROM unit WHERE id = 52; UPDATE unit SET name = 'UNIT_B', alias = 'UNIT_B' WHERE id = 2");
    }
  });

  it('counts only visible unit aliases for the progress filter, options and row details', async () => {
    const options = { unit: 'UNIT_A', includeLogAnomalies: 'true' };
    try {
      await db.query("INSERT INTO bookletlog VALUES (15, 1, 'CURRENT_UNIT_ID', ' UNIT_A ', 2100)");
      const rows = await expectResponses(options, [1, 2, 3, 4]);
      expect(rows[0].logAnomalies.map(a => a.code)).not.toContain('navigation_not_recorded');
      await expectResponses({ ...options, unitProgress: 'complete' }, [1, 2, 3, 4]);
      await expectResponses({ ...options, unitProgress: 'incomplete' }, []);
      expect((await optionsService.findFlatResponseFilterOptions(42, options)).unitProgresses).toEqual(['Navigationsmeldung für alle berücksichtigten Aufgaben']);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id = 15');
    }
  });

  it('keeps conflicting zero and missing timestamps unordered for progress and timers', async () => {
    const options = { unit: 'UNIT_B', includeLogAnomalies: 'true' };
    try {
      await db.query(`
        INSERT INTO unitlog VALUES
          (20, 2, 'RESPONSE_PROGRESS', 'some', 0),
          (21, 2, 'RESPONSE_PROGRESS', 'complete', NULL);
        INSERT INTO bookletlog VALUES
          (22, 2, 'TESTLETS_TIMELEFT', '{"unit":1}', 0),
          (23, 2, 'TESTLETS_TIMELEFT', '{"unit":0}', NULL);
      `);
      for (const code of ['progress_incomplete', 'timer_left_on_exit']) {
        await expectResponses({ ...options, logAnomalies: code }, []);
      }
      await db.query('UPDATE unitlog SET ts = 25 WHERE id = 20; UPDATE unitlog SET ts = 10 WHERE id = 21');
      await db.query('UPDATE bookletlog SET ts = 25 WHERE id = 22; UPDATE bookletlog SET ts = 10 WHERE id = 23');
      for (const code of ['response_incomplete', 'timer_left_on_exit']) {
        const [row] = await expectResponses({ ...options, logAnomalies: code }, [5]);
        expect(row.logAnomalies.map(a => a.code)).toContain(code);
      }
    } finally {
      await db.query('DELETE FROM unitlog WHERE id IN (20, 21); DELETE FROM bookletlog WHERE id IN (22, 23)');
    }
  });

  it('reuses one transaction connection for combined searches, exclusions and row details', async () => {
    const single = await new DataSource({
      ...db.options,
      extra: { ...db.options.extra, max: 1, connectionTimeoutMillis: 1500 }
    }).initialize();
    try {
      const exclusions = createMock<WorkspaceExclusionService>({
        resolveExclusionsForQueries: async () => ({ globalIgnoredUnits: ['IGNORED'], ignoredBooklets: [], testletIgnoredUnits: [] })
      });
      const diagnostics = new TestResultsAnomaliesService(
        single.getRepository(Unit), single.getRepository(Booklet), single.getRepository(BookletLog), single.getRepository(Session), single.getRepository(UnitLog), exclusions
      );
      const responses = new TestResultsResponsesService(single.getRepository(ResponseEntity), single, exclusions, diagnostics);
      const opts = { page: 1, limit: 50, logAnomalies: 'connection_lost' };
      const [matches] = await responses.findFlatResponses(42, { ...opts, regexSearch: true, code: '^A$' });
      expect(matches.map(row => row.responseId)).toEqual([1, 2, 3, 4]);
      const [rows] = await responses.findFlatResponses(42, { ...opts, responseValue: 'answer', includeLogAnomalies: 'true' });
      expect(rows.map(row => row.responseId)).toEqual([4]);
      expect(rows[0].logAnomalies).toContainEqual(expect.objectContaining({ code: 'connection_lost' }));
      expect(exclusions.resolveExclusionsForQueries).toHaveBeenCalledWith(42, expect.objectContaining({ connection: single }));
    } finally {
      await single.destroy();
    }
  });

  it('keeps rows, total and duration options stable when run boundaries share a timestamp', async () => {
    const filters = { unit: 'UNIT_E', processingDurationMin: '01:00', processingDurationMax: '01:00' };
    await db.query(`INSERT INTO bookletlog VALUES
      (91, 5, 'CONTROLLER', 'RUNNING', 1000), (92, 5, 'CONTROLLER', 'LOADING', 2000),
      (93, 5, 'CONTROLLER', 'TERMINATED', 2000), (94, 5, 'CONTROLLER', 'RUNNING', 3000),
      (95, 5, 'CONTROLLER', 'TERMINATED', 63000)`);
    try {
      for (const loadingId of [92, 96]) {
        await db.query("UPDATE bookletlog SET id = $1 WHERE bookletid = 5 AND parameter = 'LOADING'", [loadingId]);
        await expectResponses(filters, [8]);
        const options = await optionsService.findFlatResponseFilterOptions(42, { unit: 'UNIT_E' });
        expect(options.processingDurations).toEqual(['Lang', 'Unbekannt']);
      }
      // A concurrent RUNNING could belong to the next run. Its start stays ambiguous.
      await db.query("UPDATE bookletlog SET parameter = 'RUNNING' WHERE id = 96");
      await expectResponses(filters, []);
      await expectResponses({ unit: 'UNIT_E', processingDurations: 'Unbekannt' }, [8]);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 96');
    }
  });

  it('respects a zero short-run threshold for results and duration choices', async () => {
    const filters = { unit: 'UNIT_B', shortProcessing: 'true' };
    await expectResponses(filters, [5]); // 59 seconds at the default threshold of 60 seconds
    for (const threshold of [0, '0']) {
      await expectResponses({ ...filters, shortProcessingThresholdMs: threshold }, []);
      const categories = { unit: 'UNIT_B', processingDurationThresholdMs: threshold };
      await expectResponses({ ...categories, processingDurations: 'Lang' }, [5]);
      expect((await optionsService.findFlatResponseFilterOptions(42, categories)).processingDurations).toEqual(['Lang']);
    }
  });

  it('keeps log exclusions out of answer rows, frequencies, person details and quick search', async () => {
    await db.query(`INSERT INTO unit VALUES (91,5,'LEFT','ORIGINAL'), (92,5,'RIGHT','ORIGINAL');
      INSERT INTO response (id,unitid,variableid,status,value) VALUES (91,91,'measure',3,'1'), (92,92,'measure',3,'0')`);
    testletIgnoredUnits.push({ bookletId: 'BOOKLET_E', unitId: 'ORIGINAL' });
    const combos = [{ unitKey: 'ORIGINAL', variableId: 'measure', values: ['0', '1'] }];
    try {
      const assertAnswerSelection = async () => {
        await expectResponses({ response: 'measure' }, [91, 92]);
        await expectResponses({ response: 'measure', includeLogAnomalies: 'true' }, [91, 92]);
        expect((await frequencies.findFlatResponseFrequencies(42, combos))['ORIGINAL:measure']).toEqual({
          total: 2, values: [{ value: '0', count: 1, p: 0.5 }, { value: '1', count: 1, p: 0.5 }]
        });
        const units = await personResults.quickSearchTestResults(42, 'ORIGINAL', 8, 'unit');
        expect(units.totals.unit).toBe(2);
        expect(units.units.map(row => row.unitName).sort()).toEqual(['LEFT', 'RIGHT']);
        const responses = await personResults.quickSearchTestResults(42, 'measure', 8, 'response');
        expect(responses.totals.response).toBe(2);
        expect(responses.responses.map(row => row.responseId).sort()).toEqual([91, 92]);
        const details = (await personResults.findPersonTestResults(1, 42)).find(b => b.id === 5);
        expect(details?.units.map(unit => unit.id).sort()).toEqual([5, 91, 92]);
        expect(await personResults.findBookletLogsByUnitId(42, 91)).toMatchObject({ bookletId: 5 });
      };
      await assertAnswerSelection();
      testletIgnoredUnits.length = 0;
      globalIgnoredUnits.push('ORIGINAL');
      await assertAnswerSelection();
      globalIgnoredUnits.push('LEFT');
      await expectResponses({ response: 'measure' }, [92]);
    } finally {
      globalIgnoredUnits.splice(1);
      testletIgnoredUnits.length = 0;
      await db.query('DELETE FROM response WHERE id IN (91,92); DELETE FROM unit WHERE id IN (91,92)');
    }
  });

  it('measures the span across positive timestamps from visible unit, booklet and session logs', async () => {
    const filters = { unit: 'UNIT_E', includeLogAnomalies: 'true', sessionSpanThresholdMs: 86400000 };
    const filtered = { ...filters, logAnomalies: 'session_span_long,unit_time_span' };
    const check = async (matches: boolean) => {
      const [row] = await expectResponses(filters, [8]);
      expect(row.logAnomalies.some(anomaly => ['session_span_long', 'unit_time_span'].includes(anomaly.code))).toBe(matches);
      await expectResponses(filtered, matches ? [8] : []);
    };
    try {
      await db.query(`INSERT INTO unit VALUES (91,5,'HIDDEN','ORIGINAL');
        INSERT INTO unitlog VALUES (91,5,'PLAYER','RUNNING',1000), (92,5,'PLAYER','RUNNING',172801000),
          (93,91,'PLAYER','RUNNING',345601000), (94,5,'PLAYER','RUNNING',0)`);
      testletIgnoredUnits.push({ bookletId: 'BOOKLET_E', unitId: 'ORIGINAL' });
      await check(true); // the two dated, visible unit events span 48 hours
      await db.query('UPDATE unitlog SET ts = NULL WHERE id = 91');
      await check(false);
      await db.query('UPDATE session SET ts = 86401000 WHERE id = 501');
      await check(true); // exactly 24 hours between session and unit
      await db.query('UPDATE session SET ts = NULL WHERE id = 501');
      await db.query("INSERT INTO bookletlog VALUES (91,5,'CURRENT_UNIT_ID','UNIT_E',86401000)");
      await check(true);
    } finally {
      testletIgnoredUnits.length = 0;
      await db.query(`UPDATE session SET ts = NULL WHERE id = 501;
        DELETE FROM bookletlog WHERE id = 91; DELETE FROM unitlog WHERE id BETWEEN 91 AND 94;
        DELETE FROM unit WHERE id = 91`);
    }
  });

  it('keeps person details and filters consistent for visits, open runs and duplicate ends', async () => {
    const details = async () => (await personResults.findPersonTestResults(1, 42)).find(booklet => booklet.id === 5);
    const filters = { unit: 'UNIT_E', unitProgress: 'complete' };
    try {
      await db.query("UPDATE unit SET alias = 'ORIGINAL' WHERE id = 5");
      await db.query(`INSERT INTO bookletlog VALUES
        (91,5,'CURRENT_UNIT_ID','UNIT_E',2000), (92,5,'CONTROLLER','RUNNING',1000),
        (93,5,'CONTROLLER','PAUSED',61000)`);
      expect(await details()).toMatchObject({ navigationStatus: 'complete', shortestRunDurationMs: null });
      expect(await personResults.findBookletLogsByUnitId(42, 5)).toMatchObject({ navigationStatus: 'complete' });
      await expectResponses({ ...filters, shortProcessing: 'true' }, []);
      await db.query(`INSERT INTO bookletlog VALUES
        (94,5,'CONTROLLER','TERMINATED_PAUSED',121000), (95,5,'CONTROLLER','TERMINATED_PAUSED',121000)`);
      expect(await details()).toMatchObject({ shortestRunDurationMs: 120000 });
      await expectResponses({ ...filters, processingDurationMin: '02:00', processingDurationMax: '02:00' }, [8]);
      await expectResponses({ ...filters, processingDurations: 'Unbekannt' }, []);
      await db.query('DELETE FROM bookletlog WHERE id = 91');
      expect(await details()).toMatchObject({ navigationStatus: 'incomplete' });
      expect(await personResults.findBookletLogsByUnitId(42, 5)).toMatchObject({ navigationStatus: 'incomplete' });
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 95');
      await db.query('UPDATE unit SET alias = name WHERE id = 5');
    }
  });

  it('retains a dated focus interval with an undated loss but not an undated return', async () => {
    const filters = { unit: 'UNIT_D', focusLostThresholdMs: 60000, includeLogAnomalies: 'true' };
    try {
      await db.query(`INSERT INTO bookletlog VALUES
        (91,4,'FOCUS','HAS_NOT',2000), (92,4,'FOCUS','HAS',62000), (93,4,'FOCUS','HAS_NOT',0)`);
      const [row] = await expectResponses({ ...filters, logAnomalies: 'focus_lost_long' }, [7]);
      expect(row.logAnomalies.map(rule => rule.code)).toContain('focus_lost_long');
      await db.query("UPDATE bookletlog SET parameter = 'HAS' WHERE id = 93");
      await expectResponses({ ...filters, logAnomalies: 'focus_lost_long' }, []);
      const [ambiguous] = await expectResponses(filters, [7]);
      expect(ambiguous.logAnomalies.map(rule => rule.code)).not.toContain('focus_lost_long');
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 93');
    }
  });

  it.each([null, 0])('preserves a measured run with a PAUSED timestamp of %s', async ts => {
    const filters = { unit: 'UNIT_A' };
    const exactMinute = { ...filters, processingDurationMin: '01:00', processingDurationMax: '01:00' };
    try {
      await db.query("INSERT INTO bookletlog VALUES (91, 1, 'CONTROLLER', 'PAUSED', $1)", [ts]);
      await expectResponses(exactMinute, [1, 2, 3, 4]);
      expect((await personResults.findPersonTestResults(1, 42)).find(b => b.id === 1)?.shortestRunDurationMs).toBe(60000);
      expect((await optionsService.findFlatResponseFilterOptions(42, filters)).processingDurations).toEqual(['Lang']);

      await db.query("UPDATE bookletlog SET parameter = 'LOADING' WHERE id = 91");
      await expectResponses(exactMinute, []);
      await expectResponses({ ...filters, processingDurations: 'Unbekannt' }, [1, 2, 3, 4]);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id = 91');
    }
  });

  it.each([
    ['LOADING', 100, 'TERMINATED'],
    ['RUNNING', 1000, 'TERMINATED_PAUSED'],
    ['TERMINATED_PAUSED', 61000, 'TERMINATED_PAUSED']
  ] as const)('measures a one-minute run when PAUSED coincides with %s', async (_state, pauseTime, end) => {
    try {
      await db.query(`INSERT INTO bookletlog VALUES
        (91,5,'CONTROLLER','LOADING',100), (92,5,'CONTROLLER','RUNNING',1000),
        (93,5,'CONTROLLER','PAUSED',$1), (94,5,'CONTROLLER',$2,61000)`, [pauseTime, end]);
      await expectResponses({ unit: 'UNIT_E', processingDurationMin: '01:00', processingDurationMax: '01:00' }, [8]);
      await expectResponses({ unit: 'UNIT_E', processingDurations: 'Unbekannt' }, []);
      expect((await personResults.findPersonTestResults(1, 42)).find(b => b.id === 5)?.shortestRunDurationMs).toBe(60000);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 94');
    }
  });

  it('counts a run resumed from a saved pause from its first RUNNING', async () => {
    await db.query(`INSERT INTO bookletlog VALUES
      (91, 5, 'CONTROLLER', 'LOADING', 100), (92, 5, 'CONTROLLER', 'PAUSED', 200),
      (93, 5, 'CONTROLLER', 'RUNNING', 1000), (94, 5, 'CONTROLLER', 'TERMINATED', 61000)`);
    try {
      await expectResponses({ unit: 'UNIT_E', processingDurationMin: '01:00', processingDurationMax: '01:00' }, [8]);
      await expectResponses({ unit: 'UNIT_E', processingDurations: 'Unbekannt' }, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 94');
    }
  });

  it('distinguishes no logs, a session alone and navigation with only a loading message', async () => {
    const filters = { unit: 'UNIT_E', includeLogAnomalies: 'true' };
    await db.query('UPDATE session SET bookletid = 6 WHERE id = 501');
    try {
      const [empty] = await expectResponses({ ...filters, unitProgress: 'no_logs' }, [8]);
      expect(empty).toMatchObject({ hasImportedLogs: false, logAnomalies: [] });
      await expectResponses({ ...filters, logAnomalies: 'any' }, []);
      await expectResponses({ ...filters, unitProgress: 'incomplete' }, []);
      await db.query('UPDATE session SET bookletid = 5 WHERE id = 501');
      const coverage = await importStatistics.getLogCoverageStats(42);
      expect(coverage.bookletDetails).toContainEqual({ name: 'BOOKLET_E', hasLog: true });
      expect(coverage.bookletsWithLogs).toBe((await anomalies.getLogAnomalySummary(42)).bookletsWithLogs);
      const [partial] = await expectResponses({ ...filters, logAnomalies: 'navigation_not_recorded' }, [8]);
      expect(partial.logAnomalies.map(item => item.code).sort()).toEqual(['booklet_logs_missing', 'navigation_not_recorded', 'progress_missing']);
      expect(partial.logAnomalies.every(item => item.severity === 'info')).toBe(true);
      await db.query("INSERT INTO bookletlog VALUES (91, 5, 'CURRENT_UNIT_ID', 'UNIT_E', 100)");
      await db.query("INSERT INTO unitlog VALUES (91, 5, 'PLAYER', 'LOADING', 100)");
      await expectResponses({ ...filters, logAnomalies: 'player_stuck_loading' }, []);
      const [loading] = await expectResponses({ ...filters, unitProgress: 'complete', logAnomalies: 'player_loading_exceeds_running' }, [8]);
      expect(loading).toMatchObject({ hasImportedLogs: true });
      expect(loading.logAnomalies).toContainEqual(expect.objectContaining({ code: 'player_loading_exceeds_running' }));
    } finally {
      await db.query('UPDATE session SET bookletid = 5 WHERE id = 501');
      await db.query('DELETE FROM bookletlog WHERE id = 91');
      await db.query('DELETE FROM unitlog WHERE id = 91');
    }
  });

  it.each(['workspace', 'testlet'])('excludes an aliased occurrence from navigation and log coverage at %s scope', async scope => {
    const filters = { unit: 'UNIT_E', includeLogAnomalies: 'true' };
    const label = 'Keine Logdaten für diese Auswertung';
    try {
      await db.query('UPDATE session SET bookletid = 6 WHERE id = 501');
      await db.query("INSERT INTO unit VALUES (91, 5, $1, 'ORIGINAL'), (92, 5, 'SIBLING', 'ORIGINAL')", ['\tSecond.xMl \u00a0']);
      await db.query("INSERT INTO unitlog VALUES (91, 91, 'PLAYER', 'RUNNING', 1000)");
      await db.query("INSERT INTO response (id, unitid, variableid, status, value) VALUES (91, 91, 'PADDED_UNIT', 3, '1')");
      await expectResponses({ response: 'PADDED_UNIT' }, [91]);
      const [before] = await expectResponses({ ...filters, unitProgress: 'incomplete' }, [8]);
      expect(before.hasImportedLogs).toBe(true);
      if (scope === 'workspace') globalIgnoredUnits.push('ORIGINAL');
      else testletIgnoredUnits.push({ bookletId: 'BOOKLET_E', unitId: 'ORIGINAL' });
      await expectResponses({ response: 'PADDED_UNIT' }, [91]);
      const [after] = await expectResponses({ ...filters, unitProgress: label }, [8]);
      expect(after).toMatchObject({ hasImportedLogs: false, logAnomalies: [] });
      await expectResponses({ ...filters, logAnomalies: 'navigation_not_recorded' }, []);
      const details = (await personResults.findPersonTestResults(1, 42)).find(b => b.id === 5);
      expect(details?.navigationStatus).toBe('no_logs');
      expect(await personResults.findBookletLogsByUnitId(42, 5)).toMatchObject({ navigationStatus: 'no_logs' });
      expect(details?.units.map(unit => unit.id).sort()).toEqual([5, 91, 92]);
      const coverage = await importStatistics.getLogCoverageStats(42);
      expect(coverage.bookletDetails).toContainEqual({ name: 'BOOKLET_E', hasLog: false });
      await expectResponses({ ...filters, unitProgress: 'Keine Logdaten importiert' }, [8]);
      await expectResponses({ ...filters, unitProgress: 'incomplete' }, []);
      expect((await optionsService.findFlatResponseFilterOptions(42, filters)).unitProgresses).toEqual([label]);
    } finally {
      globalIgnoredUnits.splice(1);
      testletIgnoredUnits.length = 0;
      await db.query('DELETE FROM response WHERE id = 91');
      await db.query('DELETE FROM unitlog WHERE id = 91');
      await db.query('DELETE FROM unit WHERE id IN (91, 92)');
      await db.query('UPDATE session SET bookletid = 5 WHERE id = 501');
    }
  });

  it('exports the same booklet rules as the summary, details and rows with custom thresholds', async () => {
    const exportRow = async (includeLogAnomalies: boolean, longLoadingThresholdMs: number) => {
      const stream = new PassThrough();
      const csv = text(stream);
      await exporter.exportTestResultsToStream(42, stream, {
        unitNames: ['UNIT_E'], includeLogAnomalies, logThresholds: { longLoadingThresholdMs }
      });
      const lines = (await csv).trim().split('\n');
      expect(lines).toHaveLength(2);
      return lines[1];
    };
    try {
      await db.query(`UPDATE session SET loadcompletems = 12000 WHERE id = 501;
        INSERT INTO bookletlog VALUES
          (91,5,'CONTROLLER','RUNNING',10),(92,5,'CONTROLLER','ERROR',20),
          (93,5,'CONTROLLER','ERROR',30),(94,5,'CURRENT_UNIT_ID','UNIT_E',40),(95,5,'CONTROLLER','TERMINATED',50);
        INSERT INTO unitlog VALUES
          (91,5,'PRESENTATION_PROGRESS','complete',41),(92,5,'RESPONSE_PROGRESS','complete',42)`);
      const threshold = { longLoadingThresholdMs: 10000 };
      const summary = await anomalies.getLogAnomalySummary(42, threshold);
      expect(summary.byCode).toMatchObject({ controller_error_earlier: 1, long_loading: 1 });
      expect(summary.affectedBooklets).toBe(0);
      const details = await anomalies.getLogAnomalyDetails(42, { ...threshold, filter: 'controller_error_earlier' });
      const [row] = await expectResponses({ ...threshold, logAnomalies: 'long_loading', includeLogAnomalies: 'true' }, [8]);
      expect(details.data).toHaveLength(1);
      expect(details.data[0].bookletId).toBe(row.bookletId);
      expect(details.data[0].anomalies).toEqual(row.logAnomalies);
      const original = await exportRow(false, 10000);
      const annotated = await exportRow(true, 10000);
      expect(annotated.startsWith(`${original};person_booklet;imported;2;2;info;`)).toBe(true);
      expect(annotated).toContain(row.logAnomalies.map(item => item.code).join('|'));
      expect(await exportRow(true, 30000)).toContain(';person_booklet;imported;1;2;info;controller_error_earlier;');
      await db.query('DELETE FROM bookletlog WHERE id IN (92,93)');
      expect(await exportRow(true, 30000)).toContain(';person_booklet;imported;0;0;;;');
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 95; DELETE FROM unitlog WHERE id IN (91,92); UPDATE session SET bookletid = 6 WHERE id = 501');
      expect(await exportRow(true, 10000)).toBe(`${original};person_booklet;no_logs;;;;;`);
    } finally {
      await db.query(`UPDATE session SET bookletid = 5, loadcompletems = 100 WHERE id = 501;
        DELETE FROM bookletlog WHERE id BETWEEN 91 AND 95; DELETE FROM unitlog WHERE id IN (91,92)`);
    }
  });

  it('retains the recorded error time without ordering undated events', async () => {
    const filters = { unit: 'UNIT_E', includeLogAnomalies: 'true', logAnomalies: 'controller_error_unclear' };
    const open = 'Zeitliche Zuordnung von Fehler, Aufgabe und Folgemeldung offen';
    const expectError = async (count: number, evidence: string) => {
      const [row] = await expectResponses(filters, [8]);
      expect(row.logAnomalies).toContainEqual(expect.objectContaining({ code: 'controller_error_unclear', count, evidence }));
    };
    try {
      await db.query(`INSERT INTO bookletlog VALUES
        (91, 5, 'CONTROLLER', 'RUNNING', 1000), (92, 5, 'CURRENT_UNIT_ID', 'UNIT_E', 2000),
        (93, 5, 'CONTROLLER', 'ERROR', 3000), (94, 5, 'CONTROLLER', 'PAUSED', NULL)`);
      await expectError(1, `CONTROLLER : ERROR bei 3000 · ${open}`);
      await db.query("INSERT INTO bookletlog VALUES (95, 5, 'CONTROLLER', 'ERROR', 0)");
      await expectError(2, `CONTROLLER : ERROR bei 3000 · ${open}`);
      await db.query('UPDATE bookletlog SET ts = NULL WHERE id = 93');
      await expectError(2, `CONTROLLER = ERROR gemeldet · ${open}`);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 95');
    }
  });

  it('keeps error context independent of tie order and ambiguous ends out of the missing-end filter', async () => {
    const filters = { unit: 'UNIT_E', includeLogAnomalies: 'true' };
    await db.query(`INSERT INTO bookletlog VALUES
      (91, 5, 'CONTROLLER', 'RUNNING', 100), (92, 5, 'CURRENT_UNIT_ID', 'UNIT_E', 200),
      (93, 5, 'CONTROLLER', 'ERROR', 200), (94, 5, 'CONTROLLER', 'TERMINATED', 0)`);
    try {
      for (const ts of [0, 100]) {
        await db.query('UPDATE bookletlog SET ts = $1 WHERE id = 94', [ts]);
        await expectResponses({ ...filters, logAnomalies: 'missing_termination' }, []);
        const [row] = await expectResponses({ ...filters, logAnomalies: 'termination_order_unknown' }, [8]);
        expect(row.logAnomalies).toContainEqual(expect.objectContaining({ code: 'termination_order_unknown' }));
      }
      const readError = async () => {
        const [row] = await expectResponses({ ...filters, logAnomalies: 'controller_error' }, [8]);
        return row.logAnomalies.find(a => a.code === 'controller_error')?.evidence;
      };
      const evidence = await readError();
      expect(evidence).toContain('zeitlich nicht zuordenbar');
      await db.query('UPDATE bookletlog SET id = 95 WHERE id = 92');
      expect(await readError()).toBe(evidence);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 95');
    }
  });

  it('pairs each controller run with its own end and keeps open runs unknown', async () => {
    await db.query(`INSERT INTO bookletlog VALUES
      (91, 5, 'CONTROLLER', 'RUNNING', 100),
      (92, 5, 'CONTROLLER', 'TERMINATED_PAUSED', 60100),
      (93, 5, 'CONTROLLER', 'LOADING', 100000),
      (94, 5, 'CONTROLLER', 'RUNNING', 110000)`);
    try {
      await expectResponses({ unit: 'UNIT_E', processingDurationMin: '01:00', processingDurationMax: '01:00' }, [8]);
      await expectResponses({ unit: 'UNIT_E', shortProcessing: 'true' }, []);
      await expectResponses({ unit: 'UNIT_E', processingDurations: 'Unbekannt' }, [8]);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 94');
    }
  });

  it('matches navigation by the exported booklet alias when two units share an original ID', async () => {
    await db.query("UPDATE unit SET alias = 'ORIGINAL' WHERE id IN (2,3)");
    await db.query("INSERT INTO bookletlog VALUES (91, 2, 'CURRENT_UNIT_ID', 'UNIT_B', 1000)");
    try {
      await expectResponses({ unitProgress: 'Vollständig' }, [5]);
      const byOriginal = await optionsService.findFlatResponseFilterOptions(42, { unit: 'ORIGINAL' });
      expect(byOriginal.units).toEqual(['ORIGINAL']);
      const byBookletName = await optionsService.findFlatResponseFilterOptions(42, { unit: 'UNIT_B' });
      expect(byBookletName.units).toEqual(['ORIGINAL']);
      await expectResponses({ logAnomalies: 'unit_progress_incomplete', response: 'E' }, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id = 91');
      await db.query('UPDATE unit SET alias = name WHERE id IN (2,3)');
    }
  });

  it('does not pair a start with an earlier end or span two completed runs', async () => {
    await db.query(`INSERT INTO bookletlog VALUES
      (91, 5, 'CONTROLLER', 'RUNNING', 100),
      (92, 5, 'CONTROLLER', 'TERMINATED', 600100),
      (93, 5, 'CONTROLLER', 'RUNNING', 1200100),
      (94, 5, 'CONTROLLER', 'TERMINATED_PAUSED', 1800100)`);
    try {
      await expectResponses({ unit: 'UNIT_E', shortProcessing: 'true' }, []);
      await expectResponses({ unit: 'UNIT_E', processingDurationMin: '20:00' }, []);
      await expectResponses({ unit: 'UNIT_E', processingDurations: 'Unbekannt' }, []);
      await db.query('UPDATE bookletlog SET ts = 100 WHERE id = 92');
      await expectResponses({ unit: 'UNIT_E', processingDurations: 'Unbekannt' }, [8]);
      await expectResponses({ unit: 'UNIT_E', shortProcessing: 'true' }, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 94');
    }
  });

  it('orders neither contradictory timer nor progress values by import ID', async () => {
    const filters = { unit: 'UNIT_E', includeLogAnomalies: 'true' };
    await db.query(`INSERT INTO bookletlog VALUES
      (91, 5, 'TESTLETS_TIMELEFT', '{"a":1}', 200), (92, 5, 'TESTLETS_TIMELEFT', '{"a":0 }', 200)`);
    await db.query(`INSERT INTO unitlog VALUES
      (91, 5, 'RESPONSE_PROGRESS', 'complete', 200), (92, 5, 'RESPONSE_PROGRESS', 'some', 200)`);
    try {
      const [row] = await expectResponses(filters, [8]);
      for (const code of ['last_progress_some_or_none', 'last_timer_value_positive', 'timer_zero_not_recorded']) {
        await expectResponses({ ...filters, logAnomalies: code }, []);
        expect(row.logAnomalies.map(a => a.code)).not.toContain(code);
      }
      await db.query('UPDATE unitlog SET ts = 300 WHERE id = 92');
      await expectResponses({ ...filters, logAnomalies: 'last_progress_some_or_none' }, [8]);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 92');
      await db.query('DELETE FROM unitlog WHERE id BETWEEN 91 AND 92');
    }
  });

  it('groups progress candidates by unit and kind, retaining undated possible last values', async () => {
    const filters = { unit: 'UNIT_E', logAnomalies: 'last_progress_some_or_none', includeLogAnomalies: 'true' };
    await db.query(`INSERT INTO unitlog
      SELECT 100 + n, 5, 'RESPONSE_PROGRESS', 'some', n FROM generate_series(1, 200) n`);
    try {
      await db.query(`INSERT INTO unitlog VALUES
        (301, 5, 'RESPONSE_PROGRESS', 'complete', 201),
        (302, 5, 'PRESENTATION_PROGRESS', 'none', 100),
        (303, 5, 'PRESENTATION_PROGRESS', 'some', NULL)`);
      const [row] = await expectResponses(filters, [8]);
      expect(row.logAnomalies).toContainEqual(expect.objectContaining({ code: 'presentation_incomplete', count: 1 }));
      await db.query("UPDATE unitlog SET parameter = 'complete' WHERE id = 303");
      await expectResponses(filters, []);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id BETWEEN 101 AND 303');
    }
  });

  it('does not rescan unit logs per progress event when the last value is complete', async () => {
    await db.query(`INSERT INTO unitlog
      SELECT 100 + n, 5, 'RESPONSE_PROGRESS', CASE WHEN n = 200 THEN 'complete' ELSE 'some' END, n
      FROM generate_series(1, 200) n`);
    try {
      const repository = db.getRepository(UnitLog);
      const read = jest.spyOn(repository, 'createQueryBuilder');
      try {
        await expect(anomalies.filterBookletIds([5], ['last_progress_some_or_none'], anomalies.buildLogAnomalyThresholds({})))
          .resolves.toEqual([]);
        expect(read).toHaveBeenCalledTimes(1);
      } finally {
        read.mockRestore();
      }
    } finally {
      await db.query('DELETE FROM unitlog WHERE id BETWEEN 101 AND 300');
    }
  });

  it('requires the focus return event within the same run', async () => {
    await db.query("INSERT INTO bookletlog VALUES (91, 5, 'FOCUS', 'HAS_NOT', 1000)");
    try {
      const filter = { logAnomalies: 'focus_lost_long', focusLostThresholdMs: 2000 };
      await expectResponses(filter, []);
      await db.query("INSERT INTO bookletlog VALUES (92, 5, 'FOCUS', 'HAS', 3000)");
      await expectResponses(filter, [8]);
      await db.query("INSERT INTO bookletlog VALUES (93, 5, 'CONTROLLER', 'LOADING', 2000)");
      await expectResponses(filter, []);
      await db.query("UPDATE bookletlog SET parameter = 'ERROR', ts = 3000 WHERE id = 93");
      await expectResponses(filter, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 91 AND 93');
    }
  });

  it('keeps booklet anomaly counts independent of the page and other filters', async () => {
    await expectResponses({ logAnomalies: 'connection_lost', limit: 2, page: 2 }, [3, 4], 4);
    await expectResponses({ logAnomalies: 'connection_lost', response: 'D' }, [4]);
    await expectResponses({ logAnomalies: 'connection_lost', unit: 'UNIT_B' }, []);
    await expectResponses({ logAnomalies: 'debug' }, []);
  });

  it('keeps interleaved rows from matching booklets with tied sort keys across pages', async () => {
    await db.query(`INSERT INTO booklet (id, personid, infoid) VALUES (41, 1, 1);
      INSERT INTO unit (id, bookletid, name, alias) VALUES (41, 41, 'UNIT_A', 'UNIT_A');
      INSERT INTO response (id, unitid, variableid, status, value) VALUES (41, 41, 'B', 3, 'extra');
      INSERT INTO bookletlog (id, bookletid, key, parameter, ts) VALUES
        (41, 41, 'CONNECTION', 'LOST', 1), (42, 41, 'CONNECTION', 'LOST', 2)`);
    try {
      const filters = { logAnomalies: 'connection_lost', limit: 2 };
      await expectResponses(filters, [1, 2], 5);
      await expectResponses({ ...filters, limit: 1 }, [1], 5);
      await expectResponses({ ...filters, page: 2 }, [41, 3], 5);
      await expectResponses({ ...filters, page: 3 }, [4], 5);
      await expectResponses({ ...filters, page: 4 }, [], 5);
    } finally {
      await db.query(`DELETE FROM bookletlog WHERE id IN (41, 42);
        DELETE FROM response WHERE id = 41; DELETE FROM unit WHERE id = 41; DELETE FROM booklet WHERE id = 41`);
    }
  });

  it('fills the first log page when its earliest booklet has no matching responses', async () => {
    await db.query(`INSERT INTO bookletinfo (id, name) VALUES (41, 'A_FIRST');
      INSERT INTO booklet (id, personid, infoid) VALUES (41, 1, 41);
      INSERT INTO bookletlog (id, bookletid, key, parameter, ts) VALUES (41, 41, 'CONNECTION', 'LOST', 1)`);
    try {
      await expectResponses({ logAnomalies: 'connection_lost', limit: 1 }, [1], 4);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id = 41; DELETE FROM booklet WHERE id = 41; DELETE FROM bookletinfo WHERE id = 41');
    }
  });

  it('matches zero and missing timestamps on booklet logs and visible unit logs', async () => {
    await db.query(`INSERT INTO bookletlog (id, bookletid, ts) VALUES
      (81, 2, NULL), (82, 3, 0), (83, 6, 0);
      INSERT INTO unitlog (id, unitid, ts) VALUES
      (81, 4, NULL), (82, 5, 0), (83, 8, 0), (84, 6, NULL)`);
    try {
      await expectResponses({ logAnomalies: 'timestamp_zero' }, [5, 6, 7, 8]);
      await expectResponses({ logAnomalies: 'connection_lost' }, [1, 2, 3, 4]);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id BETWEEN 81 AND 83; DELETE FROM unitlog WHERE id BETWEEN 81 AND 84');
    }
  });

  it('ignores undated starts in both SQL paths and in the diagnostic filters', async () => {
    await db.query(`INSERT INTO unitlog (id, unitid, key, ts) VALUES
      (81, 4, 'STARTED', 0), (82, 4, 'ENDED', 65000), (83, 4, 'STARTED', -1)`);
    try {
      await expectResponses({ longLoading: 'true' }, []);
      await expectResponses({ longLoading: 'true', unit: 'UNIT_D' }, []);
      await expectResponses({ logAnomalies: 'unit_duration_long,unit_duration_very_long' }, []);
      await expectResponses({ logAnomalies: 'timestamp_zero' }, [7]);
      await db.query("INSERT INTO unitlog (id, unitid, key, ts) VALUES (84, 4, 'STARTED', 5000)");
      await expectResponses({ longLoading: 'true' }, [7]);
      await expectResponses({ longLoading: 'true', unit: 'UNIT_D' }, [7]);
      await expectResponses({ logAnomalies: 'unit_duration_very_long' }, [7]);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id BETWEEN 81 AND 84');
    }
  });

  it('counts mixed session and unit durations only in their respective categories', async () => {
    await db.query(`INSERT INTO unitlog (id, unitid, key, ts) VALUES (81, 1, 'STARTED', 1000), (82, 1, 'ENDED', 36000);
      UPDATE session SET loadcompletems = 70000 WHERE id = 101`);
    try {
      const summary = await anomalies.getLogAnomalySummary(42);
      expect(summary.byCode).toMatchObject({ unit_duration_long: 1, very_long_loading: 1 });
      const details = await anomalies.getLogAnomalyDetails(42, { filter: 'very_long_loading' });
      const findings = details.data[0].anomalies;
      expect(findings.find(item => item.code === 'unit_duration_long')).toMatchObject({
        count: 1, units: [{ id: 1 }], evidence: expect.stringContaining('35000 ms')
      });
      const veryLong = findings.find(item => item.code === 'very_long_loading');
      expect(veryLong).toMatchObject({ count: 1, evidence: expect.stringContaining('70000 ms') });
      expect(veryLong?.units).toBeUndefined();
      await expectResponses({ logAnomalies: 'unit_duration_long' }, [1, 2, 3, 4]);
      await expectResponses({ logAnomalies: 'very_long_loading' }, [1, 2, 3, 4]);
      await expectResponses({ logAnomalies: 'unit_duration_long', longLoadingThresholdMs: 35001 }, []);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id IN (81, 82); UPDATE session SET loadcompletems = 100 WHERE id = 101');
    }
  });

  it('uses the reported session load time even when unit start and end span a longer period', async () => {
    const resource = { longLoading: 'resource', longLoadingThresholdMs: 1000 };
    const unit = { longLoading: 'unit', longLoadingThresholdMs: 1000 };
    await expectResponses(resource, []);
    await expectResponses(unit, [5]);
    expect((await optionsService.findFlatResponseFilterOptions(42, resource)).units).toEqual([]);
    expect((await optionsService.findFlatResponseFilterOptions(42, unit)).units).toEqual(['UNIT_B']);
    try {
      await db.query('UPDATE session SET loadcompletems = 1000 WHERE id = 101');
      await expectResponses(resource, [1, 2, 3, 4]);
      await expectResponses(unit, [5]);
      const either = { longLoading: 'true', longLoadingThresholdMs: 1000 };
      await expectResponses(either, [1, 2, 3, 4, 5]);
      expect((await optionsService.findFlatResponseFilterOptions(42, either)).units).toEqual(['UNIT_A', 'UNIT_B']);
    } finally {
      await db.query('UPDATE session SET loadcompletems = 100 WHERE id = 101');
    }
  });

  it('uses the earliest start and latest end on the same visible unit for log anomalies', async () => {
    await db.query(`INSERT INTO "${schema}".unitlog (id, unitid, key, ts) VALUES
      (71, 2, 'STARTED', 2100), (72, 2, 'ENDED', 4000), (73, 1, 'STARTED', 0),
      (74, 3, 'ENDED', 8000), (75, 8, 'STARTED', 0), (76, 8, 'ENDED', 9000)`);
    try {
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3000 }, []);
      await expectResponses({ logAnomalies: 'unit_duration_long', longLoadingThresholdMs: 3000 }, [5]);
      await expectResponses({ logAnomalies: 'unit_duration_long', longLoadingThresholdMs: 3001 }, []);
      await db.query('UPDATE session SET loadcompletems = 3000 WHERE id = 201');
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3000 }, [5]);
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3001 }, []);
    } finally {
      await db.query('UPDATE session SET loadcompletems = 100 WHERE id = 201');
      await db.query(`DELETE FROM "${schema}".unitlog WHERE id BETWEEN 71 AND 76`);
    }
  });

  it('selects the same time spans and open focus intervals in the summary and the table', async () => {
    await db.query(`INSERT INTO bookletlog VALUES (91, 2, 'FOCUS', 'HAS_NOT', 60001);
      UPDATE session SET ts = 86401000 WHERE id = 201`);
    try {
      const summary = await anomalies.getLogAnomalySummary(42);
      expect(summary.byCode).toMatchObject({ focus_interval_open: 1, session_span_long: 1 });
      await expectResponses({ logAnomalies: 'focus' }, [5]);
      await expectResponses({ logAnomalies: 'span' }, [5]);
      await expectResponses({ logAnomalies: 'span', sessionSpanThresholdMs: 86400001 }, []);
      await expectResponses({ logAnomalies: 'review' }, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id = 91; UPDATE session SET ts = NULL WHERE id = 201');
    }
  });

  it('separates the extended timeline including other event types from the booklet span', async () => {
    await db.query("INSERT INTO unitlog VALUES (91, 2, 'OTHER', NULL, 86401000), (92, 8, 'OTHER', NULL, 90000000)");
    try {
      await expectResponses({ logAnomalies: 'unit_time_span' }, [5]);
      await expectResponses({ logAnomalies: 'session_span_long' }, []);
      expect((await anomalies.getLogAnomalySummary(42)).byCode.unit_time_span).toBe(1);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id IN (91, 92)');
    }
  });

  it('selects only unresolved player starts on visible units', async () => {
    await db.query(`INSERT INTO "${schema}".unitlog (id, unitid, key, parameter) VALUES
      (71, 2, 'PLAYER', 'LOADING'), (72, 2, 'PLAYER', 'RUNNING'), (73, 2, 'OTHER', 'LOADING'),
      (74, 1, 'PLAYER', 'LOADING'), (75, 8, 'PLAYER', 'LOADING');
      UPDATE unitlog SET ts = 62000 + id WHERE id BETWEEN 71 AND 75`);
    try {
      await expectResponses({ logAnomalies: 'player_run_unclear' }, [1, 2, 3, 4]);
      await expectResponses({ logAnomalies: 'player_stuck_loading' }, []);
      const details = await anomalies.getLogAnomalyDetails(42, { filter: 'player_run_unclear' });
      expect(details.data).toMatchObject([{ bookletId: 1, hasResponses: true }]);
      await db.query("INSERT INTO bookletlog VALUES (95, 1, 'CONTROLLER', 'RUNNING', 62000)");
      await expectResponses({ logAnomalies: 'player_stuck_loading' }, [1, 2, 3, 4]);
      await db.query('UPDATE unitlog SET ts = 60000 WHERE id = 74');
      await expectResponses({ logAnomalies: 'player_stuck_loading' }, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id = 95');
      await db.query(`DELETE FROM "${schema}".unitlog WHERE id BETWEEN 71 AND 75`);
    }
  });

  it('reuses both timing filters across pages without passing a partial snapshot to other rules', async () => {
    const getStrict = jest.fn().mockResolvedValue(1);
    const repo = db.getRepository(BookletLog);
    const reads = jest.spyOn(repo, 'createQueryBuilder');
    const exclusions = createMock<WorkspaceExclusionService>({
      resolveExclusionsForQueries: async () => ({ globalIgnoredUnits: ['IGNORED'], ignoredBooklets: [], testletIgnoredUnits: [] })
    });
    const cached = new TestResultsAnomaliesService(
      db.getRepository(Unit), db.getRepository(Booklet), repo, db.getRepository(Session), db.getRepository(UnitLog), exclusions, { getStrict } as never
    );
    const responses = new TestResultsResponsesService(db.getRepository(ResponseEntity), db, exclusions, cached);
    const page = async (logAnomalies: string, index = 1) => {
      const [rows] = await responses.findFlatResponses(42, { page: index, limit: 1, logAnomalies });
      return rows.map(row => row.responseId);
    };
    try {
      await db.query(`INSERT INTO bookletlog VALUES
        (81, 1, 'FOCUS', 'HAS_NOT', 1000), (82, 1, 'FOCUS', 'HAS', 86401000)`);
      expect(await page('focus')).toEqual([1]);
      expect(await page('focus', 2)).toEqual([2]);
      expect(await page('span')).toEqual([1]);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(await page('connection')).toEqual([1]);
      expect(reads).toHaveBeenCalledTimes(2);
      getStrict.mockResolvedValue(2);
      expect(await page('span')).toEqual([1]);
      expect(reads).toHaveBeenCalledTimes(3);
    } finally {
      reads.mockRestore();
      await db.query('DELETE FROM bookletlog WHERE id IN (81, 82)');
    }
  });

  it('shares completed results and invalidates on imports, exclusions, thresholds and cache failures', async () => {
    const getStrict = jest.fn().mockResolvedValue(null);
    const repo = db.getRepository(UnitLog);
    const reads = jest.spyOn(repo, 'createQueryBuilder');
    const exclusions = { globalIgnoredUnits: ['IGNORED'], ignoredBooklets: [], testletIgnoredUnits: [] };
    const cached = new TestResultsAnomaliesService(db.getRepository(Unit), db.getRepository(Booklet), db.getRepository(BookletLog), db.getRepository(Session), repo, createMock<WorkspaceExclusionService>({ resolveExclusionsForQueries: async () => exclusions }), { getStrict } as never);
    try {
      await cached.getLogAnomalySummary(42);
      const thresholds = cached.buildLogAnomalyThresholds({});
      await cached.getLogAnomalyDetails(42, { filter: 'connection_lost' });
      await expect(cached.filterBookletIds([1, 2], ['connection'], thresholds, exclusions, 42)).resolves.toEqual([1]);
      expect(reads).toHaveBeenCalledTimes(1);
      getStrict.mockResolvedValue(1);
      await cached.getLogAnomalySummary(42);
      await cached.getLogAnomalySummary(42, { repeatedStartThreshold: 4 });
      exclusions.globalIgnoredUnits.push('UNIT_B');
      await cached.getLogAnomalySummary(42);
      getStrict.mockRejectedValue(new Error('offline'));
      await cached.getLogAnomalySummary(42);
      expect(reads).toHaveBeenCalledTimes(5);
    } finally {
      reads.mockRestore();
    }
  });

  it('pages past 1000 and counts only booklets with visible responses', async () => {
    await db.query('INSERT INTO booklet SELECT id, 1, 1 FROM generate_series(1001, 2001) id');
    try {
      await db.query("INSERT INTO bookletlog SELECT id, id, 'CONTROLLER', 'ERROR', 1 FROM generate_series(1001, 2001) id");
      await db.query("INSERT INTO bookletlog VALUES (99, 2, 'CONTROLLER', 'ERROR', 90000)");
      expect(await anomalies.getLogAnomalySummary(42)).toMatchObject({
        affectedBooklets: 1002, reviewWithResponses: 1
      });
      const tail = await anomalies.getLogAnomalyDetails(42, { offset: 1000, limit: 50 });
      expect(tail.total).toBe(1002);
      expect(tail.withResponses).toBe(1);
      expect(tail.data.map(row => [row.bookletId, row.hasResponses])).toEqual([[2001, false], [2, true]]);
      await expectResponses({ logAnomalies: 'booklet_logs_missing' }, [8]);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id >= 1001 OR id = 99; DELETE FROM booklet WHERE id >= 1001');
    }
  });

  it('applies person, booklet and unit regexes before collecting log matches', async () => {
    const filters = {
      logAnomalies: 'connection_lost',
      code: '^A$',
      group: '^group$',
      login: '^person$',
      booklet: '^BOOKLET_A$',
      unit: '^UNIT_A$',
      regexSearch: true
    };
    await expectResponses({ ...filters, limit: 2, page: 2 }, [3, 4], 4);
    await expectResponses({ ...filters, login: '^other$' }, []);
    await expectResponses({ ...filters, response: '^D$' }, [4]);
  });

  it('matches reported resource loading, including equality at the threshold', async () => {
    await expectResponses({ longLoading: 'resource', longLoadingThresholdMs: 100 }, [1, 2, 3, 4, 5, 6, 7, 8]);
    await expectResponses({ longLoading: 'resource', longLoadingThresholdMs: 1000 }, []);
    await expectResponses({ longLoading: 'resource', longLoadingThresholdMs: 1001 }, []);
  });

  it('uses the same session loading threshold for result rows and choices', async () => {
    const filters = { code: 'A', longLoading: 'resource', longLoadingThresholdMs: 100 };
    await expectResponses({ ...filters, unit: 'UNIT_A' }, [1, 2, 3, 4]);
    await expectResponses({ ...filters, unit: 'UNIT_B', longLoadingThresholdMs: 1000 }, []);
    await expectResponses({ ...filters, unit: 'UNIT_B', longLoadingThresholdMs: 1001 }, []);
    const choices = await optionsService.findFlatResponseFilterOptions(42, filters);
    expect(choices.units).toEqual(['UNIT_A', 'UNIT_B', 'UNIT_C', 'UNIT_D', 'UNIT_E']);
  });

  it('searches short values within the displayed Unicode prefix and handles ambiguous leading spaces', async () => {
    await db.query(`INSERT INTO "${schema}".response (id, unitid, variableid, status, value) VALUES
      (20, 5, 'I', 3, repeat('ä',1999) || 'öx'), (21, 5, 'J', 3, repeat(' ',15) || '[] '),
      (22, 5, 'K', 3, repeat(' ',16) || '[]x'), (23, 5, 'L', 3, repeat(' ',32) || '[]')`);
    try {
      await expectResponses({ unit: 'UNIT_E', responseValue: 'ö' }, [20]);
      await expectResponses({ unit: 'UNIT_E', responseValue: 'x' }, [22]);
      await expectResponses({ unit: 'UNIT_E', hasValue: 'true' }, [8, 20, 22]);
    } finally {
      await db.query(`DELETE FROM "${schema}".response WHERE id BETWEEN 20 AND 23`);
    }
  });

  it('keeps partial variable IDs case-insensitive and preserves LIKE wildcards within the workspace', async () => {
    await db.query(`INSERT INTO "${schema}".response (id, unitid, variableid, status) VALUES
      (31, 1, 'TeXtA34', 3), (32, 1, 'TEXT_34', 3), (33, 1, 'text9934', 3),
      (34, 6, 'TextB34', 3), (35, 7, 'TextC34', 3), (36, 8, 'TextD34', 3)`);
    try {
      const [partial, total] = await service.findFlatResponses(42, { response: 'text_34', page: 1, limit: 50 });
      expect(total).toBe(2);
      expect(partial.map(row => row.responseId).sort((a, b) => a - b)).toEqual([31, 32]);
      await expectResponses({ response: '"text_34"' }, [32]);
    } finally {
      await db.query(`DELETE FROM "${schema}".response WHERE id BETWEEN 31 AND 36`);
    }
  });

  it('matches literal regex substrings case-sensitively and preserves regex syntax', async () => {
    await db.query(`INSERT INTO "${schema}".response (id, unitid, variableid, status) VALUES
      (41, 1, 'pre-ID_1-x', 3), (42, 1, 'pre-IDa1-x', 3), (43, 1, 'pre-id_1-x', 3)`);
    try {
      await expectResponses({ regexSearch: true, response: 'ID_1-' }, [41]);
      await expectResponses({ regexSearch: true, response: '^pre-ID.1' }, [41, 42]);
      await expectResponses({ regexSearch: true, response: 'a'.repeat(256) }, []);
    } finally {
      await db.query(`DELETE FROM "${schema}".response WHERE id BETWEEN 41 AND 43`);
    }
  });

  it('treats only anchored plain variable IDs as case-sensitive equality', async () => {
    await db.query(`INSERT INTO "${schema}".response (id, unitid, variableid, status) VALUES
      (51, 1, 'X_1', 3), (52, 1, 'XA1', 3), (53, 1, 'x_1', 3), (54, 1, E'X_1\\n', 3)`);
    try {
      await expectResponses({ regexSearch: true, response: '^X_1$' }, [51]);
      const [rows, total] = await service.findFlatResponses(42, {
        page: 1, limit: 50, regexSearch: true, response: '^X.1$'
      });
      expect(total).toBe(2);
      expect(rows.map(row => row.responseId).sort((a, b) => a - b)).toEqual([51, 52]);
      await expectResponses({ regexSearch: true, response: '^X[AB]1$' }, [52]);
    } finally {
      await db.query(`DELETE FROM "${schema}".response WHERE id BETWEEN 51 AND 54`);
    }
  });

  it('counts exact variable matches once across pages and both ID directions', async () => {
    await db.query(`INSERT INTO response (id, unitid, variableid, status) VALUES
      (51, 1, 'X_1', 3), (52, 2, 'X_1', 3), (53, 1, 'x_1', 3), (54, 6, 'X_1', 3)`);
    try {
      const filters = { variableId: '^X_1$', regexSearch: true, version: 'v2' as const };
      await expect(searchService.searchResponses(42, filters, { page: 2, limit: 1 }))
        .resolves.toMatchObject({ total: 2, data: [{ responseId: 52 }] });
      await expect(searchService.searchResponses(42, filters, { sortDirection: 'desc', limit: 1 }))
        .resolves.toMatchObject({ total: 2, data: [{ responseId: 52 }] });
      await expect(searchService.searchResponses(42, filters, { page: 3, limit: 1 }))
        .resolves.toEqual({ total: 2, data: [] });
      await db.query('UPDATE response SET status_v1 = 5 WHERE id BETWEEN 51 AND 54');
      const coding = { ...filters, version: 'v1' as const, responseSource: 'all' as const };
      await expect(searchService.searchResponses(42, coding))
        .resolves.toMatchObject({ total: 1, data: [{ responseId: 51 }] });
      await expect(searchService.searchResponses(42, { ...coding, variableId: '^absent$' }))
        .resolves.toEqual({ total: 0, data: [] });
    } finally {
      await db.query('DELETE FROM response WHERE id BETWEEN 51 AND 54');
    }
  });

  it('pages full-value matches in either ID direction and retains totals outside the page', async () => {
    const filters = { value: 'AnSwEr _', version: 'v2' as const };
    const asc = await searchService.searchResponses(42, filters, { page: 2, limit: 1 });
    expect(asc).toMatchObject({ total: 3, data: [{ responseId: 5 }] });
    const desc = await searchService.searchResponses(42, filters, { limit: 1, sortDirection: 'desc' });
    expect(desc).toMatchObject({ total: 3, data: [{ responseId: 6 }] });
    await expect(searchService.searchResponses(42, filters, { page: 5, limit: 1 }))
      .resolves.toEqual({ total: 3, data: [] });
    await expect(searchService.searchResponses(42, { ...filters, value: 'absent' }))
      .resolves.toEqual({ total: 0, data: [] });
  });

  it('keeps matches after character 2000 in the coding overview only', async () => {
    await db.query(`INSERT INTO "${schema}".response (id, unitid, variableid, status, value) VALUES
      (61, 1, 'ZZ1', 3, repeat('x', 2000) || 'Needle')`);
    try {
      await expect(searchService.searchResponses(42, { value: 'needle', version: 'v2' }, { limit: 1 }))
        .resolves.toMatchObject({ total: 1, data: [{ responseId: 61 }] });
      await expectResponses({ responseValue: 'needle' }, []);
    } finally {
      await db.query(`DELETE FROM "${schema}".response WHERE id = 61`);
    }
  });

  it('matches numeric substrings only inside the displayed prefix', async () => {
    await db.query(`INSERT INTO "${schema}".response (id, unitid, variableid, status, value) VALUES
      (61, 1, 'ZZ1', 3, repeat('x', 1999) || '0'), (62, 1, 'ZZ2', 3, repeat('x', 2000) || '0')`);
    try {
      await expectResponses({ unit: 'UNIT_A', responseValue: '0' }, [61]);
    } finally {
      await db.query(`DELETE FROM "${schema}".response WHERE id IN (61,62)`);
    }
  });

  it('gets the total once for a regex page and preserves it beyond the last page', async () => {
    await expectResponses({
      regexSearch: true, response: '.', page: 2, limit: 3
    }, [4, 5, 6], 8);
    await expectResponses({
      regexSearch: true, response: '.', page: 4, limit: 3
    }, [], 8);
    await expectResponses({ regexSearch: true, response: '^absent$' }, []);
  });

  it('returns consecutive pages at the 500-row size offered by the result browser', async () => {
    await db.query(`INSERT INTO "${schema}".response (id, unitid, variableid, status, value)
      SELECT i, 1, 'PAGE', 3, 'page-size-fixture' FROM generate_series(1000, 1500) AS i`);
    try {
      const filters = { responseValue: 'page-size-fixture', limit: 500 };
      await expectResponses(filters, Array.from({ length: 500 }, (_, index) => 1000 + index), 501);
      await expectResponses({ ...filters, page: 2 }, [1500], 501);
      await expectResponses({ ...filters, page: 3 }, [], 501);
    } finally {
      await db.query(`DELETE FROM "${schema}".response WHERE id BETWEEN 1000 AND 1500`);
    }
  });

  it('ignores invalid duration bounds consistently', async () => {
    await expectResponses({ processingDurationMin: '01:60', processingDurationMax: 'bad' }, [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('filters selected session IDs and keeps a page-independent total', async () => {
    await expectResponses({ sessionIds: '201, invalid, -1, 501' }, [5, 8]);
    for (const [page, ids] of [[1, [1, 2]], [2, [3, 4]], [3, []]] as const) {
      await expectResponses({ sessionIds: '101', page, limit: 2 }, [...ids], 4);
    }
  });

  it('allows separate sessions to match different browser and OS dimensions', async () => {
    await expectResponses({ sessionBrowsers: 'Firefox', sessionOs: 'Windows' }, [1, 2, 3, 4, 7]);
  });

  it('counts each response once when its unit has multiple matching tags', async () => {
    const rows = await expectResponses({ tags: 'review' }, [1, 2, 3, 4, 5]);
    expect(rows[0].tags.sort()).toEqual(['review-alpha', 'review-beta']);
    await expectResponses({ tags: 'review', page: 3, limit: 2 }, [5], 5);
  });

  it('scopes slow units to the workspace and skips persons excluded from consideration', async () => {
    await db.query(`INSERT INTO unitlog (id, unitid, key, ts) VALUES
      (10, 6, 'STARTED', 1000), (11, 6, 'ENDED', 6000),
      (12, 7, 'STARTED', 1000), (13, 7, 'ENDED', 6000)`);
    try {
      await expect(findLongLoadingUnitIds(db, 42, 5000)).resolves.toEqual([]);
      const empty = await optionsService.findFlatResponseFilterOptions(42, { longLoading: 'unit', longLoadingThresholdMs: 5000 });
      expect(Object.values(empty).every(values => values.length === 0)).toBe(true);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id BETWEEN 10 AND 13');
    }
  });

  it('keeps options scoped by unit loading and duration while listing alternative sessions', async () => {
    const result = await optionsService.findFlatResponseFilterOptions(42, {
      longLoading: 'unit',
      longLoadingThresholdMs: 50,
      processingDurations: 'Kurz',
      processingDurationThresholdMs: 60000,
      sessionIds: '999'
    });

    expect(result.booklets).toEqual(['BOOKLET_B']);
    expect(result.units).toEqual(['UNIT_B']);
    expect(result.sessionIds).toEqual(['201']);
    expect(result.processingDurations).toEqual(['Kurz']);
  });

  it('derives person and session choices from booklets with matching responses and preserves tag matches', async () => {
    const options = await optionsService.findFlatResponseFilterOptions(42, { response: 'E', tags: 'alpha' });
    expect(options).toMatchObject({
      codes: ['A'],
      groups: ['group'],
      logins: ['person'],
      booklets: ['BOOKLET_B'],
      units: ['UNIT_B'],
      tags: ['review-alpha'],
      responses: ['E'],
      responseStatuses: ['VALUE_CHANGED'],
      sessionIds: ['201'],
      sessionBrowsers: ['Firefox'],
      sessionOs: ['Mac'],
      processingDurations: ['Kurz']
    });
    const empty = await optionsService.findFlatResponseFilterOptions(42, { response: 'nonexistent' });
    expect(Object.values(empty).every(values => values.length === 0)).toBe(true);
  });

  it('combines value, duration, session and tag filters in the real queries', async () => {
    await expectResponses({
      hasValue: 'true',
      processingDurationMin: '00:59',
      processingDurationMax: '01:00',
      sessionIds: '101,201,501',
      tags: 'review'
    }, [4, 5]);
    await expectResponses({ hasValue: 'true', sessionIds: '101' }, [4]);
    await expectResponses({ sessionIds: '999' }, []);
  });
});
