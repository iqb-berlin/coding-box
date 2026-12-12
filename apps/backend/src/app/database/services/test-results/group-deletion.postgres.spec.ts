import { createMock } from '@golevelup/ts-jest';
import { DataSource, Repository } from 'typeorm';
import { createWorkspaceTestResultsService } from './workspace-test-results-test.factory';
import { TestResultsMutationService } from './test-results-mutation.service';
import { WorkspaceTestResultsService } from './workspace-test-results.service';
import { WorkspaceStatsCacheService } from '../workspace/workspace-stats-cache.service';
import { CodingFreshnessQueryService } from '../coding/coding-freshness-query.service';
import { CodingFreshnessService } from '../coding/coding-freshness.service';
import { CodingUnitFreshness } from '../../entities/coding-unit-freshness.entity';
import Persons from '../../entities/persons.entity';
import Workspace from '../../entities/workspace.entity';
import { Booklet } from '../../entities/booklet.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLastState } from '../../entities/unitLastState.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { ChunkEntity } from '../../entities/chunk.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { UnitTag } from '../../entities/unitTag.entity';
import { UnitNote } from '../../entities/unitNote.entity';

const describePostgres = process.env.POSTGRES_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('Page-independent deletion with PostgreSQL', () => {
  const schema = `group_deletion_${process.pid}_${Date.now()}`;
  let db: DataSource;
  let service: WorkspaceTestResultsService;
  let persons: Repository<Persons>;

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST || 'localhost',
      port: Number(process.env.POSTGRES_PORT || 5432),
      username: process.env.POSTGRES_USER || 'root',
      password: process.env.POSTGRES_PASSWORD || 'root-password',
      database: process.env.POSTGRES_DB || 'coding-box',
      schema,
      entities: [Workspace, Persons, Booklet, BookletInfo, Unit, ResponseEntity, UnitLastState,
        BookletLog, Session, UnitLog, ChunkEntity, UnitTag, UnitNote],
      synchronize: false
    });
    await db.initialize();
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`CREATE TABLE "${schema}".persons (
      id SERIAL PRIMARY KEY, code VARCHAR NOT NULL, login VARCHAR NOT NULL,
      "group" VARCHAR NOT NULL, workspace_id INTEGER NOT NULL, consider BOOLEAN NOT NULL,
      source VARCHAR, uploaded_at TIMESTAMP NOT NULL DEFAULT now())`);
    await db.query(`CREATE TABLE "${schema}".booklet (id INTEGER, personid INTEGER, infoid INTEGER)`);
    await db.query(`CREATE TABLE "${schema}".bookletinfo (id INTEGER, name VARCHAR)`);
    await db.query(`CREATE TABLE "${schema}".unit (id INTEGER, bookletid INTEGER, name VARCHAR, alias VARCHAR)`);
    await db.query(`CREATE TABLE "${schema}".response (id INTEGER, unitid INTEGER, is_autocoder_generated BOOLEAN,
      status_v1 INTEGER, code_v1 INTEGER, score_v1 INTEGER,
      status_v2 INTEGER, code_v2 INTEGER, score_v2 INTEGER,
      status_v3 INTEGER, code_v3 INTEGER, score_v3 INTEGER)`);
    // G1 spans pages 1 and 2, G2 spans pages 2 and 3. Each group has one
    // person matching the code filter, so expansion must include non-matches.
    await db.query(`INSERT INTO "${schema}".persons (code, login, "group", workspace_id, consider)
      SELECT CASE WHEN n IN (1, 66) THEN 'needle' ELSE 'P' || n END,
        CASE WHEN n = 130 THEN 'login-match' ELSE 'login' END,
        CASE WHEN n <= 65 THEN 'G1' ELSE 'G2' END, 1, true
      FROM generate_series(1, 130) n`);
    await db.query(`INSERT INTO "${schema}".persons (code, login, "group", workspace_id, consider) VALUES
      ('foreign', 'login', 'G1', 2, true), ('foreign-only', 'login', 'G3', 2, true),
      ('excluded', 'login', 'G1', 1, false), ('needle', 'login', '', 1, true),
      ('no-group', 'login', '   ', 1, true)`);
    await db.query(`INSERT INTO "${schema}".persons (code, login, "group", workspace_id, consider)
      SELECT 'review-' || n, 'login', 'Batch-' || n, 3, true FROM generate_series(1, 40) n`);
    persons = db.getRepository(Persons);
    const impact = new CodingFreshnessQueryService(db.getRepository(CodingUnitFreshness), db.getRepository(ResponseEntity), db);
    service = createWorkspaceTestResultsService(
      persons,
      db.getRepository(Unit),
      db.getRepository(Booklet),
      db.getRepository(ResponseEntity),
      db.getRepository(BookletInfo),
      db.getRepository(BookletLog),
      db.getRepository(Session),
      db.getRepository(UnitLog),
      db.getRepository(ChunkEntity),
      db,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { resolveExclusionsForQueries: async () => ({ globalIgnoredUnits: [], ignoredBooklets: [], testletIgnoredUnits: [] }) } as never,
      createMock<WorkspaceStatsCacheService>(),
      createMock<CodingFreshnessService>({
        getDeleteImpactForUnitIds: (workspaceId, unitIds) => impact.getDeleteImpactForUnitIds(workspaceId, unitIds)
      })
    );
  });

  it('deletes and journals a person with a single pool connection and releases it after rollback', async () => {
    const single = await new DataSource({ ...db.options, extra: { max: 1, connectionTimeoutMillis: 1500 } }).initialize();
    try {
      const [person] = await single.query(`INSERT INTO "${schema}".persons (code, login, "group", workspace_id, consider)
        VALUES ('single', 'login', 'test', 99, true) RETURNING id`);
      const recordEvent = jest.fn().mockRejectedValueOnce(new Error('audit failed')).mockResolvedValue(undefined);
      const invalidateCachesAfterTestResultDeletion = jest.fn();
      const mutation = new TestResultsMutationService(single, { recordEvent } as never, {} as never, {} as never, { invalidateCachesAfterTestResultDeletion } as never, {} as never);
      await expect(mutation.deleteTestPersons(99, String(person.id), '1')).rejects.toThrow('audit failed');
      expect(invalidateCachesAfterTestResultDeletion).not.toHaveBeenCalled();
      await expect(mutation.deleteTestPersons(99, String(person.id), '1')).resolves.toMatchObject({ success: true });
      expect(await single.getRepository(Persons).countBy({ workspace_id: 99 })).toBe(0);
      expect(invalidateCachesAfterTestResultDeletion).toHaveBeenCalledTimes(1);
    } finally { await single.destroy(); }
  });

  afterAll(async () => {
    if (db?.isInitialized) {
      try { await db.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await db.destroy(); }
    }
  });

  it.each([50, 100, 500])('previews all matching groups independently of a page size of %s', async pageSize => {
    const page = await persons.createQueryBuilder('person').select(['person.id'])
      .where('person.workspace_id = 1 AND person.consider = true').orderBy('person.id')
      .skip(0)
      .take(pageSize)
      .getMany();
    expect(page).toHaveLength(Math.min(pageSize, 132));
    const preview = await service.previewDeleteTestResults(1, { scope: 'filteredGroups', searchText: 'needle' });
    expect(preview.persons).toBe(130);
    expect(preview.groups.sort()).toEqual(['G1', 'G2']);
    expect(preview.label).toContain('berücksichtigten Mitglieder');
  });

  it('previews persons and coding counts beyond the PostgreSQL bind parameter limit', async () => {
    await db.query(`INSERT INTO "${schema}".persons (code, login, "group", workspace_id, consider)
      SELECT 'P' || n, 'login', 'large', 4, true FROM generate_series(1, 65536) n`);
    await db.query(`INSERT INTO "${schema}".bookletinfo VALUES (1, 'Booklet')`);
    await db.query(`INSERT INTO "${schema}".booklet
      SELECT 1, id, 1 FROM "${schema}".persons WHERE workspace_id = 4 AND code = 'P1'`);
    await db.query(`INSERT INTO "${schema}".unit SELECT n, 1, 'Unit', NULL FROM generate_series(1, 65536) n`);
    await db.query(`INSERT INTO "${schema}".response (id, unitid, score_v1, code_v2, status_v3) VALUES
      (1, 1, 0, NULL, NULL), (2, 1, 1, 0, NULL), (3, 65536, NULL, NULL, 0)`);

    const preview = await service.previewDeleteTestResults(4, { scope: 'filteredPersons' });
    expect(preview).toMatchObject({
      persons: 65536,
      booklets: 1,
      units: 1,
      responses: 3,
      groups: ['large'],
      codingImpact: {
        affectedUnits: 2, autoCodingV1: 2, manualCodingV2: 1, autoCodingV3: 1
      }
    });
  });

  it('retains the complete group count beyond thirty groups', async () => {
    const preview = await service.previewDeleteTestResults(3, { scope: 'filteredGroups' });
    expect(preview.persons).toBe(40);
    expect(preview.groups).toHaveLength(40);
    expect(new Set(preview.groups)).toEqual(new Set(Array.from({ length: 40 }, (_, index) => `Batch-${index + 1}`)));
  });

  it('returns different persons for the first two one-based API pages', async () => {
    const [first, total] = await service.findTestResults(3, { page: 1, limit: 20 });
    const [second] = await service.findTestResults(3, { page: 2, limit: 20 });
    expect(total).toBe(40);
    expect(first).toHaveLength(20);
    expect(second).toHaveLength(20);
    expect(new Set([...first, ...second].map(person => person.id)).size).toBe(40);
  });

  it('matches login and group fields and never expands into a foreign workspace', async () => {
    for (const searchText of ['login-match', 'G2']) {
      const preview = await service.previewDeleteTestResults(1, { scope: 'filteredGroups', searchText });
      expect(preview).toMatchObject({ persons: 65, groups: ['G2'] });
    }
    const selected = await service.previewDeleteTestResults(1, { scope: 'groups', groups: ['G1', 'G1'] });
    expect(selected).toMatchObject({ persons: 65, groups: ['G1'] });
    const foreign = await service.previewDeleteTestResults(1, { scope: 'filteredGroups', searchText: 'foreign-only' });
    expect(foreign).toMatchObject({ persons: 0, groups: [] });
  });

  it('keeps filtered person deletion limited to all matching persons over every page', async () => {
    const preview = await service.previewDeleteTestResults(1, { scope: 'filteredPersons', searchText: 'login' });
    expect(preview.persons).toBe(132);
    const exact = await service.previewDeleteTestResults(1, { scope: 'filteredPersons', searchText: 'needle' });
    expect(exact.persons).toBe(3);
  });

  it('describes only considered persons and keeps excluded members outside group deletion', async () => {
    // Workspace 1 has 130 considered group members, two ungrouped persons and an excluded G1 member.
    const all = await service.previewDeleteTestResults(1, { scope: 'filteredPersons' });
    expect(all.persons).toBe(132);
    expect(all.label).toContain('berücksichtigten Testpersonen');
    const groups = await service.previewDeleteTestResults(1, { scope: 'filteredGroups' });
    expect(groups.persons).toBe(130);
    expect(groups.label).toContain('berücksichtigten Mitglieder');
    const selected = await service.previewDeleteTestResults(1, { scope: 'groups', groups: ['G1'] });
    expect(selected.persons).toBe(65);
    expect(selected.label).toContain('berücksichtigte Mitglieder');
  });

  it('handles an empty filter and no matches without targeting unnamed groups', async () => {
    const all = await service.previewDeleteTestResults(1, { scope: 'filteredGroups', searchText: '   ' });
    expect(all).toMatchObject({ persons: 130, groups: expect.arrayContaining(['G1', 'G2']) });
    const empty = await service.previewDeleteTestResults(1, { scope: 'filteredGroups', searchText: 'absent' });
    expect(empty).toMatchObject({ persons: 0, groups: [] });
  });
});
