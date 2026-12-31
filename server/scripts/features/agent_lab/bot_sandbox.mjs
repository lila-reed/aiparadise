import { MAX_MATCH_SEED } from '../../../resources/scripts/common/match_protocol.js';

const HARNESS_FILE = 'bot_entry.js';
/** QuickJS 候选 Bot 的固定种子随机数参数。 */
const RANDOM_MULTIPLIER = 1664525;
const RANDOM_INCREMENT = 1013904223;
const RANDOM_SCALE = MAX_MATCH_SEED + 1;

/** 一个席位一个 QuickJS 堆。宿主只传入受信任的适配器、模块白名单和序列化数据。 */
export function openBotSandbox(quickJS, { modules, harness, settings, seed }) {
  const runtime = quickJS.newRuntime();
  runtime.setMemoryLimit(settings.sandboxMemoryLimitBytes);
  runtime.setMaxStackSize(settings.sandboxStackLimitBytes);
  let deadline = performance.now() + settings.loadTimeoutMs;
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  runtime.setModuleLoader(name => {
    if (!modules.has(name)) throw new Error('Bot 导入了未开放的模块');
    return modules.get(name);
  });
  const context = runtime.newContext();
  const methods = new Map();
  let namespace;

  /** 无论构造是否成功，都释放上下文持有的所有句柄。 */
  function close() {
    for (const fn of methods.values()) fn.dispose();
    namespace?.dispose();
    context.dispose();
    runtime.dispose();
  }
  try {
    context.unwrapResult(context.evalCode(`
      Math.random = (() => {
        let state = ${seed >>> 0};
        return () => {
          state = (Math.imul(state, ${RANDOM_MULTIPLIER}) + ${RANDOM_INCREMENT}) >>> 0;
          return state / ${RANDOM_SCALE};
        };
      })();
    `)).dispose();
    namespace = context.unwrapResult(context.evalCode(harness, HARNESS_FILE, { type: 'module' }));
  } catch (error) {
    close();
    throw error;
  }
  return {
    close,
    /** 只允许适配器调用固定入口。转换返回值也在释放临时句柄之前完成。 */
    call(method, value, timeout, convert) {
      deadline = performance.now() + timeout;
      if (!methods.has(method)) methods.set(method, context.getProp(namespace, method));
      const arg = typeof value === 'number' ? context.newNumber(value) : context.newString(value);
      try {
        const result = context.unwrapResult(context.callFunction(methods.get(method), context.undefined, arg));
        try { return convert(context, result); }
        finally { result.dispose(); }
      } finally { arg.dispose(); }
    },
  };
}
