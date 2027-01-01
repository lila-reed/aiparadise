import { createHash } from 'node:crypto';
import { getQuickJS } from 'quickjs-emscripten';
import config from '../../../config/agents/ra2.json' with { type: 'json' };
import { createRa2Bot, ra2Intents, ra2View } from './ra2_orders.mjs';

const API = 'ap.ra2.bot.v1';
const MAX_ORDERS = 36;
const settings = config.simulation;

/** 原游戏中队号 0 表示各自为战。Bot 接口约定同号即盟友，只在本席观察中补齐独立队号。 */
function controllerRoster(roster) {
  const used = new Set(roster.map(row => row.team));
  let next = 1;
  return roster.map(row => {
    if (row.team !== 0) return row;
    while (used.has(next)) next++;
    return { ...row, team: next++ };
  });
}

/** 原游戏可选基地车开局。优先保留投稿的移动和其他显式指令。 */
function deployIfNeeded(state, map, commands) {
  const unit = state.mine.find(row => map.units[row.type]?.tags.includes('mcv'));
  if (!unit || unit.moving || commands.length >= MAX_ORDERS || commands.some(c => c.payload.entity === unit.id)) return;
  commands.push({ type: 'order:deploy', payload: { entity: unit.id } });
}

/** 由游戏房间内的受信 MOD 调用。每席一个独立的限时 QuickJS 堆，源码从不作为 Node 模块载入。 */
export async function prepareRa2Controller(source, ref, entry, briefing) {
  if (ref.api !== API || createHash('sha256').update(source).digest('hex') !== ref.version ||
    entry.roster[entry.player - 1]?.player !== entry.player) throw new Error('BOT_REVOKED');
  const roster = controllerRoster(entry.roster);
  const controller = createRa2Bot(await getQuickJS(), source, settings, entry.seed);
  let disposed = false, bound = false, initial = true, needsYard = true;
  return {
    createBot(id, seat, map, context) {
      if (bound || disposed || id !== ref.controllerId || context.player !== entry.player ||
        context.seed !== entry.seed || context.roomId !== entry.roomId) throw new Error('BOT_INIT_FAILED');
      bound = true;
      return {
        cadence: settings.decisionTicks,
        step() {
          if (disposed) throw new Error('BOT_STEP_FAILED');
          const view = seat.output.query();
          if (view.info.player !== entry.player) throw new Error('BOT_ACCESS_DENIED');
          if (!view.info.economy || view.info.economy.eliminated || view.info.outcome) return;
          const state = ra2View(view, map, roster, initial);
          initial = false;
          const intents = ra2Intents(controller.decide(state), state, view, map, briefing);
          if (needsYard) {
            needsYard = !state.mine.some(row => map.units[row.type]?.tags.includes('yard'));
            if (needsYard) deployIfNeeded(state, map, intents);
          }
          for (const command of intents) seat.input.submit(command);
        },
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      controller.close();
    },
  };
}
