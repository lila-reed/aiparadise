import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';

/** 冒烟测试使用的 Agent、工具和预期结果。 */
const SMOKE_TEST = {
  programmerId: 'snake-programmer',
  reviewerId: 'snake-reviewer',
  skillId: 'snake-wall-review',
  caseToolId: 'get_game_spec',
  reviewToolId: 'review_snake_move',
  headX: 1,
  width: 8,
  wallX: 0,
  direction: 'left',
  wallRule: '棋盘最外圈是墙，向左一步令 x 减一。',
  reason: 'wallCollision',
  prompt: '请诊断固定冒烟局面，按系统指令读取用例并委派规则审查，给出真实的审查编号和原因。',
  timeoutMs: 60_000,
} as const;

/** 使用冒烟配置指定的 DeepSeek 模型验证真实工具调用及子 Agent 委派。 */
async function runSmokeTest(): Promise<void> {
  const key = process.env.AGENT_MATCH_TEST_KEY;
  assert.ok(key, '需要为临时测试库提供 AGENT_MATCH_TEST_KEY');
  const llmConfig = await LLMConfig.load();
  initializeSqliteManager(':memory:');
  const db = getSqliteManager();
  const admin = db.createUser('smoke-admin', EUserRole.SuperAdministrator);
  db.models.addKey('deepseek', key, admin.id);
  // 用例号和审查号仅由对应工具生成，借此验证模型确实取得了工具返回值。
  const caseId = randomUUID();
  const reviewId = randomUUID();
  let caseReads = 0;
  let reviews = 0;

  await initializeAgentManager({
    storageDirectory: ':memory:',
    configUrl: new URL('./fixtures/mastra_agents_smoke.json', import.meta.url),
    llmConfig,
    toolHandlers: {
      read_smoke_case: () => {
        caseReads++;
        return { caseId, headX: SMOKE_TEST.headX, width: SMOKE_TEST.width, direction: SMOKE_TEST.direction, rule: SMOKE_TEST.wallRule };
      },
      review_smoke_case: (input) => {
        assert.deepEqual(input, { caseId, targetX: SMOKE_TEST.wallX });
        reviews++;
        return { reviewId, reason: SMOKE_TEST.reason };
      },
    },
  });

  const manager = getAgentManager();
  const [programmer, sameAgent, reviewer] = await Promise.all([
    manager.getAgent(SMOKE_TEST.programmerId),
    manager.getAgent(SMOKE_TEST.programmerId),
    manager.getAgent(SMOKE_TEST.reviewerId),
  ]);
  assert.equal(programmer, sameAgent);
  assert.equal((await programmer.listAgents())[SMOKE_TEST.reviewerId], reviewer);
  assert.ok((await programmer.listTools())[SMOKE_TEST.caseToolId]);
  assert.ok((await reviewer.listTools())[SMOKE_TEST.reviewToolId]);
  assert.equal((await programmer.getSkill(SMOKE_TEST.skillId))?.name, SMOKE_TEST.skillId);
  const instructions = await programmer.getInstructions();
  assert.match(String(instructions), /Bot 程序员[\s\S]*固定局面/);
  console.log('通过：JSON 配置装配、指令组合、Skill 和子 Agent 注册、并发复用。');

  const result = await programmer.generate(SMOKE_TEST.prompt, { abortSignal: AbortSignal.timeout(SMOKE_TEST.timeoutMs) });
  assert.ok(caseReads > 0, '主 Agent 应实际调用用例工具');
  assert.ok(reviews > 0, '子 Agent 应以真实用例编号调用审查工具');
  assert.ok(result.text.includes(reviewId), '最终响应应包含审查工具生成的编号');
  assert.ok(result.text.includes(SMOKE_TEST.reason), '最终响应应包含审查工具返回的原因');
  console.log('通过：DeepSeek 调用了主 Agent 工具和子 Agent 工具，并引用了实际审查结果。');
}

runSmokeTest().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
