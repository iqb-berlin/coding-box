import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  symlinkSync, utimesSync, writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { hashFrontendArtifact } from './hash-frontend-artifact.mjs';

const workspace = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(new URL('../../package.json', import.meta.url));
const { ESLint } = require('eslint');
const eslint = new ESLint({
  cwd: workspace,
  overrideConfig: {
    languageOptions: {
      parserOptions: {
        // lintText fixtures differ from disk; CI's one-shot program cache assumes they match.
        disallowAutomaticSingleRunInference: true
      }
    }
  }
});
const templatePath = 'apps/frontend/src/app/components/home/home.component.html';
const componentPath = 'apps/frontend/src/app/components/home/home.component.ts';

test('ESLint 10 uses compatible import rules and hashes the shared flat configuration', async () => {
  assert.match(ESLint.version, /^10\./);
  const config = await eslint.calculateConfigForFile(componentPath);
  assert.match(config.plugins.import.meta.name, /import-x/);
  assert.ok(config.settings['import-x/resolver']);
  const backend = await eslint.calculateConfigForFile('apps/backend/src/app/app.controller.ts');
  assert.equal(backend.rules['@angular-eslint/prefer-inject'], undefined);
  const nx = JSON.parse(readFileSync(join(workspace, 'nx.json'), 'utf8'));
  assert.ok(nx.namedInputs.sharedGlobals.includes('{workspaceRoot}/eslint.config.cjs'));
});

test('TypeScript-ESLint and migrated IQB formatting rules remain active', async () => {
  const parserVersion = require('@typescript-eslint/parser/package.json').version;
  assert.equal(parserVersion, require('@typescript-eslint/eslint-plugin/package.json').version);
  assert.match(parserVersion, /^8\./);
  const [result] = await eslint.lintText('export const values: any = [1, 2,];', {
    filePath: componentPath
  });
  for (const rule of ['@typescript-eslint/no-explicit-any', '@stylistic/comma-dangle']) {
    assert.ok(result.messages.some(message => message.ruleId === rule), JSON.stringify(result.messages));
  }
  assert.ok(!result.messages.some(message => /Definition for rule .* was not found/.test(message.message)),
    JSON.stringify(result.messages));
});

test('production code enforces structure limits while test scaffolding stays exempt', async () => {
  for (const filePath of [componentPath, 'apps/backend/src/app/app.controller.ts', 'api-dto/coding/variable-analysis-sort.ts']) {
    const config = await eslint.calculateConfigForFile(filePath);
    assert.deepEqual(config.rules['structure/complexity'], [2, 20]);
    assert.deepEqual(config.rules['structure/max-depth'], [2, 4]);
    assert.equal(config.rules['structure/max-lines'][0], 2);
    assert.equal(config.rules['structure/max-lines'][1].max, 800);
    assert.equal(config.rules['structure/max-lines-per-function'][0], 2);
    assert.equal(config.rules['structure/max-lines-per-function'][1].max, 100);
    const testConfig = await eslint.calculateConfigForFile(filePath.replace('.ts', '.spec.ts'));
    assert.equal(testConfig.rules['structure/complexity']?.[0] || 0, 0);
    assert.equal(testConfig.rules['structure/max-lines-per-function']?.[0] || 0, 0);
  }
  const nx = JSON.parse(readFileSync(join(workspace, 'nx.json'), 'utf8'));
  assert.ok(nx.namedInputs.sharedGlobals.includes('{workspaceRoot}/config/quality/**/*'));
});

test('structure gates reject complex, deeply nested and oversized production fixtures', async () => {
  const complex = `export function choose(value: number): number {\n${
    Array.from({ length: 21 }, (_, i) => `if (value === ${i}) return ${i};`).join('\n')
  }\nreturn -1;\n}`;
  const nested = 'export function nested(value: boolean): void { if (value) { if (value) { if (value) { if (value) { if (value) { return; } } } } } }';
  const longFunction = `export function collect(): number[] {\nconst values: number[] = [];\n${
    Array.from({ length: 101 }, (_, i) => `values.push(${i});`).join('\n')
  }\nreturn values;\n}`;
  const longFile = Array.from({ length: 801 }, (_, i) => `export const value${i} = ${i};`).join('\n');
  for (const filePath of [componentPath, 'apps/backend/src/app/app.controller.ts']) {
    for (const [source, rule] of [
      [complex, 'structure/complexity'], [nested, 'structure/max-depth'],
      [longFunction, 'structure/max-lines-per-function'], [longFile, 'structure/max-lines']
    ]) {
      const [result] = await eslint.lintText(source, { filePath });
      assert.ok(result.messages.some(message => message.ruleId === rule && message.severity === 2),
        `${filePath}: expected ${rule}: ${JSON.stringify(result.messages)}`);
    }
  }
});

test('legacy exceptions are scoped to individual functions and only file-size limits apply to files', () => {
  const baseline = JSON.parse(readFileSync(join(workspace, 'config/quality/structure-baseline.json'), 'utf8'));
  assert.equal(baseline.schemaVersion, 2);
  const defaults = { complexity: 20, 'max-depth': 4, 'max-lines-per-function': 100 };
  for (const [file, entry] of Object.entries(baseline.files)) {
    assert.ok(existsSync(join(workspace, file)), file);
    assert.match(file, /^apps\/(backend|frontend)\/src\/.*\.ts$/);
    assert.doesNotMatch(file, /\.(spec|test|mock|d)\.ts$/);
    for (const [rule, limit] of Object.entries(entry.file)) {
      assert.equal(rule, 'max-lines');
      assert.ok(Number.isInteger(limit) && limit > 800, file);
    }
    for (const [scope, limits] of Object.entries(entry.functions)) {
      assert.ok(scope.length > 0);
      for (const [rule, limit] of Object.entries(limits)) {
        assert.ok(rule in defaults && Number.isInteger(limit) && limit > defaults[rule], `${file}: ${scope}: ${rule}`);
      }
    }
  }
});

