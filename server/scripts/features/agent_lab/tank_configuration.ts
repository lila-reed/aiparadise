import { z } from 'zod';
import configuration from '../../../config/agents/tank.json' with { type: 'json' };
import type { GameCatalog, GameDefinition } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_configuration.js';
import { MAX_MATCH_SEED } from '../../../resources/scripts/common/match_protocol.js';
import { TANK_RULES } from '../../../resources/scripts/common/games/tank/tank_engine.js';
import { TANK_ARENAS, TANK_GAME, TANK_TEST_MODES } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { TANK_FORMATS } from '../../../resources/scripts/common/games/tank/tank_tournament.js';

/** 比赛只开放赛制、地图、轮次，模型连接和计算预算由服务器持有。 */
export const TANK_RULE_SCHEMA = z.strictObject({
  format: z.enum(Object.keys(TANK_FORMATS) as (keyof typeof TANK_FORMATS)[]),
  arena: z.enum(Object.keys(TANK_ARENAS) as (keyof typeof TANK_ARENAS)[]),
  rounds: z.int().min(1),
}).refine(rules => rules.rounds <= TANK_FORMATS[rules.format].maxRounds);
/** 既有提交可换赛制和种子运行，不允许客户端调整计算预算。 */
export const TANK_REMATCH_SCHEMA = z.strictObject({
  rules: TANK_RULE_SCHEMA.optional(), seed: z.int().nonnegative().max(MAX_MATCH_SEED).optional(),
});
export const TANK_MODE_SCHEMA = z.enum(Object.keys(TANK_TEST_MODES) as (keyof typeof TANK_TEST_MODES)[]);
export type TankRules = z.infer<typeof TANK_RULE_SCHEMA>;

/** 固定种子与独立 Worker、QuickJS 的内存和时间上限。 */
export const TANK_SIMULATION_SCHEMA = z.strictObject({
  maxTicks: z.int().positive().max(TANK_RULES.maxTicks),
  turnTimeoutMs: z.int().positive(),
  loadTimeoutMs: z.int().positive(),
  workerTimeoutMs: z.int().positive(),
  workerHeapLimitMb: z.int().positive(),
  workerYoungGenerationLimitMb: z.int().positive(),
  sandboxMemoryLimitBytes: z.int().positive(),
  sandboxStackLimitBytes: z.int().positive(),
  benchmarkSeeds: z.array(z.int().nonnegative().max(MAX_MATCH_SEED)).min(1).max(10),
});

/** 将本站的规则和提示词加入已加载的游戏目录，不改变其他宿主的默认游戏。 */
export function registerTankAgent(catalog: GameCatalog) {
  if (catalog.games.has(TANK_GAME)) return;
  const game: GameDefinition = structuredClone(configuration);
  for (const tool of game.tools) {
    if (!Object.hasOwn(catalog.tools, tool)) throw new Error('坦克大战引用了未知工具 ' + tool);
  }
  if (![game.maxSteps, game.maxOutputTokens, game.maxTestBatches, game.matchesPerTest, game.timeLimitSeconds]
    .every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('坦克编程预算必须为正整数');
  catalog.games.set(TANK_GAME, new Map([[game.id, game]]));
}

/** 提示使用运行时的阵营和出生位，不向选手泄露其他提交或模型配置。 */
export function tankCompetitionPrompt(raw: object, count: number, index: number, maxTicks: number) {
  const { format, arena, rounds } = TANK_RULE_SCHEMA.parse(raw);
  const { name, description } = TANK_FORMATS[format];
  return [
    `本场为坦克${name}，地图为${TANK_ARENAS[arena]}（${arena}），${rounds} 轮，单局最多 ${maxTicks} 帧。`,
    `共 ${count} 位选手，你的报名顺序为第 ${index + 1} 位。${description}`,
    '各局可能换边，每次按 view.self.id 与 view.self.team 判断身份。胜 3 分、平 1 分、负 0 分，同分比击杀。超时或返回非法操作将当局弃权。',
  ].join('\n');
}
