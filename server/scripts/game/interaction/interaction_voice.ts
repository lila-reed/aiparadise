import { once } from 'node:events';
import { INTERACTION_AUDIO, validateInteractionAudio } from '../../../resources/scripts/common/games/interaction/interaction_audio.js';
import { INTERACTION_SPEAK } from '../../../resources/scripts/common/games/interaction/interaction_rules.js';
import { HedbanzDecisionType } from '../../../resources/scripts/common/games/interaction/hedbanz/index.js';
import type { InteractionView } from './interaction_prompt.js';

/** 只在服务端解析凭据，房间可以替换为离线测试服务。 */
export interface GameSpeech {
  /** 返回房主可选的识别连接。 */
  listGameASR(): Array<{ id: number; name: string; model: string }>;
  /** 确认此角色已绑定可用音色。 */
  hasGameVoice(userId: number): boolean;
  /** 按服务器保管的连接转写单段录音。 */
  transcribeGameAudio(id: number, audio: Buffer, format: 'wav', signal: AbortSignal): Promise<string>;
  /** 按角色的默认配置合成 MP3。 */
  synthesizeGameVoice(userId: number, text: string, signal: AbortSignal): Promise<Buffer>;
}

/** 已检查过格式和长度的语音。 */
export type VoiceAudio = ReturnType<typeof validateInteractionAudio>;
/** 与决策一一对应的语音记录。 */
interface Clip {
  /** 可在房间内请求重播的序号。 */
  id: number;
  /** 发言者的座位号。 */
  playerId: string;
  /** 同一问答的多个回答者由 playerId 区分。 */
  requestId: string;
  /** 描述、提问或回答。 */
  type: string;
  /** 游戏轮数。 */
  round: number;
  /** 同轮不同提问者的问答按回合号区分。 */
  turn?: number;
  /** 供播放与导出使用，不进入实时状态或 Agent 上下文。 */
  audio: VoiceAudio;
}

const VOICE_TIMEOUT_MS = 30_000;
const WAV_HEADER = 44;
const BYTES_PER_SAMPLE = 2;
const MAX_TRANSCRIPT = 1000;

/** 仅接受页面输出的单声道、16 位 PCM WAV，核对时长及文件实际长度。 */
export function readRecording(input: unknown) {
  const audio = validateInteractionAudio(input);
  const wav = Buffer.from(audio.data, 'base64');
  const length = wav.length - WAV_HEADER;
  const rate = INTERACTION_AUDIO.sampleRate;
  if (audio.mimeType !== 'audio/wav' || length <= 0 || length % BYTES_PER_SAMPLE
    || length > rate * BYTES_PER_SAMPLE * INTERACTION_AUDIO.maxSeconds
    || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== wav.length - 8
    || wav.toString('latin1', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== rate
    || wav.readUInt32LE(28) !== rate * BYTES_PER_SAMPLE || wav.readUInt16LE(32) !== BYTES_PER_SAMPLE
    || wav.readUInt16LE(34) !== 16 || wav.toString('latin1', 36, 40) !== 'data' || wav.readUInt32LE(40) !== length) {
    throw new Error('请提交 30 秒以内的单声道 WAV 录音。');
  }
  return { audio, wav };
}

/** 提取可公开朗读的内容。投票、猜词和跳过都是操作，不朗读。 */
export function spokenText(decision: { type: string; value: unknown }): string | undefined {
  const { type, value } = decision;
  if (type === INTERACTION_SPEAK || type === HedbanzDecisionType.AnswerQuestion) {
    return typeof value === 'string' ? value : undefined;
  }
  if (type === HedbanzDecisionType.AskQuestion && value && typeof value === 'object'
    && 'question' in value && typeof value.question === 'string') return value.question;
}

/** 为每个语音服务请求单独计时，忽略未按期退出的 SDK 返回值。 */
async function bounded<T>(parent: AbortSignal, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  parent.throwIfAborted();
  const done = new AbortController();
  const signal = AbortSignal.any([parent, done.signal, AbortSignal.timeout(VOICE_TIMEOUT_MS)]);
  try {
    return await Promise.race([call(signal), once(signal, 'abort').then(() => { throw new Error('语音请求已取消。'); })]);
  } finally {
    done.abort();
  }
}

/** 按局保存已裁定的音频。密封回答收齐后才允许播放。 */
export class MatchVoice {
  private readonly clips: Clip[] = [];
  private published = 0;
  private bytes = 0;
  /** 合成失败时保留正常文字决策。 */
  warning?: string;

  constructor(private readonly service?: GameSpeech) {}

  /** 判断剩余额度，异步转写结束后提交前再核对一次。 */
  requireSpace(audio: VoiceAudio) {
    if (this.bytes + audio.byteLength > INTERACTION_AUDIO.maxMatchBytes) throw new Error('本局语音已达容量上限，请改用文字。');
  }

  /** 纯真人局仅存原声，有 AI 时必须先取得转写文本再推进。 */
  async transcribe(wav: Buffer, entry: number | undefined, signal: AbortSignal) {
    if (!this.service || !entry) throw new Error('本局包含 AI 用户，请房主在开局前选择语音识别连接，或改用文字。');
    try {
      const text = (await bounded(signal, abort => this.service!.transcribeGameAudio(entry, wav, 'wav', abort))).trim();
      if (text && text.length <= MAX_TRANSCRIPT) return text;
    } catch { /* 不向玩家传递上游错误或密钥。 */ }
    throw new Error('语音识别失败，请重新录制或改用文字。');
  }

  /** 先校验模型决策，再按本座位设置合成，合成失败不触发模型重试。 */
  async synthesize(userId: number, text: string, signal: AbortSignal) {
    if (!this.service) return;
    try {
      if (!this.service.hasGameVoice(userId)) return;
      if (this.bytes >= INTERACTION_AUDIO.maxMatchBytes) throw new Error();
      const buffer = await bounded(signal, abort => this.service!.synthesizeGameVoice(userId, text, abort));
      if (buffer.byteLength > INTERACTION_AUDIO.maxClipBytes) throw new Error();
      const audio = validateInteractionAudio({ mimeType: 'audio/mpeg', data: buffer.toString('base64') });
      this.requireSpace(audio);
      return audio;
    } catch {
      if (!signal.aborted) this.warning = '有 AI 发言未能合成或存储语音，已保留文字。';
    }
  }

  /** 将音频关联到已提交的动作。 */
  record(view: InteractionView, audio: VoiceAudio) {
    const { playerId, request } = view.self!;
    this.bytes += audio.byteLength;
    this.clips.push({ id: this.clips.length + 1, playerId, requestId: request!.id, type: request!.type,
      round: view.round, turn: 'turn' in view ? view.turn : undefined, audio });
  }

  /** 仅在裁判公开答复后发布音频，一段仅广播一次。 */
  release(answering: boolean) {
    const pending = this.clips.slice(this.published);
    const ready = answering ? pending.filter(clip => clip.type !== HedbanzDecisionType.AnswerQuestion) : pending;
    this.published += ready.length;
    return ready;
  }

  /** 重连和普通快照只含目录，音频按需单独获取。 */
  list() {
    return this.clips.slice(0, this.published).map(({ audio, ...info }) => info);
  }

  /** 按序号取出允许重播的语音。 */
  replay(id: unknown) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id > this.published) throw new Error('无法重播该段语音。');
    return this.clips[id - 1];
  }
}
