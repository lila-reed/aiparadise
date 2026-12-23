import { validateInteractionAudio } from "../../../common/games/interaction/interaction_audio.js";
import { INTERACTION_REQUEST } from "../../../common/games/interaction/interaction_online_protocol.js";
import { byId } from "./interaction_dom.js";

/** 线上和本地回放都只播放文件内嵌的音频，禁止引用外部地址。 */
export function audioSource(audio) {
  const { mimeType, data } = validateInteractionAudio(audio);
  return `data:${mimeType};base64,${data}`;
}

/** 顺序播放同一回合集中公开的语音，重听单段时不丢弃待播片段。 */
export class InteractionVoice {
  #player = byId("voice-player");
  #label = byId("voice-speaker");
  #queue = [];
  #current;
  #online;

  constructor(online) {
    this.#online = online;
    this.#player.onended = () => this.#next();
    this.#player.onerror = () => {
      if (!this.#current) return;
      this.#label.textContent = "语音播放失败，可在对局记录中重试。";
      this.#next();
    };
  }

  reset() {
    this.#queue = [];
    this.#current = undefined;
    this.#player.pause();
    this.#player.removeAttribute("src");
    this.#player.load();
    byId("voice-playback").hidden = true;
  }

  /** 仅向本机请求重听，不再次调用语音服务。 */
  replay(clipId) {
    this.#online.send(INTERACTION_REQUEST.ReplayVoice, { matchId: this.#online.room.matchId, clipId });
  }

  receive({ clip, manual }) {
    if (manual) this.#queue.unshift(clip);
    else this.#queue.push(clip);
    if (!this.#current || manual) this.#next();
  }

  #next() {
    const clip = this.#current = this.#queue.shift();
    if (!clip) return;
    const seat = this.#online.room.seats.find(item => item.id === clip.playerId);
    const name = seat?.name || seat?.label || clip.playerId;
    const label = `${name} · 第 ${clip.round} 轮`;
    byId("voice-playback").hidden = false;
    this.#label.textContent = label;
    this.#player.onplaying = () => { this.#label.textContent = label; };
    this.#player.src = audioSource(clip.audio);
    this.#player.play().catch(() => {
      if (this.#current === clip) this.#label.textContent = label + " · 点击播放";
    });
  }
}
