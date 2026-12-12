import { createMock } from '@golevelup/ts-jest';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { PersonQueryService } from './person-query.service';
import { TestResultsQueryService } from './test-results-query.service';
import { UnitTagService } from '../workspace/unit-tag.service';
import { CacheService } from '../../../cache/cache.service';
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
      getExclusions: async () => ({ ignoredTestlets: [{ bookletId: 'BOOKLET_E', testletId: 'ignored' }] }),
      resolveExclusionsForQueries: async () => ({ globalIgnoredUnits, ignoredBooklets: [], testletIgnoredUnits })
    });
    anomalies = new TestResultsAnomaliesService(db.getRepository(Unit), db.getRepository(Booklet), db.getRepository(BookletLog), db.getRepository(Session), db.getRepository(UnitLog), exclusions);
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
      db.getRepository(Persons), db.getRepository(Unit), db.getRepository(Booklet), db.getRepository(ResponseEntity), db.getRepository(BookletLog), db.getRepository(Session), db.getRepository(UnitLog), createMock<UnitTagService>({ findAllByUnitIds: async () => [] }), createMock<CacheService>(), exclusions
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
    const filtered = { ...filters, logAnomalies: 'session_span_long' };
    const check = async (matches: boolean) => {
      const [row] = await expectResponses(filters, [8]);
      expect(row.logAnomalies.some(anomaly => anomaly.code === 'session_span_long')).toBe(matches);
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
      expect(partial.logAnomalies).toEqual([expect.objectContaining({ code: 'navigation_not_recorded', severity: 'info' })]);
      await db.query("INSERT INTO bookletlog VALUES (91, 5, 'CURRENT_UNIT_ID', 'UNIT_E', 100)");
      await db.query("INSERT INTO unitlog VALUES (91, 5, 'PLAYER', 'LOADING', 100)");
      const [loading] = await expectResponses({ ...filters, unitProgress: 'complete', logAnomalies: 'player_stuck_loading' }, [8]);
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

  it('retains the recorded error time without ordering undated events', async () => {
    const filters = { unit: 'UNIT_E', includeLogAnomalies: 'true', logAnomalies: 'controller_error' };
    const open = 'Zeitliche Zuordnung von Fehler, Aufgabe und Folgemeldung offen';
    const expectError = async (count: number, evidence: string) => {
      const [row] = await expectResponses(filters, [8]);
      expect(row.logAnomalies).toContainEqual(expect.objectContaining({ code: 'controller_error', count, evidence }));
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
      expect(row.logAnomalies).toContainEqual(expect.objectContaining({ code: 'last_progress_some_or_none', count: 1 }));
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
      const query = db.getRepository(Booklet).createQueryBuilder('bookletEntity').select('bookletEntity.id')
        .where('bookletEntity.id = :id', { id: 5 });
      anomalies.applyLogAnomalyFilters(query, ['last_progress_some_or_none'], anomalies.buildLogAnomalyThresholds({}));
      const [sql, parameters] = query.getQueryAndParameters();
      const [explain] = await db.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, parameters);
      type PlanNode = { 'Relation Name'?: string; 'Actual Loops': number; Plans?: PlanNode[] };
      const flatten = (node: PlanNode): PlanNode[] => [node, ...(node.Plans || []).flatMap(flatten)];
      const scans = flatten(explain['QUERY PLAN'][0].Plan).filter(node => node['Relation Name'] === 'unitlog');
      expect(scans.length).toBeGreaterThan(0);
      // One booklet with one unit: reading its history once per message would require 200 scans.
      expect(scans.reduce((sum, scan) => sum + scan['Actual Loops'], 0)).toBeLessThan(10);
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

  it('uses the reported session load time even when unit start and end span a longer period', async () => {
    await db.query(`INSERT INTO "${schema}".unitlog (id, unitid, key, ts) VALUES
      (71, 2, 'STARTED', 2100), (72, 2, 'ENDED', 4000), (73, 1, 'STARTED', 0),
      (74, 3, 'ENDED', 8000), (75, 8, 'STARTED', 0), (76, 8, 'ENDED', 9000)`);
    try {
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3000 }, []);
      await db.query('UPDATE session SET loadcompletems = 3000 WHERE id = 201');
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3000 }, [5]);
      await expectResponses({ logAnomalies: 'long_loading', longLoadingThresholdMs: 3001 }, []);
    } finally {
      await db.query('UPDATE session SET loadcompletems = 100 WHERE id = 201');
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

  it('matches reported resource loading, including equality at the threshold', async () => {
    await expectResponses({ longLoading: 'true', longLoadingThresholdMs: 100 }, [1, 2, 3, 4, 5, 6, 7, 8]);
    await expectResponses({ longLoading: 'true', longLoadingThresholdMs: 1000 }, []);
    await expectResponses({ longLoading: 'true', longLoadingThresholdMs: 1001 }, []);
  });

  it('uses the same session loading threshold for result rows and choices', async () => {
    const filters = { code: 'A', longLoading: 'yes', longLoadingThresholdMs: 100 };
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
      (10, 6, 'STARTED', 0), (11, 6, 'ENDED', 5000),
      (12, 7, 'STARTED', 0), (13, 7, 'ENDED', 5000)`);
    try {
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
