import { Queue } from 'bullmq';
import { WorkspaceProcessIndex } from './workspace-process-index';

describe('Workspace process index', () => {
  const progress = (id: string) => [id, ['event', 'progress', 'jobId', 'owned', 'data', '37']];
  const added = ['1-0', ['event', 'added', 'jobId', 'owned']];

  function indexedQueue() {
    const readEvents = jest.fn().mockResolvedValue([added]);
    const readProjection = jest.fn().mockResolvedValue(['{"processOwner":7}', '100']);
    const client = {
      runCommand: async (command: string, args: string[]) => (
        command === 'xrevrange' ? readEvents(args) : readProjection(args)
      )
    };
    const queue = {
      name: 'coding-statistics',
      toKey: (key: string) => key,
      getBackend: () => ({ client: Promise.resolve(client) }),
      getRanges: jest.fn().mockResolvedValue(['owned'])
    };
    const index = new WorkspaceProcessIndex();
    const lookup = () => index.lookup(queue as unknown as Queue, 7, jest.fn());
    return {
      lookup, readEvents, readProjection, getRanges: queue.getRanges
    };
  }

  it.each([
    { reason: 'job replacement', events: [['3-0', ['event', 'added', 'jobId', 'owned']], ['2-0', ['event', 'removed', 'jobId', 'owned']], added] },
    { reason: 'stream gap', events: [progress('3-0')] }
  ])('refreshes the timestamp of a reused ID after a $reason', async ({ events }) => {
    const { lookup, readEvents, readProjection } = indexedQueue();
    expect(await lookup()).toMatchObject([{ id: 'owned', timestamp: 100 }]);
    readEvents.mockResolvedValueOnce(events);
    readProjection.mockResolvedValueOnce(['{"processOwner":7}', '300']);
    expect(await lookup()).toMatchObject([{ id: 'owned', timestamp: 300 }]);
  });

  it('advances over consecutive progress updates without postponing reconciliation', async () => {
    const { lookup, readEvents, getRanges } = indexedQueue();
    const now = jest.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const first = await lookup();
      now.mockReturnValue(59_000);
      readEvents.mockResolvedValueOnce([progress('3-0'), progress('2-0'), added]);
      expect(await lookup()).toEqual(first);
      readEvents.mockResolvedValueOnce([progress('4-0'), progress('3-0')]);
      expect(await lookup()).toEqual(first);
      expect(readEvents).toHaveBeenLastCalledWith(['events', '+', '3-0', 'COUNT', expect.any(Number)]);
      expect(getRanges).toHaveBeenCalledTimes(1);

      now.mockReturnValue(60_000);
      readEvents.mockResolvedValueOnce([progress('4-0')]);
      await lookup();
      expect(getRanges).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    { reason: 'trimmed stream', events: [progress('3-0'), progress('2-0')] },
    { reason: 'removal before progress', events: [progress('3-0'), ['2-0', ['event', 'removed']], added] },
    { reason: 'missing stream', events: [] }
  ])('reconciles membership after a $reason', async ({ events }) => {
    const { lookup, readEvents, getRanges } = indexedQueue();
    await lookup();
    readEvents.mockResolvedValueOnce(events);
    getRanges.mockResolvedValueOnce([]);
    expect(await lookup()).toEqual([]);
    expect(getRanges).toHaveBeenCalledTimes(2);
  });

  it('uses the owner projection for new jobs and reads a legacy payload only once', async () => {
    const ids = [...Array.from({ length: 500 }, (_, i) => String(i)), 'legacy'];
    const runCommand = jest.fn(async (command: string, [id]: string[]) => {
      if (command === 'xrevrange') return [['watermark']];
      if (command === 'hget') return JSON.stringify({ workspaceId: 7 });
      return [id === 'legacy' ? '{}' : '{"processOwner":8}', '100'];
    });
    const queue = {
      name: 'test-results-upload',
      toKey: (id: string) => id,
      getBackend: () => ({ client: Promise.resolve({ runCommand }) }),
      getRanges: jest.fn().mockResolvedValue(ids)
    };
    const index = new WorkspaceProcessIndex();
    const lookup = (workspaceId: number) => index.lookup(queue as unknown as Queue, workspaceId, jest.fn());
    const [owned, foreign] = await Promise.all([lookup(7), lookup(8)]);
    expect(owned).toEqual([expect.objectContaining({ id: 'legacy' })]);
    expect(foreign).toHaveLength(500);
    expect(await lookup(7)).toEqual(owned);
    expect(queue.getRanges).toHaveBeenCalledTimes(1);
    expect(runCommand.mock.calls.filter(([cmd]) => cmd === 'hget')).toEqual([['hget', ['legacy', 'data']]]);
  });
});
