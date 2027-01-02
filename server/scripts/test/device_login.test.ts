import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { ChildProcess } from 'node:child_process';
import { DeviceLoginManager, type DeviceLoginDependencies } from '../../lilanode/server/scripts/agent_tools/codex/device_login.js';

/** 离线测试专用账号，不对应也不会写入本机 Codex 认证目录。 */
const OFFLINE_ACCOUNT_ID = 'device-login-offline-test';
/** 第二个离线账号用于覆盖管理员并发限制。 */
const SECOND_OFFLINE_ACCOUNT_ID = 'device-login-offline-test-two';

/** 模拟带 stdout/stderr 的 CLI 子进程并允许测试触发结束事件。 */
class FakeChild extends EventEmitter {
  /** 模拟标准输出流。 */
  readonly stdout = new PassThrough();
  /** 模拟标准错误流。 */
  readonly stderr = new PassThrough();
  /** 记录是否收到终止请求。 */
  killed = false;
  /** 模拟子进程终止。 */
  kill(): boolean { this.killed = true; return true; }
  /** 发送模拟退出通知。 */
  close(code: number | null): void { this.emit('close', code); }
}

/** 组装不启动真实 CLI、也不访问真实账号目录的依赖。 */
function makeDependencies(children: FakeChild[], loggedIn = false, clock = { value: 10_000 }, expiries: Array<() => void> = []): DeviceLoginDependencies {
  return {
    getHome: id => `X:/offline/${id}`,
    getEnv: id => ({ CODEX_HOME: `X:/offline/${id}` }),
    isLoggedIn: async () => loggedIn,
    makeDirectory: () => undefined,
    startProcess: () => {
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcess;
    },
    resolveCommand: () => ({ executable: 'offline-fake-codex', prefixArgs: [] }),
    now: () => clock.value,
    scheduleExpiry: callback => { expiries.push(callback); return { cancel: () => undefined }; },
  };
}

/** 等待启动逻辑完成，确保事件监听器已绑定。 */
async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

test('设备登录只回传校验后的固定 URL 和验证码，并限制查询者与账号并发', async () => {
  const children: FakeChild[] = [];
  const manager = new DeviceLoginManager(makeDependencies(children));
  const taskId = manager.start(71, OFFLINE_ACCOUNT_ID);
  const duplicateId = manager.start(72, OFFLINE_ACCOUNT_ID);
  const adminDuplicateId = manager.start(71, SECOND_OFFLINE_ACCOUNT_ID);
  await settle();
  assert.equal(children.length, 1);
  assert.deepEqual(manager.status(72, taskId), undefined);
  assert.deepEqual(manager.status(72, duplicateId), { state: 'failed' });
  assert.deepEqual(manager.status(71, adminDuplicateId), { state: 'failed' });

  children[0].stdout.write('\u001b[32mOpen this page: https://auth.openai.com/codex/device\u001b[0m\r\n');
  children[0].stdout.write('1. Enter this one-time code after you are signed in (expires in 15 minutes)\r\n');
  children[0].stderr.write('\u001b[32mABCD-1234\u001b[0m\nSensitive fake stderr that must not be returned');
  assert.deepEqual(manager.status(71, taskId), {
    state: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'ABCD-1234',
  });
  children[0].close(0);
  await settle();
  assert.deepEqual(manager.status(71, taskId), { state: 'failed' });
  manager.stop();
});

test('设备登录仅在隔离登录状态确认后成功，取消和停机都会终止子进程', async () => {
  const children: FakeChild[] = [];
  const manager = new DeviceLoginManager(makeDependencies(children, true));
  const taskId = manager.start(8, OFFLINE_ACCOUNT_ID);
  await settle();
  assert.equal(manager.cancel(9, taskId), false);
  assert.equal(manager.cancel(8, taskId), true);
  assert.equal(children[0].killed, true);
  assert.deepEqual(manager.status(8, taskId), { state: 'failed' });

  const secondId = manager.start(8, OFFLINE_ACCOUNT_ID);
  await settle();
  children[1].close(0);
  await settle();
  assert.deepEqual(manager.status(8, secondId), { state: 'success' });

  const thirdId = manager.start(8, OFFLINE_ACCOUNT_ID);
  await settle();
  manager.stop();
  assert.equal(children[2].killed, true);
  assert.equal(manager.status(8, thirdId), undefined);
});

test('任务过期后被清理并终止仍在运行的登录进程', async () => {
  const children: FakeChild[] = [];
  const clock = { value: 100 };
  const expiries: Array<() => void> = [];
  const manager = new DeviceLoginManager(makeDependencies(children, false, clock, expiries));
  const taskId = manager.start(21, OFFLINE_ACCOUNT_ID);
  await settle();
  children[0].stdout.write('1. Enter this one-time code (expires in 15 minutes)\r\n\u001b[36mZXCV-9876\u001b[0m\r\n');
  assert.deepEqual(manager.status(21, taskId), { state: 'starting' });
  children[0].stdout.write('https://auth.openai.com/codex/device');
  assert.deepEqual(manager.status(21, taskId), { state: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'ZXCV-9876' });
  clock.value += 15 * 60 * 1000 + 1;
  expiries[0]();
  assert.equal(children[0].killed, true);
  assert.deepEqual(manager.status(21, taskId), { state: 'failed' });
  manager.stop();
});
