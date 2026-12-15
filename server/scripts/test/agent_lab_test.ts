import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { AGENT_EVENT, AGENT_LAB_API, AGENT_RUN_STATUS, HTTP_METHOD, HTTP_STATUS, JSON_MEDIA_TYPE, MATCH_MODE, MAX_MATCH_SEED, SNAKE01_MATCH } from '../../resources/scripts/common/agent_lab_protocol.js';
import { initializeAIUserManager } from '../ai_user/ai_user_manager.js';
import { AgentLab } from '../features/agent_lab/agent_lab.js';
import { initializeAgentManager, getAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { readSnakeSimulation } from '../features/agent_lab/snake_configuration.js';
import { selectGameConfiguration } from '../../lilanode/server/scripts/agent_tools/mastra/agent_configuration.js';
import { readSnakeSpec, simulateSnake } from '../features/agent_lab/snake_simulation.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';
import { AGENT_TOOL } from '../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { LLM_CONSTANTS } from '../../lilanode/server/scripts/llm_apis/constants.js';

/** 端到端测试专用账号、地址及等待预算。 */
const LAB_TEST = {
  sqlitePath: ':memory:',
  uploadDirectory: '.bin/uploads',
  ownerUsername: 'lab-test',
  otherUsername: 'lab-test-other',
  aiUsername: 'lab-test-ai',
  aiNickname: 'DeepSeek 集成测试',
  aiBaseId: 'deepseek',
  host: '127.0.0.1',
  automaticPort: 0,
  workerTimeoutMs: 8_000,
  runnerGraceMs: 15_000,
  pollMs: 600,
  expectedSandboxTurns: 2,
} as const;
const ENGINE_URL = new URL('../../resources/scripts/common/games/snake01/index.js', import.meta.url);
const PROBE_BOT_IMPORT = `import {ISnakeGameBot} from './${SNAKE01_MATCH.interfaceFile}';`;
const FORBIDDEN_MODULE_BOT = `import 'node:fs'; export default class Bot {}`;
const INFINITE_LOOP_BOT = `${PROBE_BOT_IMPORT}
  export default class Bot extends ISnakeGameBot { getDirection() { while (true) {} } }`;
const LOGGED_TEST_EVENTS = new Set([AGENT_EVENT.benchmark, AGENT_EVENT.toolError, AGENT_EVENT.final]);

/** 使用内存数据库及真正的模型、沙箱和引擎验证实验台。 */
async function run(): Promise<void> {
  initializeSqliteManager(LAB_TEST.sqlitePath);
  initializeUploadManager(resolve(LAB_TEST.uploadDirectory));
  initializeLoginManager();
  initializeAIUserManager();
  await initializeAgentManager({ storageDirectory: ':memory:' });
  const catalog = getAgentManager().getGameCatalog();
  const config = selectGameConfiguration(catalog.games.get(SNAKE01_MATCH.gameId));
  assert.ok(config);
  const settings = readSnakeSimulation(config.simulation);
  const { botInterface } = await readSnakeSpec();
  const seed = settings.benchmarkSeeds[0];
  const { NativeJsonSerializer, SnakeDirection, SnakeGame, SnakeReplayDataset } = await import(ENGINE_URL.href);
  const simulate = (source: string) => simulateSnake(source, botInterface, settings, MATCH_MODE.solo, seed, AbortSignal.timeout(LAB_TEST.workerTimeoutMs));
  await assert.rejects(simulate(FORBIDDEN_MODULE_BOT), /未开放/);
  await assert.rejects(simulate(INFINITE_LOOP_BOT), /interrupted/i);
  const sandboxResult = await simulate(`${PROBE_BOT_IMPORT}
    export default class Bot extends ISnakeGameBot { getDirection() {
      if (typeof process !== 'undefined' || typeof require !== 'undefined' || typeof fetch !== 'undefined') throw Error('宿主能力暴露');
      return ${SnakeDirection.left};
    } }`);
  assert.equal(sandboxResult.summary.turns, LAB_TEST.expectedSandboxTurns);
  console.log('通过：禁止宿主模块与宿主 API，并按单回合时限停止无限循环。');

  const db = getSqliteManager();
  const owner = db.createUser(LAB_TEST.ownerUsername, EUserRole.OrdinaryUser);
  const other = db.createUser(LAB_TEST.otherUsername, EUserRole.OrdinaryUser);
  const ai = db.createUser(LAB_TEST.aiUsername, EUserRole.AIAgent, { nickname: LAB_TEST.aiNickname, avatarPath: '', aiBaseId: LAB_TEST.aiBaseId });
  const admin = db.createUser('lab-test-admin', EUserRole.SuperAdministrator);
  const provider = (await LLMConfig.load()).getProvider('deepseek');
  const key = process.env.AGENT_MATCH_TEST_KEY;
  assert.ok(key, '需要为临时测试库提供 AGENT_MATCH_TEST_KEY');
  db.models.addKey(provider.id, key, admin.id);
  db.models.setRoutes(ai.id, [{ provider: provider.id, model: provider.definition.default_model }]);
  const token = randomUUID();
  const otherToken = randomUUID();
  db.createLoginSession(token, owner.id);
  db.createLoginSession(otherToken, other.id);
  const lab = new AgentLab();
  const server = createServer((request, response) => {
    void lab.handle(request, new URL(request.url ?? '', `http://${LAB_TEST.host}`)).then((result) => {
      response.writeHead(result.statusCode, result.headers).end(result.body);
    });
  });
  await once(server.listen(LAB_TEST.automaticPort, LAB_TEST.host), 'listening');
  const origin = `http://${LAB_TEST.host}:${(server.address() as AddressInfo).port}${AGENT_LAB_API.root}`;
  const optionsPath = `/${AGENT_LAB_API.options}`;
  const runsPath = `/${AGENT_LAB_API.runs}`;
  const fetchApi = (path: string, body?: object, auth = token) => fetch(`${origin}${path}`, {
    method: body ? HTTP_METHOD.post : HTTP_METHOD.get,
    headers: { [LLM_CONSTANTS.http.authorizationHeader]: `${LLM_CONSTANTS.http.bearerPrefix}${auth}`, [LLM_CONSTANTS.http.contentTypeHeader]: JSON_MEDIA_TYPE },
    body: body && JSON.stringify(body),
  });
  try {
    assert.equal((await fetch(`${origin}${optionsPath}`)).status, HTTP_STATUS.unauthorized);
    const options = await (await fetchApi(optionsPath)).json();
    assert.equal(options.aiUsers.find(({ id }: { id: number }) => id === ai.id).available, true);
    const launch = await fetchApi(runsPath, { aiUserId: ai.id, game: SNAKE01_MATCH.gameId });
    assert.equal(launch.status, HTTP_STATUS.accepted);
    const { id } = await launch.json();
    const route = `${runsPath}/${id}`;
    assert.equal((await fetchApi(route, undefined, otherToken)).status, HTTP_STATUS.notFound);
    let latest = db.findAgentRun(id, owner.id);
    const timeout = Date.now() + catalog.settings.runTimeoutMs + LAB_TEST.runnerGraceMs;
    let cursor = 0;
    let sawRules = false;
    while (Date.now() < timeout) {
      const { events, hasMore } = await (await fetchApi(`${route}?${AGENT_LAB_API.afterParam}=${cursor}`)).json();
      for (const event of events) {
        cursor = event.id;
        if (event.type === AGENT_EVENT.toolCall && event.data.toolName === AGENT_TOOL.getGameSpec) sawRules = true;
        if (LOGGED_TEST_EVENTS.has(event.type)) {
          console.log(event.type, event.data.passed ?? event.data.status ?? '', event.data.report ?? event.data.message ?? event.data.error ?? '');
        }
      }
      latest = db.findAgentRun(id, owner.id);
      if (latest?.status !== AGENT_RUN_STATUS.running && latest?.status !== AGENT_RUN_STATUS.queued && !hasMore) break;
      await delay(LAB_TEST.pollMs);
    }
    assert.ok(sawRules, '任务应通过专用工具读取规则');
    assert.equal(latest?.status, AGENT_RUN_STATUS.completed, latest?.error ?? undefined);
    const { source } = await (await fetchApi(`${route}/${AGENT_LAB_API.source}`)).json();
    assert.match(source, /ISnakeGameBot/);
    const serializer = new NativeJsonSerializer();
    const testsPath = `${route}/${AGENT_LAB_API.tests}`;
    for (const mode of Object.values(MATCH_MODE)) {
      const simulation = await fetchApi(testsPath, { mode, seed: MAX_MATCH_SEED });
      assert.equal(simulation.status, HTTP_STATUS.ok);
      const { matches, ...first } = await simulation.json();
      assert.equal(matches.length, config.matchesPerTest);
      assert.deepEqual(first, matches[0]);
      for (const [index, match] of matches.entries()) {
        assert.equal(match.seed, (MAX_MATCH_SEED + index) % (MAX_MATCH_SEED + 1));
        assert.ok(match.replay.turns.length > 0);
        assert.equal(match.replay.players.length, mode === MATCH_MODE.solo ? 1 : 2);
        const [candidate, baseline] = match.replay.players;
        assert.equal(candidate.username, ai.username);
        assert.equal(candidate.nickname, ai.nickname);
        if (baseline) assert.equal(baseline.username, SNAKE01_MATCH.systemBotUsername);
        const download = await fetchApi(`${testsPath}/${match.id}`);
        assert.equal(download.status, HTTP_STATUS.ok);
        const saved = await download.text();
        assert.deepEqual(JSON.parse(saved), match.replay);
        const dataset = SnakeReplayDataset.fromJson(saved, serializer);
        const playback = SnakeGame.createReplay(dataset);
        playback.start();
        for (let turn = 0; turn < dataset.turnCount; turn++) playback.advanceTurn();
        assert.equal(playback.turnCount, match.replay.turnCount);
        assert.equal(playback.isReplayFinished, true);
        assert.equal(playback.isGameOver, match.replay.isGameOver);
      }
      console.log(`通过：一批 ${matches.length} 局 ${mode} 模拟，均可下载和播放。`);
    }
    console.log('通过：DeepSeek 实际读取规则、写入 Bot、评测并提交，任务归属与工作记录可查询。');
  } finally {
    await lab.stop();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    db.close();
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
