import { createMock } from '@golevelup/ts-jest';
import { ObjectLiteral, Repository, SelectQueryBuilder } from 'typeorm';
import Persons from '../../entities/persons.entity';
import { Booklet } from '../../entities/booklet.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { UnitTagService } from '../workspace/unit-tag.service';
import { WorkspaceExclusionService } from '../workspace/workspace-exclusion.service';
import { TestResultsNameSearchService } from './test-results-name-search.service';
import { TestResultsQueryService } from './test-results-query.service';

function table<T extends ObjectLiteral>() {
  const repository = createMock<Repository<T>>();
  const builder = createMock<SelectQueryBuilder<T>>();
  for (const method of [
    'where', 'andWhere', 'innerJoin', 'innerJoinAndSelect', 'leftJoinAndSelect',
    'select', 'orderBy', 'addOrderBy', 'groupBy', 'skip', 'take'
  ] as const) {
    builder[method].mockReturnThis();
  }
  repository.createQueryBuilder.mockReturnValue(builder);
  return { builder, repository };
}

function setup() {
  const people = table<Persons>();
  const units = table<Unit>();
  const booklets = table<Booklet>();
  const logs = table<BookletLog>();
  const sessions = table<Session>();
  const unitLogs = table<UnitLog>();
  const tags = createMock<UnitTagService>();
  const exclusions = createMock<WorkspaceExclusionService>();
  exclusions.resolveExclusionsForQueries.mockResolvedValue({
    globalIgnoredUnits: ['hidden'], ignoredBooklets: [], testletIgnoredUnits: []
  });
  const query = new TestResultsQueryService(
    people.repository, units.repository, booklets.repository, createMock(), logs.repository, sessions.repository, unitLogs.repository, tags, createMock(), exclusions, createMock()
  );
  const names = new TestResultsNameSearchService(units.repository, booklets.repository, tags, exclusions);
  return {
    query,
    names,
    tags,
    people: people.builder,
    units: units.builder,
    booklets: booklets.builder,
    logs: logs.builder,
    sessions: sessions.builder,
    unitLogs: unitLogs.builder
  };
}

describe('Test result queries', () => {
  it('bounds person pages, trims the filter and breaks ties between identical codes', async () => {
    const { query, people } = setup();
    people.getManyAndCount.mockResolvedValue([[], 74]);
    await expect(query.findTestResults(1, { page: 0, limit: 900, searchText: ' sample ' })).resolves.toEqual([[], 74]);
    expect(people.skip).toHaveBeenCalledWith(0);
    expect(people.take).toHaveBeenCalledWith(500);
    expect(people.andWhere).toHaveBeenCalledWith(expect.stringContaining('ILIKE'), { searchText: '%sample%' });
    expect(people.addOrderBy).toHaveBeenCalledWith('person.id', 'ASC');
    await expect(query.findTestResults(0, { page: 1, limit: 1 })).rejects.toThrow('workspace_id');
  });

  it('preserves zero timestamps and normalizes missing log fields', async () => {
    const { query, unitLogs } = setup();
    unitLogs.getRawMany.mockResolvedValue([
      {
        id: '2', unitid: '9', ts: 0, key: 'start', parameter: null
      },
      {
        id: '3', unitid: '9', ts: null, key: 'end', parameter: 'done'
      }
    ]);
    await expect(query.findUnitLogs(7, 9)).resolves.toEqual([
      {
        id: 2, unitid: 9, ts: '0', key: 'start', parameter: ''
      },
      {
        id: 3, unitid: 9, ts: '', key: 'end', parameter: 'done'
      }
    ]);
    expect(unitLogs.where).toHaveBeenCalledWith(expect.any(String), { workspaceId: 7 });
    await expect(query.findUnitLogs(7, 0)).rejects.toThrow('unitId');
  });

  it('returns sessions and logs for the resolved booklet and rejects a missing unit before loading logs', async () => {
    const {
      query, units, sessions, logs
    } = setup();
    units.getOne.mockResolvedValueOnce(null).mockResolvedValueOnce(createMock<Unit>({ bookletid: 4 }));
    await expect(query.findBookletLogsByUnitId(7, 9)).rejects.toThrow('Unit not found');
    expect(logs.getMany).not.toHaveBeenCalled();
    units.getMany.mockResolvedValue([createMock<Unit>({
      id: 9, bookletid: 4, name: 'U', alias: 'A'
    })]);
    sessions.getMany.mockResolvedValue([createMock<Session>({
      id: 5, ts: 1, browser: 'B', os: '', screen: ''
    })]);
    logs.getMany.mockResolvedValue([createMock<BookletLog>({
      id: 1, ts: 1, bookletid: 4, key: 'test', parameter: ''
    })]);
    await expect(query.findBookletLogsByUnitId(7, 9)).resolves.toMatchObject({
      bookletId: 4,
      logs: [{ id: 1, key: 'test' }],
      sessions: [{ id: 5, browser: 'B' }],
      units: [{
        id: 9, name: 'U', alias: 'A', logs: []
      }]
    });
    expect(sessions.andWhere).toHaveBeenCalledWith(expect.any(String), { bookletId: 4 });
  });

  it('groups tags in one lookup per page and preserves the total beyond the last page', async () => {
    const { names, units, tags } = setup();
    const booklet = {
      id: 4,
      bookletinfo: { name: 'B' },
      person: {
        id: 6, login: 'L', code: 'C', group: 'G'
      }
    };
    units.getQuery.mockReturnValue('SELECT MIN(unit.id) FROM unit');
    units.getParameters.mockReturnValue({ workspaceId: 7 });
    units.getCount.mockResolvedValue(2);
    units.getMany.mockResolvedValue([1, 2].map(id => createMock<Unit>({
      id,
      name: 'unit',
      alias: 'A',
      booklet,
      responses: [{
        variableid: 'X', status: 0, status_v1: 0, value: '0', code_v1: 0, score_v1: 0
      }]
    })));
    tags.findAllByUnitIds.mockResolvedValue([{
      id: 8, tag: 'Tag', unitId: 2, createdAt: new Date()
    }]);
    await expect(names.findUnitsByName(7, 'unit')).resolves.toMatchObject({
      total: 2, data: [{ tags: [], responses: [{ variableId: 'X', code: 0 }] }, { tags: [{ unitId: 2 }] }]
    });
    await expect(names.findUnitsByName(7, 'unit', { page: 2, limit: 2 })).resolves.toEqual({ data: [], total: 2 });
    expect(tags.findAllByUnitIds).toHaveBeenCalledTimes(1);
    expect(tags.findAllByUnitIds).toHaveBeenCalledWith(7, [1, 2]);
  });

  it('omits excluded units when searching by booklet', async () => {
    const { names, booklets } = setup();
    booklets.getCount.mockResolvedValue(1);
    booklets.getMany.mockResolvedValue([createMock<Booklet>({
      id: 4,
      bookletinfo: { name: 'B' },
      person: {
        id: 6, login: 'L', code: 'C', group: 'G'
      },
      units: [{ id: 1, name: 'hidden' }, { id: 2, name: 'visible', alias: 'V' }]
    })]);
    await expect(names.findBookletsByName(7, 'B')).resolves.toMatchObject({
      total: 1, data: [{ bookletName: 'B', units: [{ unitId: 2, unitName: 'visible' }] }]
    });
  });
});
