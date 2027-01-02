import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS } from 'quickjs-emscripten';
import { openBotSandbox } from './bot_sandbox.mjs';
import { MATCH_MODE, MATCH_OPERATION, MAX_MATCH_SEED, PRIMARY_MATCH_SEAT, SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import {
  GridPosition, ISnakeGameBot, RandomBeanGenerator, Snake01RuleSet, SnakeDirection, SnakeEliminationReason, SnakeGame,
  SnakeGameBotContainer, SnakeGameBotExample, SnakeGameConfiguration, SnakeMoveResolution, SnakePlayerDefinition,
  SnakeTurnRuleContext,
} from '../../../resources/scripts/common/games/snake01/index.js';
import { createSnakeSeats } from '../../../resources/scripts/common/games/snake01/snake_rules.js';
import { renderAgentText } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_text.ts';
import { decisionTimer } from './decision_time.mjs';

const CANDIDATE = SNAKE01_MATCH.candidatePlayerId;
const BASELINE = SNAKE01_MATCH.baselinePlayerId;
const BOT_FILE = SNAKE01_MATCH.botFile;
const INTERFACE_FILE = SNAKE01_MATCH.interfaceFile;
const OUTPUT_FILE = 'snakeGameOutput.js';
const DIRECTION_FILE = 'dataStructures/snakeDirection.js';
const HARNESS_EXPORTS = Object.freeze({ register: 'register', turn: 'turn' });
const DIRECTION_NAMES = ['up', 'right', 'down', 'left'];
const DIRECTION_VALUES = Object.fromEntries(DIRECTION_NAMES.map((key) => [key, SnakeDirection[key]]));
const INITIAL_POSITION_INSET = 2;
const STARTING_DIRECTIONS = [SnakeDirection.right, SnakeDirection.left];
const SECONDARY_MATCH_SEAT = 1;
const FIRST_BOT_PLAYER_NUMBER = 1;
const INITIAL_SNAKE_LENGTH = 1;
const BENCHMARK_SOLO_SHARE = 0.5;
const REQUIRED_DUEL_WIN_SHARE = 0.5;
const MAX_WORKER_ERROR_LENGTH = 700;
const SNAKE_FEEDBACK = workerData.feedback;
const REPLAY_EXPORT_MARGIN_MS = 1500;
const workerStartedAt = performance.now();
const RANDOM_SCALE = MAX_MATCH_SEED + 1;
const LIVE_TICK_MS = 100;

/** 计时包围实际方向决策，包括失败的调用。 */
function timedBot(bot, timer) {
  const decide = bot.getDirection.bind(bot);
  bot.getDirection = () => timer.measure(decide);
  return bot;
}

/** 以单调时钟推进，等待时间不占用原有计算预算。 */
async function playLiveGame(game, maxTurns, deadline, players, progress) {
  game.start();
  const started = performance.now();
  let waited = 0;
  const names = new Map(players.map(({ playerId, nickname, teamId }) => [playerId, { nickname, teamId }]));
  const send = () => {
    parentPort.postMessage({ live: { tick: game.turnCount, index: 0, state: {
      width: game.width, height: game.height, beans: game.beans.map(({ x, y }) => ({ x, y })),
      players: game.players.map(player => ({
        playerId: player.playerId, nickname: names.get(player.playerId)?.nickname ?? '',
        ...(names.get(player.playerId)?.teamId !== undefined && { teamId: names.get(player.playerId).teamId }),
        position: { x: player.position.x, y: player.position.y },
        segments: player.segments.map(({ x, y }) => ({ x, y })), direction: player.direction,
        isAlive: player.isAlive, isWinner: player.isWinner, length: player.length, health: player.health,
        survivalTurns: player.survivalTurns, beansEaten: player.beansEaten, eliminatedPlayers: player.eliminatedPlayers,
      })),
    } } });
  };
  send();
  while (!game.isGameOver && game.turnCount < maxTurns) {
    const delay = started + (game.turnCount + 1) * LIVE_TICK_MS - performance.now();
    if (delay > 0) {
      const before = performance.now();
      await new Promise(resolve => setTimeout(resolve, Math.ceil(delay)));
      waited += performance.now() - before;
    }
    if (performance.now() - waited >= deadline) break;
    try { game.advanceTurn(); }
    catch (error) { throw new Error(renderAgentText(SNAKE_FEEDBACK.turnError, { turn: game.turnCount + 1, message: error.message })); }
    send();
    if (game.turnCount === 1 || game.turnCount % 16 === 0) progress?.();
  }
  return game.exportReplayDataset();
}

/** 游戏输出在沙箱中的只读视图。此模块不引用宿主对象。 */
const OUTPUT_MODULE = `
class Position {
  constructor({x, y}) { this.x = x; this.y = y; Object.freeze(this); }
  equals(other) { return this.x === other?.x && this.y === other?.y; }
  toKey() { return this.x + ',' + this.y; }
}
export class SnakeGameOutput {
  #state;
  setSnapshot(json) {
    const state = JSON.parse(json);
    state.players = Object.freeze(state.players.map(player => Object.freeze({
      ...player, position: new Position(player.position), segments: Object.freeze(player.segments.map(p => new Position(p))),
    })));
    state.beans = Object.freeze(state.beans.map(p => new Position(p)));
    this.#state = Object.freeze(state);
  }
  get isRegistered() { return true; }
  get isReplay() { return false; }
  get isGameStarted() { return true; }
  get isGameOver() { return false; }
  get players() { return this.#state.players; }
  get beans() { return this.#state.beans; }
  get width() { return this.#state.width; }
  get height() { return this.#state.height; }
  get turnCount() { return this.#state.turnCount; }
  get beansGenerated() { return this.#state.beansGenerated; }
  get beansEaten() { return this.#state.beansEaten; }
}`;

/** 沙箱唯一入口。只接收序列化状态并返回可验证的方向。 */
const HARNESS_MODULE = `
import Bot from './${BOT_FILE}';
import { ISnakeGameBot } from './${INTERFACE_FILE}';
import { SnakeGameOutput } from './${OUTPUT_FILE}';
const output = new SnakeGameOutput();
const instance = new Bot();
if (!(instance instanceof ISnakeGameBot)) throw new TypeError(${JSON.stringify(SNAKE_FEEDBACK.invalidExport)});
export function ${HARNESS_EXPORTS.register}(playerNumber) { instance.register(playerNumber, output); }
export function ${HARNESS_EXPORTS.turn}(snapshot) { output.setSnapshot(snapshot); return instance.getDirection(); }
`;

/** 仅向 Snake01 候选开放接口、输出视图和方向枚举。 */
function loadBot(quickJS, source, interfaceSource, settings, seed) {
  const modules = new Map([
    [BOT_FILE, source], [INTERFACE_FILE, interfaceSource], [OUTPUT_FILE, OUTPUT_MODULE],
    [DIRECTION_FILE, `export const SnakeDirection = Object.freeze({ ...${JSON.stringify(DIRECTION_VALUES)}, isValid(value) { return Number.isInteger(value) && value >= ${SnakeDirection.up} && value <= ${SnakeDirection.left}; } });`],
  ]);
  const sandbox = openBotSandbox(quickJS, { modules, harness: HARNESS_MODULE, settings, seed });
  return {
    start: number => sandbox.call(HARNESS_EXPORTS.register, number, settings.loadTimeoutMs, () => undefined),
    direction: snapshot => sandbox.call(HARNESS_EXPORTS.turn, snapshot, settings.turnTimeoutMs, (context, value) => {
      if (context.typeof(value) !== 'number') throw new Error(SNAKE_FEEDBACK.nonNumericDirection);
      const direction = context.getNumber(value);
      if (!SnakeDirection.isValid(direction)) throw new Error(SNAKE_FEEDBACK.invalidDirection);
      return direction;
    }),
    close: sandbox.close,
  };
}

/** 为真人对战保留一个 Bot 实例，通过结构化消息接收本帧快照。 */
function startController(quickJS, data) {
  const bot = loadBot(quickJS, data.source, data.interfaceSource, data.settings, data.seed);
  try { bot.start(data.seat + FIRST_BOT_PLAYER_NUMBER); }
  catch { bot.close(); throw new Error('Bot 注册失败'); }
  parentPort.on('message', message => {
    if (!Number.isSafeInteger(message?.requestId) || typeof message.snapshot !== 'string') return;
    try {
      const command = bot.direction(message.snapshot);
      parentPort.postMessage({ requestId: message.requestId, ok: true, command });
    } catch {
      parentPort.postMessage({ requestId: message.requestId, ok: false });
      bot.close();
    }
  });
  parentPort.postMessage({ ready: true });
}

/** 可信游戏适配器。候选端收到的数据与引擎状态隔离。 */
class SandboxedBot extends ISnakeGameBot {
  constructor(sandbox) {
    super();
    this.sandbox = sandbox;
  }

  getDirection() {
    const { players, beans, width, height, turnCount, beansGenerated, beansEaten } = this.output;
    return this.sandbox.direction(JSON.stringify({ players, beans, width, height, turnCount, beansGenerated, beansEaten }));
  }
}

/** 已失败的 Bot 当回合淘汰，其移动不参与其他选手的碰撞判定。 */
class CompetitionRules extends Snake01RuleSet {
  constructor(failures, teamByPlayer = null) {
    super();
    this.failures = failures;
    this.teamByPlayer = teamByPlayer;
  }

  /** 保留成功选手的正常规则结算，并为失败选手生成淘汰结果。 */
  resolveTurn(context) {
    if (!this.failures.size && !this.teamByPlayer) return super.resolveTurn(context);
    const { width, height, players, moves, beans } = context;
    const canMove = ({ playerId }) => !this.failures.has(playerId);
    const result = super.resolveTurn(new SnakeTurnRuleContext(width, height, players.filter(canMove), moves.filter(canMove), beans));
    if (this.teamByPlayer) for (const move of result.moves) {
      move.killerPlayerIds = move.killerPlayerIds.filter(id =>
        this.teamByPlayer.get(id) !== this.teamByPlayer.get(move.playerId));
    }
    for (const move of moves) {
      if (canMove(move)) continue;
      const failure = new SnakeMoveResolution(move.playerId);
      failure.isEliminated = true;
      failure.eliminationReason = SnakeEliminationReason.botFailed;
      result.moves.push(failure);
    }
    return result;
  }
}

/** 将沙箱错误转成对局可回放的淘汰事件。 */
class CompetitionBot extends SandboxedBot {
  constructor(sandbox, playerId, failures) {
    super(sandbox);
    this.playerId = playerId;
    this.failures = failures;
  }

  /** 执行当前位置的决策，失败时提供供引擎记录本回合的合法方向。 */
  getDirection() {
    if (this.sandbox) {
      try { return super.getDirection(); }
      catch (error) { this.failures.set(this.playerId, describeBotError(error)); }
    }
    return this.output.players[this.playerNumber - FIRST_BOT_PLAYER_NUMBER].direction;
  }
}

/** 统一启动、方向决策错误所保留的文本长度。 */
function describeBotError(error) {
  return String(error?.message ?? error).slice(0, MAX_WORKER_ERROR_LENGTH);
}

/** 使用真实引擎运行一局，仅在指定时返回完整回放。 */
function runMatch(quickJS, data, { seed, mode, seat }, includeReplay) {
  const { source, interfaceSource, settings } = data;
  const order = mode === MATCH_MODE.solo ? [CANDIDATE] : seat === SECONDARY_MATCH_SEAT ? [BASELINE, CANDIDATE] : [CANDIDATE, BASELINE];
  const positions = [new GridPosition(INITIAL_POSITION_INSET, INITIAL_POSITION_INSET),
    new GridPosition(settings.width - 1 - INITIAL_POSITION_INSET, settings.height - 1 - INITIAL_POSITION_INSET)];
  const config = new SnakeGameConfiguration();
  Object.assign(config, settings);
  config.players = order.map((id, index) => {
    const isSystemBot = id === BASELINE || source === null;
    const identity = isSystemBot ? undefined : data.candidate;
    return new SnakePlayerDefinition(id, positions[index], STARTING_DIRECTIONS[index],
      isSystemBot ? SNAKE01_MATCH.systemBotUsername : identity?.username, identity?.nickname);
  });
  const game = new SnakeGame(config, seed);
  const timers = order.map(() => decisionTimer());
  const sandbox = source === null ? null : loadBot(quickJS, source, interfaceSource, settings, seed);
  try {
    const playerNumber = order.indexOf(CANDIDATE) + FIRST_BOT_PLAYER_NUMBER;
    if (sandbox) sandbox.start(playerNumber);
    for (const [index, id] of order.entries()) {
      const bot = id === CANDIDATE && sandbox ? new SandboxedBot(sandbox) : new SnakeGameBotExample();
      new SnakeGameBotContainer(timedBot(bot, timers[index])).registerToGame(game, id);
    }
    const replay = playGame(game, settings.maxTurns);
    const summary = { mode, seed, seat, ...summarizeGame(game, replay), decisions: timers.map(timer => timer.summary()) };
    if (includeReplay) return { summary, replay };
    const lastTurn = replay.turns.at(-1);
    const before = replay.turns.at(-2)?.players ?? replay.players;
    const failure = summary.eliminations[CANDIDATE] && lastTurn ? {
      turn: lastTurn.turnNumber,
      moves: lastTurn.playerTurns.map(({ playerId, fromX, fromY, toX, toY, direction, wasEliminated }) => ({
        playerId, fromX, fromY, toX, toY, direction, wasEliminated,
        lengthBefore: before.find((player) => player.playerId === playerId)?.length ?? INITIAL_SNAKE_LENGTH,
      })),
    } : undefined;
    return { summary: { ...summary, failure } };
  } finally {
    sandbox?.close();
  }
}

/** 推进可信游戏引擎并导出实际执行到的所有回合。 */
function playGame(game, maxTurns, deadline = Infinity, progress) {
  game.start();
  while (!game.isGameOver && game.turnCount < maxTurns && performance.now() < deadline) {
    try { game.advanceTurn(); }
    catch (error) { throw new Error(renderAgentText(SNAKE_FEEDBACK.turnError, { turn: game.turnCount + 1, message: error.message })); }
    if (progress && (game.turnCount === 1 || game.turnCount % 16 === 0)) progress();
  }
  return game.exportReplayDataset();
}

/** 汇总胜者、淘汰和各席位数据。 */
function summarizeGame(game, replay) {
  return {
    winner: replay.turns.at(-1)?.players.find(player => player.isWinner)?.playerId ?? null,
    truncated: !game.isGameOver,
    turns: game.turnCount,
    eliminations: Object.fromEntries(replay.turns.flatMap(turn => turn.playerTurns
      .filter(player => player.wasEliminated).map(player => [player.playerId, player.eliminationReason]))),
    players: game.players.map(({ playerId, survivalTurns, beansEaten, eliminatedPlayers, health }) =>
      ({ playerId, survivalTurns, beansEaten, eliminatedPlayers, health })),
  };
}

/** 每个参赛 Bot 使用独立的 QuickJS 堆，且只能读取当回合的游戏快照。 */
async function runCompetition(quickJS, { bots, interfaceSource, settings, rules, maxTurns, seed, live }) {
  const configuration = Object.assign(new SnakeGameConfiguration(), rules);
  const seats = createSnakeSeats(rules.width, rules.height, bots.length);
  configuration.players = bots.map(({ playerId, username, nickname }, index) =>
    new SnakePlayerDefinition(playerId, seats[index].position, seats[index].direction, username, nickname));
  const failures = new Map();
  const game = new SnakeGame(configuration, new CompetitionRules(failures), new RandomBeanGenerator(seed));
  const sizeScale = Math.sqrt((rules.width * rules.height) / (settings.width * settings.height));
  const matchSettings = { ...settings, turnTimeoutMs: settings.turnTimeoutMs * Math.max(1, sizeScale) };
  const sandboxes = [];
  const timers = bots.map(() => decisionTimer());
  try {
    for (const [index, { source, playerId }] of bots.entries()) {
      let sandbox;
      if (source !== null) {
        try {
          const candidate = loadBot(quickJS, source, interfaceSource, matchSettings, (seed + index) >>> 0);
          sandboxes.push(candidate);
          candidate.start(index + FIRST_BOT_PLAYER_NUMBER);
          sandbox = candidate;
        } catch (error) {
          failures.set(playerId, describeBotError(error));
        }
      }
      const bot = source === null ? new SnakeGameBotExample() : new CompetitionBot(sandbox, playerId, failures);
      new SnakeGameBotContainer(timedBot(bot, timers[index])).registerToGame(game, playerId);
    }
    const turnBudget = bots.length * matchSettings.turnTimeoutMs;
    const reserve = Math.min(settings.workerTimeoutMs / 2, turnBudget + REPLAY_EXPORT_MARGIN_MS);
    const deadline = workerStartedAt + settings.workerTimeoutMs - reserve;
    const replay = live ? await playLiveGame(game, maxTurns, deadline, bots) : playGame(game, maxTurns, deadline);
    const summary = summarizeGame(game, replay);
    return { summary: { seed, ...summary, timeLimitReached: summary.truncated && game.turnCount < maxTurns,
      botFailures: Object.fromEntries(failures), decisions: timers.map(timer => timer.summary()) }, replay };
  } finally {
    for (const sandbox of sandboxes) sandbox.close();
  }
}

/** 在同一 Snake01 引擎中运行一个真实排名赛场次。 */
async function runArena(quickJS, { seats, interfaceSource, settings, rules, fixture, live }) {
  const { teams, seed } = fixture;
  const configuration = Object.assign(new SnakeGameConfiguration(), settings, rules);
  configuration.teamIds = [...teams];
  configuration.maxTurns = settings.maxTurns;
  const spawnPoints = createSnakeSeats(configuration.width, configuration.height, seats.length);
  configuration.players = seats.map((seat, index) => new SnakePlayerDefinition(
    seat.playerId, spawnPoints[index].position, spawnPoints[index].direction,
    seat.username, seat.nickname,
  ));
  const failures = new Map();
  const teamByPlayer = new Map(seats.map((seat, index) => [seat.playerId, teams[index]]));
  const game = new SnakeGame(configuration, new CompetitionRules(failures, teamByPlayer), new RandomBeanGenerator(seed));
  const scale = Math.sqrt((rules.width * rules.height) / (settings.width * settings.height));
  const matchSettings = { ...settings, turnTimeoutMs: settings.turnTimeoutMs * Math.max(1, scale) };
  const sandboxes = [];
  const timers = seats.map(() => decisionTimer());
  try {
    for (const [index, seat] of seats.entries()) {
      let sandbox = null;
      if (seat.source !== null) {
        try {
          sandbox = loadBot(quickJS, seat.source, interfaceSource, matchSettings, (seed + index) >>> 0);
          sandboxes.push(sandbox);
          sandbox.start(index + FIRST_BOT_PLAYER_NUMBER);
        } catch (error) {
          failures.set(seat.playerId, describeBotError(error));
        }
      }
      const bot = seat.source === null ? new SnakeGameBotExample()
        : new CompetitionBot(sandbox, seat.playerId, failures);
      new SnakeGameBotContainer(timedBot(bot, timers[index])).registerToGame(game, seat.playerId);
    }
    const budget = seats.filter(seat => seat.source !== null).length * matchSettings.turnTimeoutMs;
    const reserve = Math.min(settings.workerTimeoutMs / 2, budget + REPLAY_EXPORT_MARGIN_MS);
    const deadline = workerStartedAt + settings.workerTimeoutMs - reserve;
    const counters = () => game.players.map(player => ({
      kills: player.eliminatedPlayers, beans: player.beansEaten, length: player.length,
      survival: player.survivalTurns, health: player.health, alive: Number(player.isAlive),
    }));
    const progress = () => parentPort.postMessage({ stats: { tick: game.turnCount, stats: counters() } });
    const replay = live
      ? await playLiveGame(game, settings.maxTurns, deadline, seats.map((seat, index) => ({ ...seat, teamId: teams[index] })), progress)
      : playGame(game, settings.maxTurns, deadline, progress);
    const stats = counters();
    if (!game.isGameOver && game.turnCount < settings.maxTurns) throw new Error('对局超过执行时限，未将截断录像计为赛果');
    const lastStates = replay.turns.at(-1)?.players ?? replay.players;
    const survivors = new Set(lastStates.filter(player => player.isAlive).map(player => player.playerId));
    const eliminationTurns = new Map();
    for (const turn of replay.turns) for (const event of turn.playerTurns) {
      if (event.wasEliminated && !eliminationTurns.has(event.playerId)) eliminationTurns.set(event.playerId, turn.turnNumber);
    }
    // 队伍以最后一名成员的出局回合结算，仍有成员存活的队伍并列优先。
    const teamKeys = new Map();
    for (const [index, seat] of seats.entries()) {
      const key = survivors.has(seat.playerId) ? Number.POSITIVE_INFINITY : eliminationTurns.get(seat.playerId) ?? 0;
      teamKeys.set(teams[index], Math.max(teamKeys.get(teams[index]) ?? 0, key));
    }
    const ranks = teams.map(team => 1 + [...teamKeys.values()].filter(key => key > teamKeys.get(team)).length);
    const firstTeams = [...teamKeys.keys()].filter(team => ranks[teams.indexOf(team)] === 1);
    const livingTeams = new Set(teams.filter((_, index) => survivors.has(seats[index].playerId)));
    return {
      summary: {
        winnerTeam: firstTeams.length === 1 ? firstTeams[0] : null,
        stopReason: livingTeams.size > 1 ? 'timeout' : 'elimination',
        ranks, scores: stats.map(item => item.kills), stats, tick: game.turnCount,
        botFailures: Object.fromEntries(failures), decisions: timers.map(timer => timer.summary()),
      },
      replay,
    };
  } finally {
    for (const sandbox of sandboxes) sandbox.close();
  }
}

/** 用相同种子比较单人局，并在双人局中轮换座位。 */
function benchmark(quickJS, data) {
  const { settings: { benchmarkSeeds }, matchesPerTest } = data;
  const soloCount = Math.floor(matchesPerTest * BENCHMARK_SOLO_SHARE);
  const duelCount = matchesPerTest - soloCount;
  const solo = [];
  const duel = [];
  const save = game => parentPort.postMessage({ benchmark: game });
  /** 优先使用配置中的种子，再从最后一个种子向后取值。 */
  const seedAt = (index) => benchmarkSeeds[index]
    ?? (benchmarkSeeds.at(-1) + index - benchmarkSeeds.length + 1) % RANDOM_SCALE;
  for (let index = 0; index < soloCount; index++) {
    const seed = seedAt(index);
    const args = { seed, mode: MATCH_MODE.solo, seat: PRIMARY_MATCH_SEAT };
    const candidateGame = runMatch(quickJS, data, args, true);
    const baselineGame = runMatch(quickJS, { ...data, source: null }, args, true);
    const { decisions: _candidateTimes, ...candidate } = candidateGame.summary;
    const { decisions: _baselineTimes, ...baseline } = baselineGame.summary;
    const difference = candidate.players[0].survivalTurns - baseline.players[0].survivalTurns;
    save({ ...candidateGame, candidateSeat: 0, result: difference > 0 ? '胜' : difference < 0 ? '负' : '平' });
    save({ ...baselineGame, candidateSeat: null, result: difference < 0 ? '胜' : difference > 0 ? '负' : '平' });
    solo.push({ seed, candidate: candidate.players[0], baseline: baseline.players[0], eliminated: candidate.eliminations[CANDIDATE] });
  }
  for (let index = 0; index < duelCount; index++) {
    const game = runMatch(quickJS, data, {
      seed: seedAt(index), mode: MATCH_MODE.duel, seat: index % STARTING_DIRECTIONS.length,
    }, true);
    const { decisions: _times, ...summary } = game.summary;
    duel.push(summary);
    save({ ...game, candidateSeat: index % STARTING_DIRECTIONS.length,
      result: summary.winner === CANDIDATE ? '胜' : summary.winner === BASELINE ? '负' : '平' });
  }
  const wins = duel.filter(match => match.winner === CANDIDATE).length;
  const losses = duel.filter(match => match.winner === BASELINE).length;
  const survivalAdvantage = solo.reduce((sum, { candidate, baseline }) => sum + candidate.survivalTurns - baseline.survivalTurns, 0);
  const passed = wins > losses && wins >= Math.ceil(duel.length * REQUIRED_DUEL_WIN_SHARE)
    && survivalAdvantage >= 0;
  return { passed, report: JSON.stringify({ wins, losses, ties: duel.length - wins - losses, solo, duel }) };
}

try {
  const quickJS = await getQuickJS();
  const data = workerData;
  if (data.operation === 'controller') {
    startController(quickJS, data);
  } else {
  let value;
  if (data.operation === 'arena') value = await runArena(quickJS, data);
  else if (data.operation === MATCH_OPERATION.benchmark) value = benchmark(quickJS, data);
  else if (data.operation === MATCH_OPERATION.competition) value = await runCompetition(quickJS, data);
  else value = runMatch(quickJS, data, data.match, true);
  parentPort.postMessage({ ok: true, value });
  }
} catch (error) {
  if (workerData.operation === 'controller') parentPort.postMessage({ ready: false });
  else parentPort.postMessage({ ok: false, error: describeBotError(error) });
}
