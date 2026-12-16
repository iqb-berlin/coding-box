// TRAEFIK_BINARY=/path/to/traefik node --test scripts/tests/traefik-routing.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import yaml from 'js-yaml';

const domain = 'app.example.test';
const bearer = 'Bearer routing-test';
const composeFile = new URL('../../docker-compose.coding-box.prod.yaml', import.meta.url);
const { services } = yaml.load(readFileSync(composeFile, 'utf8'));

async function listen(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

// Supply the actual router and middleware labels to Traefik's Docker provider
// without a Docker daemon, public DNS or a certificate resolver.
async function dockerProvider(t) {
  const maintenance = await listen(t, (req, res) => res.writeHead(503).end());
  const labels = {
    'traefik.http.middlewares.security-headers.headers.contenttypenosniff': 'true',
    'traefik.http.services.maintenance-page.loadbalancer.server.port': String(maintenance)
  };
  for (const service of ['frontend', 'backend']) {
    for (const entry of services[service].labels) {
      const index = entry.indexOf('=');
      const key = entry.slice(0, index);
      if (!key.endsWith('.certResolver')) {
        labels[key] = entry.slice(index + 1).replaceAll('${SERVER_NAME}', domain).replaceAll('$$', '$');
      }
    }
    const port = await listen(t, async (req, res) => {
      if (req.url.startsWith('/api/') && !req.url.startsWith('/api/auth/') && req.headers.authorization !== bearer) {
        res.writeHead(401).end();
        return;
      }
      res.end(JSON.stringify({ service, method: req.method, path: req.url, body: await text(req) }));
    });
    labels[`traefik.http.services.${service}.loadbalancer.server.port`] = String(port);
  }
  const container = {
    Id: '1'.repeat(64), Name: '/routing', Config: { Labels: labels }, State: { Running: true, Status: 'running' },
    HostConfig: { NetworkMode: 'app-net' }, NetworkSettings: { Networks: { 'app-net': { IPAddress: '127.0.0.1' } } }
  };
  return listen(t, (req, res) => {
    res.setHeader('API-Version', '1.51');
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/_ping')) return res.end('OK');
    if (req.url.endsWith('/version')) return res.end(JSON.stringify({ Version: '28.4.0', ApiVersion: '1.51' }));
    if (req.url.includes('/containers/json')) return res.end(JSON.stringify([{ Id: container.Id, Labels: labels }]));
    if (req.url.endsWith(`/containers/${container.Id}/json`)) return res.end(JSON.stringify(container));
    res.writeHead(404).end();
  });
}

async function send(port, host, path, method = 'GET', authorization) {
  // Inspect the first response. Following a cross-host redirect can discard Authorization.
  const req = request({
    hostname: '127.0.0.1', port, path, method, headers: authorization ? { host, authorization } : { host },
    rejectUnauthorized: false, agent: false, signal: AbortSignal.timeout(3000)
  });
  req.end(method === 'POST' ? '{}' : undefined);
  const [res] = await once(req, 'response');
  return { status: res.statusCode, location: res.headers.location, body: await text(res) };
}

test('Traefik redirects www browser login but forwards authenticated API requests directly', {
  skip: !process.env.TRAEFIK_BINARY && 'Set TRAEFIK_BINARY to run the local proxy test', timeout: 15000
}, async t => {
  const dockerPort = await dockerProvider(t);
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const proxy = spawn(process.env.TRAEFIK_BINARY, [
    '--global.checknewversion=false', '--global.sendanonymoususage=false', '--log.level=ERROR',
    `--providers.docker.endpoint=tcp://127.0.0.1:${dockerPort}`, '--providers.docker.watch=false',
    `--entrypoints.websecure.address=127.0.0.1:${port}`
  ], { stdio: 'inherit' });
  t.after(() => proxy.kill());
  await once(proxy, 'spawn');
  for (let attempt = 0; ; attempt += 1) {
    if (proxy.exitCode !== null) assert.fail(`Traefik exited with code ${proxy.exitCode}`);
    const response = await send(port, domain, '/').catch(() => undefined);
    if (response?.status === 200) break;
    if (attempt >= 50) assert.fail('Traefik did not serve the application root');
    await delay(100);
  }
  for (const path of [
    '/', '/?lang=de', '/api/auth/login?redirect_uri=https%3A%2F%2Fapp.example.test%2F&x=1',
    '/api/auth/login/', '/api/auth/callback?code=a&state=b', '/api/auth/callback/'
  ]) {
    const redirect = await send(port, `www.${domain}`, path);
    assert.equal(redirect.status, 301, path);
    assert.equal(redirect.location, `https://${domain}${path}`);
    const target = await send(port, domain, path);
    assert.equal(target.status, 200, path);
    const service = path.startsWith('/api/') ? 'backend' : 'frontend';
    assert.deepEqual(JSON.parse(target.body), { service, method: 'GET', path, body: '' });
  }
  for (const host of [`www.${domain}`, domain]) {
    for (const [method, path] of [
      ['GET', '/api/auth-data?identity=abc'], ['POST', '/api/admin/workspace/7/replay-statistics']
    ]) {
      const response = await send(port, host, path, method, bearer);
      assert.equal(response.status, 200, `${method} ${host}${path}`);
      assert.deepEqual(JSON.parse(response.body), { service: 'backend', method, path, body: method === 'POST' ? '{}' : '' });
    }
    assert.equal((await send(port, host, '/api/auth-data')).status, 401);
  }
});
