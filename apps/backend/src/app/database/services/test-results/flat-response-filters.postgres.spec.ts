import { createMock } from '@golevelup/ts-jest';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { logAnomalyCodes } from './log-anomaly-sql';
import { TestResultsResponsesService } from './test-results-responses.service';
import { TestResultsSearchService } from './test-results-search.service';
import { findLongLoadingUnitIds } from './flat-response-filters';
import { TestResultsFilterOptionsService } from './test-results-filter-options.service';
import { TestResultsAnomaliesService } from './test-results-anomalies.service';
import { FlatResponseOptions } from './workspace-test-results.types';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { CodingListService } from '../coding/coding-list.service';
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
      entities: [Workspace, Persons, Booklet, BookletInfo, Unit, ResponseEntity, Session,
        BookletLog, UnitLog, UnitLastState, ChunkEntity, UnitTag, UnitNote],
      synchronize: false
    });
    await db.initialize();
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`
      CREATE UNLOGGED TABLE "${schema}".persons (
        id INT PRIMARY KEY, workspace_id INT, consider BOOLEAN, code TEXT, login TEXT, "group" TEXT);
      CREATE UNLOGGED TABLE "${schema}".bookletinfo (id INT PRIMARY KEY, name TEXT);
      CREATE UNLOGGED TABLE "${schema}".booklet (id INT PRIMARY KEY, personid INT, infoid INT);
      CREATE UNLOGGED TABLE "${schema}".unit (id INT PRIMARY KEY, bookletid INT, name TEXT, alias TEXT);
      CREATE UNLOGGED TABLE "${schema}".response (
        id INT PRIMARY KEY, unitid INT, variableid TEXT, status SMALLINT, value TEXT,
        is_autocoder_generated BOOLEAN DEFAULT false,
        status_v1 SMALLINT, status_v2 SMALLINT, status_v3 SMALLINT,
        code_v1 BIGINT, code_v2 BIGINT, code_v3 BIGINT, score_v1 BIGINT, score_v2 BIGINT);
      CREATE UNLOGGED TABLE "${schema}".coding_job (id INT PRIMARY KEY, status TEXT, workspace_id INT);
      CREATE UNLOGGED TABLE "${schema}".coding_job_unit (response_id INT, coding_job_id INT, workspace_id INT);
      CREATE UNLOGGED TABLE "${schema}".unit_tag (id INT PRIMARY KEY, "unitId" INT, tag TEXT);
      CREATE UNLOGGED TABLE "${schema}".bookletlog (id INT PRIMARY KEY, bookletid INT, key TEXT, parameter TEXT, ts BIGINT);
      CREATE UNLOGGED TABLE "${schema}".session (
        id INT PRIMARY KEY, bookletid INT, browser TEXT, os TEXT, screen TEXT, loadcompletems BIGINT);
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
    await db.query(`ALTER TABLE session ADD COLUMN ts BIGINT;
      ALTER TABLE booklet ADD COLUMN firstts BIGINT DEFAULT 1700000000000,
        ADD COLUMN lastts BIGINT DEFAULT 1700000000000`);
    const exclusions = createMock<WorkspaceExclusionService>({
      resolveExclusionsForQueries: async () => ({ globalIgnoredUnits: ['IGNORED'], ignoredBooklets: [], testletIgnoredUnits: [] })
    });
    const anomalies = new TestResultsAnomaliesService(db.getRepository(Unit), db.getRepository(Booklet), db.getRepository(BookletLog), db.getRepository(Session), db.getRepository(UnitLog), exclusions);
    service = new TestResultsResponsesService(db.getRepository(ResponseEntity), db, exclusions, anomalies);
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
      expect(row.logAnomalies.map(a => a.code)).toContain('focus_lost_long');
      await expectResponses({ ...options, focusLostThresholdMs: 35001 }, []);
      await db.query("INSERT INTO bookletlog VALUES (18, 2, 'FOCUS', 'HAS', 55000)");
      await expectResponses({ ...options, focusLostThresholdMs: 5001 }, []);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id IN (16, 17, 18); UPDATE session SET ts = NULL WHERE id = 201');
    }
  });

  it('ignores blank aliases and trims both sides of visited-unit comparisons', async () => {
    const options = { unit: 'UNIT_B', includeLogAnomalies: 'true' };
    try {
      await db.query("INSERT INTO bookletlog VALUES (15, 2, 'CURRENT_UNIT_ID', ' UNIT_B', 2100)");
      await db.query("INSERT INTO unit VALUES (52, 2, 'BLANK', '   ')");
      await db.query("UPDATE unit SET alias = 'UNIT_B  ' WHERE id = 2");
      const [row] = await expectResponses(options, [5]);
      expect(row.logAnomalies).toEqual([]);
      await expectResponses({ ...options, logAnomalies: 'incomplete' }, []);
      await expectResponses({ ...options, unitProgress: 'complete' }, [5]);

      await db.query("UPDATE bookletlog SET parameter = 'UNIT_C' WHERE id = 15");
      const [missing] = await expectResponses({ ...options, logAnomalies: 'unit_progress_incomplete' }, [5]);
      expect(missing.logAnomalies.map(a => a.code)).toEqual(['unit_progress_incomplete']);
    } finally {
      await db.query("DELETE FROM bookletlog WHERE id = 15; DELETE FROM unit WHERE id = 52; UPDATE unit SET alias = 'UNIT_B' WHERE id = 2");
    }
  });

  it('counts only visible unit aliases for the progress filter, options and row details', async () => {
    const options = { unit: 'UNIT_A', includeLogAnomalies: 'true' };
    try {
      await db.query("INSERT INTO bookletlog VALUES (15, 1, 'CURRENT_UNIT_ID', ' UNIT_A ', 2100)");
      const rows = await expectResponses(options, [1, 2, 3, 4]);
      expect(rows[0].logAnomalies.map(a => a.code)).not.toContain('unit_progress_incomplete');
      await expectResponses({ ...options, unitProgress: 'complete' }, [1, 2, 3, 4]);
      await expectResponses({ ...options, unitProgress: 'incomplete' }, []);
      expect((await optionsService.findFlatResponseFilterOptions(42, options)).unitProgresses).toEqual(['Vollständig']);
    } finally {
      await db.query('DELETE FROM bookletlog WHERE id = 15');
    }
  });

  it('orders missing timestamps after zero for the latest progress and timer events', async () => {
    const options = { unit: 'UNIT_B', includeLogAnomalies: 'true' };
    try {
      await db.query(`
        INSERT INTO unitlog VALUES
          (20, 2, 'RESPONSE_PROGRESS', 'pending', 0),
          (21, 2, 'RESPONSE_PROGRESS', 'complete', NULL);
        INSERT INTO bookletlog VALUES
          (22, 2, 'TESTLETS_TIMELEFT', '{"unit":1}', 0),
          (23, 2, 'TESTLETS_TIMELEFT', '{"unit":0}', NULL);
      `);
      for (const code of ['progress_incomplete', 'timer_left_on_exit']) {
        const [row] = await expectResponses({ ...options, logAnomalies: code }, [5]);
        expect(row.logAnomalies.map(a => a.code)).toContain(code);
      }
    } finally {
      await db.query('DELETE FROM unitlog WHERE id IN (20, 21); DELETE FROM bookletlog WHERE id IN (22, 23)');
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

  it('uses the earliest start and latest end on the same visible unit for log anomalies', async () => {
    await db.query(`INSERT INTO "${schema}".unitlog (id, unitid, key, ts) VALUES
      (71, 2, 'STARTED', 2100), (72, 2, 'ENDED', 4000), (73, 1, 'STARTED', 0),
      (74, 3, 'ENDED', 8000), (75, 8, 'STARTED', 0), (76, 8, 'ENDED', 9000)`);
    try {
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3000 }, [5]);
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3001 }, []);
    } finally {
      await db.query(`DELETE FROM "${schema}".unitlog WHERE id BETWEEN 71 AND 76`);
    }
  });

  it('counts only player starts and runs on visible units when checking stuck players', async () => {
    await db.query(`INSERT INTO "${schema}".unitlog (id, unitid, key, parameter) VALUES
      (71, 2, 'PLAYER', 'LOADING'), (72, 2, 'PLAYER', 'RUNNING'), (73, 2, 'OTHER', 'LOADING'),
      (74, 1, 'PLAYER', 'LOADING'), (75, 8, 'PLAYER', 'LOADING')`);
    try {
      await expectResponses({ logAnomalies: 'player_stuck_loading' }, [1, 2, 3, 4]);
      await db.query(`DELETE FROM "${schema}".unitlog WHERE id = 74`);
      await expectResponses({ logAnomalies: 'player_stuck_loading' }, []);
    } finally {
      await db.query(`DELETE FROM "${schema}".unitlog WHERE id BETWEEN 71 AND 75`);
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

  it('matches session or unit loading, including equality at the threshold', async () => {
    await expectResponses({ longLoading: 'true', longLoadingThresholdMs: 100 }, [1, 2, 3, 4, 5, 6, 7, 8]);
    await expectResponses({ longLoading: 'true', longLoadingThresholdMs: 1000 }, [5]);
    await expectResponses({ longLoading: 'true', longLoadingThresholdMs: 1001 }, []);
  });

  it('checks loading on filtered units and counts session-only matches only in the results table', async () => {
    const filters = { code: 'A', longLoading: 'yes', longLoadingThresholdMs: 100 };
    await expectResponses({ ...filters, unit: 'UNIT_A' }, [1, 2, 3, 4]);
    await expectResponses({ ...filters, unit: 'UNIT_B', longLoadingThresholdMs: 1000 }, [5]);
    await expectResponses({ ...filters, unit: 'UNIT_B', longLoadingThresholdMs: 1001 }, []);
    const choices = await optionsService.findFlatResponseFilterOptions(42, filters);
    expect(choices.units).toEqual(['UNIT_B']);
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
      (10, 6, 'STARTED', 0), (11, 6, 'ENDED', 5000),
      (12, 7, 'STARTED', 0), (13, 7, 'ENDED', 5000)`);
    try {
      await expect(findLongLoadingUnitIds(db, 43, 5000)).resolves.toEqual([6]);
      await expect(findLongLoadingUnitIds(db, 42, 5000)).resolves.toEqual([]);
      const empty = await optionsService.findFlatResponseFilterOptions(42, { longLoading: 'yes', longLoadingThresholdMs: 5000 });
      expect(Object.values(empty).every(values => values.length === 0)).toBe(true);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id BETWEEN 10 AND 13');
    }
  });

  it('keeps options scoped by unit loading and duration while listing alternative sessions', async () => {
    const result = await optionsService.findFlatResponseFilterOptions(42, {
      longLoading: 'yes',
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
