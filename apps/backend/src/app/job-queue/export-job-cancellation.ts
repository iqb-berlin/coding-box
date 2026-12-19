import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { requireJobId } from './job-queue.util';

export type ActiveExportCancellationResult = 'missing' | 'completed' | 'failed' | 'cancelled' | 'requested' | 'rejected';

// BullMQ's updateData also writes to finished jobs. Compare the authorized snapshot
// and check the queue state in the same Redis operation as the flag update.
const markActiveExportScript = `
local data = redis.call("HGET", KEYS[1], "data")
if not data or (data ~= ARGV[2] and data ~= ARGV[3]) then return "missing" end
local id = ARGV[1]
if redis.call("ZSCORE", KEYS[2], id) then return "completed" end
if redis.call("ZSCORE", KEYS[3], id) then
  if data == ARGV[3] then return "cancelled" end
  return "failed"
end
if not redis.call("LPOS", KEYS[4], id) then return "rejected" end
if data ~= ARGV[3] then redis.call("HSET", KEYS[1], "data", ARGV[3]) end
return "requested"`;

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

  async markActive(job: Job<Record<string, unknown>>): Promise<ActiveExportCancellationResult> {
    const id = requireJobId(job);
    const client = await this.queue.getBackend().client;
    const { completed, failed, active } = this.queue.keys;
    // Keep BullMQ's JSON encoding, including empty arrays and numeric precision.
    const result = await client.runCommand('eval', [
      markActiveExportScript, 4, this.queue.toKey(id), completed, failed, active,
      id, JSON.stringify(job.data), JSON.stringify({ ...job.data, isCancelled: true })
    ]);
    if (result === 'requested') {
      this.controllers.get(id)?.abort();
      return result;
    }
    if (result === 'completed' || result === 'failed' || result === 'cancelled' || result === 'missing') return result;
    return 'rejected';
  }
}
