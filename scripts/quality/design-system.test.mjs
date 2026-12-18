import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const root = 'apps/frontend/src';
const theme = 'styles/_tokens.scss';
const read = file => readFileSync(join(root, file), 'utf8');
const definitions = new Map([...read(theme).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value]));
const budget = JSON.parse(readFileSync(new URL('./material-overrides.json', import.meta.url), 'utf8'));

function templateStyles(source) {
  return [...source.matchAll(/(?:^|\s)style\s*=\s*(["'])(.*?)\1/gs)].map(match => match[2]).join('\n');
}

function styles(file) {
  const text = read(file);
  if (file.endsWith('.html')) return templateStyles(text);
  if (file.endsWith('.scss') || file.endsWith('.css')) return text;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const blocks = [];
  function visit(node) {
    if (ts.isPropertyAssignment(node)) {
      const key = node.name.getText(source);
      const value = node.initializer.getText(source);
      if (key === 'styles') blocks.push(value);
      if (key === 'template') blocks.push(templateStyles(value));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return blocks.join('\n');
}

function inspect(text) {
  const css = text.replace(/\/\*.*?\*\//gs, '').replace(/(?:^|\s)\/\/.*$/gm, '');
  const raw = [...css.matchAll(
    /#[a-f\d]{3,8}\b|(?:rgb|hsl|hwb|lab|lch|oklch|oklab)a?\(|(?:^|[\s:])(?:white|black|red|green|blue|orange|gr[ae]y)\b(?!-)|(?<![\w-])(?:font-size|border(?:-[\w-]+)?-radius|[\w-]+-(?:padding|container-shape)|(?:padding|margin)(?:-[\w-]+)?|(?:row-|column-|grid-)?gap|[\w-]+-text-size)\s*:[^;\n{}]*?\b\d*\.?\d+(?:px|rem|em)\b/gim
  )].map(match => match[0].trim());
  const missing = [...css.matchAll(/var\((--(?:ui|space|type|radius)-[\w-]+)/g)]
    .map(match => match[1]).filter(key => !definitions.has(key));
  const overrides = {
    deep: (css.match(/::ng-deep/g) ?? []).length,
    important: (css.match(/!\s*important/g) ?? []).length,
    mdc: (css.match(/(?:\.|--)(?:mat-)?mdc-/g) ?? []).length
  };
  return { raw, missing, overrides };
}

test('rejects new local colours, spacing, text sizes and undefined tokens', () => {
  const sample = inspect('.demo { color: #bada55; gap: 1rem; margin-inline: 8px; font-size: 15px; background: var(--ui-typo); }');
  assert.equal(sample.raw.length, 4);
  assert.deepEqual(sample.missing, ['--ui-typo']);
  assert.deepEqual(inspect('::ng-deep .mat-mdc-button { color: red !important; }').overrides, {
    deep: 1, important: 1, mdc: 1
  });
});

test('app styles and inline templates use only defined design tokens', () => {
  const failures = [];
  const existing = {};
  for (const file of readdirSync(root, { recursive: true }).sort()) {
    if (!/(\.component\.ts|\.html|\.s?css)$/.test(file) || file === theme || !/^(?:app\/|styles[/.])/.test(file)) continue;
    const { raw, missing, overrides } = inspect(styles(file));
    if (raw.length || missing.length) failures.push({ file, raw, missing });
    if (Object.values(overrides).some(Boolean)) existing[file] = overrides;
  }
  assert.deepEqual(failures, []);
  // Exact equality requires removal of obsolete allowances as well as preventing new ones.
  assert.deepEqual(existing, budget);
});

test('semantic text and status pairs have a contrast of at least 4.5:1', () => {
  function luminance(key) {
    const hex = definitions.get(`--ui-${key}`);
    assert.match(hex, /^#[0-9a-f]{6}$/i);
    const linear = hex.slice(1).match(/../g).map(pair => Number.parseInt(pair, 16) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  }
  for (const [ink, paper] of [
    ['ink', 'surface'], ['muted', 'canvas'], ['subtle', 'surface'], ['on-dark', 'header'], ['on-dark', 'brand'],
    ['info', 'info-bg'], ['error', 'error-bg'], ['warning', 'warning-bg'], ['success', 'success-bg'],
    ['on-dark', 'warning']
  ]) {
    const [dark, light] = [luminance(ink), luminance(paper)].sort((a, b) => a - b);
    assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, `${ink} on ${paper}`);
  }
});
