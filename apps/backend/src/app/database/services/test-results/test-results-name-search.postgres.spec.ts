import { createMock } from '@golevelup/ts-jest';
import { KappaPostgresFixture } from '../coding/kappa-query.postgres.test.factory';
import { Booklet } from '../../entities/booklet.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitTag } from '../../entities/unitTag.entity';
import { UnitTagService } from '../workspace/unit-tag.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { PersonPersistenceService } from './person-persistence.service';
import { TestResultsNameSearchService } from './test-results-name-search.service';

const describePostgres = process.env.KAPPA_QUERY_TEST_DATABASE_URL ? describe : describe.skip;

describePostgres('Test result name searches with PostgreSQL', () => {
  const fixture = new KappaPostgresFixture();
  let workspaceId: number;
  let search: TestResultsNameSearchService;
  const ids: number[] = [];

  beforeAll(async () => {
    await fixture.open(process.env.KAPPA_QUERY_TEST_DATABASE_URL!);
    const { db } = fixture;
    workspaceId = (await fixture.workspace('Search')).workspaceId;
    const units = db.getRepository(Unit);
    const tags = new UnitTagService(db.getRepository(UnitTag), units);
    const exclusions = createMock<WorkspaceExclusionService>({
      resolveExclusionsForQueries: async () => ({
        globalIgnoredUnits: [], ignoredBooklets: ['IGNORED'], testletIgnoredUnits: [{ bookletId: 'OTHER', unitId: 'Q' }]
      })
    });
    search = new TestResultsNameSearchService(units, db.getRepository(Booklet), tags, exclusions);
    const infoid = await fixture.insert('bookletinfo', { name: 'BOOK', size: 2 });
    for (let i = 0; i < 22; i++) {
      const personid = await fixture.insert('persons', {
        workspace_id: workspaceId, group: 'A', login: String(i), code: 'C', consider: i !== 21
      });
      const bookletid = await fixture.insert('booklet', { infoid, personid });
      const unitId = await fixture.insert('unit', { bookletid, name: 'Q', alias: 'A' });
      if (i < 21) ids.push(unitId);
      if (i === 19) await fixture.insert('unit', { bookletid, name: 'Q', alias: 'A' });
      if (i === 0) {
        for (const name of ['IGNORED', 'OTHER']) {
          const info = await fixture.insert('bookletinfo', { name, size: 2 });
          const other = await fixture.insert('booklet', { infoid: info, personid });
          await fixture.insert('unit', { bookletid: other, name: 'Q' });
        }
        await fixture.insert('unit_tag', { unitId, tag: 'review' });
        await fixture.insert('response', {
          unitid: unitId, variableid: 'V', status: 1, code_v1: null, score_v1: null
        });
        await fixture.insert('response', {
          unitid: unitId, variableid: 'Z', status: 1, code_v1: 0, score_v1: 0
        });
      }
    }
    await fixture.response((await fixture.workspace('Other')).workspaceId, 'Q', 'V', 'A');
  }, 60000);
  afterAll(async () => fixture.close());

  it('counts unique matches before pagination and keeps the first unit and its details', async () => {
    const first = await search.findUnitsByName(workspaceId, 'Q', { page: 1, limit: 20 });
    const last = await search.findUnitsByName(workspaceId, 'Q', { page: 2, limit: 20 });
    const beyond = await search.findUnitsByName(workspaceId, 'Q', { page: 3, limit: 20 });
    expect([first.total, last.total, beyond.total]).toEqual([21, 21, 21]);
    expect(first.data.map(row => row.unitId)).toEqual(ids.slice(0, 20));
    expect(last.data.map(row => row.unitId)).toEqual(ids.slice(20));
    expect(beyond.data).toEqual([]);
    expect(first.data[0].tags).toMatchObject([{ tag: 'review' }]);
    expect(first.data[0].responses).toEqual(expect.arrayContaining([
      expect.objectContaining({ variableId: 'V', code: null, score: null }),
      expect.objectContaining({ variableId: 'Z', code: '0', score: '0' })
    ]));
    expect(await search.findUnitsByName(workspaceId, 'absent')).toEqual({ data: [], total: 0 });
  });

  it('makes saved inclusion changes visible on the next search without affecting other workspaces', async () => {
    const persistence = new PersonPersistenceService(fixture.db.manager);
    const first = (await fixture.workspace('First')).workspaceId;
    const second = (await fixture.workspace('Second')).workspaceId;
    await fixture.response(first, 'TASK', 'V', 'same-login');
    await fixture.response(second, 'TASK', 'V', 'same-login');
    const lookup = (id: number) => search.findUnitsByName(id, 'TASK');
    expect((await lookup(first)).total).toBe(1);
    expect(await persistence.markPersonsAsNotConsidered(first, ['same-login'])).toBe(true);
    expect(await lookup(first)).toEqual({ data: [], total: 0 });
    expect((await lookup(second)).total).toBe(1);
    expect(await persistence.markPersonsAsConsidered(first, ['same-login'])).toBe(true);
    expect((await lookup(first)).data).toMatchObject([{ personLogin: 'same-login' }]);
  });

  it('returns stable booklet pages and respects booklet and testlet exclusions', async () => {
    const page = await search.findBookletsByName(workspaceId, 'book', { page: 2, limit: 20 });
    expect(page.total).toBe(21);
    expect(page.data.map(row => row.personLogin)).toEqual(['20']);
    expect(await search.findBookletsByName(workspaceId, 'ignored')).toEqual({ data: [], total: 0 });
    expect(await search.findBookletsByName(workspaceId, 'other')).toMatchObject({ data: [{ units: [] }], total: 1 });
  });

  it('keeps answers and tags for distinct original unit IDs across page boundaries', async () => {
    const { workspaceId: id } = await fixture.workspace('Original unit IDs');
    const persistence = new PersonPersistenceService(fixture.db.manager);
    for (const alias of ['A', 'B']) {
      const result = await persistence.processPersonBooklets([{
        workspace_id: id,
        group: 'G',
        login: 'L',
        code: 'C',
        booklets: [{
          id: 'TEST',
          logs: [],
          sessions: [],
          units: [{
            id: 'TASK',
            alias,
            logs: [],
            laststate: [],
            chunks: [],
            subforms: [{
              id: '',
              responses: [{ id: 'V', status: 'VALUE_CHANGED', value: `answer-${alias}` }]
            }]
          }]
        }]
      }], id, 'merge', 'person');
      expect(result.savedResponseCount).toBe(1);
    }
    const booklet = await search.findBookletsByName(id, 'TEST');
    const occurrences = booklet.data[0].units;
    expect(occurrences.map(unit => unit.unitAlias).sort()).toEqual(['A', 'B']);
    const second = occurrences.find(unit => unit.unitAlias === 'B')!;
    await fixture.insert('unit_tag', { unitId: second.unitId, tag: 'only-B' });

    const firstPage = await search.findUnitsByName(id, 'TASK', { page: 1, limit: 1 });
    const nextPage = await search.findUnitsByName(id, 'TASK', { page: 2, limit: 1 });
    expect(firstPage.data).toMatchObject([{ unitAlias: 'A', responses: [{ value: 'answer-A' }], tags: [] }]);
    expect(nextPage.data).toMatchObject([{
      unitId: second.unitId,
      unitAlias: 'B',
      responses: [{ value: 'answer-B' }],
      tags: [{ tag: 'only-B' }]
    }]);
    expect([firstPage.total, nextPage.total]).toEqual([2, 2]);
  });
});
