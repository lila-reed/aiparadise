import { HedbanzDecisionType, HedbanzPhase } from "../../../common/games/interaction/hedbanz/index.js";
import { UndercoverDecisionType } from "../../../common/games/interaction/undercover/index.js";
import { INTERACTION_AUDIO } from "../../../common/games/interaction/interaction_audio.js";
import { MODES, REQUEST_LABEL } from "./interaction_page_config.js";
import { byId, button, element } from "./interaction_dom.js";
import { audioSource } from "./interaction_voice.js";

const MAX_FILE_BYTES = Math.ceil(INTERACTION_AUDIO.maxMatchBytes / 3) * 4 + 8 * 1024 * 1024;
const STEP_DELAY_MS = 1200;

/** 展示引擎已验证的回放动作，兼容只有文字、没有昵称的旧文件。 */
function describe(action, name) {
  const { type, value } = action.decision;
  if (type === HedbanzDecisionType.AskQuestion) {
    return `向${value.targetId ? name(value.targetId) : "所有人"}提问 · ${value.question}`;
  }
  if (type === UndercoverDecisionType.Vote) return "投给 " + name(value);
  if (type === HedbanzDecisionType.GuessWord && value === null) return "跳过猜词";
  return String(value);
}

/** 在本地逐步运行裁判回放，有语音时等当前片段结束再继续。 */
export function bindReplay(onError) {
  const input = byId("replay-file");
  const dialog = byId("replay-dialog");
  const list = byId("replay-actions");
  const status = byId("replay-status");
  const toggle = byId("replay-toggle");
  const step = byId("replay-step");
  const audio = byId("replay-player");
  let dataset, game, index, timer, playing;

  const name = id => dataset.playerNames?.[id] || id;
  function setPlaying(enabled) {
    clearTimeout(timer);
    playing = enabled;
    toggle.textContent = playing ? "暂停" : "继续";
    if (!playing) audio.pause();
  }

  function finish() {
    setPlaying(false);
    step.disabled = toggle.disabled = true;
    const winners = game.getState().winnerIds.map(name);
    status.textContent = "回放结束" + (winners.length ? " · 获胜玩家 " + winners.join("、") : "");
  }

  function schedule() {
    if (game.isReplayFinished) finish();
    else if (playing) timer = setTimeout(advance, STEP_DELAY_MS);
  }

  function playAudio() {
    const current = audio.src;
    audio.play().catch(() => {
      if (!dialog.open || audio.src !== current || !playing) return;
      setPlaying(false);
      status.textContent = "请点击播放语音，或选择下一步。";
    });
  }

  function listen(clip) {
    audio.hidden = false;
    audio.src = audioSource(clip);
    playAudio();
  }

  function advance() {
    clearTimeout(timer);
    audio.pause();
    audio.hidden = true;
    try {
      const phase = game.getState().phase;
      if (!game.advanceReplay()) return finish();
      const action = dataset.actions[index++];
      const clip = game.getLastReplayAudio();
      const item = element("li", "history-item");
      const state = game.getState();
      status.textContent = `第 ${index} / ${dataset.actions.length} 步 · ${MODES[dataset.gameId].phases[state.phase]}`;
      if (action.type === "setup") {
        item.textContent = "开局 · " + dataset.playerIds.map(name).join("、");
      } else {
        const label = phase === HedbanzPhase.Reflection || phase === HedbanzPhase.Comment
          ? MODES[dataset.gameId].phases[phase] : REQUEST_LABEL[action.decision.type];
        item.append(element("strong", "", `${name(action.playerId)} · ${label}`),
          element("p", "", describe(action, name)));
      }
      if (clip) {
        item.append(button("重听", () => {
          setPlaying(false);
          listen(clip);
        }, "button button-quiet"));
        listen(clip);
      } else schedule();
      list.append(item);
      list.parentElement.scrollTop = list.parentElement.scrollHeight;
    } catch {
      setPlaying(false);
      status.textContent = "回放动作无效，已停止播放。";
      step.disabled = toggle.disabled = true;
    }
  }

  function restart() {
    setPlaying(false);
    game = MODES[dataset.gameId].Game.createReplay(dataset);
    index = 0;
    list.replaceChildren();
    toggle.disabled = step.disabled = false;
    byId("replay-title").textContent = MODES[dataset.gameId].title + " · 对局回放";
    if (!dialog.open) dialog.showModal();
    setPlaying(true);
    advance();
  }

  audio.onended = () => { if (dialog.open && playing) schedule(); };
  audio.onerror = () => {
    if (dialog.open && !audio.hidden) {
      setPlaying(false);
      status.textContent = "无法播放该段语音，可选择下一步。";
    }
  };
  toggle.onclick = () => {
    if (playing) return setPlaying(false);
    setPlaying(true);
    if (!audio.hidden && !audio.ended) playAudio();
    else advance();
  };
  step.onclick = () => {
    setPlaying(false);
    advance();
  };
  byId("replay-reset").onclick = restart;
  dialog.onclose = () => {
    setPlaying(false);
    audio.removeAttribute("src");
    audio.load();
    list.replaceChildren();
    game = dataset = undefined;
  };
  byId("import-game").onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    try {
      onError(null);
      if (file.size > MAX_FILE_BYTES) throw new Error();
      dataset = JSON.parse(await file.text());
      if (!Object.hasOwn(MODES, dataset.gameId) || byId("import-game").disabled) throw new Error();
      byId("voice-player").pause();
      restart();
    } catch {
      dataset = undefined;
      onError("无法播放，请在对局外选择有效的互动派对 JSON 回放文件。");
    }
  };
}
