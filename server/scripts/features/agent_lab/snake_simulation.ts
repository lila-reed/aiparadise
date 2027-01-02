import { readFile } from 'node:fs/promises';
import { runSimulationWorker, saveBenchmarkGame, type MatchPlayerIdentity, type MatchResult, type BenchmarkResult, type BenchmarkMatch, type CompetitionBot } from './simulation_worker.js';
import type { AgentWorkspace } from './agent_workspace.js';
import toolFeedback from '../../../lilanode/server/config/agents/tool_feedback.json' with { type: 'json' };
import { MATCH_MODE, MATCH_OPERATION, PRIMARY_MATCH_SEAT, SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { z } from 'zod';
import { LLM_CONSTANTS } from '../../../lilanode/server/scripts/llm_apis/constants.js';
import { findSnakeRuleError, SNAKE_RULE_FIELDS, type SnakeRules } from '../../../resources/scripts/common/games/snake01/snake_rules.js';
import { readSnakeSimulation, type SnakeSimulation } from './snake_configuration.js';
import { UTF8_ENCODING } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import { agentTextTemplate, renderAgentText } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_text.js';
import { localLiveLimits, type LocalProgress } from './local_live.js';

const RULE_SCHEMA = z.strictObject(Object.fromEntries(SNAKE_RULE_FIELDS.map(({ key }) => [key, z.int()])) as Record<keyof SnakeRules, z.ZodInt>);
const MODE_SCHEMA = z.enum(MATCH_MODE);
const EMPTY_OPTIONS = z.strictObject({});
const DOCUMENT_URL = new URL('../../../../doc/games/snake01/snake01-rules.md', import.meta.url);
const GAME_URL = new URL('../../../resources/scripts/common/games/snake01/', import.meta.url);
const INTERFACE_URL = new URL(SNAKE01_MATCH.interfaceFile, GAME_URL);
const EXAMPLE_URL = new URL('snakeGameBotExample.js', GAME_URL);
const WORKER_URL = new URL('snake_bot_worker.mjs', import.meta.url);
/** 宿主与它启动的对局执行器共用同一份反馈配置。 */
const SNAKE_FEEDBACK = {
  ...toolFeedback.snake,
  turnError: agentTextTemplate('turn', 'message').parse(toolFeedback.snake.turnError),
};

/** 页面可发起的两种测试。 */
type MatchMode = (typeof MATCH_MODE)[keyof typeof MATCH_MODE];
/** 只读预先允许向模型公开的三份资料。 */
async function readSnakeSpec() {
  const [rules, botInterface, exampleBot] = await Promise.all([DOCUMENT_URL, INTERFACE_URL, EXAMPLE_URL].map((url) => readFile(url, UTF8_ENCODING)));
  return { rules, botInterface, exampleBot };
}

/** 用固定种子运行候选评测。 */
async function benchmarkSnake(source: string, interfaceSource: string, settings: SnakeSimulation, matchesPerTest: number,
  signal: AbortSignal, workspace?: AgentWorkspace, onGame?: (item: object) => Promise<void>): Promise<BenchmarkResult & { matches: BenchmarkMatch[] }> {
  const matches: BenchmarkMatch[] = [];
  const value = await runSimulationWorker<BenchmarkResult>(WORKER_URL, {
    operation: MATCH_OPERATION.benchmark, source, interfaceSource, settings, matchesPerTest, feedback: SNAKE_FEEDBACK,
  }, { ...settings, onBenchmark: async game => {
    matches.push(await saveBenchmarkGame(game, workspace, onGame));
  } }, signal);
  return { ...value, matches };
}

/** 运行一次页面发起的模拟对局并导出引擎录像。 */
function simulateSnake(source: string, interfaceSource: string, settings: SnakeSimulation, mode: MatchMode, seed: number, signal: AbortSignal,
  candidate?: MatchPlayerIdentity): Promise<MatchResult> {
  return execute({ operation: MATCH_OPERATION.match, source, interfaceSource, settings, candidate, match: { seed, mode, seat: PRIMARY_MATCH_SEAT } }, settings, signal);
}

/** 让所有独立的 Bot 沙箱在一份真实棋盘上执行。 */
function simulateCompetition(bots: CompetitionBot[], interfaceSource: string, settings: SnakeSimulation,
  rules: SnakeRules, maxTurns: number, seed: number, signal: AbortSignal, progress?: LocalProgress): Promise<MatchResult> {
  return runSimulationWorker(WORKER_URL, {
    operation: MATCH_OPERATION.competition, bots, interfaceSource, settings, rules, maxTurns, seed,
    live: Boolean(progress?.onView), feedback: SNAKE_FEEDBACK,
  }, localLiveLimits(settings, progress, maxTurns, 10), signal);
}

/** 为早期的实验台录像补上可从原任务确认的玩家身份。 */
function addSnakeReplayIdentity(json: string, candidate: MatchPlayerIdentity): string {
  const dataset = JSON.parse(json) as { players: Array<{ playerId: string; username?: string; nickname?: string }> };
  let updated = false;
  for (const player of dataset.players) {
    if (player.username !== undefined) continue;
    if (player.playerId === SNAKE01_MATCH.baselinePlayerId) {
      player.username = SNAKE01_MATCH.systemBotUsername;
      updated = true;
    } else if (player.playerId === SNAKE01_MATCH.candidatePlayerId) {
      player.username = candidate.username;
      player.nickname ??= candidate.nickname;
      updated = true;
    }
  }
  return updated ? JSON.stringify(dataset) : json;
}

/** 与其他游戏共用进程生命周期，反馈只传给贪吃蛇执行器。 */
function execute<T>(workerData: object, settings: SnakeSimulation, signal: AbortSignal): Promise<T> {
  return runSimulationWorker(WORKER_URL, { ...workerData, feedback: SNAKE_FEEDBACK }, settings, signal);
}

/** 根据 JSON 配置装配 Snake01 的规则读取及模拟。 */
export function createSnakeRuntime(input: unknown) {
  const settings = readSnakeSimulation(input);
  const { width, height, maximumHealth, beanHealthRestore, healthCostPerTurn, maxTurns } = settings;
  return {
    simulation: settings,
    maxTurns,
    keepHistory: false,
    readRematch: (body: unknown): { rules?: object; seed?: number } => EMPTY_OPTIONS.parse(body),
    competitionPrompt: (rules: object, playerCount: number, index: number, turns: number, template: string) =>
      renderAgentText(template, { playerCount, maxTurns: turns, rules: JSON.stringify(rules), seat: index + 1 }),
    readRules: (raw: unknown) => RULE_SCHEMA.parse(raw),
    rosterError: (raw: unknown, count?: number) => findSnakeRuleError(RULE_SCHEMA.parse(raw), count)?.message,
    readMode: (mode: string) => MODE_SCHEMA.parse(mode),
    readSpec: async () => {
      const spec = await readSnakeSpec();
      const benchmarkRules = JSON.stringify({ width, height, maximumHealth, beanHealthRestore, healthCostPerTurn, maxTurns });
      return { ...spec, rules: `${spec.rules}${LLM_CONSTANTS.text.separator}${toolFeedback.snake.benchmarkRulesHeading}\n${benchmarkRules}` };
    },
    benchmark: (source: string, api: string, matchesPerTest: number, signal: AbortSignal, workspace?: AgentWorkspace,
      onGame?: (item: object) => Promise<void>) =>
      benchmarkSnake(source, api, settings, matchesPerTest, signal, workspace, onGame),
    simulate: (source: string, api: string, mode: string, seed: number, signal: AbortSignal, candidate: MatchPlayerIdentity) =>
      simulateSnake(source, api, settings, MODE_SCHEMA.parse(mode), seed, signal, candidate),
    simulateMatch: (bots: CompetitionBot[], api: string, rules: unknown, turns: number, seed: number, signal: AbortSignal, progress?: LocalProgress) =>
      simulateCompetition(bots, api, settings, RULE_SCHEMA.parse(rules), turns, seed, signal, progress),
    addReplayIdentity: addSnakeReplayIdentity,
  };
}

export { readSnakeSpec, benchmarkSnake, simulateSnake, simulateCompetition, addSnakeReplayIdentity };
export type { MatchMode, MatchPlayerIdentity, BenchmarkResult, MatchResult, CompetitionBot };
