import { Queue } from 'bullmq';
import { jobWorkspaceId } from './job-queue.util';

export type ProcessPointer = {
  id: string;
  queueName: string;
  timestamp: number;
};

type Entry = ProcessPointer & { owner?: number };

interface QueueIndex {
  cursor?: string;
  entries: Map<string, Entry>;
  byOwner: Map<number, ProcessPointer[]>;
  builtAt: number;
}

// Include the previous event so trimming or a burst beyond the limit forces reconciliation.
const MAX_PROGRESS_EVENTS = 256;

function isProgressEvent(fields: string[]): boolean {
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i] === 'event') return fields[i + 1] === 'progress';
  }
  return false;
}

// Queue IDs, timestamps and owners are immutable. Never retain payloads, results
// or state. For validation jobs the owner key is the authoritative task ID.
export class WorkspaceProcessIndex {
  private readonly indexes = new WeakMap<Queue, QueueIndex>();
  private readonly pending = new WeakMap<Queue, Promise<QueueIndex>>();

  async lookup(queue: Queue, workspaceId: number, taskIds: () => Promise<number[]>): Promise<ProcessPointer[]> {
    let refresh = this.pending.get(queue);
    if (!refresh) {
      refresh = this.refresh(queue).finally(() => this.pending.delete(queue));
      this.pending.set(queue, refresh);
    }
    const { byOwner } = await refresh;
    if (queue.name !== 'validation-task') return byOwner.get(workspaceId) ?? [];
    if (!byOwner.size) return [];
    return (await taskIds()).flatMap(id => byOwner.get(id) ?? []);
  }

  private async refresh(queue: Queue): Promise<QueueIndex> {
    const client = await queue.getBackend().client;
    const previous = this.indexes.get(queue);
    const anchor = previous && Date.now() - previous.builtAt < 60_000 ? previous.cursor : undefined;
    // Read the watermark before reconciliation. Only skip an ID scan when the
    // entire interval since the last lookup consists of progress updates.
    const events = await client.runCommand('xrevrange', [
      queue.toKey('events'), '+', anchor ?? '-', 'COUNT', anchor ? MAX_PROGRESS_EVENTS + 1 : 1
    ]) as [string, string[]][];
    const cursor = events[0]?.[0];
    if (previous && anchor && events[events.length - 1]?.[0] === anchor &&
        events.slice(0, -1).every(([, fields]) => isProgressEvent(fields))) {
      // Progress is read from the live job on the requested page. Keep the original rebuild deadline.
      previous.cursor = cursor;
      return previous;
    }

    const ids = await queue.getRanges(['active', 'waiting', 'prioritized', 'delayed', 'completed', 'failed'], 0, -1);
    const entries = new Map<string, Entry>();
    const byOwner = new Map<number, ProcessPointer[]>();
    const batchSize = queue.name === 'test-results-upload' ? 1 : 25;
    const missing = ids.filter(id => !previous?.entries.has(id));
    for (let i = 0; i < missing.length; i += batchSize) {
      await Promise.all(missing.slice(i, i + batchSize).map(async id => {
        const [opts, timestamp] = await client.runCommand('hmget', [queue.toKey(id), 'opts', 'timestamp']) as [string | null, string];
        if (!opts) return;
        const projected = JSON.parse(opts).processOwner;
        let owner = projected === undefined ? undefined : Number(projected);
        if (owner === undefined) {
          // Existing jobs lack the projection. Read each legacy input only once.
          const raw = await client.runCommand('hget', [queue.toKey(id), 'data']) as string | null;
          if (!raw) return;
          const data = JSON.parse(raw);
          owner = jobWorkspaceId({ data });
          if (queue.name === 'validation-task') owner = Number(data?.taskId);
          if (queue.name === 'database-export' && data?.scope !== 'workspace') owner = undefined;
        }
        entries.set(id, {
          id, queueName: queue.name, timestamp: Number(timestamp), owner
        });
      }));
    }
    for (const id of ids) {
      const entry = previous?.entries.get(id) ?? entries.get(id);
      if (!entry) continue;
      entries.set(id, entry);
      if (!entry.owner) continue;
      const bucket = byOwner.get(entry.owner) ?? [];
      bucket.push(entry);
      byOwner.set(entry.owner, bucket);
    }
    const index = {
      cursor, entries, byOwner, builtAt: Date.now()
    };
    this.indexes.set(queue, index);
    return index;
  }
}