test('the actual legacy-file configuration rejects the formerly accepted new functions', async () => {
  const filePath = 'apps/backend/src/app/job-queue/processors/export-job.processor.ts';
  for (const [source, rule] of [
    [`export function newlyAdded(value: number): number {\n${
      Array.from({ length: 40 }, (_, i) => `if (value === ${i}) return ${i};`).join('\n')
    }\nreturn -1;\n}`, 'structure/complexity'],
    [`export class NewlyAdded { collect(): number[] {\nconst rows: number[] = [];\n${
      Array.from({ length: 150 }, (_, i) => `rows.push(${i});`).join('\n')
    }\nreturn rows;\n} }`, 'structure/max-lines-per-function']
  ]) {
    const [result] = await eslint.lintText(source, { filePath });
    assert.ok(result.messages.some(message => message.ruleId === rule && message.messageId !== 'outdatedBudget'),
      JSON.stringify(result.messages));
  }
});

test('CommonJS import-equals stays supported while variable require calls are rejected', async () => {
  const filePath = 'apps/backend/src/app/database/services/coding/coding-list-stream.service.ts';
  const [supported] = await eslint.lintText("import fs = require('fs');\nexport { fs };\n", { filePath });
  assert.ok(!supported.messages.some(message => message.ruleId === '@typescript-eslint/no-require-imports'),
    JSON.stringify(supported.messages));
  const [unsupported] = await eslint.lintText("export const fs = require('fs');\n", { filePath });
  assert.ok(unsupported.messages.some(message => message.ruleId === '@typescript-eslint/no-require-imports'),
    JSON.stringify(unsupported.messages));
});

test('replacement semantic rules still reject unsafe types, throws and imprecise numbers', async () => {
  const fixtures = [
    ['export type Empty = {};', '@typescript-eslint/no-empty-object-type'],
    ['export type Wrapped = String;', '@typescript-eslint/no-wrapper-object-types'],
    ['export type Callable = Function;', '@typescript-eslint/no-unsafe-function-type'],
    ["export function fail(): never { throw 'failure'; }", '@typescript-eslint/only-throw-error'],
    ['export const imprecise = 9007199254740993;', 'no-loss-of-precision']
  ];
  for (const filePath of [componentPath, 'apps/backend/src/app/app.controller.ts']) {
    for (const [source, rule] of fixtures) {
      const [result] = await eslint.lintText(source, { filePath });
      assert.ok(result.messages.some(message => message.ruleId === rule),
        `${filePath}: ${rule}: ${JSON.stringify(result.messages)}`);
    }
    const [compatible] = await eslint.lintText(`
      export interface Contract { value: string; }
      export interface Derived extends Contract {}
      export function recover(): void { try { throw new Error('probe'); } catch (error) { return; } }
    `, { filePath });
    assert.ok(!compatible.messages.some(message => [
      '@typescript-eslint/no-empty-object-type', '@typescript-eslint/no-unused-vars'
    ].includes(message.ruleId)), JSON.stringify(compatible.messages));
  }
});

test('synthetic lint fixtures check their supplied source under CI=true', () => {
  const env = { ...process.env, CI: 'true' };
  // Start an independent test runner instead of inheriting Node's child-test protocol.
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    '--test', '--test-reporter=tap',
    '--test-name-pattern=TypeScript-ESLint and migrated|replacement semantic rules',
    fileURLToPath(import.meta.url)
  ], {
    cwd: workspace,
    env,
    encoding: 'utf8',
    timeout: 60000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /# pass 2\b/);
  assert.match(result.stdout, /# fail 0\b/);
});

test('the vendored lint adapter is locked and available before Docker dependency installation', () => {
  const manifest = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(workspace, 'package-lock.json'), 'utf8'));
  assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
  assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);
  assert.equal(manifest.devDependencies['@iqb/eslint-config'], 'file:vendor/eslint-config');
  assert.equal(lock.packages['node_modules/@iqb/eslint-config'].link, true);
  assert.equal(lock.packages['node_modules/@iqb/eslint-config'].resolved, 'vendor/eslint-config');
  const replayDockerfile = readFileSync(join(workspace, 'scripts/e2e/replay/Dockerfile'), 'utf8');
  assert.match(replayDockerfile.split('npm ci')[0], /COPY vendor \.\/vendor/);
  const rootDockerfile = readFileSync(join(workspace, 'Dockerfile'), 'utf8');
  assert.match(rootDockerfile.split('npm ci')[0], /COPY \. \./);
  const dockerignore = readFileSync(join(workspace, '.dockerignore'), 'utf8');
  assert.doesNotMatch(dockerignore, /^\/?vendor(?:\/|\s*$)/m);
});

test('external Angular templates report invalid syntax', async () => {
  const [result] = await eslint.lintText('<div>{{ ??? }}</div>', { filePath: templatePath });
  assert.ok(result.messages.some(message => message.fatal), JSON.stringify(result.messages));
});

