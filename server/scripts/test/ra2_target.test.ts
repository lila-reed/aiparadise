import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverRa2Packages, normalizeRa2Address, readRa2TargetSettings, saveRa2Address } from '../features/agent_lab/ra2_target.js';

test('红警服务地址仅接受本机且持久保存、留空恢复自动发现', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ra2-target-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'config.json');
  assert.deepEqual(readRa2TargetSettings(file), { address: '' });
  for (const invalid of ['http://evil.test:3021', 'http://127.0.0.1:65536', 'http://127.0.0.1:3021/path', 'http://127.0.0.1:3021@evil.test', 'file:///etc/passwd']) {
    assert.throws(() => normalizeRa2Address(invalid));
  }
  assert.equal(saveRa2Address('localhost:14008', file).address, 'http://127.0.0.1:14008');
  assert.equal(readRa2TargetSettings(file).address, 'http://127.0.0.1:14008');
  assert.equal(saveRa2Address('', file).address, '');
});

test('项目 npm 安装优先于隔离安装，无安装时不猜测任意路径', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ra2-discovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, 'project'), isolated = join(project, '.bin', 'ra2remake');
  const install = (root: string) => {
    for (const name of ['client', 'server', 'engine']) {
      const pkg = join(root, 'node_modules', '@ra2remake', name);
      mkdirSync(join(pkg, 'apps', 'headless'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@ra2remake/' + name, main: 'index.js' }));
      writeFileSync(join(pkg, 'index.js'), '');
      writeFileSync(join(pkg, 'apps', 'headless', 'packages.js'), '');
    }
  };
  mkdirSync(project, { recursive: true });
  assert.equal(discoverRa2Packages(project, { address: '' }), undefined);
  install(isolated);
  assert.equal(discoverRa2Packages(project, { address: '' }), isolated);
  install(project);
  assert.equal(discoverRa2Packages(project, { address: '' }), project);
});
