import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readExternalFixture } from './external-fixture.mjs';

test('an external run needs only its own reference and validates it before starting the stack', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'external-import-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'reference.json');
  const pool = { url: 'https://pool.example.org', acpId: 'test', filename: 'reference.xml',
    applicationToken: 'fixture-token', sha256: 'a'.repeat(64) };
  const write = reference => writeFileSync(file, JSON.stringify({ 'content-pool': reference }));
  write(pool);
  assert.deepEqual(readExternalFixture('content-pool', file), pool);
  assert.throws(() => readExternalFixture('testcenter', file), /Missing testcenter fixture field/);
  write({ ...pool, sha256: 'invalid' });
  assert.throws(() => readExternalFixture('content-pool', file), /SHA-256/);
});
