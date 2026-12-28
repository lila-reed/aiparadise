import { INTERACTION_SPEAK } from '../../../resources/scripts/common/games/interaction/interaction_rules.js';
import { HedbanzDecisionType } from '../../../resources/scripts/common/games/interaction/hedbanz/index.js';
import { GameVoice, type VoiceAudio } from '../game_voice.js';
import type { InteractionView } from './interaction_prompt.js';

/** 保留互动派对已有的语音服务接口。 */
export { readRecording, type GameSpeech, type VoiceAudio } from '../game_voice.js';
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

/** 提取可公开朗读的内容。投票、猜词和跳过都是操作，不朗读。 */
export function spokenText(decision: { type: string; value: unknown }): string | undefined {
  const { type, value } = decision;
  if (type === INTERACTION_SPEAK || type === HedbanzDecisionType.AnswerQuestion) {
    return typeof value === 'string' ? value : undefined;
  }
  if (type === HedbanzDecisionType.AskQuestion && value && typeof value === 'object'
    && 'question' in value && typeof value.question === 'string') return value.question;
}

/** 按局保存已裁定的音频。密封回答收齐后才允许播放。 */
export class MatchVoice extends GameVoice {
  private readonly clips: Clip[] = [];
  private published = 0;

  /** 将音频关联到已提交的动作。 */
  record(view: InteractionView, audio: VoiceAudio) {
    const { playerId, request } = view.self!;
    this.addBytes(audio);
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
