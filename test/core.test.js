'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs/promises');
const os = require('os');
const { parseEnvKeys, simpleSatisfies, detectSuggestedScript, inferNodePorts, envTargetForTemplate, safeWorkspacePath, scanProject, reportMarkdown } = require('../src/core');

test('parseEnvKeys ignores comments and values', () => {
  const keys = [...parseEnvKeys('# x\nAPI_KEY=secret\nexport PORT = 3000\nEMPTY=\n')];
  assert.deepEqual(keys, ['API_KEY', 'PORT', 'EMPTY']);
});

test('simpleSatisfies handles common Node ranges', () => {
  assert.equal(simpleSatisfies('v22.3.0', '>=20'), true);
  assert.equal(simpleSatisfies('v18.9.0', '>=20'), false);
  assert.equal(simpleSatisfies('v20.11.0', '^20.0.0'), true);
  assert.equal(simpleSatisfies('v21.0.0', '^20.0.0'), false);
  assert.equal(simpleSatisfies('v24.0.0', '>=20 <23'), false);
  assert.equal(simpleSatisfies('v22.5.0', '>=20 <23'), true);
});

test('detectSuggestedScript prefers dev then start', () => {
  assert.equal(detectSuggestedScript({ start: 'node x', dev: 'vite' }), 'dev');
  assert.equal(detectSuggestedScript({ start: 'node x' }), 'start');
});

test('inferNodePorts recognizes common frameworks', () => {
  const ports = inferNodePorts({ dependencies: { vite: '^7' } }, 'vite --port 4444');
  assert.deepEqual(ports.sort((a,b)=>a-b), [4444, 5173]);
});

test('scanProject finds missing node dependencies and env', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'freshclone-'));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' }, dependencies: { vite: '^7.0.0' }, packageManager: 'npm@10.0.0' }));
  await fs.writeFile(path.join(root, 'package-lock.json'), '{}');
  await fs.writeFile(path.join(root, '.env.example'), 'API_URL=https://example.com\nTOKEN=replace-me\n');
  const report = await scanProject(root, { trusted: false, checkPorts: false });
  assert.equal(report.issues.some(i => i.id === 'node.dependencies.missing'), true);
  assert.equal(report.issues.some(i => i.id === 'env.file.missing'), true);
  assert.ok(report.counts.blocker >= 2);
  assert.equal(reportMarkdown(report).includes('TOKEN=replace-me'), false);
  await fs.rm(root, { recursive: true, force: true });
});


test('env templates map to the right target and stay in the workspace', () => {
  assert.equal(envTargetForTemplate('.env.example'), '.env');
  assert.equal(envTargetForTemplate('.env.local.example'), '.env.local');
  assert.equal(envTargetForTemplate('.env.production.template'), '.env.production');
  assert.equal(safeWorkspacePath('/tmp/project', '../secret'), null);
});

test('scanProject does not execute an arbitrary packageManager name', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'freshclone-manager-'));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
    scripts: { dev: 'vite' },
    dependencies: { vite: '^7.0.0' },
    packageManager: 'definitely-not-a-real-manager@1.0.0'
  }));
  const report = await scanProject(root, { trusted: false, checkPorts: false });
  assert.equal(report.issues.some(i => i.id === 'node.manager.unknown'), true);
  await fs.rm(root, { recursive: true, force: true });
});

test('Yarn Plug’n’Play counts as installed dependency state', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'freshclone-pnp-'));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
    dependencies: { react: '^19.0.0' },
    packageManager: 'yarn@4.0.0'
  }));
  await fs.writeFile(path.join(root, 'yarn.lock'), '# lock');
  await fs.writeFile(path.join(root, '.pnp.cjs'), 'module.exports = {};');
  const report = await scanProject(root, { trusted: false, checkPorts: false });
  assert.equal(report.issues.some(i => i.id === 'node.dependencies.missing'), false);
  assert.equal(report.issues.some(i => i.id === 'node.dependencies.present'), true);
  await fs.rm(root, { recursive: true, force: true });
});
