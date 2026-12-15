import { readFileSync } from 'node:fs';
import { KappaPostgresFixture } from './services/coding/kappa-query.postgres.test.factory';
import Persons from './entities/persons.entity';
import Workspace from './entities/workspace.entity';
import WorkspaceUser from './entities/workspace_user.entity';
import { assertCodingResourceCreation, getCodingActor } from './services/shared/coding-ownership.policy';
import { JobDefinition } from './entities/job-definition.entity';
import { CodingJobUnit } from './entities/coding-job-unit.entity';
import { CodingJobVariableBundle } from './entities/coding-job-variable-bundle.entity';
import { VariableBundle } from './entities/variable-bundle.entity';
import { CodingJobReplayService } from './services/coding/coding-job-replay.service';
import { CodingResultsService } from './services/coding/coding-results.service';
import { EmptyResponseSelectionService } from './services/coding/empty-response-selection.service';
import { createResponseAnalysisScope, filterResponseAnalysisCandidates } from './services/coding/response-analysis-query';
import { CodingJob } from './entities/coding-job.entity';
import { MissingsProfile } from './entities/missings-profile.entity';
import { ResponseEntity } from './entities/response.entity';
import { readPostgresQueryBatches } from './services/shared/postgres-query-batches.util';
import { MissingsProfilesService, SnapshotMissingResolver } from './services/coding/missings-profiles.service';
import { updateResponseCodingBatch } from './services/coding/response-coding-batch.util';

const describePostgres = process.env.KAPPA_QUERY_TEST_DATABASE_URL ? describe : describe.skip;

