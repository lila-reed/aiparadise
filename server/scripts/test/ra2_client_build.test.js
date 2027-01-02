import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRa2ClientBuild, requireRa2BatchInput, verifyRa2BatchInput } from '../features/agent_lab/ra2_connection.mjs';

test('红警客户端预检识别旧 dist、源码或产物变化及隔离安装', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ra2-client-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dist = join(dir, 'dist');
  mkdirSync(dist);
  const entry = join(dist, 'index.js'), source = join(dir, 'index.ts'), stamp = join(dist, 'build-info.json');
  writeFileSync(entry, 'old');
  assert.doesNotThrow(() => checkRa2ClientBuild(entry)); // 隔离 npm 包没有源码
  writeFileSync(source, 'new');
  utimesSync(entry, 100, 100);
  utimesSync(source, 200, 200);
  assert.throws(() => checkRa2ClientBuild(entry), /编译产物过时/);
  const hash = data => createHash('sha256').update(data).digest('hex');
  writeFileSync(entry, 'new-output');
  writeFileSync(stamp, JSON.stringify({ source: hash('new'), output: hash('new-output') }));
  assert.doesNotThrow(() => checkRa2ClientBuild(entry));
  writeFileSync(source, 'changed');
  assert.throws(() => checkRa2ClientBuild(entry), /编译产物过时/);
  writeFileSync(source, 'new');
  writeFileSync(entry, 'changed-output');
  assert.throws(() => checkRa2ClientBuild(entry), /编译产物过时/);
});

test('红警联机席位无 sendBatch 时在发起模型请求前报错', () => {
  assert.throws(() => requireRa2BatchInput({ match: { send() {} } }), /缺少 sendBatch/);
  assert.doesNotThrow(() => requireRa2BatchInput({ match: { sendBatch() {} } }));
  let closed = 0;
  const kit = {
    clientEntry: join(tmpdir(), 'uninstalled-test', 'dist', 'index.js'),
    maps: new Map([['probe', { players: 2, modes: ['standard'], mapMod: 'ra2', hash: 'probe', sourcePack: 'ww:ra2' }]]),
    content: { prepare: () => ({ packs: [], id: 'probe' }) },
    scenario: () => ({ compiled: { lock: { simulationHash: 'probe' } } }),
    OnlineSeat: class { match = { close() { closed++; } }; },
  };
  assert.throws(() => verifyRa2BatchInput(kit), /缺少 sendBatch/);
  assert.equal(closed, 1);
  kit.OnlineSeat = class { match = { sendBatch() {}, close() { closed++; } }; };
  assert.doesNotThrow(() => verifyRa2BatchInput(kit));
  assert.equal(closed, 2);
});
