import { defineConfig } from 'cypress';
import { createReplayHarness } from './scripts/e2e/replay/harness.mjs';
import { registerCypressReporting } from './scripts/qa/cypress-reporting.cjs';

const target = process.env.REPLAY_E2E_EXTERNAL;
if (target !== 'testcenter' && target !== 'content-pool') throw new Error('Select an external reference test.');
export default defineConfig({
  video: false,
  screenshotOnRunFailure: false,
  retries: 0,
  defaultCommandTimeout: 30_000,
  responseTimeout: 120_000,
  e2e: {
    baseUrl: process.env.REPLAY_E2E_BASE_URL,
    specPattern: `cypress/external/${target}.cy.ts`,
    supportFile: 'cypress/support/replay-e2e.ts',
    setupNodeEvents(on, config) {
      const harness = createReplayHarness();
      on('task', {
        'external:setup': () => harness.setup(),
        'external:reference': () => harness.prepareExternal(target)
      });
      registerCypressReporting(on, config, `external-${target}`, () => harness.cleanup());
    }
  }
});
