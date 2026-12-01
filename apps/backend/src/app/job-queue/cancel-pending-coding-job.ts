import { ConflictException, NotFoundException } from '@nestjs/common';
import { Queue } from 'bullmq';
// eslint-disable-next-line import/extensions -- Node ESM requires the complete external subpath in the production bundle.
import { removeJob } from 'bullmq/dist/cjs/scripts/index.js';

// BullMQ ships its expanded Redis scripts separately from its public classes.
// Reuse its removal implementation for events, indices and job data cleanup.
const removePendingJob = `
local isJobHash = redis.call("TYPE", KEYS[1]).ok == "hash"
local raw = isJobHash and redis.call("HGET", KEYS[1], "data")
local data = raw and cjson.decode(raw)
if type(data) ~= "table" or tonumber(data.workspaceId) ~= tonumber(ARGV[4]) then
  return "not-found"
end
local id = ARGV[1]
if not (redis.call("ZSCORE", KEYS[3], id) or redis.call("ZSCORE", KEYS[4], id)
    or redis.call("LPOS", KEYS[5], id) or redis.call("LPOS", KEYS[6], id)) then
  return "conflict"
end
${removeJob.content}`;

/** Check ownership and pending state in the same Redis operation that removes the job. */
export async function cancelPendingCodingJob(queue: Queue, jobId: string, workspaceId: number): Promise<void> {
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1) throw new NotFoundException('Job not found');
  const client = await queue.getBackend().client;
  const keys = [
    queue.toKey(jobId), queue.keys.repeat,
    queue.keys.prioritized, queue.keys.delayed, queue.keys.wait, queue.keys.paused
  ];
  const result = await client.runCommand('eval', [
    removePendingJob, keys.length, ...keys, jobId, '1', queue.toKey(''), workspaceId
  ]);
  if (result === 'not-found') throw new NotFoundException(`Job with ID ${jobId} not found`);
  if (result === 'conflict' || result === 0) throw new ConflictException(`Job with ID ${jobId} is no longer waiting and cannot be cancelled`);
  if (result !== 1) throw new Error(`Failed to cancel coding job ${jobId} (queue result ${result})`);
}
