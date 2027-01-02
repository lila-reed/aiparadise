import { parentPort, workerData } from 'node:worker_threads';
import { getQuickJS } from 'quickjs-emscripten';
import { loadRa2Kit, discoverRa2, playRa2 } from './ra2_connection.mjs';
import { createRa2Bot } from './ra2_orders.mjs';
import { reviewRa2 } from './ra2_replay.mjs';

/** 对战期间只有独立的授权席位能提交输入，录像校验与分析在对局结束之后执行。 */
async function run({ root, port, options, validate }) {
  if (validate) {
    const bot = createRa2Bot(await getQuickJS(), validate.source, validate.settings, 0);
    bot.close();
    return true;
  }
  let kit;
  try { kit = loadRa2Kit(root); }
  catch { throw new Error('本机缺少配套的 ra2remake 包或地图，请检查 RA2_PACKAGE_ROOT'); }
  if (!options) return discoverRa2(kit, port);
  const abort = new AbortController();
  parentPort.once('message', () => abort.abort());
  const quickJS = await getQuickJS();
  const controllers = [];
  try {
    for (const [i, seat] of options.seats.entries()) {
      if (seat.bot) continue;
      controllers[i] = createRa2Bot(quickJS, seat.source, options.settings, (options.seed + i) >>> 0);
    }
    const progress = options.trackProgress ? progressTick => parentPort.postMessage({ progressTick }) : undefined;
    const live = await playRa2(kit, port, options, controllers, abort.signal, progress, info => {
      if (options.formal) parentPort.postMessage({ live: info });
    }, stats => {
      if (options.formal) parentPort.postMessage({ stats });
    });
    return reviewRa2(kit, live, { ...options, gameMode: live.gameMode });
  } finally {
    for (const controller of controllers) controller?.close();
  }
}

try {
  parentPort.postMessage({ ok: true, value: await run(workerData) });
} catch (error) {
  const reason = String(error?.message ?? '对战执行失败');
  // 外部包的堆栈、安装路径和未授权的数据均不作为工具输出。
  const safe = /[\\/]|\n|file:/.test(reason) ? '对战执行失败，请检查本机服务和地图版本' : reason.slice(0, 300);
  parentPort.postMessage({ ok: false, error: safe });
}
