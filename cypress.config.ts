import { defineConfig } from 'cypress';
import { registerCypressReporting } from './scripts/qa/cypress-reporting.cjs';
import { loadAspectPlayer } from './cypress/support/aspect-player-task.cjs';
import { createDeferredResponses } from './cypress/support/deferred-response-task.cjs';

function requireExecutedSpec(on: Cypress.PluginEvents): void {
  on('after:spec', (spec, results) => {
    if (results && results.stats.tests === 0) {
      throw new Error(`Cypress did not execute any tests in ${spec.relative}`);
    }
  });
}

export default defineConfig({
  retries: 0,
  component: {
    // Cypress 15's webpack JIT runner can load a stale bundle before compilation finishes.
    // Compile all component specs up front: https://github.com/cypress-io/cypress/pull/34120
    justInTimeCompile: false,
    setupNodeEvents(on, config) {
      requireExecutedSpec(on);
      registerCypressReporting(on, config, 'component');
      on('task', { 'replay:aspect-player': loadAspectPlayer });
      config.screenshotsFolder = 'cypress/component-screenshots';
      config.videosFolder = 'cypress/component-videos';
      return config;
    },
    devServer: {
      framework: 'angular',
      bundler: 'webpack',
      options: {
        projectConfig: {
          root: '',
          sourceRoot: 'apps/frontend/src',
          buildOptions: {
            outputPath: 'dist/apps/frontend',
            index: 'apps/frontend/src/index.html',
            main: 'apps/frontend/src/main.ts',
            polyfills: [],
            tsConfig: 'apps/frontend/tsconfig.app.json',
            inlineStyleLanguage: 'scss',
            assets: ['apps/frontend/src/assets'],
            styles: [
              './node_modules/@angular/material/prebuilt-themes/purple-green.css',
              'apps/frontend/src/styles.scss'
            ],
            scripts: []
          }
        }
      }
    },
    specPattern: 'cypress/component/**/*.cy.ts',
    supportFile: 'cypress/support/component.ts'
  },
  e2e: {
    experimentalMemoryManagement: true,
    setupNodeEvents(on, config) {
      requireExecutedSpec(on);
      // Leave space for the largest regression viewport in headless captures.
      on('before:browser:launch', (browser, options) => {
        if (browser.isHeadless && browser.name === 'electron') {
          options.preferences.width = 1500;
          options.preferences.height = 1150;
        } else if (browser.isHeadless && browser.family === 'chromium') {
          options.args.push('--window-size=1500,1150');
        }
        return options;
      });
      const responses = createDeferredResponses();
      on('task', {
        'deferred:create': responses.create,
        'deferred:release': responses.release,
        'deferred:reset': responses.reset
      });
      registerCypressReporting(on, config, 'browser', responses.reset);
    },
    baseUrl: 'http://localhost:4200',
    specPattern: ['cypress/e2e/**/*.cy.ts', 'cypress/zoneless/**/*.cy.ts'],
    // Live suites need the disposable backend and tasks in cypress.replay.config.ts.
    excludeSpecPattern: 'cypress/e2e/*-live.cy.ts',
    supportFile: 'cypress/support/e2e.ts'
  }
});
