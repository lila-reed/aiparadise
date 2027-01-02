import { playerAvatar } from '../shared/player_card.js';
import { validateGameAudio } from "../../common/games/shared/game_audio.js";
import { byId, element } from "./game_dom.js";

/** 线上和本地回放都只播放文件内嵌的音频，禁止引用外部地址。 */
export function audioSource(audio) {
  const { mimeType, data } = validateGameAudio(audio);
  return `data:${mimeType};base64,${data}`;
}

/** 顺序播放同一回合集中公开的语音，重听单段时不丢弃待播片段。 */
export class GameVoicePlayer {
  #player = byId("voice-player");
  #label = byId("voice-speaker");
  #queue = [];
  #current;
  #online;
  #replayRequest;

  constructor(online, replayRequest) {
    this.#online = online;
    this.#replayRequest = replayRequest;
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
    this.#player.onplaying = null;
    this.#label.textContent = "";
    this.#player.pause();
    this.#player.removeAttribute("src");
    this.#player.load();
    byId("voice-playback").hidden = true;
  }

  /** 仅向本机请求重听，不再次调用语音服务。 */
  replay(clipId) {
    this.#online.send(this.#replayRequest, { matchId: this.#online.room.matchId, clipId });
  }

  receive({ clip, manual }) {
    if (manual) this.#queue.unshift(clip);
    else this.#queue.push(clip);
    if (!this.#current || manual) this.#next();
  }

  #next() {
    const clip = this.#current = this.#queue.shift();
    if (!clip) return;
    const seat = this.#online.room?.seats.find(item => item.id === clip.playerId);
    const name = clip.label || seat?.name || seat?.label || clip.playerId;
    const label = `${name} · 第 ${clip.round} 轮${clip.channel === "private" ? " · 私聊" : ""}`;
    byId("voice-playback").hidden = false;
    this.#label.textContent = label;
    this.#player.onplaying = () => { this.#label.textContent = label; };
    this.#player.src = audioSource(clip.audio);
    this.#player.play().catch(() => {
      if (this.#current === clip) this.#label.textContent = label + " · 点击播放";
    });
  }
}

/** 开局前只列出服务端提供的连接名称、编号和模型。 */
export function renderGameASR(entries, asrId, hasAI, editable) {
  const asr = byId("asr-connection");
  byId("asr-row").hidden = !hasAI;
  asr.disabled = !editable || !entries.length;
  asr.replaceChildren(new Option("真人仅文字发言", ""),
    ...entries.map(entry => new Option(`${entry.name} #${entry.id} · ${entry.model}`, String(entry.id))));
  if (asrId && !entries.some(entry => entry.id === asrId)) {
    asr.append(new Option(`连接 #${asrId} 不可用`, String(asrId)));
    asr.disabled = !editable;
  }
  asr.value = String(asrId ?? "");
  byId("asr-note").textContent = asrId
    ? "真人录音将发送至百炼转写，文字进入对局记录。"
    : entries.length ? "选择连接后可用语音与 AI 交流。" : "请管理员先在「语音识别」中添加连接。";
}

/** 为已选择的 AI 添加独立的资料入口，仅配置音色后才显示语音开关。 */
export function withVoiceToggle(row, selected, index, enabled, editable) {
  if (selected) {
    const seat = element('div', 'pc-seat-choice');
    seat.append(playerAvatar({ ...selected, aiUserId: selected.id }), row);
    row = seat;
  }
  if (!selected?.hasVoice) return row;
  const group = element("div", "voice-seat");
  const toggle = element("label", "voice-toggle");
  const check = document.createElement("input");
  check.type = "checkbox";
  check.dataset.voiceIndex = String(index);
  check.checked = enabled ?? true;
  check.disabled = !editable;
  check.setAttribute("aria-label", `${index + 1} 号座 AI 语音发言`);
  toggle.append(check, "AI 语音发言");
  group.append(row, toggle);
  return group;
}
