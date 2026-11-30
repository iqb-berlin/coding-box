import { EntityManager } from 'typeorm';
import { PersonPersistenceService } from './person-persistence.service';
import { Person } from '../shared';
import Persons from '../../entities/persons.entity';
import { Booklet } from '../../entities/booklet.entity';
import { Unit } from '../../entities/unit.entity';
import { UnitLastState } from '../../entities/unitLastState.entity';
import { BookletInfo } from '../../entities/bookletInfo.entity';
import { ResponseEntity } from '../../entities/response.entity';
import { ChunkEntity } from '../../entities/chunk.entity';
import { BookletLog } from '../../entities/bookletLog.entity';
import { Session } from '../../entities/session.entity';
import { UnitLog } from '../../entities/unitLog.entity';
import { JournalEntry } from '../../entities/journal-entry.entity';

describe('Import batch audit atomicity', () => {
  function fixture(options: { failAudit?: boolean; failResponseSave?: boolean; failLogSave?: boolean } = {}) {
    const person: Person = {
      workspace_id: 3,
      group: 'g',
      login: 'l',
      code: 'c',
      booklets: [{
        id: 'B',
        sessions: [],
        logs: [{ ts: '100', key: 'k', parameter: 'new-log' }],
        units: [{
          id: 'U',
          alias: 'U',
          chunks: [],
          laststate: [],
          logs: [],
          subforms: [{
            id: 's', responses: [{ id: 'v', status: 'VALUE_CHANGED', value: 'new-answer' }]
          }]
        }]
      }]
    };
    let committed = { responses: ['old-answer'], logs: ['old-log'], events: [] as JournalEntry[] };
    let pending = structuredClone(committed);
    let depth = 0;
    const repositories = new Map<unknown, unknown>();
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      getRepository: entity => repositories.get(entity),
      transaction: async (isolationOrCallback, maybeCallback) => {
        const callback = maybeCallback ?? isolationOrCallback;
        const snapshot = structuredClone(pending);
        depth += 1;
        try {
          const result = await callback(manager);
          if (depth === 1) committed = structuredClone(pending);
          return result;
        } catch (error) {
          pending = snapshot;
          throw error;
        } finally {
          depth -= 1;
        }
      }
    } as unknown as EntityManager;
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{ ...person, id: 1 }])
    };
    repositories.set(Persons, {
      manager,
      upsert: jest.fn(),
      createQueryBuilder: () => queryBuilder,
      find: async () => [{ ...person, id: 1 }],
      findOne: async () => ({ ...person, id: 1 })
    });
    repositories.set(Booklet, { findOne: async () => ({ id: 2, personid: 1, infoid: 4 }) });
    repositories.set(BookletInfo, { findOne: async () => ({ id: 4, name: 'B' }) });
    const unit = {
      id: 5, bookletid: 2, name: 'U', alias: 'U'
    };
    const lockUnits = jest.fn().mockResolvedValue([unit]);
    repositories.set(Unit, { manager, findOne: async () => unit, query: lockUnits });
    repositories.set(UnitLastState, { find: async () => [] });
    const chunks = {
      delete: jest.fn().mockResolvedValue({ affected: 0 }),
      insert: jest.fn()
    };
    repositories.set(ChunkEntity, chunks);
    const deleteQuery = {
      delete: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: async () => {
        const raw = pending.responses.map(() => ({ v1: true, v2: false, v3: false }));
        pending.responses = [];
        return { affected: raw.length, raw };
      }
    };
    repositories.set(ResponseEntity, {
      createQueryBuilder: () => deleteQuery,
      save: async (entries: Array<{ value: string }>) => {
        if (options.failResponseSave) throw new Error('response transformation failed');
        pending.responses.push(...entries.map(entry => entry.value));
        return entries.map((entry, index) => ({ ...entry, id: 100 + index }));
      }
    });
    repositories.set(BookletLog, {
      count: async () => pending.logs.length,
      delete: async () => { pending.logs = []; },
      save: async (entries: Array<{ parameter: string }>) => {
        if (options.failLogSave) throw new Error('log transformation failed');
        pending.logs.push(...entries.map(entry => entry.parameter));
      }
    });
    repositories.set(Session, { delete: jest.fn() });
    const unitLogQuery = jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawMany: async () => [],
      insert: jest.fn().mockReturnThis(),
      values: (entries: Array<{ parameter: string }>) => ({
        updateEntity: () => ({
          execute: async () => { pending.logs.push(...entries.map(entry => entry.parameter)); }
        })
      })
    }));
    repositories.set(UnitLog, { createQueryBuilder: unitLogQuery });
    repositories.set(JournalEntry, {
      create: entry => entry,
      save: async (entry: JournalEntry) => {
        if (options.failAudit) throw new Error('audit unavailable');
        pending.events.push(entry);
        return entry;
      }
    });
    const entities = [Persons, Booklet, Unit, UnitLastState, BookletInfo, ResponseEntity, ChunkEntity, BookletLog, Session, UnitLog];
    const service = new PersonPersistenceService(...entities.map(entity => repositories.get(entity)) as ConstructorParameters<typeof PersonPersistenceService>);
    return {
      service, person, chunks, lockUnits, unitLogQuery, state: () => committed
    };
  }

  const audit = {
    workspaceId: 3, actorUserId: 7, actorType: 'job' as const, jobId: 'upload-1', source: 'upload' as const
  };

  it('retains the coding versions removed by a committed replacement', async () => {
    const f = fixture();
    const result = await f.service.processPersonBooklets([f.person], 3, 'replace', 'person', [], audit);
    expect(result.replacedCoding).toEqual([{ unitId: 5, version: 'v1' }]);
  });

  it('reports and audits a replaced chunk when the reimport contains no responses', async () => {
    const f = fixture();
    const unit = f.person.booklets[0].units[0];
    unit.subforms[0].responses = [];
    unit.chunks = [{
      id: 'new', type: 'demo', ts: 2, variables: []
    }];
    f.chunks.delete.mockResolvedValue({ affected: 1 });

    const result = await f.service.processPersonBooklets([f.person], 3, 'replace', 'person', [], audit);

    expect(f.chunks.delete).toHaveBeenCalledWith({ unitid: 5 });
    expect(f.chunks.insert).toHaveBeenCalledWith([{
      unitid: 5, key: 'new', type: 'demo', ts: 2, variables: ''
    }]);
    expect(f.state().responses).toEqual(['old-answer']);
    expect(result).toMatchObject({ changedUnitIds: [5], savedResponseCount: 0, deletedResponseCount: 0 });
    expect(f.state().events[0].details).toMatchObject({ changedUnitCount: 1, savedResponses: 0, deletedResponses: 0 });
  });

  it.each([0, 2])('audits a reimport without incoming chunks when %i old chunks are deleted', async deletedChunks => {
    const f = fixture();
    f.person.booklets[0].units[0].subforms[0].responses = [];
    f.chunks.delete.mockResolvedValue({ affected: deletedChunks });

    const result = await f.service.processPersonBooklets([f.person], 3, 'replace', 'person', [], audit);

    expect(result.changedUnitIds).toEqual(deletedChunks ? [5] : []);
    expect(f.state().events[0].details).toMatchObject({ changedUnitCount: deletedChunks ? 1 : 0 });
  });

  it('rolls back replacement deletions and inserts when the batch audit fails', async () => {
    const f = fixture({ failAudit: true });
    await expect(f.service.processPersonBooklets([f.person], 3, 'replace', 'person', [], audit)).rejects.toThrow('audit unavailable');
    expect(f.state()).toEqual({ responses: ['old-answer'], logs: ['old-log'], events: [] });
  });

  it('rolls back a replacement when response persistence fails before a database query', async () => {
    const f = fixture({ failResponseSave: true });
    await expect(f.service.processPersonBooklets([f.person], 3, 'replace', 'person', [], audit))
      .rejects.toThrow('response transformation failed');
    expect(f.state()).toEqual({ responses: ['old-answer'], logs: ['old-log'], events: [] });
  });

  it('waits for concurrent unit writes before rolling back a failed batch', async () => {
    let releaseChunks!: () => void;
    let chunksStarted!: () => void;
    const pendingChunks = new Promise<void>(resolve => { releaseChunks = resolve; });
    const started = new Promise<void>(resolve => { chunksStarted = resolve; });
    const stateWrite = jest.spyOn(PersonPersistenceService.prototype, 'saveUnitLastState')
      .mockRejectedValueOnce(new Error('last state failed'));
    const chunkWrite = jest.spyOn(PersonPersistenceService.prototype, 'processChunks')
      .mockImplementationOnce(() => { chunksStarted(); return pendingChunks.then(() => false); });
    const f = fixture();
    let finished = false;
    const result = f.service.processPersonBooklets([f.person], 3, 'replace', 'person', [], audit)
      .finally(() => { finished = true; });
    const rejected = expect(result).rejects.toThrow('last state failed');
    try {
      await started;
      await new Promise(resolve => { setImmediate(resolve); });
      expect(finished).toBe(false);
    } finally {
      releaseChunks();
      try {
        await rejected;
      } finally {
        stateWrite.mockRestore();
        chunkWrite.mockRestore();
      }
    }
    expect(f.state()).toEqual({ responses: ['old-answer'], logs: ['old-log'], events: [] });
  });

  it('commits replacement data together with a sanitized trusted event', async () => {
    const f = fixture();
    expect(await f.service.processPersonBooklets([f.person], 3, 'replace', 'person', [], audit)).toMatchObject({ savedResponseCount: 1, deletedResponseCount: 1 });
    expect(f.state().responses).toEqual(['new-answer']);
    expect(f.state().events).toEqual([expect.objectContaining({
      workspaceId: 3,
      actorUserId: 7,
      jobId: 'upload-1',
      eventType: 'TEST_RESULTS_IMPORTED',
      details: expect.objectContaining({ phase: 'responses', savedResponses: 1, deletedResponses: 1 })
    })]);
    expect(JSON.stringify(f.state().events)).not.toContain('new-answer');
  });

  it('rolls back overwritten logs when the batch audit fails', async () => {
    const f = fixture({ failAudit: true });
    await expect(f.service.processPersonLogs([f.person], [], [], true, audit)).rejects.toThrow('audit unavailable');
    expect(f.state().logs).toEqual(['old-log']);
    expect(f.state().events).toEqual([]);
  });

  it('rolls back overwritten logs when log persistence fails before a database query', async () => {
    const f = fixture({ failLogSave: true });
    await expect(f.service.processPersonLogs([f.person], [], [], true, audit))
      .rejects.toThrow('log transformation failed');
    expect(f.state()).toEqual({ responses: ['old-answer'], logs: ['old-log'], events: [] });
  });

  it('commits booklet-only logs with their batch event without querying units or unit logs', async () => {
    const f = fixture();
    expect(await f.service.processPersonLogs([f.person], [], [], true, audit)).toMatchObject({ success: true, totalLogsSaved: 1 });
    expect(f.lockUnits).not.toHaveBeenCalled();
    expect(f.unitLogQuery).not.toHaveBeenCalled();
    expect(f.state().logs).toEqual(['new-log']);
    expect(f.state().events).toEqual([expect.objectContaining({ details: expect.objectContaining({ phase: 'logs', savedLogs: 1 }) })]);
  });

  it('includes both booklet and unit log counts in the audit', async () => {
    const f = fixture();
    f.person.booklets[0].units[0].logs.push({ ts: '101', key: 'u', parameter: 'unit-log' });
    expect(await f.service.processPersonLogs([f.person], [], [], true, audit)).toMatchObject({ success: true, totalLogsSaved: 2 });
    expect(f.state().logs).toEqual(['new-log', 'unit-log']);
    expect(f.state().events).toEqual([expect.objectContaining({ details: expect.objectContaining({ savedLogs: 2 }) })]);
  });
});