test('external and inline templates enforce keyboard accessibility', async () => {
  const template = '<div (click)="save()">Save</div>';
  const source = `import { Component } from '@angular/core';
    @Component({ selector: 'coding-box-probe', template: \`${template}\` })
    export class ProbeComponent { save(): void {} }`;
  for (const [code, filePath] of [[template, templatePath], [source, componentPath]]) {
    const [result] = await eslint.lintText(code, { filePath });
    assert.ok(result.messages.some(message => message.ruleId ===
      '@angular-eslint/template/click-events-have-key-events'), JSON.stringify(result.messages));
  }
});

test('native buttons pass template accessibility rules', async () => {
  const [result] = await eslint.lintText('<button type="button" (click)="save()">Save</button>', {
    filePath: templatePath
  });
  assert.equal(result.errorCount, 0, JSON.stringify(result.messages));
});

test('external and inline frames require an accessible name', async () => {
  for (const template of ['<iframe></iframe>', '<iframe title=" "></iframe>']) {
    const source = `import { Component } from '@angular/core';
      @Component({ selector: 'coding-box-probe', template: \`${template}\` })
      export class ProbeComponent {}`;
    for (const [code, filePath] of [[template, templatePath], [source, componentPath]]) {
      const [result] = await eslint.lintText(code, { filePath });
      assert.ok(result.messages.some(message => message.ruleId === 'no-restricted-syntax'),
        JSON.stringify(result.messages));
    }
  }
  for (const template of [
    '<iframe title="Aufgabenplayer"></iframe>',
    '<iframe [title]="\'replay.unit-player-title\' | translate"></iframe>',
    '<iframe aria-label="Aufgabenplayer"></iframe>',
    '<iframe [attr.aria-labelledby]="headingId"></iframe>'
  ]) {
    const [result] = await eslint.lintText(template, { filePath: templatePath });
    assert.equal(result.errorCount, 0, JSON.stringify(result.messages));
  }
});

test('application components retain OnPush, signal inputs and modern outputs', async () => {
  const rules = [
    '@angular-eslint/prefer-on-push-component-change-detection',
    '@angular-eslint/prefer-signals',
    '@angular-eslint/prefer-output-emitter-ref'
  ];
  const legacy = `import { Component, Input, Output, EventEmitter } from '@angular/core';
    @Component({ selector: 'coding-box-probe', template: '' })
    export class ProbeComponent {
      @Input() value = '';
      @Output() changed = new EventEmitter<string>();
    }`;
  const [rejected] = await eslint.lintText(legacy, { filePath: componentPath });
  for (const rule of rules) {
    assert.ok(rejected.messages.some(message => message.ruleId === rule),
      `${rule}: ${JSON.stringify(rejected.messages)}`);
  }
  const modern = `import {
  ChangeDetectionStrategy, Component, input, output
} from '@angular/core';

@Component({
  selector: 'coding-box-probe',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProbeComponent {
  readonly value = input('');
  readonly changed = output<string>();
}
`;
  const [accepted] = await eslint.lintText(modern, { filePath: componentPath });
  assert.equal(accepted.errorCount, 0, JSON.stringify(accepted.messages));
  const [testHost] = await eslint.lintText(legacy, {
    filePath: componentPath.replace('.ts', '.spec.ts')
  });
  assert.ok(!testHost.messages.some(message => rules.includes(message.ruleId)),
    JSON.stringify(testHost.messages));
});

test('Core rejects feature imports and accepts shared services', async () => {
  const filePath = 'apps/frontend/src/app/core/services/authentication.service.ts';
  for (const feature of [
    'coding/services/coding-job-backend.service',
    'ws-admin/services/workspace-admin.service',
    'replay/services/replay-backend.service',
    'sys-admin/components/system-notifications/system-notifications.component',
    'workspace/services/workspace.service',
    'coding-management/coding-variables-dialog/coding-variables-dialog.component'
  ]) {
    const [result] = await eslint.lintText(`import '../../${feature}';`, { filePath });
    assert.ok(result.messages.some(message => message.ruleId === 'import/no-restricted-paths'),
      `${feature}: ${JSON.stringify(result.messages)}`);
  }
  const [result] = await eslint.lintText(
    "import '../../shared/services/workspace/workspace-settings.service';", { filePath }
  );
  assert.ok(!result.messages.some(message => message.ruleId === 'import/no-restricted-paths'),
    JSON.stringify(result.messages));
});

test('Core also rejects inline import types and dynamic feature imports', async () => {
  const filePath = 'apps/frontend/src/app/core/services/authentication.service.ts';
  const source = '../../coding/services/coding-job-backend.service';
  for (const code of [
    `export type Probe = import('${source}').CodingJobBackendService;`,
    `export const probe = import('${source}');`
  ]) {
    const [result] = await eslint.lintText(code, { filePath });
    assert.ok(result.messages.some(message => message.ruleId === 'no-restricted-syntax'),
      JSON.stringify(result.messages));
  }
});

