import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { addCodingResetPreviewJob } from './coding-reset-preview-queue.util';
import { requireJobId } from './job-queue.util';

const databaseUrl = process.env.RESET_PREVIEW_TEST_DATABASE_URL;
const redisHost = process.env.BULLMQ_TEST_REDIS_HOST;
const redisPort = Number(process.env.BULLMQ_TEST_REDIS_PORT);
const integration = databaseUrl && redisHost && redisPort ? describe : describe.skip;

integration('reset preview admission across producers', () => {
  let db: DataSource;
  let queue: Queue;
  const submit = (workspaceId: number, version: 'v1' | 'v2' = 'v1') => addCodingResetPreviewJob(
    db, queue, { workspaceId, scope: { version, unitFilters: [], variableFilters: [] } }
  );

  beforeAll(async () => {
    db = await new DataSource({ type: 'postgres', url: databaseUrl }).initialize();
    queue = new Queue(`reset-preview-${randomUUID()}`, { connection: { host: redisHost, port: redisPort } });
  });
  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await db.destroy();
  });

  it('rejects new previews while the queue is paused', async () => {
    await queue.pause();
    try {
      await expect(submit(1)).rejects.toThrow('temporarily paused');
    } finally {
      await queue.resume();
    }
  });

  it('reuses equivalent requests, replaces a changed scope and enforces the global cap', async () => {
    const jobs = await Promise.all(Array.from({ length: 8 }, () => submit(1)));
    const firstJobId = requireJobId(jobs[0]);
    expect(new Set(jobs.map(job => job.id))).toEqual(new Set([firstJobId]));
    const replacement = await submit(1, 'v2');
    expect(replacement.id).not.toBe(firstJobId);
    await expect(queue.getJob(firstJobId)).resolves.toBeUndefined();
    const starts = await Promise.allSettled(Array.from({ length: 22 }, (_, i) => submit(i + 2)));
    expect(starts.filter(result => result.status === 'fulfilled')).toHaveLength(19);
    expect(await queue.getWaitingCount()).toBe(20);
  });
});
