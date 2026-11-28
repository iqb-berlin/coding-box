import { readFileSync } from 'node:fs';

export function readExternalFixture(target, file = process.env.KODIERBOX_EXTERNAL_FIXTURE) {
  const fields = {
    testcenter: ['url', 'username', 'password', 'workspace', 'group', 'unit', 'variable', 'value'],
    'content-pool': ['url', 'applicationToken', 'acpId', 'filename', 'sha256']
  };
  if (!Object.hasOwn(fields, target)) throw new Error('Choose testcenter or content-pool.');
  if (!file) throw new Error('Set KODIERBOX_EXTERNAL_FIXTURE to the external reference fixture JSON file.');
  const fixture = JSON.parse(readFileSync(file, 'utf8'))[target];
  for (const key of fields[target]) {
    if (typeof fixture?.[key] !== 'string' || !fixture[key].trim()) throw new Error(`Missing ${target} fixture field: ${key}`);
  }
  const url = new URL(fixture.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Use an HTTP(S) instance URL without credentials, query or fragment.');
  if (target === 'content-pool' && !/^[a-f0-9]{64}$/.test(fixture.sha256)) throw new Error('Invalid reference SHA-256.');
  return fixture;
}
