import { Queue } from 'bullmq';
// eslint-disable-next-line import/extensions -- Node ESM requires the complete external subpath in the production bundle.
import { removeJob } from 'bullmq/dist/cjs/scripts/index.js';

export function pendingJobKeys(queue: Queue, jobId: string): string[] {
  return [
    queue.toKey(jobId), queue.keys.repeat,
    queue.keys.prioritized, queue.keys.delayed, queue.keys.wait, queue.keys.paused
  ];
}

// Append after the caller's ownership check. Only exports supply a waiting-children
// key at KEYS[7]. BullMQ handles events, indices and job data cleanup.
export const removePendingJobScript = `
local id = ARGV[1]
if not (redis.call("ZSCORE", KEYS[3], id) or redis.call("ZSCORE", KEYS[4], id)
    or redis.call("LPOS", KEYS[5], id) or redis.call("LPOS", KEYS[6], id)
    or (KEYS[7] and redis.call("ZSCORE", KEYS[7], id))) then
  return "conflict"
end
${removeJob.content}`;

const removeWorkspaceJobScript = `
local isJobHash = redis.call("TYPE", KEYS[1]).ok == "hash"
local raw = isJobHash and redis.call("HGET", KEYS[1], "data")
local data = raw and cjson.decode(raw)
if type(data) ~= "table" or tonumber(data.workspaceId) ~= tonumber(ARGV[4]) then
  return "not-found"
end
${removePendingJobScript}`;

/** BullMQ also removes finished jobs. Check ownership and pending state atomically with removal. */
export async function removePendingJob(
  queue: Queue, jobId: string, workspaceId: number
): Promise<'removed' | 'missing' | 'conflict'> {
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1) return 'missing';
  const client = await queue.getBackend().client;
  const keys = pendingJobKeys(queue, jobId);
  const result = await client.runCommand('eval', [
    removeWorkspaceJobScript, keys.length, ...keys, jobId, '1', queue.toKey(''), workspaceId
  ]);
  if (result === 'not-found') return 'missing';
  if (result === 'conflict' || result === 0) return 'conflict';
  if (result !== 1) throw new Error(`Failed to remove pending job ${jobId} (queue result ${result})`);
  return 'removed';
}
