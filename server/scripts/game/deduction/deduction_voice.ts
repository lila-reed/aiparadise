import { randomUUID } from 'node:crypto';
import type { DeductionSpeech } from '../../../resources/scripts/common/games/deduction/deduction_rules.js';
import { GameVoice, type VoiceAudio } from '../game_voice.js';

/** 语音目录由裁判确认的发言生成。音频仅在授权播放或导出时发送。 */
interface Clip {
  id: string;
  requestId: string;
  playerId: string;
  round: number;
  channel: DeductionSpeech['channel'];
  audio: VoiceAudio;
}

/** 听众以裁判过滤后的发言历史为准，不按当前身份或客户端提供的频道推断。 */
export class DeductionVoice extends GameVoice {
  private readonly clips = new Map<string, Clip>();
  private readonly failures = new Map<string, string>();

  /** 只登记裁判接受的语音。随机标识不会暴露私聊数量。 */
  record(speech: DeductionSpeech, audio: VoiceAudio) {
    this.addBytes(audio);
    const { requestId, playerId, round, channel } = speech;
    this.clips.set(requestId, { id: randomUUID(), requestId, playerId, round, channel, audio });
  }

  /** 合成失败也仅在原听众的界面上显示。 */
  async render(requestId: string, userId: number, text: string, signal: AbortSignal) {
    this.warning = undefined;
    const audio = await this.synthesize(userId, text, signal);
    if (this.warning && !signal.aborted) this.failures.set(requestId, this.warning);
    return audio;
  }

  /** 实时广播、重连和重播都通过同一条可见发言取音频。 */
  find(speech: DeductionSpeech) {
    const clip = this.clips.get(speech.requestId);
    return clip?.playerId === speech.playerId && clip.channel === speech.channel ? clip : undefined;
  }

  /** 快照不包含音频正文。 */
  directory(history: readonly DeductionSpeech[]) {
    const voiceClips = history.flatMap(speech => {
      const clip = this.find(speech);
      if (!clip) return [];
      const { audio, ...info } = clip;
      return [info];
    });
    const failed = history.find(speech => this.failures.has(speech.requestId));
    const voiceWarning = failed && this.failures.get(failed.requestId);
    return { voiceClips, voiceWarning };
  }

  /** 未授权和不存在的语音统一拒绝，不能用编号绕过频道权限。 */
  replay(history: readonly DeductionSpeech[], id: unknown) {
    for (const speech of history) {
      const clip = this.find(speech);
      if (clip && clip.id === id) return clip;
    }
    throw new Error('无法重播该段语音。');
  }
}
