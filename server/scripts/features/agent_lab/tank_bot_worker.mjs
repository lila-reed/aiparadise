import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS } from 'quickjs-emscripten';
import { openBotSandbox } from './bot_sandbox.mjs';
import TankBot from '../../../resources/scripts/common/games/tank/tank_bot.js';
import { TankMatch } from '../../../resources/scripts/common/games/tank/tank_match.js';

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
function createController(quickJS, source, settings, seed) {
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
    return { decide() { throw error; } };
  }
}

/** 可信引擎收集同帧操作，执行所有碰撞和胜负判定。源码仅进入 QuickJS。 */
async function simulate({ seats, options, settings }) {
  const quickJS = await getQuickJS();
  const controllers = seats.map(({ source }, id) => createController(quickJS, source, settings, (options.seed + id) >>> 0));
  try {
    const match = new TankMatch(options, seats, controllers);
    const { state } = match;
    while (!state.result) match.step();
    return {
      summary: {
        ...state.result, kills: state.tanks.map(tank => tank.kills), survivors: state.tanks.map(tank => tank.alive),
        botFailures: match.failures,
      },
      replay: match.exportReplay(),
    };
  } finally {
    for (const controller of controllers) controller.close?.();
  }
}

try {
  parentPort.postMessage({ ok: true, value: await simulate(workerData) });
} catch (error) {
  parentPort.postMessage({ ok: false, error: String(error?.message ?? error).slice(0, 500) });
}