test('Jest configurations load through ts-node regardless of configuration order', () => {
  const env = { ...process.env };
  delete env.TS_NODE_COMPILER_OPTIONS;
  for (const first of ['apps/frontend/jest.config.ts', 'apps/backend/jest.config.ts', 'jest.config.ts']) {
    const result = spawnSync(process.execPath, ['--no-experimental-strip-types', '-e', `
    const assert = require('node:assert/strict');
    const { readInitialOptions } = require('jest-config');
    (async () => {
      await readInitialOptions(process.cwd() + '/' + ${JSON.stringify(first)});
      const result = await readInitialOptions(process.cwd() + '/apps/frontend/jest.config.ts');
      assert.equal(result.config.displayName, 'frontend');
    })().catch(error => { console.error(error); process.exitCode = 1; });
    `], { cwd: workspace, env, encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${first}: ${result.stdout}${result.stderr}`);
  }
});

test('frontend tests cannot reintroduce Zone.js or its timer helpers', () => {
  const filesUnder = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
  const files = filesUnder(join(workspace, 'apps/frontend/src')).filter(path =>
    path.endsWith('.spec.ts') || path.endsWith('/test-setup.ts'));
  assert.ok(files.length > 0);
  for (const path of files) {
    const source = readFileSync(path, 'utf8');
    assert.doesNotMatch(source, /(?:import|require)[^;]*(?:zone\.js|setup-env\/zone['"])/, path);
    assert.doesNotMatch(source, /\bfakeAsync\s*\(/, path);
  }
  const manifest = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies?.['zone.js'], undefined);
  assert.equal(manifest.devDependencies?.['zone.js'], undefined);
  for (const path of filesUnder(join(workspace, 'cypress')).filter(file => file.endsWith('.cy.ts'))) {
    assert.doesNotMatch(readFileSync(path, 'utf8'), /import\s+['"][^'"]+\.cy['"]/, path);
  }
  const componentSetup = readFileSync(join(workspace, 'cypress/support/component.ts'), 'utf8');
  assert.match(componentSetup, /from 'cypress\/angular-zoneless'/);
  assert.doesNotMatch(componentSetup, /from 'cypress\/angular'/);
});

test('both browser targets reject a discovered spec that executes zero tests', () => {
  const ts = require('typescript');
  const source = readFileSync(join(workspace, 'cypress.config.ts'), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, require });
  for (const type of ['component', 'e2e']) {
    const hooks = new Map();
    exports.default[type].setupNodeEvents((event, callback) => hooks.set(event, callback), {});
    const afterSpec = hooks.get('after:spec');
    assert.equal(typeof afterSpec, 'function');
    const spec = { relative: 'cypress/component/fixture.cy.ts' };
    assert.throws(() => afterSpec(spec, { stats: { tests: 0 } }), /did not execute any tests/);
    assert.doesNotThrow(() => afterSpec(spec, { stats: { tests: 1 } }));
    assert.doesNotThrow(() => afterSpec(spec, undefined));
  }
});

test('image builds authenticate with the Dependency Proxy only when it is used', () => {
  const yaml = require('js-yaml');
  const schema = yaml.DEFAULT_SCHEMA.extend([
    new yaml.Type('!reference', { kind: 'sequence', construct: data => data })
  ]);
  const config = yaml.load(readFileSync(join(workspace,
    '.gitlab-ci/Branch&PreRelease-Pipelines.gitlab-ci.yml'), 'utf8'), { schema });
  const logins = Object.values(config).flatMap(job => job?.before_script || [])
    .filter(command => typeof command === 'string' &&
      command.includes('docker login') && command.includes('CI_DEPENDENCY_PROXY_SERVER'));
  assert.ok(logins.length > 0);
  for (const command of logins) {
    for (const proxy of ['', 'proxy.example/containers/']) {
      const result = spawnSync('sh', ['-eu', '-c',
        `docker() { printf '%s\\n' "$*"; case " $* " in *" --password-stdin "*) cat;; esac; }\n${command}`], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          DOCKER_HUB_PROXY: proxy,
          ...(proxy ? {
            CI_DEPENDENCY_PROXY_USER: 'probe-user',
            CI_DEPENDENCY_PROXY_PASSWORD: 'probe-password',
            CI_DEPENDENCY_PROXY_SERVER: 'proxy.example'
          } : {})
        }
      });
      assert.equal(result.status, 0, result.stderr);
      const login = command.includes('--password-stdin') ?
        'login -u probe-user --password-stdin proxy.example\nprobe-password\n' :
        'login -u probe-user -p probe-password proxy.example\n';
      assert.equal(result.stdout, proxy ? login : '');
    }
  }
});

test('the lint job checks every project and rejects frontend and shared contract failures', () => {
  const yaml = require('js-yaml');
  const schema = yaml.DEFAULT_SCHEMA.extend([
    new yaml.Type('!reference', { kind: 'sequence', construct: data => data })
  ]);
  const config = yaml.load(readFileSync(join(workspace,
    '.gitlab-ci/Branch&PreRelease-Pipelines.gitlab-ci.yml'), 'utf8'), { schema });
  assert.equal(config['lint-app'].allow_failure, false);
  const directory = mkdtempSync(join(tmpdir(), 'lint-commit-gate-'));
  const env = {
    ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true', NX_TUI: 'false',
    NX_WORKSPACE_ROOT_PATH: directory, NX_CACHE_DIRECTORY: join(directory, '.nx/cache')
  };
  const run = (command, args) => spawnSync(command, args, {
    cwd: directory, env, encoding: 'utf8', timeout: 30000
  });
  const succeed = (command, args) => {
    const result = run(command, args);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result;
  };
  try {
    symlinkSync(join(workspace, 'node_modules'), join(directory, 'node_modules'), 'junction');
    writeFileSync(join(directory, 'package.json'), '{"name":"lint-gate-fixture","private":true}');
    writeFileSync(join(directory, 'nx.json'), '{"plugins":[],"targetDefaults":{"lint":{"cache":false}}}');
    writeFileSync(join(directory, '.gitignore'), 'node_modules/\n.nx/\n*.linted\nfail-frontend\nfail-contracts\ncontracts.tested\n');
    writeFileSync(join(directory, 'lint.cjs'), `
      const fs = require('node:fs');
      const project = process.argv[2];
      fs.writeFileSync(project + '.linted', 'checked');
      if (project === 'frontend' && fs.existsSync('fail-frontend')) process.exitCode = 1;
    `);
    const projects = ['frontend', 'backend', 'api-dto'];
    writeFileSync(join(directory, 'contract-types.cjs'), `
      const fs = require('node:fs');
      if (fs.existsSync('fail-contract-types')) process.exitCode = 1;
    `);
    writeFileSync(join(directory, 'contracts.cjs'), `
      const fs = require('node:fs');
      fs.writeFileSync('contracts.tested', 'checked');
      if (fs.existsSync('fail-contracts')) process.exitCode = 1;
    `);
    for (const project of projects) {
      const root = project === 'api-dto' ? join(directory, project) : join(directory, 'apps', project);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'project.json'), JSON.stringify({
        name: project,
        targets: {
          lint: { executor: 'nx:run-commands', options: { command: `node lint.cjs ${project}` } },
          ...(project === 'api-dto' ? {
            typecheck: { executor: 'nx:run-commands', options: { command: 'node contract-types.cjs' } },
            test: { executor: 'nx:run-commands', options: { command: 'node contracts.cjs' } }
          } : {})
        }
      }));
      writeFileSync(join(root, 'source.ts'), 'export const value = 1;\n');
    }
    succeed('git', ['init', '-b', 'lint-fixture']);
    const commit = message => {
      succeed('git', ['add', '.']);
      succeed('git', ['-c', 'user.name=Quality Gate', '-c', 'user.email=qa@example.invalid',
        '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', message]);
    };
    commit('initial projects');
    writeFileSync(join(directory, 'apps/frontend/source.ts'), 'export const value = 2;\n');
    commit('change frontend');
    writeFileSync(join(directory, 'README.md'), 'Documentation only.\n');
    commit('update documentation');
    const affected = succeed('npx', ['nx', 'show', 'projects', '--affected', '--base=HEAD~1',
      '--withTarget=lint', '--json']);
    assert.deepEqual(JSON.parse(affected.stdout), []);

    const script = config['lint-app'].script.join('\n');
    succeed('sh', ['-eu', '-c', script]);
    for (const project of projects) {
      assert.equal(readFileSync(join(directory, `${project}.linted`), 'utf8'), 'checked');
    }
    assert.equal(readFileSync(join(directory, 'contracts.tested'), 'utf8'), 'checked');
    writeFileSync(join(directory, 'fail-contract-types'), 'fail');
    const types = run('sh', ['-eu', '-c', script]);
    assert.ifError(types.error);
    assert.equal(types.status, 1, types.stdout + types.stderr);
    assert.match(types.stdout + types.stderr, /api-dto:typecheck/);
    rmSync(join(directory, 'fail-contract-types'));
    writeFileSync(join(directory, 'fail-contracts'), 'fail');
    const contracts = run('sh', ['-eu', '-c', script]);
    assert.ifError(contracts.error);
    assert.equal(contracts.status, 1, contracts.stdout + contracts.stderr);
    assert.match(contracts.stdout + contracts.stderr, /api-dto:test/);
    rmSync(join(directory, 'fail-contracts'));
    writeFileSync(join(directory, 'fail-frontend'), 'fail');
    const failed = run('sh', ['-eu', '-c', script]);
    assert.ifError(failed.error);
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout + failed.stderr, /frontend:lint/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the actual backend job checks its complete suite and rejects test failures', () => {
  const yaml = require('js-yaml');
  const schema = yaml.DEFAULT_SCHEMA.extend([
    new yaml.Type('!reference', { kind: 'sequence', construct: data => data })
  ]);
  const config = yaml.load(readFileSync(join(workspace,
    '.gitlab-ci/Branch&PreRelease-Pipelines.gitlab-ci.yml'), 'utf8'), { schema });
  assert.equal(config['test-backend'].allow_failure, false);
  const directory = mkdtempSync(join(tmpdir(), 'backend-commit-gate-'));
  const env = {
    ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true', NX_TUI: 'false',
    CI_PROJECT_DIR: directory, NX_WORKSPACE_ROOT_PATH: directory, NX_CACHE_DIRECTORY: join(directory, '.nx/cache')
  };
  const run = (command, args) => spawnSync(command, args, {
    cwd: directory, env, encoding: 'utf8', timeout: 30000
  });
  const succeed = (command, args) => {
    const result = run(command, args);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result;
  };
  try {
    symlinkSync(join(workspace, 'node_modules'), join(directory, 'node_modules'), 'junction');
    writeFileSync(join(directory, 'package.json'), '{"name":"backend-gate-fixture","private":true}');
    writeFileSync(join(directory, 'nx.json'), '{"plugins":[],"targetDefaults":{"test":{"cache":false}}}');
    writeFileSync(join(directory, '.gitignore'), 'node_modules/\n.nx/\n*.tested\nfail-backend\n');
    writeFileSync(join(directory, 'test.cjs'), `
      const fs = require('node:fs');
      const project = process.argv[2];
      fs.writeFileSync(project + '.tested', 'checked');
      if (project === 'frontend' || fs.existsSync('fail-backend')) process.exitCode = 1;
    `);
    mkdirSync(join(directory, 'scripts/tests'), { recursive: true });
    writeFileSync(join(directory, 'scripts/tests/install-migration-regression.sh'),
      'set -eu\nprintf checked > migration.tested\n');
    writeFileSync(join(directory, 'typecheck.cjs'), `
      const fs = require('node:fs');
      fs.writeFileSync('typecheck.tested', 'checked');
      if (fs.existsSync('fail-typecheck')) process.exitCode = 1;
    `);
    writeFileSync(join(directory, 'runtime-package.cjs'), `
      const fs = require('node:fs');
      fs.writeFileSync('runtime-package.tested', 'checked');
      if (fs.existsSync('fail-runtime-package')) process.exitCode = 1;
    `);
    for (const project of ['frontend', 'backend']) {
      const root = join(directory, 'apps', project);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'project.json'), JSON.stringify({
        name: project,
        targets: {
          test: { executor: 'nx:run-commands', options: { command: `node test.cjs ${project}` } },
          ...(project === 'backend' ? {
            typecheck: {
              executor: 'nx:run-commands', cache: false, options: { command: 'node typecheck.cjs' }
            },
            'verify-runtime-package': {
              executor: 'nx:run-commands', cache: false, options: { command: 'node runtime-package.cjs' }
            }
          } : {})
        }
      }));
      writeFileSync(join(root, 'source.ts'), 'export const value = 1;\n');
    }
    succeed('git', ['init', '-b', 'backend-fixture']);
    const commit = message => {
      succeed('git', ['add', '.']);
      succeed('git', ['-c', 'user.name=Quality Gate', '-c', 'user.email=qa@example.invalid',
        '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', message]);
    };
    commit('initial projects');
    writeFileSync(join(directory, 'apps/backend/source.ts'), 'export const value = 2;\n');
    commit('change backend');
    writeFileSync(join(directory, 'README.md'), 'Documentation only.\n');
    commit('update documentation');
    const affected = succeed('npx', ['nx', 'show', 'projects', '--affected', '--base=HEAD~1',
      '--withTarget=test', '--json']);
    assert.deepEqual(JSON.parse(affected.stdout), []);

    const script = config['test-backend'].script.filter(command => command.startsWith('npx ')).join('\n');
    succeed('sh', ['-eu', '-c', script]);
    assert.equal(readFileSync(join(directory, 'migration.tested'), 'utf8'), 'checked');
    assert.equal(readFileSync(join(directory, 'backend.tested'), 'utf8'), 'checked');
    assert.equal(readFileSync(join(directory, 'typecheck.tested'), 'utf8'), 'checked');
    assert.equal(readFileSync(join(directory, 'runtime-package.tested'), 'utf8'), 'checked');
    assert.equal(existsSync(join(directory, 'frontend.tested')), false);
    writeFileSync(join(directory, 'fail-backend'), 'fail');
    const failed = run('sh', ['-eu', '-c', script]);
    assert.ifError(failed.error);
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout + failed.stderr, /backend:test/);
    assert.equal(existsSync(join(directory, 'frontend.tested')), false);
    rmSync(join(directory, 'fail-backend'));
    rmSync(join(directory, 'backend.tested'));
    writeFileSync(join(directory, 'fail-typecheck'), 'fail');
    const failedTypes = run('sh', ['-eu', '-c', script]);
    assert.ifError(failedTypes.error);
    assert.equal(failedTypes.status, 1, failedTypes.stdout + failedTypes.stderr);
    assert.match(failedTypes.stdout + failedTypes.stderr, /backend:typecheck/);
    assert.equal(existsSync(join(directory, 'backend.tested')), false);
    assert.equal(existsSync(join(directory, 'frontend.tested')), false);
    rmSync(join(directory, 'fail-typecheck'));
    writeFileSync(join(directory, 'fail-runtime-package'), 'fail');
    const failedRuntime = run('sh', ['-eu', '-c', script]);
    assert.ifError(failedRuntime.error);
    assert.equal(failedRuntime.status, 1, failedRuntime.stdout + failedRuntime.stderr);
    assert.match(failedRuntime.stdout + failedRuntime.stderr, /backend:verify-runtime-package/);
    assert.equal(existsSync(join(directory, 'backend.tested')), false);
    assert.equal(existsSync(join(directory, 'frontend.tested')), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('artifact fingerprints follow served bytes and paths, not timestamps or directory order', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'frontend-artifact-gate-'));
  const artifact = join(directory, 'dist');
  try {
    const missing = await hashFrontendArtifact(artifact);
    mkdirSync(join(artifact, 'assets'), { recursive: true });
    assert.notEqual(await hashFrontendArtifact(artifact), missing);
    writeFileSync(join(artifact, 'index.html'), '<app-root></app-root>');
    const asset = join(artifact, 'assets', 'de.json');
    const original = '{"title":"Coding Box"}';
    writeFileSync(asset, original);
    const baseline = await hashFrontendArtifact(artifact);
    writeFileSync(asset, '{"title":"Broken"}');
    assert.notEqual(await hashFrontendArtifact(artifact), baseline);
    writeFileSync(asset, original);
    utimesSync(asset, 1, 1);
    assert.equal(await hashFrontendArtifact(artifact), baseline);
    const renamed = join(artifact, 'assets', 'en.json');
    renameSync(asset, renamed);
    assert.notEqual(await hashFrontendArtifact(artifact), baseline);
    renameSync(renamed, asset);
    writeFileSync(renamed, original);
    assert.notEqual(await hashFrontendArtifact(artifact), baseline);
    rmSync(renamed);
    rmSync(asset);
    assert.notEqual(await hashFrontendArtifact(artifact), baseline);
    // Recreate the same bytes in a different creation order.
    rmSync(join(artifact, 'index.html'));
    writeFileSync(asset, original);
    writeFileSync(join(artifact, 'index.html'), '<app-root></app-root>');
    assert.equal(await hashFrontendArtifact(artifact), baseline);
    const cli = spawnSync(process.execPath, [join(workspace,
      'scripts/qa/hash-frontend-artifact.mjs'), artifact], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(cli.stdout, `${baseline}\n`);
    symlinkSync(asset, renamed);
    await assert.rejects(hashFrontendArtifact(artifact), /Unsupported artifact entry/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('CI selects coverage, rejects empty suites, and publishes reports as a required job', () => {
  const project = JSON.parse(readFileSync(join(workspace, 'apps/frontend/project.json'), 'utf8'));
  assert.equal(project.targets.test.configurations.ci.codeCoverage, true);
  assert.equal(project.targets.test.configurations.ci.ci, true);
  assert.equal(project.targets.test.options.passWithNoTests, false);
  assert.equal(project.targets.lint.options.maxWarnings, 0);
  const ci = readFileSync(join(workspace, '.gitlab-ci/Branch&PreRelease-Pipelines.gitlab-ci.yml'), 'utf8');
  const job = ci.split('\ntest-frontend:\n')[1].split('\ntest-browser:\n')[0];
  assert.match(job, /allow_failure: false/);
  assert.match(job, /frontend:test --configuration=ci/);
  assert.match(job, /frontend:test-quality-gates/);
  assert.match(job, /frontend:e2e-coverage/);
  assert.doesNotMatch(job, /frontend:zoneless-/);
  for (const target of ['zoneless-inventory', 'zoneless-inventory-test', 'zoneless-approval', 'zoneless-exhaustive-approval']) {
    assert.equal(project.targets[target], undefined);
  }
  assert.doesNotMatch(job, /frontend:lint|nx build frontend|frontend:test-zoneless/);
  assert.doesNotMatch(ci, /\ntest-(?:frontend-zoneless|zoneless-approval|browser-zoneless|browser-production):/);
  const backend = ci.split('\ntest-backend:\n')[1].split('\ntest-frontend:\n')[0];
  assert.match(backend, /nx test backend --configuration=ci/);
  assert.match(backend, /allow_failure: false/);
  assert.match(backend, /--passWithNoTests=false/);
  const browser = ci.split('\ntest-browser:\n')[1].split('\ntest-replay-live:\n')[0];
  assert.match(browser, /- build-app/);
  assert.match(browser, /frontend:e2e --configuration=ci/);
  assert.match(browser, /frontend:component-test --browser=electron/);
  assert.equal(project.targets['component-test'].options.testingType, 'component');
  assert.equal(project.targets['component-test'].options.skipServe, true);
  assert.ok(project.targets['component-test'].inputs.includes('frontendE2e'));
  assert.equal(project.targets.e2e.configurations.ci.devServerTarget, 'frontend:serve-static');
  assert.ok(project.targets.e2e.inputs.includes('frontendE2e'));
  assert.ok(project.targets.e2e.inputs.includes('{workspaceRoot}/scripts/qa/hash-frontend-artifact.mjs'));
  assert.ok(project.targets.e2e.inputs.some(input =>
    input.runtime === 'node scripts/qa/hash-frontend-artifact.mjs'));
  assert.equal(project.targets['serve-static'].options.staticFilePath, 'dist/apps/frontend');
  assert.equal(project.targets['serve-static'].options.watch, false);
  assert.equal(project.targets['serve-static'].options.buildTarget, undefined);
  assert.equal(project.targets['test-zoneless'], undefined);
  const setup = readFileSync(join(workspace, 'apps/frontend/src/test-setup.ts'), 'utf8');
  assert.match(setup, /setupZonelessTestEnv/);
  assert.doesNotMatch(setup, /setupZoneTestEnv/);
  assert.match(job, /coverage_format: cobertura/);
  assert.match(job, /coverage\/apps\/frontend\/junit.xml/);
  const expression = job.match(/coverage: '\/(.+)\/'/)?.[1];
  assert.ok(expression, 'CI must extract the coverage percentage');
  const coloredSummary = '\x1b[32;1mStatements   : 81.87% ( 76002/92828 )\x1b[0m';
  assert.equal(coloredSummary.match(new RegExp(expression))?.[1], '81.87');
  const release = readFileSync(join(workspace, '.gitlab-ci/Release-Pipelines.gitlab-ci.yml'), 'utf8');
  const mainTests = release.split('\ntest-main-pr-frontend:\n')[1].split('\nlint-main-pr-backend:\n')[0];
  const mainLint = release.split('\nlint-main-pr-frontend:\n')[1].split('\naudit-main-pr-backend:\n')[0];
  assert.match(mainTests, /allow_failure: false/);
  assert.match(mainTests, /test frontend --configuration=ci/);
  assert.match(mainTests, /frontend:test-quality-gates/);
  assert.match(mainTests, /docker cp .*coverage\/apps\/frontend/);
  assert.match(mainTests, /coverage_format: cobertura/);
  assert.match(mainLint, /allow_failure: false/);
});

test('the actual coverage thresholds reject passing tests with uncovered code', () => {
  const directory = mkdtempSync(join(tmpdir(), 'frontend-coverage-gate-'));
  try {
    const presetPath = join(workspace, 'jest.preset.js');
    const coverage = require(presetPath).coverageThreshold.global;
    for (const metric of ['branches', 'functions', 'lines', 'statements']) {
      assert.equal(coverage[metric], 60);
    }
    writeFileSync(join(directory, 'subject.cjs'), `
      exports.used = () => 'used';
      exports.first = () => {
        const result = 'first';
        return result;
      };
      exports.second = () => {
        const result = 'second';
        return result;
      };
      exports.third = () => {
        const result = 'third';
        return result;
      };
    `);
    writeFileSync(join(directory, 'jest.config.cjs'), `module.exports = {
      ...require(${JSON.stringify(presetPath)}),
      rootDir: ${JSON.stringify(directory)},
      resolver: ${JSON.stringify(require.resolve('@nx/jest/plugins/resolver'))},
      testEnvironment: 'node',
      transform: {},
      testMatch: ['<rootDir>/fixture.test.cjs'],
      collectCoverage: true,
      collectCoverageFrom: ['subject.cjs'],
      coverageDirectory: '<rootDir>/coverage',
      coverageReporters: ['text-summary', 'cobertura']
    };`);
    const run = () => spawnSync(process.execPath, [require.resolve('jest/bin/jest'),
      '--config', join(directory, 'jest.config.cjs'), '--runInBand'], {
      cwd: workspace, encoding: 'utf8', timeout: 30000
    });
    writeFileSync(join(directory, 'fixture.test.cjs'), `
      const subject = require('./subject.cjs');
      test('covers every function', () => {
        expect(subject.used()).toBe('used');
        expect(subject.first()).toBe('first');
        expect(subject.second()).toBe('second');
        expect(subject.third()).toBe('third');
      });
    `);
    const covered = run();
    assert.ifError(covered.error);
    assert.equal(covered.status, 0, covered.stdout + covered.stderr);
    assert.match(readFileSync(join(directory, 'coverage/cobertura-coverage.xml'), 'utf8'), /<coverage/);

    writeFileSync(join(directory, 'fixture.test.cjs'), `
      const subject = require('./subject.cjs');
      test('passes while leaving most functions uncovered', () => {
        expect(subject.used()).toBe('used');
      });
    `);
    const uncovered = run();
    assert.ifError(uncovered.error);
    assert.equal(uncovered.status, 1, uncovered.stdout + uncovered.stderr);
    assert.match(uncovered.stderr, /does not meet "global" threshold/);
    assert.match(uncovered.stderr, /Tests:.*1 passed/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Material icon buttons in external and inline templates have accessible names', async () => {
  const { parseTemplate } = await import('@angular/compiler');
  const ts = require('typescript');
  const sourceRoot = join(workspace, 'apps/frontend/src/app');
  const walk = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
  const missing = [];
  function check(template, file) {
    const parsed = parseTemplate(template, file);
    assert.ok(!parsed.errors?.length, file);
    const seen = new Set();
    function visit(node) {
      if (!node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      function hasReadableContent(nodes) {
        return (nodes || []).some(child => {
          if (['mat-icon', 'coding-box-wrapped-icon'].includes(child.name)) return false;
          if (typeof child.value === 'string' && child.value.trim()) return true;
          if (child.value?.source?.trim()) return true;
          return ['children', 'branches', 'cases'].some(key => hasReadableContent(child[key]));
        });
      }
      const materialButton = ['button', 'a'].includes(node.name) && node.attributes?.some(attribute =>
        /^(mat-(icon-button|fab|mini-fab|button|raised-button|stroked-button|flat-button)|matIconButton|matFab|matMiniFab|matButton)$/.test(attribute.name));
      const iconButton = materialButton && (node.attributes.some(attribute =>
        ['mat-icon-button', 'mat-fab', 'mat-mini-fab', 'matIconButton', 'matFab', 'matMiniFab'].includes(attribute.name)) ||
        (/<(?:mat-icon|coding-box-wrapped-icon)\b/.test(node.sourceSpan.toString()) && !hasReadableContent(node.children)));
      if (iconButton) {
        const named = [...node.attributes, ...node.inputs].some(attribute =>
          ['aria-label', 'aria-labelledby'].includes(attribute.name) &&
          (typeof attribute.value === 'string' ? attribute.value.trim() : attribute.value.source?.trim()));
        if (!named) missing.push(`${file}:${node.sourceSpan.start.line + 1}`);
      }
      for (const key of ['children', 'branches', 'cases', 'empty', 'placeholder', 'loading', 'error']) {
        const child = node[key];
        if (Array.isArray(child)) child.forEach(visit);
        else visit(child);
      }
    }
    parsed.nodes.forEach(visit);
  }
  for (const file of walk(sourceRoot)) {
    const source = readFileSync(file, 'utf8');
    if (file.endsWith('.html')) check(source, file);
    if (!file.endsWith('.ts') || /\.(spec|mock)\.ts$/.test(file)) continue;
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isPropertyAssignment(node) && node.name.getText(tree) === 'template' &&
        (ts.isNoSubstitutionTemplateLiteral(node.initializer) || ts.isStringLiteral(node.initializer))) check(node.initializer.text, file);
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  assert.deepEqual(missing, [], 'Icon buttons need aria-label or aria-labelledby; a tooltip is a description.');
});

test('production ExcelJS imports remain deferred', () => {
  const ts = require('typescript');
  const walk = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
  const eager = [];
  for (const file of walk(join(workspace, 'apps/frontend/src/app'))) {
    if (!file.endsWith('.ts') || /\.(spec|mock)\.ts$/.test(file)) continue;
    const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const node of tree.statements) {
      if (ts.isImportDeclaration(node) && node.moduleSpecifier.text === 'exceljs' && !node.importClause?.isTypeOnly) eager.push(file);
    }
  }
  assert.deepEqual(eager, [], 'Load ExcelJS with import() inside the workbook action.');
});
