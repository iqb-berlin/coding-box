import { Queue } from 'bullmq';
// eslint-disable-next-line import/extensions -- Node ESM requires the complete external subpath in the production bundle.
import { removeJob } from 'bullmq/dist/cjs/scripts/index.js';

// BullMQ ships its expanded Redis scripts separately from its public classes.
// Reuse its removal implementation for events, indices and job data cleanup.
const removePendingJobScript = `
local isJobHash = redis.call("TYPE", KEYS[1]).ok == "hash"
local raw = isJobHash and redis.call("HGET", KEYS[1], "data")
local data = raw and cjson.decode(raw)
if type(data) ~= "table" or tonumber(data.workspaceId) ~= tonumber(ARGV[4]) then
  return "not-found"
end
local exportType = ARGV[5]
if exportType and data.exportType ~= exportType then
  return "not-found"
end
local id = ARGV[1]
if not (redis.call("ZSCORE", KEYS[3], id) or redis.call("ZSCORE", KEYS[4], id)
    or redis.call("LPOS", KEYS[5], id) or redis.call("LPOS", KEYS[6], id)
    or (exportType and redis.call("ZSCORE", KEYS[7], id))) then
  return "conflict"
end
${removeJob.content}`;

/** BullMQ also removes finished jobs. Check ownership and pending state atomically with removal. */
export async function removePendingJob(
  queue: Queue, jobId: string, workspaceId: number, exportType?: string
): Promise<'removed' | 'missing' | 'conflict'> {
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1) return 'missing';
  const client = await queue.getBackend().client;
  const keys = [
    queue.toKey(jobId), queue.keys.repeat,
    queue.keys.prioritized, queue.keys.delayed, queue.keys.wait, queue.keys.paused,
    queue.keys['waiting-children']
  ];
  const result = await client.runCommand('eval', [
    removePendingJobScript, keys.length, ...keys, jobId, '1', queue.toKey(''), workspaceId,
    ...(exportType === undefined ? [] : [exportType])
  ]);
  if (result === 'not-found') return 'missing';
  if (result === 'conflict' || result === 0) return 'conflict';
  if (result !== 1) throw new Error(`Failed to remove pending job ${jobId} (queue result ${result})`);
  return 'removed';
}
