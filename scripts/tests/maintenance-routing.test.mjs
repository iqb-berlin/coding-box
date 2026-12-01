import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import yaml from 'js-yaml';

const composeFile = new URL('../../docker-compose.coding-box.prod.yaml', import.meta.url);
const { services } = yaml.load(readFileSync(composeFile, 'utf8'));

function label(service, key) {
  const prefix = `traefik.http.${key}=`;
  const value = services[service].labels.find(entry => entry.startsWith(prefix));
  assert.ok(value, `Missing ${prefix} on ${service}`);
  return value.slice(prefix.length);
}

test('API requests bypass the HTML error handler even when the backend router disappears', () => {
  const backendRule = label('backend', 'routers.backend.rule');
  const apiMatcher = 'PathPrefix(`/api`)';
  assert.ok(backendRule.endsWith(` && ${apiMatcher}`));
  const pageRule = label('frontend', 'routers.frontend-pages.rule');
  assert.ok(pageRule.endsWith(` && !${apiMatcher}`));
  assert.match(pageRule, /^\(Host\(.+\) \|\| Host\(.+\)\) && !/);

  // The unfiltered host router can still forward API calls to the frontend's Nginx proxy.
  const baseRule = label('frontend', 'routers.frontend.rule');
  assert.doesNotMatch(baseRule, /Path/);
  assert.ok(pageRule.length > baseRule.length && backendRule.length > baseRule.length);
  assert.equal(label('frontend', 'routers.frontend.service'), 'frontend');
  assert.equal(label('frontend', 'routers.frontend.middlewares'), 'security-headers');
});

test('the page router directs gateway errors to the existing Docker maintenance service', () => {
  assert.equal(label('frontend', 'routers.frontend-pages.service'), 'frontend');
  assert.equal(label('frontend', 'routers.frontend-pages.middlewares'), 'security-headers,coding-box-errors');
  assert.equal(label('frontend', 'middlewares.coding-box-errors.errors.service'), 'maintenance-page@docker');
  assert.equal(label('frontend', 'middlewares.coding-box-errors.errors.status'), '502-504');
  assert.equal(label('frontend', 'middlewares.coding-box-errors.errors.query'), '/');
});
