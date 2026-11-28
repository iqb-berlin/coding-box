import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createReplayHarness } from './harness.mjs';

const harness = createReplayHarness();
before(() => harness.setup());
after(() => harness.cleanup());

test('rolls back a real PostgreSQL deletion when its audit fails, then commits both together', async () => {
  const result = await harness.verifyAuditRollback();
  assert.equal(result.rollbackVerified, true);
  assert.equal(result.deletionVerified, true);
  assert.ok(result.actorUserId > 0);
});

test('rejects foreign queue mutations and statistics reads while preserving owner results', async () => {
  assert.deepEqual(await harness.verifyJobIsolation(), {
    workspaceAccessVerified: true,
    foreignMutationsRejected: true,
    ownerResultsPreserved: true,
    statisticsReadsIsolated: true,
    ownerDeletionVerified: true
  });
});
