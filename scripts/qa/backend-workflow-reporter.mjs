import path from 'node:path';
import { buildReport, writeSuiteReport, sourceMetadata } from './cypress-reporting.cjs';

// Native node:test also emits failures for a crashed worker or a failed fixture hook.
export default async function* reportBackendWorkflows(events) {
  const tests = [];
  let duration = 0;
  let suiteFailed = false;
  for await (const { type, data } of events) {
    if (type === 'test:summary' && !data.file) {
      duration = data.duration_ms;
      suiteFailed = !data.success;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const state = data.skip || data.todo ? 'skipped' : type === 'test:pass' ? 'passed' : 'failed';
    tests.push({ title: [data.name], state, duration: data.details.duration_ms });
    yield `${state}: ${data.name}\n`;
    if (type === 'test:fail') yield `${data.details.error?.cause?.message || data.details.error?.message}\n`;
  }
  const root = process.cwd();
  const spec = 'scripts/e2e/replay/backend-workflows.integration.mjs';
  const report = buildReport('backend-live', {
    totalDuration: duration, totalFailed: suiteFailed ? 1 : 0,
    runs: [{ spec: { relative: spec }, tests }]
  }, sourceMetadata(root));
  writeSuiteReport(path.join(root, 'coverage/cypress/backend-live'), report);
}
