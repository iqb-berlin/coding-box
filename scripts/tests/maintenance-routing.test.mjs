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
const wwwHost = 'Host(`www.${SERVER_NAME}`)';
const apiMatcher = 'PathPrefix(`/api`)';

function priority(service, router) {
  const value = Number(label(service, `routers.${router}.priority`));
  assert.ok(Number.isInteger(value) && value > 0, `Expected an explicit priority for ${router}`);
  return value;
}

test('www redirects to the configured HTTPS host before login, preserving the path and query', () => {
  const router = 'routers.coding-box-www';
  assert.equal(label('frontend', `${router}.entrypoints`), 'websecure');
  assert.equal(label('frontend', `${router}.tls`), 'true');
  assert.equal(label('frontend', `${router}.middlewares`), 'security-headers,coding-box-canonical');
  assert.equal(label('frontend', `${router}.service`), 'noop@internal');
  assert.equal(label('frontend', 'routers.frontend.tls.domains[0].sans'), 'www.${SERVER_NAME}');

  const middleware = 'middlewares.coding-box-canonical.redirectregex';
  assert.equal(label('frontend', `${middleware}.permanent`), 'true');
  const pattern = new RegExp(label('frontend', `${middleware}.regex`));
  assert.equal(label('frontend', `${middleware}.replacement`), 'https://${SERVER_NAME}$${1}');
  for (const suffix of [
    '/', '/?lang=de', '/api/auth/login?redirect_uri=https%3A%2F%2Fapp.example.test%2F&x=1', '/api/auth/callback?code=a&state=b'
  ]) {
    const match = pattern.exec(`https://www.app.example.test${suffix}`);
    assert.equal(match?.[1], suffix);
  }
});

test('www API clients keep their Authorization header by avoiding redirects outside login and callback', () => {
  const oidcPaths = ['/api/auth/login', '/api/auth/login/', '/api/auth/callback', '/api/auth/callback/'];
  const oidcMatcher = oidcPaths.map(path => `Path(\`${path}\`)`).join(' || ');
  assert.equal(label('frontend', 'routers.coding-box-www.rule'), `${wwwHost} && (!${apiMatcher} || ${oidcMatcher})`);
  assert.equal(label('backend', 'routers.backend.rule'), `(${canonicalHost} || ${wwwHost}) && ${apiMatcher}`);
  assert.equal(label('backend', 'routers.backend.service'), 'backend');
  assert.equal(label('backend', 'routers.backend.middlewares'), 'security-headers');
  assert.ok(priority('frontend', 'coding-box-www') > priority('backend', 'backend'));
});

test('API requests bypass the HTML error handler even when the backend router disappears', () => {
  const pageRule = label('frontend', 'routers.frontend-pages.rule');
  assert.equal(pageRule, `${canonicalHost} && !${apiMatcher}`);

  // The unfiltered host router can still forward API calls to the frontend's Nginx proxy.
  assert.equal(label('frontend', 'routers.frontend.rule'), `${canonicalHost} || ${wwwHost}`);
  const fallback = priority('frontend', 'frontend');
  assert.ok(priority('frontend', 'frontend-pages') > fallback);
  assert.ok(priority('backend', 'backend') > fallback);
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
