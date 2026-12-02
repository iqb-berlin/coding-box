import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { addCodingResetPreviewJob } from './coding-reset-preview-queue.util';

const databaseUrl = process.env.RESET_PREVIEW_TEST_DATABASE_URL;
const redisHost = process.env.BULLMQ_TEST_REDIS_HOST;
const redisPort = Number(process.env.BULLMQ_TEST_REDIS_PORT);
const integration = databaseUrl && redisHost && redisPort ? describe : describe.skip;

integration('reset preview admission across producers', () => {
  let db: DataSource;
  let queue: Queue;
  const submit = (workspaceId: number, version: 'v1' | 'v2' = 'v1') => addCodingResetPreviewJob(
    queue, { workspaceId, scope: { version, unitFilters: [], variableFilters: [] } }, db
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

  it('reuses one job for simultaneous equivalent requests and enforces the global cap', async () => {
    const jobs = await Promise.all(Array.from({ length: 8 }, () => submit(1)));
    expect(new Set(jobs.map(job => job.id)).size).toBe(1);
    await expect(submit(1, 'v2')).rejects.toThrow('already running');
    const starts = await Promise.allSettled(Array.from({ length: 22 }, (_, i) => submit(i + 2)));
    expect(starts.filter(result => result.status === 'fulfilled')).toHaveLength(19);
    expect(await queue.getWaitingCount()).toBe(20);
  });
});
