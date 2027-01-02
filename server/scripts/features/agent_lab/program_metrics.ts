import { getSqliteManager, registerSqliteExtension } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { AGENT_EVENT } from '../../../resources/scripts/common/agent_lab_protocol.js';

/** 编程事件中仅需用于统计的字段。 */
type MetricEvent = { type: string; data: string; created_at: string };
type Data = Record<string, unknown>;
export interface ProgramMetrics {
  tokens: number | null;
  tools: Record<string, number>;
  submissions: number;
  submittedAt: string | null;
  startedAt: string | null;
  lines: number | null;
  finalized: boolean;
}
function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function object(value: unknown): Data {
  return value !== null && typeof value === 'object' ? value as Data : {};
}
function usage(value: unknown): number | null {
  const v = object(value);
  const total = number(v.totalTokens ?? v.total_tokens);
  if (total !== null) return total;
  const input = number(v.inputTokens ?? v.input_tokens ?? v.promptTokens);
  const output = number(v.outputTokens ?? v.output_tokens ?? v.completionTokens);
  return input !== null && output !== null ? input + output : null;
}
function timestamp(value: string): string | null {
  const normalized = /^\d{4}-\d\d-\d\d \d\d:/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
/** 按事件顺序统计。Mastra 的 totalUsage 是整次生成累计值，Codex 每步报告单轮用量。 */
export function programMetrics(events: Iterable<MetricEvent>, source?: string): ProgramMetrics {
  const result: ProgramMetrics = { tokens: null, tools: {}, submissions: 0, submittedAt: null, startedAt: null,
    lines: source === undefined ? null : source.split(/\r?\n/).filter((line, index, all) => index < all.length - 1 || line.length > 0).length,
    finalized: false };
  let runtime = 'mastra', completedTokens = 0, current: number | null = null, seen = false, unknown = false;
  let incomplete = false;
  let codexStep: number | null = null;
  const calls = new Set<string>();
  const flush = () => {
    if (current !== null) { completedTokens += current; seen = true; }
    unknown ||= incomplete;
    current = null;
    incomplete = false;
    codexStep = null;
    calls.clear();
  };
  for (const event of events) {
    let d: Data;
    try { d = object(JSON.parse(event.data)); } catch { continue; }
    const time = timestamp(event.created_at);
    if (event.type === AGENT_EVENT.running) { flush(); result.startedAt ??= time; runtime = String(d.runtime ?? runtime); }
    if (event.type === AGENT_EVENT.status && typeof d.runtime === 'string') { runtime = d.runtime; codexStep = null; }
    if (event.type === AGENT_EVENT.toolCall && typeof d.toolName === 'string') {
      const id = typeof d.toolCallId === 'string' ? d.toolCallId : null;
      if (!id || !calls.has(id)) {
        if (id) calls.add(id);
        const name = d.toolName;
        Object.defineProperty(result.tools, name, { value: (Object.hasOwn(result.tools, name) ? result.tools[name] : 0) + 1,
          enumerable: true, configurable: true, writable: true });
      }
    }
    if (event.type === AGENT_EVENT.stepFinish) {
      const n = usage(d.totalUsage ?? d.usage);
      if (runtime === 'codex') {
        if (n === null) unknown = true;
        else if (codexStep !== d.step || d.step === undefined) { completedTokens += n; seen = true; }
        codexStep = typeof d.step === 'number' ? d.step : null;
      } else {
        // 后续累计报告能补全本次生成的缺失步骤，不能补全上一次中断的生成。
        incomplete = n === null;
        if (n !== null) current = n;
      }
    }
    if (event.type === 'finish') {
      const n = usage(d.totalUsage ?? d.usage);
      if (runtime !== 'codex' && n !== null) { current = n; incomplete = false; }
      flush();
    }
    if (event.type === AGENT_EVENT.modelRetry) flush();
    if (event.type === AGENT_EVENT.submission) {
      if (!d.restored && !d.inherited) result.submissions++;
      result.submittedAt = time;
      if (source === undefined) result.lines = number(d.lines);
    }
    if (event.type === AGENT_EVENT.finalized) { result.finalized = true; result.submittedAt = time ?? result.submittedAt; }
  }
  flush();
  result.tokens = seen && !unknown ? completedTokens : null;
  return result;
}
const EXTENSION = 'program_metrics';
registerSqliteExtension(EXTENSION, db => ({
  initialize() {},
  reset() {},
  read(id: string) {
    return db.prepare(`SELECT type, created_at, CASE
      WHEN type IN ('running','status') THEN json_object('runtime',json_extract(data,'$.runtime'))
      WHEN type = 'tool-call' THEN json_object('toolName',json_extract(data,'$.toolName'),'toolCallId',json_extract(data,'$.toolCallId'))
      WHEN type = 'submission' THEN json_object('restored',json_extract(data,'$.restored'),'inherited',json_extract(data,'$.inherited'),'lines',json_extract(data,'$.lines'))
      WHEN type IN ('step-finish','finish') THEN json_object('step',json_extract(data,'$.step'),'totalUsage',json_extract(data,'$.totalUsage'),'usage',json_extract(data,'$.usage'))
      ELSE '{}' END AS data FROM agent_run_events WHERE run_id=?
      AND type IN ('running','status','tool-call','submission','finalized','step-finish','finish','model-retry') ORDER BY id`)
      .all(id) as MetricEvent[];
  }
}));
/** 从已初始化的数据库读取精简事件，source 为最终提交源码。 */
export function readProgramMetrics(id: string, source?: string): ProgramMetrics {
  return programMetrics(getSqliteManager().extension<{ initialize(): void; reset(): void; read(id: string): MetricEvent[] }>(EXTENSION).read(id), source);
}
