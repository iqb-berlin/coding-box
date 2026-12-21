import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { ExportJobCancelledException } from './exceptions/export-job-cancelled.exception';
import { requireJobId } from './job-queue.util';
import { pendingJobKeys, removePendingJobScript } from './remove-pending-job';

export type ExportCancellationOutcome = 'missing' | 'completed' | 'failed' | 'cancelled' | 'requested' | 'removed' | 'rejected';

// A worker can claim or requeue a job between reads. Choose the action and apply
// it atomically, using the same authorized payload for either queue state.
const cancelExportScript = `
local data = redis.call("HGET", KEYS[1], "data")
if not data or (data ~= ARGV[4] and data ~= ARGV[5]) then return "missing" end
local id = ARGV[1]
if redis.call("ZSCORE", KEYS[8], id) then return "completed" end
if redis.call("ZSCORE", KEYS[9], id) then
  if data == ARGV[5] then return "cancelled" end
  return "failed"
end
if redis.call("LPOS", KEYS[10], id) then
  local published = redis.call("HGET", KEYS[1], "exportPublishedAttempt")
  if published and published == redis.call("HGET", KEYS[1], "ats") then return "completed" end
  if data ~= ARGV[5] then redis.call("HSET", KEYS[1], "data", ARGV[5]) end
  return "requested"
end
${removePendingJobScript}`;

// BullMQ increments attemptsStarted ("ats") on each claim. Bind publication to
// the current attempt so a stalled worker cannot seal a subsequent retry.
const commitPublicationScript = `
local data = redis.call("HGET", KEYS[1], "data")
if not data or redis.call("GET", KEYS[2]) ~= ARGV[1] then return "stale" end
if cjson.decode(data).isCancelled == true then return "cancelled" end
redis.call("HSET", KEYS[1], "exportPublishedAttempt", redis.call("HGET", KEYS[1], "ats"))
return "published"`;

@Injectable()
export class ExportJobCancellation {
  private readonly controllers = new Map<string, AbortController>();

  constructor(@InjectQueue('data-export') private readonly queue: Queue) {}

  createSignal(jobId: string): AbortSignal {
    const controller = new AbortController();
    this.controllers.set(jobId, controller);
    return controller.signal;
  }

  clearSignal(jobId: string): void {
    this.controllers.delete(jobId);
  }

  async commitPublication(job: Job): Promise<void> {
    const id = requireJobId(job);
    if (!job.token) throw new Error(`Missing worker lock token for export job ${id}`);
    const client = await this.queue.getBackend().client;
    const result = await client.runCommand('eval', [
      commitPublicationScript, 2, this.queue.toKey(id), this.queue.toKey(`${id}:lock`), job.token
    ]);
    if (result === 'cancelled') throw new ExportJobCancelledException(id);
    if (result !== 'published') throw new Error(`Cannot publish export job ${id} without its worker lock`);
  }

  async cancel(job: Job<Record<string, unknown>>): Promise<ExportCancellationOutcome> {
    const id = requireJobId(job);
    const client = await this.queue.getBackend().client;
    const { completed, failed, active } = this.queue.keys;
    const keys = [...pendingJobKeys(this.queue, id), this.queue.keys['waiting-children'], completed, failed, active];
    // Keep BullMQ's JSON encoding, including empty arrays and numeric precision.
    const result = await client.runCommand('eval', [
      cancelExportScript, keys.length, ...keys, id, '1', this.queue.toKey(''),
      JSON.stringify(job.data), JSON.stringify({ ...job.data, isCancelled: true })
    ]);
    if (result === 1) return 'removed';
    if (result === 'requested') {
      this.controllers.get(id)?.abort();
      return result;
    }
    if (result === 'completed' || result === 'failed' || result === 'cancelled' || result === 'missing') return result;
    return 'rejected';
  }
}
