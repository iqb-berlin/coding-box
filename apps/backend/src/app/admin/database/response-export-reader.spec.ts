import { setImmediate as nextTurn } from 'node:timers/promises';
import { DataSource, EntityManager } from 'typeorm';
import { withPostgresLockSession } from '../../database/services/shared/postgres-lock-session.util';
import { readResponses, withResponseReaders } from './response-export-reader';

jest.mock('../../database/services/shared/postgres-lock-session.util');

describe('response export readers', () => {
  const source = {} as DataSource;
  const lease = jest.mocked(withPostgresLockSession);
  const reader = (query: jest.Mock) => ({ query } as unknown as EntityManager);
  const snapshotOwner = (snapshot: string) => reader(jest.fn(async (sql: string) => (
    sql.includes('has_function_privilege') ? [{ allowed: true }] : [{ snapshot }]
  )));
  const owner = snapshotOwner('00000003-0000001B-1');

  beforeEach(() => {
    lease.mockReset();
    lease.mockImplementation(async (_, use) => use({
      manager: {
        transaction: async (_level: string, run: (manager: EntityManager) => Promise<void>) => run(reader(jest.fn()))
      }
    } as Parameters<typeof use>[0]));
  });

  it('interleaves batches and restores cursor order regardless of query order', async () => {
    const first = jest.fn().mockResolvedValue([{ id: 5 }, { id: 1 }]);
    const second = jest.fn().mockResolvedValue([{ id: 2 }]);
    const keys = [{ id: 1 }, { id: 2 }, { id: 5 }];
    await expect(readResponses([reader(first), reader(second)], keys)).resolves.toEqual(keys);
    expect(first).toHaveBeenCalledWith(expect.any(String), [[1, 5]]);
    expect(second).toHaveBeenCalledWith(expect.any(String), [[2]]);
  });

  it('rejects incomplete results and skips idle readers', async () => {
    const idle = jest.fn();
    await expect(readResponses([reader(jest.fn().mockResolvedValue([])), reader(idle)], [{ id: 3 }]))
      .rejects.toThrow('Incomplete response export');
    expect(idle).not.toHaveBeenCalled();
  });

  it('waits for outstanding reads before propagating an error', async () => {
    const events: string[] = [];
    const slow = reader(jest.fn(async () => {
      await nextTurn();
      events.push('finished');
      return [];
    }));
    const failed = reader(jest.fn().mockRejectedValue(new Error('read failed')));
    await expect(readResponses([failed, slow], [{ id: 1 }, { id: 2 }])).rejects.toThrow('read failed');
    expect(events).toEqual(['finished']);
  });

  it('does not attempt snapshot export without permission', async () => {
    const query = jest.fn().mockResolvedValue([{ allowed: false }]);
    const restricted = reader(query);
    const copy = jest.fn();
    await withResponseReaders(source, restricted, copy);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('has_function_privilege'));
    expect(lease).not.toHaveBeenCalled();
    expect(copy).toHaveBeenCalledWith([restricted]);
  });

  it('uses the original cursor once if an extra connection is unavailable', async () => {
    lease.mockRejectedValueOnce(new Error('no connections'));
    const copy = jest.fn();
    await withResponseReaders(source, owner, copy);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith([owner]);
  });

  it('never retries after copying has started', async () => {
    const copy = jest.fn().mockRejectedValue(new Error('copy failed'));
    await expect(withResponseReaders(source, owner, copy)).rejects.toThrow('copy failed');
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy.mock.calls[0][0]).toHaveLength(4);
  });

  it('rejects malformed snapshot literals before opening connections', async () => {
    const invalid = snapshotOwner("bad'identifier");
    await expect(withResponseReaders(source, invalid, jest.fn())).rejects.toThrow('Invalid PostgreSQL snapshot');
    expect(lease).not.toHaveBeenCalled();
  });
});
