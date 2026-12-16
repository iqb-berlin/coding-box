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

const canonicalHost = 'Host(`${SERVER_NAME}`)';

test('www redirects to the configured HTTPS host before login, preserving the path and query', () => {
  const router = 'routers.coding-box-www';
  assert.equal(label('frontend', `${router}.rule`), 'Host(`www.${SERVER_NAME}`)');
  assert.equal(label('frontend', `${router}.entrypoints`), 'websecure');
  assert.equal(label('frontend', `${router}.tls`), 'true');
  assert.equal(label('frontend', `${router}.middlewares`), 'security-headers,coding-box-canonical');
  assert.equal(label('frontend', `${router}.service`), 'noop@internal');
  assert.equal(label('frontend', 'routers.frontend.tls.domains[0].sans'), 'www.${SERVER_NAME}');

  const middleware = 'middlewares.coding-box-canonical.redirectregex';
  assert.equal(label('frontend', `${middleware}.permanent`), 'true');
  const pattern = new RegExp(label('frontend', `${middleware}.regex`));
  assert.equal(label('frontend', `${middleware}.replacement`), 'https://${SERVER_NAME}$${1}');
  for (const suffix of ['/', '/?lang=de', '/api/auth/login?redirect_uri=https%3A%2F%2Fapp.example.test%2F&x=1']) {
    const match = pattern.exec(`https://www.app.example.test${suffix}`);
    assert.equal(match?.[1], suffix);
  }
});

test('API requests bypass the HTML error handler even when the backend router disappears', () => {
  const backendRule = label('backend', 'routers.backend.rule');
  const apiMatcher = 'PathPrefix(`/api`)';
  assert.equal(backendRule, `${canonicalHost} && ${apiMatcher}`);
  const pageRule = label('frontend', 'routers.frontend-pages.rule');
  assert.equal(pageRule, `${canonicalHost} && !${apiMatcher}`);

  // The unfiltered host router can still forward API calls to the frontend's Nginx proxy.
  const baseRule = label('frontend', 'routers.frontend.rule');
  assert.equal(baseRule, canonicalHost);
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
