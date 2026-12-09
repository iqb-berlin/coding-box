import { EntityManager } from 'typeorm';
import { readResponses } from './response-export-reader';

describe('response export reader', () => {
  const reader = (query: jest.Mock) => ({ query } as unknown as EntityManager);

  it('uses one query per batch and restores cursor order', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 5 }, { id: 1 }, { id: 2 }]);
    const keys = [{ id: 1 }, { id: 2 }, { id: 5 }];
    await expect(readResponses(reader(query), keys)).resolves.toEqual(keys);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.any(String), [[1, 2, 5]]);
  });

  it('skips empty batches and rejects incomplete results and failed reads', async () => {
    const query = jest.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('read failed'));
    await expect(readResponses(reader(query), [])).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
    await expect(readResponses(reader(query), [{ id: 3 }])).rejects.toThrow('Incomplete response export');
    await expect(readResponses(reader(query), [{ id: 3 }])).rejects.toThrow('read failed');
  });
});
