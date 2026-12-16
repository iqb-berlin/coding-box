import 'cypress-axe';
import type { Result } from 'axe-core';
import * as locale from 'axe-core/locales/de.json';
import type * as states from './accessibility-states.json';

// Keep selectors useful in DevTools without copying IDs, attributes or text from test data.
function locationOf(element?: Element): string {
  const steps: string[] = [];
  for (let node = element; node; node = node.parentElement ?? undefined) {
    const siblings = node.parentElement?.children;
    const index = siblings && siblings.length > 1 ? Array.from(siblings).indexOf(node) + 1 : 0;
    steps.unshift(node.localName + (index ? `:nth-child(${index})` : ''));
  }
  return steps.join(' > ');
}

function summarize({ id, impact, help, helpUrl, tags, nodes }: Result) {
  return { id, impact, help, helpUrl, tags, targets: nodes.map(node => locationOf(node.element)) };
}

export function scanAccessibility(state: keyof typeof states): void {
  cy.injectAxe();
  cy.configureAxe({ locale });
  // Read axe's full result so a clean scan and a rule needing manual review stay distinct.
  cy.window().then({ timeout: 20000 }, async win => {
    await win.document.fonts.ready;
    // Avoid measuring transient contrast during the Material dialog's opening transition.
    const dialog = win.document.querySelector('mat-dialog-container');
    if (dialog) {
      await Promise.all(dialog.getAnimations({ subtree: true })
        .filter(animation => animation.playState === 'running' && animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => undefined)));
    }
    const start = win.performance.now();
    const { violations, incomplete, testEngine } = await win.axe.run(win.document, {
      iframes: false,
      rules: { 'frame-tested': { enabled: false } },
      elementRef: true,
      selectors: false,
      resultTypes: ['violations', 'incomplete']
    });
    return {
      state,
      axeVersion: testEngine.version,
      durationMs: Math.round(win.performance.now() - start),
      violations: violations.map(summarize),
      incomplete: incomplete.map(summarize)
    };
  }).then(scan => cy.task('accessibility:record', scan, { log: false }));
}
