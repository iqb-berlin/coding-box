import { createMock } from '@golevelup/ts-jest';
import { DataSource, Repository } from 'typeorm';
import { getEffectiveCodingStatusExpression } from '../../utils/effective-coding-status-expression.util';
import { CodingStatisticsService } from './coding-statistics.service';
import { filterCoverageCandidates } from './coding-coverage-row.util';
import { ResponseEntity } from '../../entities/response.entity';
import { CacheService } from '../../../cache/cache.service';
import { JobQueueService } from '../../../job-queue/job-queue.service';
import { WorkspaceExclusionService, ResolvedWorkspaceExclusions } from '../workspace/workspace-exclusion.service';
import type { WorkspaceFileMetadataReader } from '../workspace/workspace-file-metadata-reader.token';

const describePostgres = process.env.POSTGRES_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('Coding statistics unit scope against PostgreSQL', () => {
  const schema = `coding_statistics_${process.pid}_${Date.now()}`;
  let db: DataSource;
  const variables = new Map([
    ['Case.Unit.xml', new Set(['A'])],
    ['OTHER', new Set(['B'])]
  ]);

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST || 'localhost',
      port: Number(process.env.POSTGRES_PORT || 5432),
      username: process.env.POSTGRES_USER || 'root',
      password: process.env.POSTGRES_PASSWORD || 'root-password',
      database: process.env.POSTGRES_DB || 'coding-box',
      extra: { max: 2, options: `-c search_path=${schema},pg_catalog` },
      synchronize: false
    });
    await db.initialize();
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`
      CREATE UNLOGGED TABLE "${schema}".persons (id INT PRIMARY KEY, workspace_id INT, consider BOOLEAN);
      CREATE UNLOGGED TABLE "${schema}".bookletinfo (id INT PRIMARY KEY, name TEXT);
      CREATE UNLOGGED TABLE "${schema}".booklet (id INT PRIMARY KEY, personid INT, infoid INT);
      CREATE UNLOGGED TABLE "${schema}".unit (id INT PRIMARY KEY, bookletid INT, name TEXT);
      CREATE UNLOGGED TABLE "${schema}".response (
        id INT PRIMARY KEY, unitid INT, variableid TEXT, status SMALLINT,
        status_v1 SMALLINT, status_v2 SMALLINT, status_v3 SMALLINT,
        code_v2 INT, score_v2 INT, autocoder_invalidated_version TEXT,
        is_autocoder_generated BOOLEAN);
      CREATE UNLOGGED TABLE "${schema}".coding_job (id INT PRIMARY KEY, status TEXT, workspace_id INT NOT NULL);
      CREATE UNLOGGED TABLE "${schema}".coding_job_unit (response_id INT, coding_job_id INT, workspace_id INT);
      INSERT INTO "${schema}".persons VALUES (1,42,true),(2,43,true),(3,42,false);
      INSERT INTO "${schema}".bookletinfo VALUES (1,'BOOKLET_A'),(2,'BOOKLET_B');
      INSERT INTO "${schema}".booklet VALUES (1,1,1),(2,1,2),(3,2,1),(4,3,1);
      INSERT INTO "${schema}".unit VALUES
        (1,1,'Case.Unit.xml'),(2,2,'OTHER'),(3,3,'Case.Unit.xml'),
        (4,4,'Case.Unit.xml'),(5,1,'CASE.UNIT.XML');
      INSERT INTO "${schema}".response (id,unitid,variableid,status,status_v1,status_v2,status_v3,is_autocoder_generated) VALUES
        (1,1,'A',3,5,6,7,false),(2,2,'B',3,8,7,6,true),
        (3,1,'B',3,5,6,7,false),(4,2,'A',3,5,6,7,false),
        (5,3,'A',3,5,6,7,false),(6,4,'A',3,5,6,7,false),
        (7,5,'A',3,5,6,7,false),(8,1,'A',0,5,6,7,false),
        (9,1,'A',3,NULL,NULL,NULL,false),(10,1,'A',3,0,0,0,false);
    `);
    // Keep planner estimates representative of this tiny fixture, including its
    // empty job tables, instead of paying for speculative large-table/JIT plans.
    for (const table of ['persons', 'bookletinfo', 'booklet', 'unit', 'response', 'coding_job', 'coding_job_unit']) {
      await db.query(`ANALYZE "${schema}"."${table}"`);
    }
  });

  afterAll(async () => {
    if (db?.isInitialized) {
      try { await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await db.destroy(); }
    }
  });

  function service(
    exclusions: ResolvedWorkspaceExclusions = { globalIgnoredUnits: [], ignoredBooklets: [], testletIgnoredUnits: [] },
    unitVariables = variables
  ) {
    return new CodingStatisticsService(
      createMock<Repository<ResponseEntity>>({ query: (sql, parameters) => db.query(sql, parameters) }),
      createMock<CacheService>({ get: async () => null, set: async () => true }),
      createMock<JobQueueService>(),
      createMock<WorkspaceExclusionService>({ resolveExclusionsForQueries: async () => exclusions }),
      createMock<WorkspaceFileMetadataReader>({
        getStatisticsVariables: async () => ({
          unitVariables: Object.fromEntries([...unitVariables].map(([unit, aliases]) => [unit, [...aliases]])),
          derivedVariables: { OTHER: ['B'] }
        })
      })
    );
  }

  it('prefilters exact pairs without dropping derive errors or non-ASCII names', async () => {
    await db.transaction(async manager => {
      await manager.query(`INSERT INTO unit VALUES (91,1,'Straße');
        INSERT INTO response (id, unitid, variableid, status_v1) VALUES
          (91,1,'A',8), (92,2,'A',8), (93,1,'a',12), (94,1,'unknown',4),
          (95,91,'A',8), (96,2,'B',12), (97,5,'A',8)`);
      try {
        const query = manager.createQueryBuilder()
          .select('response.id', 'id').from<ResponseEntity>('response', 'response')
          .innerJoin('unit', 'unit', 'unit.id = response.unitid')
          .where('response.id BETWEEN 91 AND 97')
          .orderBy('response.id');
        const pairs = new Map([['CASE.UNIT.XML', new Set(['A'])], ['OTHER', new Set(['B'])]]);
        filterCoverageCandidates(query, pairs);
        expect((await query.getRawMany()).map(row => row.id)).toEqual([91, 94, 95, 96, 97]);
      } finally {
        await manager.query('DELETE FROM response WHERE id BETWEEN 91 AND 97; DELETE FROM unit WHERE id = 91');
      }
    });
  });

  it('matches individual job lookups for open, applied, mixed and missing assignments', async () => {
    await db.transaction(async manager => {
      await manager.query(`INSERT INTO coding_job (id, status, workspace_id) VALUES (501, 'open', 42), (502, 'results_applied', 42), (503, NULL, 42);
        INSERT INTO coding_job_unit (response_id, coding_job_id, workspace_id)
        VALUES (501,501,42), (502,502,42), (503,501,42), (503,502,NULL), (504,503,42), (505,501,NULL), (505,503,42), (NULL,502,42);
        INSERT INTO response (id, status_v1, status_v2, status_v3, code_v2, score_v2)
        VALUES (501,5,8,NULL,NULL,NULL), (502,5,8,1,NULL,NULL), (503,5,8,NULL,NULL,NULL),
          (504,5,8,NULL,NULL,NULL), (505,5,8,NULL,NULL,NULL), (506,5,8,NULL,NULL,NULL);`);
      try {
        for (const version of ['v2', 'v3'] as const) {
          const query = manager.createQueryBuilder()
            .select(getEffectiveCodingStatusExpression(version), 'individual')
            .addSelect(getEffectiveCodingStatusExpression(version, 'response', 'grouped'), 'grouped')
            .from('response', 'response')
            .where('response.id BETWEEN 501 AND 506')
            .orderBy('response.id');
          const rows = await query.setParameter('workspaceId', 42).getRawMany<{ individual: number; grouped: number }>();
          expect(rows.map(row => row.individual)).toEqual([5, 8, 8, 8, 5, 8]);
          expect(rows.map(row => row.grouped)).toEqual(rows.map(row => row.individual));
          const otherWorkspace = await query.setParameter('workspaceId', 43).getRawMany<{ grouped: number }>();
          expect(otherWorkspace.map(row => row.grouped)).toEqual([8, 8, 8, 8, 8, 8]);
        }
      } finally {
        await manager.query(`DELETE FROM coding_job_unit WHERE coding_job_id BETWEEN 501 AND 503;
          DELETE FROM coding_job WHERE id BETWEEN 501 AND 503; DELETE FROM response WHERE id BETWEEN 501 AND 506;`);
      }
    });
  });

  it.each([
    ['v1', { 5: 1, 8: 1 }], ['v2', { 6: 1, 7: 1 }], ['v3', { 6: 1, 7: 1 }]
  ] as const)('preserves %s status, exact pairs, case, workspace and derived-response boundaries', async (version, statusCounts) => {
    const result = await service().getCodingStatistics(42, version, true);
    expect(result).toMatchObject({
      totalResponses: 2, baseResponseCount: 1, derivedResponseCount: 1, derivedVariableCount: 1, statusCounts
    });
  });

  it.each([
    { globalIgnoredUnits: ['OTHER'], ignoredBooklets: [], testletIgnoredUnits: [] },
    { globalIgnoredUnits: [], ignoredBooklets: ['booklet_b'], testletIgnoredUnits: [] },
    { globalIgnoredUnits: [], ignoredBooklets: [], testletIgnoredUnits: [{ bookletId: 'booklet_b', unitId: 'other.xml' }] }
  ])('preserves global and contextual exclusions: %j', async exclusions => {
    const result = await service(exclusions).getCodingStatistics(42, 'v1', true);
    expect(result).toMatchObject({
      totalResponses: 1, baseResponseCount: 1, derivedResponseCount: 0, statusCounts: { 5: 1 }
    });
  });

  it.each(['v2', 'v3'] as const)('preserves the open manual-coding placeholder fallback in %s', async version => {
    await db.query('UPDATE response SET status_v2=8,status_v3=NULL WHERE id=1');
    await db.query("INSERT INTO coding_job VALUES (1,'open',42); INSERT INTO coding_job_unit VALUES (1,1,42)");
    try {
      const result = await service().getCodingStatistics(42, version, true);
      expect(result.statusCounts).toEqual(version === 'v2' ? { 5: 1, 7: 1 } : { 5: 1, 6: 1 });
    } finally {
      await db.query('DELETE FROM coding_job_unit; DELETE FROM coding_job; UPDATE response SET status_v2=6,status_v3=7 WHERE id=1');
    }
  });

  it.each([
    ['UNIT\u001FPART', 'V'], ['UNIT', 'PART\u001FV']
  ])('keeps legacy separator collisions when metadata contains %s / %s', async (unitName, variableId) => {
    await db.query('INSERT INTO unit VALUES (20,1,$1),(21,1,$2)', ['UNIT\u001FPART', 'UNIT']);
    await db.query('INSERT INTO response (id,unitid,variableid,status,status_v1) VALUES (20,20,$1,3,5),(21,21,$2,3,5)', ['V', 'PART\u001FV']);
    try {
      const result = await service(undefined, new Map([[unitName, new Set([variableId])]])).getCodingStatistics(42, 'v1', true);
      expect(result).toMatchObject({ totalResponses: 2, statusCounts: { 5: 2 } });
    } finally {
      await db.query('DELETE FROM response WHERE id IN (20,21); DELETE FROM unit WHERE id IN (20,21)');
    }
  });
});
