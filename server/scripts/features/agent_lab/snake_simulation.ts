import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import toolFeedback from '../../../lilanode/server/config/agents/tool_feedback.json' with { type: 'json' };
import { MATCH_MODE, MATCH_OPERATION, PRIMARY_MATCH_SEAT, SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import type { SnakeRules } from '../../../resources/scripts/common/games/snake01/snake_rules.js';
import type { SnakeSimulation } from './snake_configuration.js';
import { UTF8_ENCODING } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import { agentTextTemplate } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_text.js';

const DOCUMENT_URL = new URL('../../../../doc/games/snake01/snake01-rules.md', import.meta.url);
const GAME_URL = new URL('../../../resources/scripts/common/games/snake01/', import.meta.url);
const INTERFACE_URL = new URL(SNAKE01_MATCH.interfaceFile, GAME_URL);
const EXAMPLE_URL = new URL('snakeGameBotExample.js', GAME_URL);
const WORKER_URL = new URL('snake_bot_worker.mjs', import.meta.url);
const WORKER_EXEC_ARGS = ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'];
/** 宿主与它启动的对局执行器共用同一份反馈配置。 */
const SNAKE_FEEDBACK = {
  ...toolFeedback.snake,
  turnError: agentTextTemplate('turn', 'message').parse(toolFeedback.snake.turnError),
};

/** 页面可发起的两种测试。 */
type MatchMode = (typeof MATCH_MODE)[keyof typeof MATCH_MODE];
/** 由服务器查证的 Bot 账户信息。旧任务可能只保存了昵称。 */
interface MatchPlayerIdentity {
  username?: string;
  nickname: string;
}
/** 对局概要与可下载回放。 */
interface MatchResult {
  summary: Record<string, unknown>;
  replay: Record<string, unknown>;
}
/** 由比赛调度器验证的参赛者与源码。 */
interface CompetitionBot extends MatchPlayerIdentity {
  /** 录像和比赛结果共用的席位 ID。 */
  playerId: string;
  /** 从归档读取并核对哈希的提交源码。 */
  source: string;
}
/** Agent 用于迭代和验收的测评结果。 */
interface BenchmarkResult {
  passed: boolean;
  report: string;
}

/** 只读预先允许向模型公开的三份资料。 */
async function readSnakeSpec() {
  const [rules, botInterface, exampleBot] = await Promise.all([DOCUMENT_URL, INTERFACE_URL, EXAMPLE_URL].map((url) => readFile(url, UTF8_ENCODING)));
  return { rules, botInterface, exampleBot };
}

/** 用固定种子运行候选评测。 */
function benchmarkSnake(source: string, interfaceSource: string, settings: SnakeSimulation, matchesPerTest: number,
  signal: AbortSignal): Promise<BenchmarkResult> {
  return execute({ operation: MATCH_OPERATION.benchmark, source, interfaceSource, settings, matchesPerTest }, settings, signal);
}

/** 运行一次页面发起的模拟对局并导出引擎录像。 */
function simulateSnake(source: string, interfaceSource: string, settings: SnakeSimulation, mode: MatchMode, seed: number, signal: AbortSignal,
  candidate?: MatchPlayerIdentity): Promise<MatchResult> {
  return execute({ operation: MATCH_OPERATION.match, source, interfaceSource, settings, candidate, match: { seed, mode, seat: PRIMARY_MATCH_SEAT } }, settings, signal);
}

/** 让所有独立的 Bot 沙箱在一份真实棋盘上执行。 */
function simulateCompetition(bots: CompetitionBot[], interfaceSource: string, settings: SnakeSimulation,
  rules: SnakeRules, maxTurns: number, seed: number, signal: AbortSignal): Promise<MatchResult> {
  return execute({ operation: MATCH_OPERATION.competition, bots, interfaceSource, settings, rules, maxTurns, seed }, settings, signal);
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

/** 在无宿主环境变量的 Worker 中运行真实引擎及受限 QuickJS 实例。 */
function execute<T>(workerData: object, settings: SnakeSimulation, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_URL, { workerData: { ...workerData, feedback: SNAKE_FEEDBACK }, env: {}, execArgv: WORKER_EXEC_ARGS,
      resourceLimits: { maxOldGenerationSizeMb: settings.workerHeapLimitMb, maxYoungGenerationSizeMb: settings.workerYoungGenerationLimitMb } });
    const timer = setTimeout(() => finish(new Error(SNAKE_FEEDBACK.workerTimeout)), settings.workerTimeoutMs);
    const abort = () => finish(new Error(SNAKE_FEEDBACK.workerCancelled));
    let settled = false;
    /** 完成并清理计时器，结束 Worker 后才释放上层测试额度。 */
    function finish(error?: Error, result?: T): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void worker.terminate().then(() => {
        if (error) reject(error);
        else resolve(result as T);
      }, reject);
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (message: { ok: boolean; value?: T; error?: string }) =>
      finish(message.ok ? undefined : new Error(message.error), message.value));
    worker.once('error', () => finish(new Error(SNAKE_FEEDBACK.workerFailed)));
    worker.once('exit', () => finish(new Error(SNAKE_FEEDBACK.workerNoResult)));
    if (signal.aborted) abort();
  });
}

export { readSnakeSpec, benchmarkSnake, simulateSnake, simulateCompetition, addSnakeReplayIdentity };
export type { MatchMode, MatchPlayerIdentity, BenchmarkResult, MatchResult, CompetitionBot };