describePostgres('ORM contract against the complete migrated PostgreSQL schema', () => {
  const fixture = new KappaPostgresFixture();

  beforeAll(async () => fixture.open(process.env.KAPPA_QUERY_TEST_DATABASE_URL!), 60000);
  afterAll(async () => fixture.close());

  it.each([
    { onlyOpen: true, generated: false },
    { onlyOpen: false, generated: false },
    { onlyOpen: false, generated: true }
  ])('keeps uncoded tasks open and preserves exclusions in both replay paths (%j)', async ({ onlyOpen, generated }) => {
    const { workspaceId, profileId } = await fixture.workspace('Bundle replay');
    const db = fixture.db;
    const jobId = await fixture.insert('coding_job', {
      workspace_id: workspaceId, name: 'Bundle', missings_profile_id: profileId
    });
    const variables = ['A', 'B', 'C', 'D'].map(variableId => ({ unitName: 'UNIT', variableId }));
    const bundleId = await fixture.insert('variable_bundle', {
      workspace_id: workspaceId, name: 'Bundle', variables: JSON.stringify(variables)
    });
    await fixture.insert('coding_job_variable_bundle', { coding_job_id: jobId, variable_bundle_id: bundleId });
    const responseId = await fixture.response(workspaceId, 'UNIT', 'A', 'person');
    await db.getRepository(ResponseEntity).update(responseId, {
      status: 3, status_v1: 8, is_autocoder_generated: generated, code_v1: null, score_v1: null
    });
    const { unitid } = await db.getRepository(ResponseEntity).findOneByOrFail({ id: responseId });
    // The earlier subform has no answer. Only the second response was aggregated.
    await fixture.insert('response', {
      unitid, variableid: 'B', subform: 'form1', status: 2, value: ''
    });
    const aggregated = await fixture.insert('response', {
      unitid, variableid: 'B', subform: 'form2', status: 3, status_v1: 8, value: 'same'
    });
    await fixture.insert('response', {
      unitid, variableid: 'C', status: 2, value: ''
    });
    await fixture.insert('response', {
      unitid, variableid: 'D', status: 3, status_v1: 8, value: 'same'
    });
    const repo = db.getRepository(CodingJobUnit);
    const id = await fixture.result(jobId, responseId, 'UNIT', 'A', {
      workspace_id: workspaceId,
      person_login: 'person',
      variable_bundle_id: bundleId,
      code: null,
      score: null,
      // Regular jobs leave is_open at its database default until a coder flags the task.
      ...(onlyOpen ? { is_open: true } : {})
    });
    await repo.update(id, { aggregated_bundle_response_ids: [aggregated] });
    const stored = await repo.findOneByOrFail({ id });
    expect(stored.is_open).toBe(onlyOpen);
    expect(stored.aggregated_bundle_response_ids).toBeUndefined();

    const replay = new CodingJobReplayService(
      db.getRepository(CodingJob),
      db.getRepository(CodingJobVariableBundle),
      repo,
      db.getRepository(VariableBundle),
      db.getRepository(ResponseEntity),
      {
        resolveExclusionsForQueries: async () => ({ globalIgnoredUnits: [], ignoredBooklets: [], testletIgnoredUnits: [] })
      } as never,
      {
        applyCodingIssueReviewOverlays: async (_job: CodingJob, units: CodingJobUnit[]) => units,
        getCodingJobUnitProgressKey: () => 'A',
        codingJobUnitRequiresIssueReview: () => false
      } as never,
      {
        getVariablePageMapsForUnits: async () => new Map(),
        getVariableAnchorMapsForUnits: async () => new Map(),
        getCodingSchemesForUnits: async () => new Map()
      } as never
    );
    const legacy = await replay.getCodingJobUnits(jobId, onlyOpen);
    const session = await replay.getCodingJobReplaySession(jobId, workspaceId, onlyOpen);
    for (const units of [legacy, session.units]) {
      expect(units).toHaveLength(1);
      expect(units[0].bundleContext?.variables[0]).toMatchObject({
        status: 'manual-open', code: null, source: 'manual'
      });
      expect(units[0].bundleContext?.variables[1]).toMatchObject({
        responseId: aggregated, status: 'aggregated', source: 'none'
      });
      expect(units[0].bundleContext?.variables.map(v => v.status))
        .toEqual(['manual-open', 'aggregated', 'empty', 'not-coded']);
    }
  });

  it('only codes the empty responses in scope for the analysis and leaves DISPLAYED answers unchanged', async () => {
    const { workspaceId } = await fixture.workspace('Empty answer preparation');
    const repo = fixture.db.getRepository(ResponseEntity);
    const add = async (unitName: string, status: number, value: string, code: number | null = null) => {
      const id = await fixture.response(workspaceId, unitName, 'A', unitName);
      await repo.update(id, {
        status_v1: status, status: status === 2 ? 2 : 3, value, code_v2: code
      });
      return id;
    };
    const eligible = [await add('INCOMPLETE', 8, '\u00a0'), await add('INTENDED', 12, '[]')];
    const skipped = [
      await add('DISPLAYED', 2, ''), await add('EXCLUDED', 8, ''), await add('TESTLET', 8, ''),
      await add('AGGREGATED', 8, '', -111), await add('PREPARED', 8, '', -96), await add('ANSWERED', 8, 'A')
    ];
    const exclusions = {
      globalIgnoredUnits: ['EXCLUDED'], ignoredBooklets: [], testletIgnoredUnits: [{ bookletId: 'BOOKLET', unitId: 'TESTLET' }]
    };
    const selector = new EmptyResponseSelectionService(repo, {
      getDerivedVariableMetadata: async () => ({
        metadataAvailable: true, derivedVariableMap: new Map(), derivedVariablesBySourceMap: new Map()
      })
    } as never);
    const query = filterResponseAnalysisCandidates(createResponseAnalysisScope(repo, workspaceId, exclusions), -96);
    const analysis = await selector.filterEffectivelyEmptyResponses(
      await query.addSelect('unit').orderBy('response.id').getMany(),
      await selector.createContext(workspaceId)
    );
    expect(analysis.map(row => row.id)).toEqual(eligible);
    const results = new CodingResultsService(
      repo, { invalidateCache: jest.fn() } as never, {} as never, { invalidateIncompleteVariablesCache: jest.fn() } as never, { invalidateCache: jest.fn() } as never, { getMissingByIdForProfileOrDefault: async () => ({ code: -96, score: 0 }) } as never, selector, { resolveExclusionsForQueries: async () => exclusions } as never
    );
    const read = async (ids: number[]) => repo.find({ where: ids.map(id => ({ id })), order: { id: 'ASC' } });
    const before = await read(skipped);
    expect(await results.applyEmptyResponseCoding(workspaceId)).toMatchObject({ success: true, updatedCount: 2 });
    expect((await read(eligible)).map(row => [Number(row.code_v2), row.status_v2])).toEqual([[-96, 5], [-96, 5]]);
    expect(await read(skipped)).toEqual(before);
    expect(await results.applyEmptyResponseCoding(workspaceId)).toMatchObject({ success: true, updatedCount: 0 });
  });

  it('backs every active entity identity with a matching physical primary key', async () => {
    const rows: { table: string; columns: string[] }[] = await fixture.db.query(`
      SELECT t.relname AS table, ARRAY(
        SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.num ORDER BY k.ord
      ) AS columns
      FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE c.contype = 'p' AND n.nspname = 'public'
    `);
    // These historical entities have no table and are no longer registered by DatabaseModule.
    const legacy = new Set(['logs', 'workspace_admin']);
    for (const entity of fixture.db.entityMetadatas.filter(e => !legacy.has(e.tableName))) {
      expect(rows.find(row => row.table === entity.tableName)?.columns)
        .toEqual(entity.primaryColumns.map(column => column.databaseName));
    }
    const invalid = await fixture.db.query('SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid');
    expect(invalid).toEqual([]);
  });

  it('keeps one copy of old lookup indexes and indexes cascade keys independently of workspace', async () => {
    const indexes: { indexname: string; indexdef: string }[] = await fixture.db.query(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'"
    );
    const names = indexes.map(index => index.indexname);
    expect(names).not.toEqual(expect.arrayContaining(['person_unique_idx']));
    for (const obsolete of ['idx_responses_unitid', 'idx_responses_codedstatus', 'response_id_idx',
      'idx_response_statistics_covering', 'idx_response_status_codedstatus_unitid']) {
      expect(names).not.toContain(obsolete);
    }
    expect(names).not.toContain('idx_response_full_value_search_trgm');
    for (const name of ['idx_review_decision_response', 'idx_training_discussion_response',
      'idx_coding_freshness_unit', 'idx_bookletlog_booklet_id']) {
      expect(names).toContain(name);
    }
  });

  it('adopts only a matching index when Liquibase retries a concurrent build', async () => {
    const changelog = readFileSync('database/changelog/coding-box.changelog-orm-query-hardening.sql', 'utf8');
    const changesets = changelog.split(/^-- changeset /m).filter(chunk => /^CREATE (?:UNIQUE )?INDEX CONCURRENTLY /m.test(chunk));
    expect(changesets).toHaveLength(8);
    for (const changeset of changesets) {
      expect(changeset).toContain('-- preconditions onFail:MARK_RAN onError:HALT');
      const check = changeset.match(/^-- precondition-sql-check expectedResult:0 (SELECT .+)$/m)![1];
      const ddl = changeset.match(/^CREATE (?:UNIQUE )?INDEX CONCURRENTLY (\w+) .+;$/m)!;
      // The three identity indexes are renamed when PostgreSQL attaches the primary keys.
      // Use disposable copies of the indexes inside a transaction and undo the DDL afterwards.
      const runner = fixture.db.createQueryRunner();
      await runner.connect();
      try {
        await runner.startTransaction();
        await runner.query(`DROP INDEX IF EXISTS public.${ddl[1]}`);
        expect(await runner.query(check)).toEqual([{ count: '0' }]);
        await runner.query(ddl[0].replace(' CONCURRENTLY', ''));
        expect(await runner.query(check)).toEqual([{ count: '1' }]);
        await runner.query(`DROP INDEX public.${ddl[1]}`);
        await runner.query(`CREATE INDEX ${ddl[1]} ON public.bookletlog(id) WHERE false`);
        expect(await runner.query(check)).toEqual([{ count: '0' }]);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    }
  });

  it('adopts the committed primary keys only when every named key matches its table and column', async () => {
    const changeset = readChangeset('orm-log-primary-keys');
    expect(changeset).toContain('-- preconditions onFail:MARK_RAN onError:HALT');
    const check = changeset.match(/^-- precondition-sql-check expectedResult:0 (SELECT .+)$/m)![1];
    await fixture.db.transaction(async manager => {
      const recoveryResult = async () => (await manager.query(check))[0].committed;
      expect(await recoveryResult()).toBe(1);
      await manager.query('SAVEPOINT complete_keys');
      await manager.query('ALTER TABLE public.session DROP CONSTRAINT session_pkey');
      expect(await recoveryResult()).toBe(0);
      await manager.query('ALTER TABLE public.session ADD PRIMARY KEY (bookletid)');
      expect(await recoveryResult()).toBe(0);
      await manager.query('ROLLBACK TO SAVEPOINT complete_keys');
      await manager.query('ALTER TABLE public.session RENAME CONSTRAINT session_pkey TO other_session_key');
      expect(await recoveryResult()).toBe(0);
      await manager.query('ROLLBACK TO SAVEPOINT complete_keys');
      expect(await recoveryResult()).toBe(1);
    });
  });

  it('restores prerequisite indexes on partial primary-key rollback and can reapply it', async () => {
    const changeset = readChangeset('orm-log-primary-keys');
    const forward = changeset.slice(changeset.indexOf('\n') + 1);
    const rollback = [...changeset.matchAll(/^-- rollback (.+)$/gm)].map(match => match[1]).join('\n');
    const names = ['orm_bookletlog_id_unique', 'orm_unitlog_id_unique', 'orm_session_id_unique'];
    await fixture.db.transaction(async manager => {
      await manager.query(rollback);
      const indexes = await manager.query('SELECT indexname FROM pg_indexes WHERE schemaname=\'public\' AND indexname=ANY($1::text[])', [names]);
      expect(indexes.map((row: { indexname: string }) => row.indexname).sort()).toEqual([...names].sort());
      await manager.query(forward);
    });
  });

  function readChangeset(changesetId: string): string {
    const changelog = readFileSync('database/changelog/coding-box.changelog-orm-query-hardening.sql', 'utf8');
    const changeset = changelog.split(/^-- changeset /m).find(chunk => chunk.split(/\s/, 1)[0] === `iqb:${changesetId}`);
    if (!changeset) throw new Error(`Missing changeset: ${changesetId}`);
    return changeset;
  }

  function readRollback(changesetId: string): string {
    return [...readChangeset(changesetId).matchAll(/^-- rollback (.+)$/gm)].map(match => match[1]).join('\n');
  }

  it.each(['orm-remove-duplicate-indexes', 'orm-remove-obsolete-status-indexes'])(
    'checks every index definition before %s proceeds', async changesetId => {
      const changeset = readChangeset(changesetId);
      const preconditions = changeset.slice(0, changeset.indexOf('DROP INDEX CONCURRENTLY'));
      expect(preconditions).toContain('-- preconditions onFail:HALT onError:HALT');
      const checks = [...preconditions.matchAll(/^-- precondition-sql-check expectedResult:ok (SELECT .+)$/gm)].map(match => match[1]);
      const indexes = [...changeset.matchAll(/^DROP INDEX CONCURRENTLY IF EXISTS public\.(\w+);$/gm)].map(match => match[1]);
      expect(checks).toHaveLength(indexes.length);
      await fixture.db.transaction(async manager => {
        await manager.query(readRollback(changesetId));
        for (const [i, name] of indexes.entries()) {
          const sql = checks[i];
          expect(await manager.query(sql)).toEqual([{ result: 'ok' }]);
          await manager.query(`DROP INDEX public.${name}`);
          expect(await manager.query(sql)).toEqual([{ result: 'ok' }]);
          await manager.query(`CREATE INDEX ${name} ON public.response(unitid, status_v1) WHERE status = 3`);
          expect(await manager.query(sql)).toEqual([{ result: name }]);
          await manager.query(`DROP INDEX public.${name}`);
        }
      });
    }
  );

  it.each([
    {
      changesetId: 'orm-remove-duplicate-indexes',
      indexes: ['response_id_idx', 'idx_responses_unitid', 'idx_responses_codedstatus', 'person_unique_idx'],
      existingIndex: 'CREATE INDEX response_id_idx ON public.response(id)',
      interruptedIndex: 'CREATE INDEX CONCURRENTLY idx_responses_unitid ON public.response(unitid)'
    },
    {
      changesetId: 'orm-remove-obsolete-status-indexes',
      indexes: ['idx_response_status_codedstatus_unitid', 'idx_response_statistics_covering'],
      existingIndex: "CREATE INDEX idx_response_status_codedstatus_unitid ON public.response(status, status_v1, unitid) WHERE status::text = 'VALUE_CHANGED'",
      interruptedIndex: "CREATE INDEX CONCURRENTLY idx_response_statistics_covering ON public.response(status, unitid, status_v1, id) WHERE status::text = 'VALUE_CHANGED'"
    }
  ])('resumes $changesetId after an interrupted index build', async ({
    changesetId, indexes, existingIndex, interruptedIndex
  }) => {
    const [validName, invalidName] = indexes;
    const rollback = readRollback(changesetId);
    const builder = fixture.db.createQueryRunner();
    const blocker = fixture.db.createQueryRunner();
    const readIndexes = (): Promise<{ name: string; oid: number; valid: boolean }[]> => builder.query(`
      SELECT c.relname AS name, c.oid, i.indisvalid AS valid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname = ANY($1::text[]) ORDER BY c.relname
    `, [indexes]);
    try {
      await builder.query(existingIndex);
      await blocker.startTransaction();
      await blocker.query('LOCK TABLE public.response IN ROW EXCLUSIVE MODE');

      await builder.query("SET lock_timeout = '500ms'");
      await expect(builder.query(interruptedIndex)).rejects.toMatchObject({ code: '55P03' });
      const before = await readIndexes();
      expect(before).toHaveLength(2);
      expect(before).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: validName, valid: true }),
        expect.objectContaining({ name: invalidName, valid: false })
      ]));

      await expect(builder.query(rollback)).rejects.toMatchObject({ code: '55P03' });
      expect(await readIndexes()).toEqual(before);

      await blocker.rollbackTransaction();
      await builder.query('RESET lock_timeout');
      await builder.query(rollback);
      const restored = await readIndexes();
      expect(restored.map(({ name }) => name).sort()).toEqual([...indexes].sort());
      expect(restored.every(({ valid }) => valid)).toBe(true);
      expect(restored.find(({ name }) => name === validName))
        .toEqual(before.find(({ name }) => name === validName));

      await builder.query(rollback);
      expect(await readIndexes()).toEqual(restored);
    } finally {
      if (blocker.isTransactionActive) await blocker.rollbackTransaction();
      await blocker.release();
      try {
        await builder.query('RESET lock_timeout');
        const qualifiedNames = indexes.map(name => `public.${name}`);
        await builder.query(`DROP INDEX IF EXISTS ${qualifiedNames.join(', ')}`);
      } finally {
        await builder.release();
      }
    }
  });

  it('keeps a conflicting index and rolls back earlier restores in the same changeset', async () => {
    const rollback = readRollback('orm-remove-duplicate-indexes');
    await fixture.db.query('CREATE INDEX idx_responses_unitid ON public.response(id)');
    try {
      await expect(fixture.db.query(rollback)).rejects.toThrow('existing object has a different definition');
      const [indexes] = await fixture.db.query(`
        SELECT to_regclass('public.response_id_idx') AS restored,
               pg_get_indexdef('public.idx_responses_unitid'::regclass) AS conflicting
      `);
      expect(indexes.restored).toBeNull();
      expect(indexes.conflicting).toBe('CREATE INDEX idx_responses_unitid ON public.response USING btree (id)');
    } finally {
      await fixture.db.query('DROP INDEX IF EXISTS public.idx_responses_unitid, public.response_id_idx');
    }
  });

  it('reads optional legacy fields and grants no coding management rights for a missing role', async () => {
    const workspaceId = await fixture.insert('workspace', { name: 'Legacy settings', settings: null });
    const userId = await fixture.insert('user', { username: 'legacy', identity: 'legacy', issuer: 'test' });
    const id = await fixture.insert('persons', {
      workspace_id: workspaceId, group: 'G', login: 'legacy', code: 'C', booklets: null
    });
    await fixture.db.getRepository(WorkspaceUser).insert({ workspaceId, userId, accessLevel: null });

    expect((await fixture.db.getRepository(Workspace).findOneByOrFail({ id: workspaceId })).settings).toBeNull();
    expect((await fixture.db.getRepository(Persons).findOneByOrFail({ id })).booklets).toBeNull();
    await expect(getCodingActor(fixture.db.manager, workspaceId, userId)).resolves.toMatchObject({ accessLevel: 0 });
    await expect(assertCodingResourceCreation(fixture.db.manager, workspaceId, userId)).rejects.toMatchObject({ status: 403 });

    const audit = await fixture.db.query(readFileSync('scripts/sql/legacy-nullability-audit.sql', 'utf8'));
    expect(audit).toHaveLength(18);
    expect(audit).toEqual(expect.arrayContaining([
      expect.objectContaining({
        table_name: 'workspace_user', column_name: 'access_level', null_rows: '1', required: false
      }),
      expect.objectContaining({
        table_name: 'persons', column_name: 'workspace_id', null_rows: '0', required: true
      })
    ]));
  });

  it('rejects every missing required value atomically and preserves valid false and empty values', async () => {
    const file = 'coding-box.changelog-1163-required-columns.sql';
    const root = readFileSync('database/changelog/coding-box.changelog-root.xml', 'utf8');
    expect(root.indexOf(file)).toBeGreaterThan(-1);
    expect(root.indexOf(file)).toBeLessThan(root.indexOf('coding-box.changelog-workspace-deletion.sql'));
    const migration = readFileSync(`database/changelog/${file}`, 'utf8');
    const rollback = [...migration.matchAll(/^-- rollback (.+)$/gm)].map(match => match[1]).join('\n');
    const { workspaceId, profileId } = await fixture.workspace('Required fields');
    const user = await fixture.insert('user', { username: 'owner', identity: 'owner', issuer: 'test' });
    const job = await fixture.job(workspaceId, profileId, user);
    const response = await fixture.response(workspaceId, 'UNIT', 'VAR', 'owner');
    const ids: Record<string, number> = {
      user,
      persons: await fixture.insert('persons', {
        workspace_id: workspaceId, group: 'G', login: 'excluded', code: 'C', consider: false
      }),
      coding_job_unit: await fixture.result(job, response, 'UNIT', 'VAR'),
      replay_statistics: await fixture.insert('replay_statistics', {
        workspace_id: workspaceId, unit_id: 'UNIT', duration_milliseconds: 0
      }),
      file_upload: await fixture.insert('file_upload', {
        workspace_id: workspaceId, filename: 'empty.txt', file_id: 'EMPTY', file_type: 'Resource', file_size: 0, data: ''
      }),
      resource_package: await fixture.insert('resource_package', {
        workspaceId, name: 'empty', elements: []
      })
    };
    const audit = readFileSync('scripts/sql/legacy-nullability-audit.sql', 'utf8');
    const columns: { table_name: string; column_name: string }[] = (await fixture.db.query(audit))
      .filter((row: { required: boolean }) => row.required);
    expect(columns).toHaveLength(15);

    await fixture.db.transaction(async manager => {
      await manager.query(rollback);
      for (const { table_name: table, column_name: column } of columns) {
        await manager.query('SAVEPOINT valid_data');
        await manager.query(`UPDATE public."${table}" SET "${column}" = NULL WHERE id = $1`, [ids[table]]);
        await manager.query('SAVEPOINT before_upgrade');
        await expect(manager.query(migration)).rejects.toMatchObject({
          code: '23502', message: expect.stringContaining(column)
        });
        await manager.query('ROLLBACK TO SAVEPOINT before_upgrade');
        expect(await manager.query(`SELECT "${column}" FROM public."${table}" WHERE id = $1`, [ids[table]]))
          .toEqual([{ [column]: null }]);
        await manager.query('ROLLBACK TO SAVEPOINT valid_data');
      }

      // Simulate a release before the workspace foreign key and orphan cleanup.
      await manager.query('SAVEPOINT valid_owner');
      await manager.query('ALTER TABLE public.persons DROP CONSTRAINT fk_persons_workspace');
      await manager.query('UPDATE public.persons SET workspace_id = -1 WHERE id = $1', [ids.persons]);
      await expect(manager.query(migration)).rejects.toMatchObject({ code: '23503' });
      await manager.query('ROLLBACK TO SAVEPOINT valid_owner');

      await manager.query(migration);
      expect(await manager.findOneByOrFail(Persons, { id: ids.persons })).toMatchObject({ workspace_id: workspaceId, consider: false });
      for (const { table_name: table, column_name: column } of columns) {
        await manager.query('SAVEPOINT after_upgrade');
        await expect(manager.query(`UPDATE public."${table}" SET "${column}" = NULL WHERE id = $1`, [ids[table]]))
          .rejects.toMatchObject({ code: '23502', column });
        await manager.query('ROLLBACK TO SAVEPOINT after_upgrade');
      }
    });
  });

  it('requires matching nullability for every mapped PostgreSQL column', async () => {
    const columns: { table_name: string; column_name: string; is_nullable: string }[] = await fixture.db.query(`
      SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_schema='public'
    `);
    const differences: object[] = [];
    for (const metadata of fixture.db.entityMetadatas) {
      for (const column of metadata.columns) {
        const physical = columns.find(c => c.table_name === metadata.tableName && c.column_name === column.databaseName);
        if (physical && column.isNullable !== (physical.is_nullable === 'YES')) {
          differences.push({
            table: metadata.tableName,
            column: column.databaseName,
            entityNullable: column.isNullable,
            databaseNullable: physical.is_nullable === 'YES'
          });
        }
      }
    }
    const legacy = JSON.parse(readFileSync('database/legacy-nullability.json', 'utf8')).differences;
    expect(legacy).toEqual([]);
    expect(differences).toEqual(legacy);
  });

  it('keeps cursor batches on one snapshot and releases the connection after early termination', async () => {
    const { workspaceId, profileId } = await fixture.workspace('Cursor snapshot');
    const first = await fixture.response(workspaceId, 'CURSOR', 'FIRST', 'cursor-1');
    const second = await fixture.response(workspaceId, 'CURSOR', 'SECOND', 'cursor-2');
    const third = await fixture.response(workspaceId, 'CURSOR', 'THIRD', 'cursor-3');
    const query = fixture.db.getRepository(ResponseEntity).createQueryBuilder('response')
      .select('response.id', 'id').addSelect('response.value', 'value')
      .where('response.id IN (:...ids)', { ids: [first, second, third] })
      .orderBy('response.id');
    const profiles = new MissingsProfilesService(fixture.db.getRepository(MissingsProfile), fixture.db.getRepository(CodingJob), fixture.db.getRepository(JobDefinition), {} as never);
    let resolveMissing: SnapshotMissingResolver | undefined;
    const iterator = readPostgresQueryBatches<{ id: number; value: string | null }>(query, 1, async manager => {
      resolveMissing = await profiles.getMissingResolverForSnapshot(workspaceId, manager);
      // Commit on a second connection after the profile read and before DECLARE.
      // READ COMMITTED would open the cursor on the updated response.
      await fixture.db.transaction(async writer => {
        await writer.update(ResponseEntity, second, { value: 'changed before DECLARE' });
        await writer.update(MissingsProfile, profileId, {
          missings: JSON.stringify([
            {
              id: 'mir', label: 'Changed concurrently', code: -88, score: 1
            }
          ])
        });
      });
    });
    try {
      expect((await iterator.next()).value).toEqual([{ id: first, value: null }]);
      await fixture.db.getRepository(ResponseEntity).update(second, { value: 'changed after first batch' });
      expect(resolveMissing!(profileId, { id: 'mir' }).code).toBe(-98);
      expect((await iterator.next()).value).toEqual([{ id: second, value: null }]);
    } finally {
      await iterator.return(undefined);
    }
    const [state] = await fixture.db.query(`SELECT count(*)::int AS active FROM pg_stat_activity
      WHERE datname = current_database() AND state = 'idle in transaction'`);
    expect(state.active).toBe(0);
  });

  it('writes multiple result batches atomically and preserves null/zero scores in PostgreSQL', async () => {
    const { workspaceId } = await fixture.workspace('Batch updates');
    const responseId = await fixture.response(workspaceId, 'BATCH', 'SEED', 'batch-person');
    const rows: { id: number }[] = await fixture.db.query(`
      INSERT INTO response(unitid, variableid, status)
      SELECT unitid, 'BATCH-' || i, 3 FROM response CROSS JOIN generate_series(1, 501) i
      WHERE id = $1 RETURNING id
    `, [responseId]);
    const updates = rows.map((row, index) => ({ responseId: row.id, code: -98, score: index === 500 ? 0 : null }));
    await expect(fixture.db.transaction(async manager => {
      await updateResponseCodingBatch(manager, updates, 5);
      throw new Error('rollback both batches');
    })).rejects.toThrow('rollback both batches');
    const afterRollback = await fixture.db.getRepository(ResponseEntity).findOneByOrFail({ id: rows[0].id });
    expect(afterRollback.code_v2).toBeNull();
    await fixture.db.transaction(manager => updateResponseCodingBatch(manager, updates, 5));
    const result = await fixture.db.query(`SELECT code_v2::int, score_v2::int, status_v2 FROM response
      WHERE id = ANY($1::int[]) ORDER BY id`, [rows.map(row => row.id)]);
    expect(result).toHaveLength(501);
    expect(result[0]).toEqual({ code_v2: -98, score_v2: null, status_v2: 5 });
    expect(result[500]).toEqual({ code_v2: -98, score_v2: 0, status_v2: 5 });
  });
});
