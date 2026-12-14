import { createMock } from '@golevelup/ts-jest';
import { DataSource, SelectQueryBuilder } from 'typeorm';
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
  let anomalies: TestResultsAnomaliesService;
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
        id INT PRIMARY KEY, bookletid INT, browser TEXT, os TEXT, screen TEXT, loadcompletems BIGINT, ts BIGINT);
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
    const exclusions = createMock<WorkspaceExclusionService>({
      resolveExclusionsForQueries: async () => ({ globalIgnoredUnits: ['IGNORED'], ignoredBooklets: [], testletIgnoredUnits: [] })
    });
    anomalies = new TestResultsAnomaliesService(db.getRepository(Unit), db.getRepository(Booklet), db.getRepository(BookletLog), db.getRepository(Session), db.getRepository(UnitLog), exclusions);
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
      await expectResponses({ logAnomalies: 'long_loading,very_long_loading' }, []);
      await expectResponses({ logAnomalies: 'timestamp_zero' }, [7]);
      await db.query("INSERT INTO unitlog (id, unitid, key, ts) VALUES (84, 4, 'STARTED', 5000)");
      await expectResponses({ longLoading: 'true' }, [7]);
      await expectResponses({ longLoading: 'true', unit: 'UNIT_D' }, [7]);
      await expectResponses({ logAnomalies: 'very_long_loading' }, [7]);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id BETWEEN 81 AND 84');
    }
  });

  it('counts mixed session and unit durations only in their respective categories', async () => {
    await db.query(`INSERT INTO unitlog (id, unitid, key, ts) VALUES (81, 1, 'STARTED', 1000), (82, 1, 'ENDED', 36000);
      UPDATE session SET loadcompletems = 70000 WHERE id = 101`);
    try {
      const summary = await anomalies.getLogAnomalySummary(42);
      expect(summary.byCode).toMatchObject({ long_loading: 1, very_long_loading: 1 });
      const details = await anomalies.getLogAnomalyDetails(42, { filter: 'very_long_loading' });
      const findings = details.data[0].anomalies;
      expect(findings.find(item => item.code === 'long_loading')).toMatchObject({
        count: 1, units: [{ id: 1 }], evidence: expect.stringContaining('35000 ms')
      });
      const veryLong = findings.find(item => item.code === 'very_long_loading');
      expect(veryLong).toMatchObject({ count: 1, evidence: expect.stringContaining('70000 ms') });
      expect(veryLong?.units).toBeUndefined();
      await expectResponses({ logAnomalies: 'long_loading' }, [1, 2, 3, 4]);
      await expectResponses({ logAnomalies: 'very_long_loading' }, [1, 2, 3, 4]);
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 35001 }, []);
    } finally {
      await db.query('DELETE FROM unitlog WHERE id IN (81, 82); UPDATE session SET loadcompletems = 100 WHERE id = 101');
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

  it('selects the same time spans and open focus intervals in the summary and the table', async () => {
    await db.query(`INSERT INTO bookletlog VALUES (91, 2, 'FOCUS', 'HAS_NOT', 60001);
      UPDATE session SET ts = 86401000 WHERE id = 201`);
    try {
      const summary = await anomalies.getLogAnomalySummary(42);
      expect(summary.byCode).toMatchObject({ focus_lost_long: 1, session_span_long: 1 });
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
      (10, 6, 'STARTED', 1000), (11, 6, 'ENDED', 6000),
      (12, 7, 'STARTED', 1000), (13, 7, 'ENDED', 6000)`);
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
