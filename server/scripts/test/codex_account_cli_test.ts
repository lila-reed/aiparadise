import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  runCodexAccountCli, type CodexAccountCliDependencies,
} from '../../lilanode/server/scripts/agent_tools/codex/account_cli.js';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import {
  CODEX_ACCOUNTS, codexHome, getCodexChoices, isChatGptLoggedIn, listCodexChoices, subscriptionClient,
  type CodexAccount,
} from '../../lilanode/server/scripts/agent_tools/codex/accounts.js';
import { createCodexRuntime } from '../../lilanode/server/scripts/agent_tools/codex/runtime.js';

/** 测试用账号均为虚构配置，不涉及本机真实认证数据。 */
const TEST_ACCOUNTS: CodexAccount[] = [{ id: 'offline-test', name: '离线测试', allowedUserIds: [] }];

test('订阅配置拒绝路径、重复 ID 和凭据，仅检查授权发起人选中的账户', async () => {
  const account = { id: 'player', name: '我的账户', allowedUserIds: [42], model: 'test' };
  for (const invalid of [{ id: '../escape' }, { id: 'PLAYER' }, { apiKey: 'test' }, { home: 'other' }]) {
    assert.equal(CODEX_ACCOUNTS.safeParse([{ ...account, ...invalid }]).success, false);
  }
  assert.equal(CODEX_ACCOUNTS.safeParse([account, account]).success, false);
  const accounts = CODEX_ACCOUNTS.parse([...TEST_ACCOUNTS, account, { ...account, id: 'second' }]);
  const calls: string[] = [];
  const selected = new Set(['player', 'offline-test']);
  const check = async (id: string) => { calls.push(id); return true; };
  assert.deepEqual(await listCodexChoices(accounts, 2, selected, check), []);
  assert.deepEqual(await listCodexChoices(accounts, 42, selected, check),
    [{ id: 'player', name: account.name, model: 'test', loggedIn: true }]);
  assert.deepEqual(calls, ['player']);
});

test('订阅 SDK 强制使用 ChatGPT，独立目录中无登录时拒绝执行，不读取系统密钥', async () => {
  const id = randomUUID();
  const client = subscriptionClient(id);
  assert.notEqual(client.env.CODEX_HOME, codexHome('other'));
  assert.equal(client.env.CODEX_HOME, codexHome(id));
  for (const key of ['CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_ACCESS_TOKEN']) {
    assert.equal(key in client.env, false);
  }
  assert.equal('apiKey' in client, false);
  assert.equal(client.config.forced_login_method, 'chatgpt');
  assert.equal(client.config.model_provider, 'subscription');
  const provider = client.config.model_providers.subscription;
  assert.equal(provider.requires_openai_auth, true);
  assert.equal(provider.supports_websockets, false);
  assert.equal('base_url' in provider || 'env_key' in provider, false);
  await mkdir(codexHome(id), { recursive: true });
  try {
    assert.equal(await isChatGptLoggedIn(id), false);
    const session = await createCodexRuntime({ accountId: id }).createSession({
      id: 'test', name: '测试', instructions: '不应发起模型调用',
    });
    await assert.rejects(session.generate('测试'), /登录所选 ChatGPT/);
  } finally {
    await rm(codexHome(id), { recursive: true, force: true, maxRetries: 3 });
  }
});

const LIVE_ACCOUNT = process.env.CODEX_SUBSCRIPTION_TEST;
const LIVE_OWNER = Number(process.env.CODEX_SUBSCRIPTION_OWNER);
test('使用已授权订阅账户通过统一接口完成一次真实请求', {
  skip: !LIVE_ACCOUNT && '需要指定 CODEX_SUBSCRIPTION_TEST 和 CODEX_SUBSCRIPTION_OWNER',
}, async () => {
  const [account] = await getCodexChoices(LIVE_OWNER, new Set([LIVE_ACCOUNT!]));
  assert.ok(account?.loggedIn, '请检查账户授权和 ChatGPT 登录');
  const runtime = createCodexRuntime({ accountId: account.id, model: account.model });
  const session = await runtime.createSession({ id: 'test', name: '登录测试', instructions: '只回复用户指定的文本。' });
  const answer = await session.generate('请只回复 OK');
  assert.equal(answer.text.trim(), 'OK');
});

/** 构造完全离线的 CLI 依赖，并记录每次子进程调用。 */
function makeDependencies(calls: unknown[], loggedIn = false): CodexAccountCliDependencies {
  return {
    loadAccounts: async () => TEST_ACCOUNTS,
    getHome: id => `X:/isolated/${id}`,
    getEnv: id => ({ CODEX_HOME: `X:/isolated/${id}` }),
    isLoggedIn: async () => loggedIn,
    makeDirectory: async path => { calls.push({ directory: path }); },
    run: (executable, args, options) => {
      calls.push({ executable, args, options });
      return 0;
    },
    resolveCli: () => 'offline-codex.js',
  };
}

test('无效操作、参数和未配置账号被拒绝，且不启动 CLI', async () => {
  const calls: unknown[] = [];
  const deps = makeDependencies(calls);
  assert.equal(await runCodexAccountCli(['login'], deps), 2);
  assert.equal(await runCodexAccountCli(['login', '../other'], deps), 2);
  assert.equal(await runCodexAccountCli(['login', 'unknown'], deps), 2);
  assert.deepEqual(calls, []);
});

test('登录操作只为配置账号创建目录并启动隔离的交互 CLI', async () => {
  const calls: any[] = [];
  const code = await runCodexAccountCli(['login', 'offline-test'], makeDependencies(calls));
  assert.equal(code, 0);
  assert.deepEqual(calls[0], { directory: 'X:/isolated/offline-test' });
  assert.equal(calls[1].args[0], 'offline-codex.js');
  assert.deepEqual(calls[1].args.slice(1), [
    '-c', 'cli_auth_credentials_store="file"', '-c', 'forced_login_method="chatgpt"', 'login',
  ]);
  assert.equal(calls[1].options.cwd, 'X:/isolated/offline-test');
  assert.deepEqual(calls[1].options.env, { CODEX_HOME: 'X:/isolated/offline-test' });
  assert.equal(calls[1].options.stdio, 'inherit');
});

test('device-login 使用 CLI 的设备授权交互', async () => {
  const calls: any[] = [];
  await runCodexAccountCli(['device-login', 'offline-test'], makeDependencies(calls));
  assert.deepEqual(calls[1].args.slice(-2), ['login', '--device-auth']);
});

test('status 只查询状态函数，并通过退出码区分登录状态', async () => {
  const calls: unknown[] = [];
  assert.equal(await runCodexAccountCli(['status', 'offline-test'], makeDependencies(calls, true)), 0);
  assert.equal(await runCodexAccountCli(['status', 'offline-test'], makeDependencies(calls, false)), 1);
  assert.deepEqual(calls, []);
});

test('logout 在账号专属目录中启动 CLI', async () => {
  const calls: any[] = [];
  await runCodexAccountCli(['logout', 'offline-test'], makeDependencies(calls));
  assert.deepEqual(calls[1].args.slice(1), ['-c', 'cli_auth_credentials_store="file"', 'logout']);
});
