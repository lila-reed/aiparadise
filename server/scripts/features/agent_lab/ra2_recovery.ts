import { AGENT_EVENT } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { TRAINING_GAME } from './match_history.js';
import { RA2_TOOLS } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { FILE_NOT_FOUND } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import { hashSource, type AgentWorkspace } from './agent_workspace.js';

/** 只读取本席的真实工作区和服务端事件，不执行模型未完成的工具调用。 */
export async function openingProgress(workspace: AgentWorkspace, remainingMs: number | null, events: { type: string; data: string }[]) {
  let draft: string | undefined;
  try { draft = await workspace.readDraft(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== FILE_NOT_FOUND) throw error; }
  const hash = draft ? hashSource(draft) : undefined;
  const recordings = new Set<string>();
  let batches = 0, knowledge = 0, reviews = 0, passed = false;
  let training: unknown;
  for (const event of events) {
    const data = JSON.parse(event.data);
    if (event.type === AGENT_EVENT.toolCall) {
      if (data.toolName === RA2_TOOLS.knowledge) knowledge++;
      if (data.toolName === RA2_TOOLS.review) reviews++;
    } else if (event.type === AGENT_EVENT.toolResult) {
      if (data.result?.report) training = data.args;
    } else if (event.type === TRAINING_GAME) {
      if (data.replayId) recordings.add(data.replayId);
    } else if (event.type === AGENT_EVENT.benchmark) {
      // 旧版本将中途被取消的训练也写作未通过。仅退回未生成战报的取消批次。
      if (!data.passed && !data.matches?.length && /^(对局已取消|比赛已取消|编程中断|发起者已中止比赛)/.test(data.report)) continue;
      batches++;
      if (draft && data.hash === hash) passed = data.passed === true;
      for (const match of data.matches ?? []) if (match.replayId) recordings.add(match.replayId);
    }
  }
  const summary = [
    '从开局中断处继续，原始总时限不再适用。先调用 get_remaining_time 查剩余时间。',
    draft ? '已恢复草稿，先 read_bot 查看。' + (passed ? '该稿已通过训练，可立即提交。' : '') : '尚无草稿，请先保存一个简洁可运行的初稿。',
    '已使用训练 ' + batches + ' 批、知识检索 ' + knowledge + ' 次、录像读取 ' + reviews + ' 次。',
    recordings.size ? '最近训练录像编号 ' + [...recordings].slice(-8).join('、') : '',
  ].filter(Boolean).join('\n');
  return { remainingMs, draft, passed, recordings, batches, knowledge, reviews, training, summary };
}
export type OpeningProgress = Awaited<ReturnType<typeof openingProgress>>;

/** 不记录请求、响应正文、地址或凭据，仅记录异常类别和状态。 */
export function requestDiagnostic(cause: unknown) {
  let name = 'UnknownError', status: number | undefined, code: string | undefined;
  for (let i = 0; i < 4 && cause && typeof cause === 'object'; i++) {
    const e = cause as Record<string, unknown>;
    if (typeof e.name === 'string' && /^[A-Za-z_]{0,45}Error$/.test(e.name)) name = e.name;
    if (typeof e.code === 'string' && /^(?:E[A-Z_]+|UND_ERR_[A-Z_]+|ERR_[A-Z_]+)$/.test(e.code)) code = e.code;
    const value = e.statusCode ?? e.status;
    if (typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599) status = value;
    cause = e.cause;
  }
  return { name, status, code };
}
