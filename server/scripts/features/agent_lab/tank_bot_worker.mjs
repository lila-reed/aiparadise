import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS } from 'quickjs-emscripten';
import { openBotSandbox } from './bot_sandbox.mjs';
import TankBot from '../../../resources/scripts/common/games/tank/tank_bot.js';
import { TankMatch, tankCommand } from '../../../resources/scripts/common/games/tank/tank_match.js';
import { tankBattleHighlights, tankView, TANK_RULES } from '../../../resources/scripts/common/games/tank/tank_engine.js';
import { decisionTimer } from './decision_time.mjs';

const workerStartedAt = performance.now();

/** 限时范围包括构造、属性读取与序列化。只有这四个标量能通过沙箱边界。 */
const HARNESS = `
import Bot from './bot.js';
const bot = new Bot();
if (typeof bot.decide !== 'function') throw new Error('请默认导出含 decide(view) 的类');
export function decide(snapshot) {
  const command = bot.decide(JSON.parse(snapshot));
  if (!command || typeof command !== 'object' || Array.isArray(command) || typeof command.then === 'function') {
    throw new TypeError('decide 必须同步返回操作对象');
  }
  const {turn = 0, throttle = 0, fire = false, use = false} = command;
  if (typeof turn !== 'number' || typeof throttle !== 'number' || typeof fire !== 'boolean' || typeof use !== 'boolean') {
    throw new TypeError('转向、油门必须是数字，开火、道具必须是布尔值');
  }
  return JSON.stringify({ turn, throttle, fire, use });
}`;

/** 每局每车独立初始化。装载失败与运行时失败走同一条可回放的弃权路径。 */
function createController(quickJS, source, settings, seed, strict = false) {
  if (source === null) return new TankBot();
  try {
    const sandbox = openBotSandbox(quickJS, { modules: new Map([['bot.js', source]]), harness: HARNESS, settings, seed });
    return {
      close: sandbox.close,
      decide(view) {
        return sandbox.call('decide', JSON.stringify(view), settings.turnTimeoutMs, (context, result) => {
          if (context.typeof(result) !== 'string') throw new TypeError('操作返回值无效');
          const json = context.getString(result);
          if (json.length > 256) throw new TypeError('操作返回值过长');
          return JSON.parse(json);
        });
      },
    };
  } catch (error) {
    if (strict) throw new Error('Bot 初始化失败');
    return { decide() { throw error; } };
  }
}

/** 为真人对战保留一个 Bot 实例，通过结构化消息接收本帧快照。 */
function startController(quickJS, data) {
  const bot = createController(quickJS, data.source, data.settings, (data.seed + data.seat) >>> 0, true);
  parentPort.on('message', message => {
    if (!Number.isSafeInteger(message?.requestId) || typeof message.snapshot !== 'string') return;
    try {
      const command = tankCommand(bot.decide(JSON.parse(message.snapshot)));
      parentPort.postMessage({ requestId: message.requestId, ok: true, command });
    } catch {
      parentPort.postMessage({ requestId: message.requestId, ok: false });
      bot.close?.();
    }
  });
  parentPort.postMessage({ ready: true });
}

/** 可信引擎收集同帧操作，执行所有碰撞和胜负判定。源码仅进入 QuickJS。 */
async function simulate({ seats, options, settings, operation, live, liveIndex = 0 }) {
  const quickJS = await getQuickJS();
  const controllers = seats.map(({ source }, id) => createController(quickJS, source, settings, (options.seed + id) >>> 0));
  const timers = seats.map(() => decisionTimer());
  const timedControllers = controllers.map((controller, index) => ({
    decide: view => timers[index].measure(() => controller.decide(view)),
  }));
  try {
    const match = new TankMatch(options, seats, timedControllers);
    const { state } = match;
    const deathTicks = state.tanks.map(() => 0);
    const started = performance.now();
    let waited = 0;
    const send = () => {
      const { self: _self, ...view } = tankView(state, 0);
      parentPort.postMessage({ live: { tick: state.tick, index: liveIndex, state: {
        ...view, seed: state.seed, nextBulletId: state.nextBulletId,
        tanks: view.tanks.map(tank => ({ ...tank, nickname: seats[tank.id].nickname })),
      } } });
    };
    if (live) send();
    while (!state.result) {
      if (live) {
        const delay = started + (state.tick + 1) * 1000 / TANK_RULES.tickRate - performance.now();
        if (delay > 0) {
          const before = performance.now();
          await new Promise(resolve => setTimeout(resolve, Math.ceil(delay)));
          waited += performance.now() - before;
        }
        if (performance.now() - waited - workerStartedAt >= settings.workerTimeoutMs) {
          throw new Error('对局超过执行时限，未将截断录像计为赛果');
        }
      }
      const alive = state.tanks.map(tank => tank.alive);
      match.step();
      if (live) send();
      for (const tank of state.tanks) if (alive[tank.id] && !tank.alive) deathTicks[tank.id] = state.tick;
      if (operation === 'arena' && (state.tick === 1 || state.tick % (TANK_RULES.tickRate * 3) === 0)) {
        parentPort.postMessage({ stats: { tick: state.tick, stats: state.tanks.map(tank => ({
          kills: tank.kills, shots: tank.shots, alive: Number(tank.alive), survival: deathTicks[tank.id] || state.tick,
        })) } });
      }
    }
    return {
      summary: {
        ...state.result, kills: state.tanks.map(tank => tank.kills), survivors: state.tanks.map(tank => tank.alive),
        deathTicks: deathTicks.map(tick => tick || state.tick), shots: state.tanks.map(tank => tank.shots), botFailures: match.failures,
        decisions: timers.map(timer => timer.summary()),
        ...(operation === 'arena' && { highlights: tankBattleHighlights(state) }),
      },
      replay: match.exportReplay(),
    };
  } finally {
    for (const controller of controllers) controller.close?.();
  }
}

try {
  if (workerData.operation === 'controller') {
    const quickJS = await getQuickJS();
    startController(quickJS, workerData);
  } else {
    parentPort.postMessage({ ok: true, value: await simulate(workerData) });
  }
} catch (error) {
  if (workerData.operation === 'controller') parentPort.postMessage({ ready: false });
  else parentPort.postMessage({ ok: false, error: String(error?.message ?? error).slice(0, 500) });
}
