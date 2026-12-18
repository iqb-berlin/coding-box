import type { AxeResults } from 'axe-core';

export const sizes = [
  { name: 'desktop', width: 1366, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'phone', width: 390, height: 844 }
] as const;

export function settleView() {
  cy.document().then(async doc => {
    await doc.fonts.ready;
    await Promise.all(doc.getAnimations().filter(animation =>
      animation.effect?.getTiming().iterations !== Infinity
    ).map(animation => animation.finished.catch(() => undefined)));
  });
}

export function checkAccessibility() {
  settleView();
  cy.readFile('node_modules/axe-core/axe.min.js', 'utf8', { log: false }).then(source => {
    cy.window({ log: false }).then({ timeout: 30000 }, async win => {
      const script = win.document.createElement('script');
      script.textContent = source;
      win.document.head.appendChild(script);
      const { axe } = win as unknown as { axe: typeof import('axe-core') };
      const result: AxeResults = await axe.run(win.document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }
      });
      const violations = result.violations.flatMap(rule => rule.nodes.map(node =>
        `${rule.id} ${node.target.join(' ')} — ${node.failureSummary}`
      ));
      expect(violations, violations.join('\n')).to.have.length(0);
    });
  });
}

// Average pixels in small cells, allowing for antialiasing and device scale.
// Compare both the whole viewport and the share of clearly different cells.
async function sample(png: string) {
  const img = new Image();
  img.src = `data:image/png;base64,${png}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = Math.round(canvas.width * img.naturalHeight / img.naturalWidth);
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

export async function difference(expected: string, actual: string) {
  const [a, b] = await Promise.all([sample(expected), sample(actual)]);
  expect(b.length, 'viewport aspect ratio').to.equal(a.length);
  let total = 0;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const delta = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
    total += delta;
    if (delta > 24) changed += 1;
  }
  return { mean: total * 4 / a.length, changed: changed * 4 / a.length };
}

export function compareView(name: string) {
  // Linux scrollbars reserve layout space and can change line breaks at narrow widths.
  const directory = Cypress.platform === 'linux' ? 'design-system/linux' : 'design-system';
  const fixture = `cypress/fixtures/${directory}/${name}.png`;
  let path: string;
  let viewport: number;
  cy.window().then(win => { viewport = win.innerWidth / win.innerHeight; });
  settleView();
  cy.screenshot(name, {
    capture: 'viewport',
    overwrite: true,
    onAfterScreenshot: (_, props) => {
      const ratio = props.dimensions.width / props.dimensions.height;
      expect(ratio, 'uncropped viewport').to.be.closeTo(
        viewport, 0.005
      );
      path = props.path.slice(Cypress.config('projectRoot').length + 1);
    }
  });
  cy.env(['updateDesignSnapshots']).then(({ updateDesignSnapshots }) => {
    cy.readFile(path, 'base64', { log: false }).then((actual: string) => {
      if (updateDesignSnapshots === true) {
        cy.writeFile(fixture, actual, 'base64', { log: false });
        return;
      }
      cy.readFile(fixture, 'base64', { log: false }).then(async (expected: string) => {
        const diff = await difference(expected, actual);
        expect(diff.mean, `${name} mean RGB difference`).to.be.lessThan(3);
        expect(diff.changed, `${name} changed area`).to.be.lessThan(0.025);
      });
    });
  });
}
