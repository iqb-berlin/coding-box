import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import Workspace from '../../entities/workspace.entity';
import FileUpload from '../../entities/file_upload.entity';
import User from '../../entities/user.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { CodingJob } from '../../entities/coding-job.entity';
import { CodingJobCoder } from '../../entities/coding-job-coder.entity';
import { CodingJobVariable } from '../../entities/coding-job-variable.entity';
import { CodingJobVariableBundle } from '../../entities/coding-job-variable-bundle.entity';
import { CodingJobUnit } from '../../entities/coding-job-unit.entity';
import { CodingUnitFreshness } from '../../entities/coding-unit-freshness.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { VariableBundle } from '../../entities/variable-bundle.entity';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { CodingFreshnessQueryService } from './coding-freshness-query.service';
import { CodingFreshnessService } from './coding-freshness.service';
import { CodingJobFreshnessService } from './coding-job-freshness.service';
import { CodingJobQueryService } from './coding-job-query.service';

const describePostgres = process.env.POSTGRES_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('Personal coding jobs across workspaces', () => {
  const name = `jobs-${randomUUID()}`;
  const workspaces: number[] = [];
  const jobs: number[] = [];
  let db: DataSource;
  let userId: number;
  let infoId: number;
  let service: CodingJobQueryService;
  let exclusions: WorkspaceExclusionService;

  async function seedWorkspace(settings: object) {
    const workspace = await db.manager.save(Workspace, { name: `${name}-${workspaces.length}`, settings });
    workspaces.push(workspace.id);
    const job = await db.manager.save(CodingJob, {
      workspace_id: workspace.id, name, status: 'active', creatorUserId: userId
    });
    jobs.push(job.id);
    await db.manager.save(CodingJobCoder, { user_id: userId, coding_job_id: job.id });
    await db.query(`
      WITH person AS (
        INSERT INTO persons(workspace_id, "group", login, code) VALUES ($1,'G','L','C') RETURNING id
      ), book AS (
        INSERT INTO booklet(personid, infoid) SELECT id, $2 FROM person RETURNING id
      ), units AS (
        INSERT INTO unit(bookletid, name) SELECT id, unnest(ARRAY['U1','U2']) FROM book RETURNING id,name
      ), responses AS (
        INSERT INTO response(unitid,variableid,status) SELECT id,'V',1 FROM units RETURNING id,unitid
      )
      INSERT INTO coding_job_unit(coding_job_id,workspace_id,response_id,unit_name,variable_id,variable_anchor,
        booklet_name,person_login,person_code,person_group,code)
      SELECT $3,$1,r.id,u.name,'V','V','Book','L','C','G',CASE WHEN u.name='U1' THEN 0 END
      FROM responses r JOIN units u ON u.id=r.unitid
    `, [workspace.id, infoId, job.id]);
  }

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST || 'localhost',
      port: Number(process.env.POSTGRES_PORT || 5432),
      username: process.env.POSTGRES_USER || 'root',
      password: process.env.POSTGRES_PASSWORD || 'root-password',
      database: process.env.POSTGRES_DB || 'coding-box',
      entities: [`${__dirname}/../../entities/*.entity.ts`],
      synchronize: false,
      extra: { max: 2, options: '-c statement_timeout=10000' }
    }).initialize();
    userId = (await db.manager.save(User, {
      username: name, identity: name, issuer: 'test', isAdmin: false
    })).id;
    infoId = (await db.manager.save(BookletInfo, { name })).id;
    await seedWorkspace({
      ignoredUnits: ['u1.xml'],
      ignoredTestlets: [{ bookletId: ' other ', testletId: 't' }, { bookletId: 'OTHER', testletId: 's' }]
    });
    await seedWorkspace({ ignoredBooklets: ['book'] });
    await seedWorkspace({ ignoredTestlets: [{ bookletId: 'BOOK', testletId: 't' }] });
    await seedWorkspace({});
    await db.query(`
      INSERT INTO file_upload(workspace_id,file_type,file_id,filename,file_size,data)
      SELECT ws,'Booklet',book,book || '.xml',64,'<Booklet><Testlet id="T"><Unit id="U2"/></Testlet></Booklet>'
      FROM unnest($1::int[]) AS ws CROSS JOIN unnest(ARRAY['Book','Other']) AS book
    `, [[workspaces[0], workspaces[2]]]);
    exclusions = new WorkspaceExclusionService(db.getRepository(Workspace), db.getRepository(FileUpload), {} as never);
    const freshness = db.getRepository(CodingUnitFreshness);
    const responses = db.getRepository(ResponseEntity);
    service = new CodingJobQueryService(
      db.getRepository(CodingJob),
      db.getRepository(CodingJobCoder),
      db.getRepository(CodingJobVariable),
      db.getRepository(CodingJobVariableBundle),
      db.getRepository(CodingJobUnit),
      db.getRepository(VariableBundle),
      exclusions,
      new CodingFreshnessService(
        freshness,
        responses,
        db,
        new CodingFreshnessQueryService(freshness, responses, db),
        new CodingJobFreshnessService(db)
      )
    );
  }, 30000);

  afterEach(async () => {
    jest.restoreAllMocks();
    if (jobs.length) await db.manager.update(CodingJob, jobs, { status: 'active' });
  });

  afterAll(async () => {
    if (!db?.isInitialized) return;
    try {
      if (workspaces.length) await db.manager.delete(Workspace, workspaces);
      if (infoId) await db.manager.delete(BookletInfo, infoId);
      if (userId) await db.manager.delete(User, userId);
    } finally {
      await db.destroy();
    }
  });

  it('keeps exclusion rules local to each workspace in a single progress query', async () => {
    const sql = jest.spyOn(db.logger, 'logQuery');
    const page = await service.getPersonalCodingJobs(workspaces, userId, 1, 4, {});
    expect(page.data.map(j => [j.id, j.codedUnits, j.totalUnits])).toEqual([
      [jobs[0], 0, 1], [jobs[1], 0, 0], [jobs[2], 1, 1], [jobs[3], 1, 2]
    ]);
    expect(page.summary).toEqual({
      codedUnits: 2, totalUnits: 4, completedJobs: 0, incompleteJobs: 4
    });
    expect(sql.mock.calls.filter(([query]) => query.includes('FROM "coding_job_unit"'))).toHaveLength(1);
  });

  it('loads only the requested workspace and booklet pairs when catalogues overlap', async () => {
    await db.transaction(async manager => {
      const repository = manager.getRepository(FileUpload);
      const query = repository.createQueryBuilder('file');
      const read = jest.spyOn(query, 'getMany');
      jest.spyOn(repository, 'createQueryBuilder').mockReturnValueOnce(query);

      const rules = await exclusions.resolveForWorkspaces(workspaces, manager);
      expect(read).toHaveBeenCalledTimes(1);
      const files: FileUpload[] = await read.mock.results[0].value;
      expect(files.map(file => [file.workspace_id, file.file_id])).toEqual(expect.arrayContaining([
        [workspaces[0], 'Other'], [workspaces[2], 'Book']
      ]));
      expect(files).toHaveLength(2);
      expect(rules.get(workspaces[0])?.testletIgnoredUnits).toEqual([{ bookletId: 'OTHER', unitId: 'U2' }]);
    });
  });

  it('checks 45,000 booklet and unit exclusions with one bounded anti join across pages', async () => {
    const filler = Array.from({ length: 22498 }, (_, i) => ({ bookletId: 'B', unitId: `U${i}` }));
    const rules = new Map(workspaces.slice(0, 2).map((id, i) => [id, {
      globalIgnoredUnits: [],
      ignoredBooklets: [],
      testletIgnoredUnits: [
        ...filler,
        { bookletId: 'BOOK', unitId: i ? 'U2' : 'U1' },
        { bookletId: 'OTHER', unitId: i ? 'U1' : 'U2' }
      ]
    }]));
    jest.spyOn(exclusions, 'resolveForWorkspaces').mockResolvedValue(rules);
    const sql = jest.spyOn(db.logger, 'logQuery');
    const page = await service.getPersonalCodingJobs(workspaces.slice(0, 2), userId, 1, 1, {});

    expect(page.total).toBe(2);
    expect(page.data[0]).toMatchObject({ codedUnits: 0, totalUnits: 1 });
    expect(page.summary).toMatchObject({ codedUnits: 1, totalUnits: 2 });
    const progress = sql.mock.calls.filter(([query]) => query.includes('FROM "coding_job_unit"'));
    expect(progress).toHaveLength(1);
    const [query, parameters] = progress[0];
    expect(parameters!.length).toBeLessThan(10);

    // With limited work_mem, NOT IN can rescan all 45,000 exclusions for every job unit.
    await db.transaction(async manager => {
      await manager.query("SET LOCAL work_mem = '4MB'");
      await manager.query('SET LOCAL hash_mem_multiplier = 1');
      const plan = await manager.query(`EXPLAIN (COSTS OFF) ${query}`, parameters);
      expect(plan).toContainEqual({ 'QUERY PLAN': expect.stringContaining('Anti Join') });
    });
  }, 30000);

  it('reconciles applied jobs in the selected workspaces before filtering', async () => {
    await db.manager.update(CodingJob, jobs, { status: 'results_applied' });
    const sql = jest.spyOn(db.logger, 'logQuery');
    const page = await service.getPersonalCodingJobs(workspaces.slice(0, 2), userId, 1, 1, { status: 'completed' });
    expect(page.total).toBe(2);
    expect(page.summary.completedJobs).toBe(2);
    expect(page.data[0].status).toBe('completed');
    expect(sql.mock.calls.filter(([query]) => query.includes('UPDATE coding_job cj'))).toHaveLength(1);
    expect((await db.manager.findOneByOrFail(CodingJob, { id: jobs[2] })).status).toBe('results_applied');
  });

  it.each([undefined, 'active'])('keeps rows and totals consistent across concurrent completion (filter %s)', async status => {
    const resolve = exclusions.resolveForWorkspaces.bind(exclusions);
    // The index has been read. Commit on the other connection before progress and page details load.
    jest.spyOn(exclusions, 'resolveForWorkspaces').mockImplementationOnce(async (ids, manager) => {
      await db.manager.update(CodingJob, jobs[0], { status: 'completed' });
      return resolve(ids, manager);
    });
    const page = await service.getPersonalCodingJobs(workspaces, userId, 1, 4, { status });
    expect(page.total).toBe(4);
    expect(page.data.map(j => j.status)).toEqual(['active', 'active', 'active', 'active']);
    expect(page.summary.incompleteJobs).toBe(4);
    const next = await service.getPersonalCodingJobs(workspaces, userId, 1, 4, { status });
    expect(next.total).toBe(status ? 3 : 4);
    expect(next.summary.incompleteJobs).toBe(3);
    expect(next.data.filter(j => j.status === 'completed')).toHaveLength(status ? 0 : 1);
  });
});
