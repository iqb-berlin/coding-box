import { DataSource, Repository } from 'typeorm';
import { UnitLogImportBatch } from './unit-log-import-batch';
import { PersonPersistenceService } from './person-persistence.service';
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
import { Person } from '../shared';
import { TestResultsUploadIssueDto } from '../../../../../../../api-dto/files/test-results-upload-result.dto';

// Opt-in: set POSTGRES_INTEGRATION_TESTS=true and POSTGRES_* if the local
// development defaults below do not match the target database.
const describePostgres = process.env.POSTGRES_INTEGRATION_TESTS === 'true' ?
  describe :
  describe.skip;

const postgresConfig = {
  host: process.env.POSTGRES_HOST || 'localhost',
  port: Number(process.env.POSTGRES_PORT || 5432),
  username: process.env.POSTGRES_USER || 'root',
  password: process.env.POSTGRES_PASSWORD || 'root-password',
  database: process.env.POSTGRES_DB || 'coding-box'
};

describePostgres('PersonPersistenceService Postgres integration', () => {
  let dataSource: DataSource;
  let service: PersonPersistenceService;
  let personsRepository: Repository<Persons>;
  let bookletInfoRepository: Repository<BookletInfo>;
  let bookletRepository: Repository<Booklet>;
  let unitRepository: Repository<Unit>;
  let responseRepository: Repository<ResponseEntity>;
  let cleanupPersonIds: number[] = [];
  let cleanupBookletInfoIds: number[] = [];
  let cleanupWorkspaceIds: number[] = [];

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      ...postgresConfig,
      entities: [`${__dirname}/../../entities/*.entity.ts`],
      synchronize: false
    });

    await dataSource.initialize();

    personsRepository = dataSource.getRepository(Persons);
    bookletRepository = dataSource.getRepository(Booklet);
    unitRepository = dataSource.getRepository(Unit);
    responseRepository = dataSource.getRepository(ResponseEntity);
    bookletInfoRepository = dataSource.getRepository(BookletInfo);

    service = new PersonPersistenceService(
      personsRepository,
      bookletRepository,
      unitRepository,
      dataSource.getRepository(UnitLastState),
      bookletInfoRepository,
      responseRepository,
      dataSource.getRepository(ChunkEntity),
      dataSource.getRepository(BookletLog),
      dataSource.getRepository(Session),
      dataSource.getRepository(UnitLog)
    );
  }, 30000);

  it('rolls back a failed new unit and imports it successfully on a skip retry', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const workspaceId = (await dataSource.getRepository(Workspace).save({ name: `rollback-${suffix}` })).id;
    cleanupWorkspaceIds.push(workspaceId);
    const person = await personsRepository.save({
      workspace_id: workspaceId,
      group: `rollback-${suffix}`,
      login: 'test',
      code: 'test',
      booklets: []
    } as Persons);
    cleanupPersonIds.push(person.id);
    const info = await bookletInfoRepository.save({ name: `rollback-${suffix}`, size: 0 } as BookletInfo);
    cleanupBookletInfoIds.push(info.id);
    const booklet = {
      id: info.name,
      logs: [],
      sessions: [],
      units: [{
        id: 'FAILED_UNIT',
        alias: 'FAILED_UNIT',
        laststate: [],
        chunks: [],
        logs: [],
        subforms: [{ id: '', responses: [{ id: 'VAR', status: 'VALUE_CHANGED', value: 'answer' }] }]
      }]
    } as Person['booklets'][number];
    const issues: TestResultsUploadIssueDto[] = [];
    const failResponses = jest.spyOn(service, 'saveSubformResponsesForUnit').mockImplementationOnce(async () => {
      throw new Error('simulated response write failure');
    });
    const failed = await service.processBookletWithTransaction(booklet, person, 'skip', issues);
    failResponses.mockRestore();

    const savedBooklet = await bookletRepository.findOneOrFail({ where: { personid: person.id, infoid: info.id } });
    expect(await unitRepository.count({ where: { bookletid: savedBooklet.id } })).toBe(0);
    expect(failed.addedUnitIds).toEqual([]);
    expect(issues).toEqual([expect.objectContaining({ level: 'error' })]);

    const retried = await service.processBookletWithTransaction(booklet, person, 'skip');
    const savedUnit = await unitRepository.findOneOrFail({ where: { bookletid: savedBooklet.id, name: 'FAILED_UNIT' } });
    expect(retried.addedUnitIds).toEqual([savedUnit.id]);
    expect(await responseRepository.find({ where: { unitid: savedUnit.id } })).toEqual([
      expect.objectContaining({ variableid: 'VAR', value: 'answer' })
    ]);
  }, 30000);

  afterEach(async () => {
    for (const personId of cleanupPersonIds) {
      await personsRepository.delete({ id: personId });
    }

    for (const bookletInfoId of cleanupBookletInfoIds) {
      await bookletInfoRepository.delete({ id: bookletInfoId });
    }

    for (const workspaceId of cleanupWorkspaceIds) {
      await dataSource.getRepository(Workspace).delete({ id: workspaceId });
    }

    cleanupPersonIds = [];
    cleanupBookletInfoIds = [];
    cleanupWorkspaceIds = [];
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  it('commits audited response and log batches and preserves skip, merge and replace semantics', async () => {
    const name = `batch-${Date.now()}`;
    const { id: workspaceId } = await dataSource.getRepository(Workspace).save({ name });
    cleanupWorkspaceIds.push(workspaceId);
    const info = await bookletInfoRepository.save({ name, size: 0 });
    cleanupBookletInfoIds.push(info.id);
    const audit = { workspaceId, source: 'testcenter' as const, actorType: 'system' as const };
    const person: Person = {
      workspace_id: workspaceId,
      group: name,
      login: 'test',
      code: '',
      booklets: [{
        id: name,
        sessions: [],
        logs: [],
        units: [{
          id: 'U',
          alias: 'U',
          chunks: [],
          laststate: [{ key: 'state', value: 'initial' }],
          subforms: [{
            id: '',
            responses: Array.from({ length: 1002 }, (_, i) => ({
              id: `V${i}`, status: 'VALUE_CHANGED', value: String(i)
            }))
          }],
          logs: [{ ts: '1', key: 'first', parameter: '' }]
        }]
      }]
    };
    const write = (mode: 'merge' | 'replace' | 'skip') => service.processPersonBooklets([structuredClone(person)], workspaceId, mode, 'person', [], audit);
    const firstForm = person.booklets[0].units[0].subforms[0];
    firstForm.responses.push({ id: 'X'.repeat(256), status: 'VALUE_CHANGED', value: 'invalid' });
    await expect(write('skip')).rejects.toThrow();
    expect(await personsRepository.countBy({ workspace_id: workspaceId })).toBe(0);
    firstForm.responses.pop();
    const result = await write('skip');
    const [unitid] = result.addedUnitIds;
    expect(result.savedResponseCount).toBe(1002);
    expect(await responseRepository.countBy({ unitid })).toBe(1002);
    const unit = person.booklets[0].units[0];
    unit.laststate[0].value = 'updated';
    unit.subforms[0].responses = [
      { id: 'V0', status: 'VALUE_CHANGED', value: 'updated' },
      { id: 'extra', status: 'VALUE_CHANGED', value: 'new' }
    ];
    const merge = await write('merge');
    const extra = await responseRepository.findOneByOrFail({ unitid, variableid: 'extra' });
    expect(merge.addedResponseIds).toEqual([extra.id]);
    expect(merge.skippedExistingResponseCount).toBe(1);
    expect(extra).toMatchObject({ code_v1: null, score_v1: null });
    await responseRepository.update(extra.id, { code_v1: 0, score_v1: 0 });
    const previousResponses = unit.subforms[0].responses;
    unit.subforms[0].responses = [{ id: 'new-variable', status: 'VALUE_CHANGED', value: 'new' }];
    const added = await write('replace');
    expect(added.changedUnitIds).toEqual([]);
    expect(added.addedResponseIds).toEqual([(await responseRepository.findOneByOrFail({ unitid, variableid: 'new-variable' })).id]);
    unit.chunks = [{
      id: 'updated', type: 'state', ts: 1, variables: ['another-variable']
    }];
    unit.subforms[0].responses = [{ id: 'another-variable', status: 'VALUE_CHANGED', value: 'extra' }];
    const mixed = await write('replace');
    const inserted = await responseRepository.findOneByOrFail({ unitid, variableid: 'another-variable' });
    expect(mixed.changedUnitIds).toEqual([unitid]);
    expect(mixed.addedResponseIds).toEqual([inserted.id]);
    unit.chunks = [];
    unit.subforms[0].responses = previousResponses;
    expect(await write('replace')).toMatchObject({
      deletedResponseCount: 2,
      replacedCoding: [{ unitId: unitid, version: 'v1' }]
    });
    expect((await responseRepository.findOneByOrFail({ unitid, variableid: 'V0' })).value).toBe('updated');
    expect((await dataSource.getRepository(UnitLastState).findOneByOrFail({ unitid })).value).toBe('initial');
    const chunks = dataSource.getRepository(ChunkEntity);
    await chunks.insert({ unitid, key: 'old', variables: 'V0' });
    unit.chunks = [{
      id: 'new', type: 'demo', ts: 2, variables: []
    }];
    unit.subforms[0].responses = [];
    expect(await write('replace')).toMatchObject({ changedUnitIds: [unitid], savedResponseCount: 0, deletedResponseCount: 0 });
    expect((await chunks.findBy({ unitid })).map(chunk => chunk.key)).toEqual(['new']);
    expect((await responseRepository.findOneByOrFail({ unitid, variableid: 'V0' })).value).toBe('updated');
    const writeLogs = (overwrite: boolean) => service.processPersonLogs([person], [], [], overwrite, audit);
    const logs = dataSource.getRepository(UnitLog);
    // Both input entries resolve to the same persisted unit via the alias fallback.
    unit.alias = 'other';
    person.booklets[0].units.push({ ...unit, logs: [{ ts: '2', key: 'last', parameter: '' }] });
    expect(await writeLogs(false)).toMatchObject({ totalLogsSaved: 1, totalLogsSkipped: 1 });
    expect((await logs.findOneByOrFail({ unitid })).key).toBe('first');
    expect(await writeLogs(false)).toMatchObject({ totalLogsSaved: 0, totalLogsSkipped: 2 });
    expect(await writeLogs(true)).toMatchObject({ totalLogsSaved: 2, totalLogsSkipped: 0 });
    expect(await logs.findBy({ unitid })).toEqual([expect.objectContaining({ key: 'last' })]);
    // A bad replacement must roll back the delete as well as the insert.
    person.booklets[0].units[1].logs[0].ts = 'invalid';
    await expect(writeLogs(true)).rejects.toThrow();
    expect(await logs.findBy({ unitid })).toEqual([expect.objectContaining({ key: 'last' })]);
  }, 30000);

  it.each([false, true])('serializes imports for the same unit with overwrite=%s', async overwrite => {
    const name = `overlap-${Date.now()}`;
    const { id: workspaceId } = await dataSource.getRepository(Workspace).save({ name });
    cleanupWorkspaceIds.push(workspaceId);
    const info = await bookletInfoRepository.save({ name, size: 0 });
    cleanupBookletInfoIds.push(info.id);
    const unit = {
      id: 'U',
      alias: 'alias',
      chunks: [],
      laststate: [],
      subforms: [],
      logs: [{ ts: '2', key: 'second', parameter: '' }]
    };
    const person: Person = {
      workspace_id: workspaceId,
      group: name,
      login: 'test',
      code: '',
      booklets: [{
        id: name, sessions: [], logs: [], units: [unit]
      }]
    };
    const audit = { workspaceId, source: 'upload' as const, actorType: 'system' as const };
    const { addedUnitIds: [unitid] } = await service.processPersonBooklets([person], workspaceId, 'skip', 'person', [], audit);
    const { id: personId } = await personsRepository.findOneByOrFail({ workspace_id: workspaceId });
    const { bookletid } = await unitRepository.findOneByOrFail({ id: unitid });
    const fallback = await unitRepository.save({ bookletid, name: unit.id, alias: unit.id });
    const idleUnit = await unitRepository.save({ bookletid, name: 'idle', alias: 'idle' });
    person.booklets[0].units.push({
      ...unit, id: idleUnit.name, alias: idleUnit.alias, logs: []
    });
    const holder = dataSource.createQueryRunner();
    await holder.connect();
    let observed: Promise<unknown> | undefined;
    try {
      await holder.startTransaction();
      const first = await UnitLogImportBatch.load([{ person, personId }],
        holder.manager.getRepository(Unit),
        holder.manager.getRepository(UnitLog));
      // Other imports can still write to the unused fallback and the unit without incoming logs.
      await dataSource.query('SELECT id FROM unit WHERE id = ANY($1) FOR UPDATE NOWAIT', [[fallback.id, idleUnit.id]]);
      const [{ pid }] = await holder.query('SELECT pg_backend_pid() AS pid');
      const second = service.processPersonLogs([person], [], [], overwrite, audit);
      observed = second.catch(() => undefined);
      const deadline = Date.now() + 5000;
      let blocked = false;
      while (!blocked && Date.now() < deadline) {
        const [row] = await dataSource.query(
          'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS blocked', [pid]
        );
        blocked = row.blocked;
        if (!blocked) await new Promise(resolve => { setTimeout(resolve, 20); });
      }
      expect(blocked).toBe(true);
      first.add(unitid, [{ ts: '1', key: 'first', parameter: '' }], true);
      await first.flush();
      await holder.commitTransaction();

      expect(await second).toMatchObject({ totalLogsSaved: overwrite ? 1 : 0, totalLogsSkipped: overwrite ? 0 : 1 });
      expect(await dataSource.getRepository(UnitLog).findBy({ unitid })).toEqual([
        expect.objectContaining({ key: overwrite ? 'second' : 'first' })
      ]);
    } finally {
      if (holder.isTransactionActive) await holder.rollbackTransaction();
      await holder.release();
      await observed;
    }
  }, 15000);

  it('persists a merge upload with a new unit against the real Postgres schema', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const workspaceId = (await dataSource.getRepository(Workspace).save({ name: `merge-${suffix}` })).id;
    cleanupWorkspaceIds.push(workspaceId);
    const bookletName = `booklet-merge-${suffix}`;
    const group = `group-${suffix}`;
    const login = `login-${suffix}`;
    const code = `code-${suffix}`;

    const person = await personsRepository.save({
      workspace_id: workspaceId,
      group,
      login,
      code,
      booklets: []
    } as Persons);
    cleanupPersonIds.push(person.id);

    const bookletInfo = await bookletInfoRepository.save({
      name: bookletName,
      size: 0
    } as BookletInfo);
    cleanupBookletInfoIds.push(bookletInfo.id);

    const booklet = await bookletRepository.save({
      personid: person.id,
      infoid: bookletInfo.id,
      firstts: 1,
      lastts: 1
    } as Booklet);
    const existingUnit = await unitRepository.save({
      bookletid: booklet.id,
      name: 'UNIT_EXISTING',
      alias: 'UNIT_EXISTING'
    } as Unit);
    const existingResponse = await responseRepository.save({
      unitid: existingUnit.id,
      variableid: 'VAR_EXISTING',
      status: 3,
      value: 'existing-answer',
      subform: ''
    } as ResponseEntity);

    const importedPerson: Person = {
      workspace_id: workspaceId,
      group,
      login,
      code,
      booklets: [
        {
          id: bookletName,
          logs: [],
          sessions: [],
          units: [
            {
              id: 'UNIT_NEW',
              alias: 'UNIT_NEW_ORIGINAL',
              laststate: [{ key: 'unitState', value: 'new' }],
              chunks: [
                {
                  id: 'chunk-1',
                  type: 'state',
                  ts: 123,
                  variables: ['VAR_NEW']
                }
              ],
              subforms: [
                {
                  id: '',
                  responses: [
                    {
                      id: 'VAR_NEW',
                      status: 'VALUE_CHANGED',
                      value: 'new-answer'
                    }
                  ]
                }
              ],
              logs: []
            }
          ]
        }
      ]
    };

    const result = await service.processPersonBooklets(
      [importedPerson],
      workspaceId,
      'merge',
      'person'
    );

    const units = await unitRepository.find({
      where: { bookletid: booklet.id },
      order: { id: 'ASC' }
    });
    const newUnit = units.find(unit => unit.name === 'UNIT_NEW');
    const unchangedResponse = await responseRepository.findOneOrFail({
      where: { id: existingResponse.id }
    });
    const newResponses = await responseRepository.find({
      where: { unitid: newUnit?.id },
      order: { id: 'ASC' }
    });

    expect(newUnit).toMatchObject({
      bookletid: booklet.id,
      name: 'UNIT_NEW',
      alias: 'UNIT_NEW_ORIGINAL'
    });
    expect(unchangedResponse).toMatchObject({
      unitid: existingUnit.id,
      variableid: 'VAR_EXISTING',
      value: 'existing-answer'
    });
    expect(newResponses).toEqual([
      expect.objectContaining({
        unitid: newUnit?.id,
        variableid: 'VAR_NEW',
        status: 3,
        value: 'new-answer',
        subform: ''
      })
    ]);
    expect(result).toMatchObject({
      addedUnitIds: [newUnit?.id],
      changedUnitIds: [],
      skippedExistingUnitIds: [],
      addedResponseCount: 1,
      changedResponseCount: 0,
      savedResponseCount: 1,
      deletedResponseCount: 0,
      skippedExistingResponseCount: 0
    });
  }, 30000);
});
