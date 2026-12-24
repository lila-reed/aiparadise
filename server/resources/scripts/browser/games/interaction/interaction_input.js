import { INTERACTION_SPEAK } from "../../../common/games/interaction/index.js";
import {
  INTERACTION_DEFAULT_BOT_DELAY,
  INTERACTION_REQUEST,
} from "../../../common/games/interaction/interaction_online_protocol.js";
import {
  getAllowedUndercoverCounts,
  UndercoverDecisionType,
} from "../../../common/games/interaction/undercover/index.js";
import { HedbanzDecisionType, HedbanzPhase } from "../../../common/games/interaction/hedbanz/index.js";
import { getTopics, filterWordBank } from "../../../common/games/interaction/interaction_topics.js";
import { byId, button, element } from "./interaction_dom.js";
import {
  BINARY_ANSWER_PRESETS,
  HEDBANZ_DEFAULT_MAX_GUESSES,
  MODE,
  MODES,
  maxPlayers,
  REQUEST_LABEL,
  SEAT_TYPE,
} from "./interaction_page_config.js";

/**
 * 前端输入模块：专门负责采集页面设置、房间指令与局内玩家输入，
 * 校验后通过 `InteractionGameOutput` 与 WebSocket 发送给后端。
 */
export class InteractionPageInput {
  /** @type {import("./interaction_online.js").InteractionOnline} 联机传输通道。 */
  #online;
  /** @type {(error?: unknown) => void} 展示输入校验或发送错误。 */
  #onControlError;
  /** @type {(error?: unknown) => void} 展示局内动作错误。 */
  #onActionError;
  /** @type {() => void} 草稿设置变化时刷新本地预览。 */
  #onDraftChange;
  /** @type {(() => void)|undefined} 离房后导出缓存回放回调。 */
  #onExportCached;
  /** @type {{ matchId: string, output: object, registration: { cancel: () => void } }|null} 绑定到当前联机座位的 Output 端口。 */
  #decisionBinding = null;

  /** 本地尚未入房时的默认设置草稿。 */
  draftSettings = {
    mode: MODE.Undercover,
    playerCount: MODES[MODE.Undercover].defaultPlayers,
    undercoverCount: getAllowedUndercoverCounts(MODES[MODE.Undercover].defaultPlayers)[0],
    maxGuesses: HEDBANZ_DEFAULT_MAX_GUESSES,
    types: Array.from({ length: MODES[MODE.Undercover].defaultPlayers }, () => SEAT_TYPE.Human),
    botDelay: INTERACTION_DEFAULT_BOT_DELAY,
  };

  /**
   * @param {object} options 输入控制器依赖。
   * @param {import("./interaction_online.js").InteractionOnline} options.online 联机连接实例。
   * @param {(error?: unknown) => void} options.onControlError 控制区错误提示回调。
   * @param {(error?: unknown) => void} options.onActionError 操作区错误提示回调。
   * @param {() => void} options.onDraftChange 未入房草稿变更回调。
   * @param {() => void} [options.onExportCached] 房间意外结束后导出最后可回放数据。
   */
  constructor({ online, onControlError, onActionError, onDraftChange, onExportCached }) {
    this.#online = online;
    this.#onControlError = onControlError;
    this.#onActionError = onActionError;
    this.#onDraftChange = onDraftChange;
    this.#onExportCached = onExportCached;
  }

  /** 绑定左上角建房/离房、左侧设置表单及下方控制按钮的输入事件。 */
  bindControls() {
    const settingsForm = byId("interaction-settings");
    byId("player-count").addEventListener("input", () => this.validatePlayerCount());

    byId("create-interaction-room").addEventListener("click", () => {
      this.#runControl(() => this.createRoom());
    });
    byId("create-watching").addEventListener("click", () => this.#runControl(() => this.createRoom(true)));
    byId("switch-seat").addEventListener("click", () => {
      const room = this.#online.room;
      if (room.spectator) this.joinRoom(room.id);
      else this.watchRoom(room.id);
    });
    byId("refresh-ai-users").addEventListener("click", () => {
      this.#runControl(() => this.#online.send(INTERACTION_REQUEST.AIUsers));
    });
    byId("leave-interaction-room").addEventListener("click", () => {
      this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Leave));
    });
    byId("start-game").addEventListener("click", () => {
      if (!settingsForm.reportValidity()) return;
      this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Start));
    });
    byId("restart-game").addEventListener("click", () => {
      this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Restart));
    });
    byId("return-setup").addEventListener("click", () => {
      this.#runControl(() => this.#online.send(INTERACTION_REQUEST.ReturnSetup));
    });
    byId("export-game").addEventListener("click", () => {
      const matchId = this.#online.room?.matchId;
      if (matchId) {
        this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Export, { matchId }));
        return;
      }
      this.#onExportCached?.();
    });

    settingsForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.#online.room?.host && !this.#online.room.matchId) {
        this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Start));
      }
    });

    byId("choose-topics").addEventListener("click", () => this.#chooseTopics());
    settingsForm.addEventListener("change", (event) => {
      // 切换玩法先解除旧玩法的人数与猜测次数约束，再按新玩法读表单。
      if (event.target.name === "interaction-mode" || event.target.id === "difficulty") {
        const mode = settingsForm.elements.namedItem("interaction-mode").value;
        const count = byId("player-count");
        count.min = String(MODES[mode].minPlayers);
        count.max = String(maxPlayers(mode, byId("difficulty").value));
        if (event.target.name === "interaction-mode" && count.validity.rangeUnderflow) count.value = count.min;
        byId("max-guesses").disabled = mode !== MODE.Hedbanz;
      }
      this.#handleSettingsChange();
    });
  }

  /** 从本玩法词库读取题材，确认前不改动房间。 */
  async #chooseTopics() {
    if (!byId("interaction-settings").reportValidity()) return;
    const settings = this.#online.room?.settings ?? this.draftSettings;
    const { mode } = settings;
    const dialog = byId("topics-dialog");
    const list = byId("topics-list");
    const all = byId("topics-all");
    const error = byId("topics-error");
    const confirm = byId("topics-confirm");
    let bank;
    try {
      bank = await MODES[mode].Game.loadWordBank();
    } catch {
      this.#onControlError("读取题材失败，请重试。");
      return;
    }
    if (dialog.open || byId("choose-topics").disabled || this.readSettingsFromForm().mode !== mode) return;
    const topics = getTopics(bank);
    const boxes = topics.map(topic => {
      const input = element("input");
      input.type = "checkbox";
      input.value = topic;
      input.checked = settings.topics?.includes(topic) ?? true;
      return input;
    });
    list.replaceChildren(...boxes.map(box => {
      const label = element("label", "topic-option");
      label.append(box, box.value);
      return label;
    }));
    const sync = () => {
      all.checked = boxes.every(box => box.checked);
      all.indeterminate = !all.checked && boxes.some(box => box.checked);
      error.hidden = true;
    };
    list.onchange = sync;
    all.onchange = () => {
      boxes.forEach(box => { box.checked = all.checked; });
      sync();
    };
    sync();
    confirm.onclick = () => {
      const next = this.readSettingsFromForm();
      const selected = boxes.filter(box => box.checked).map(box => box.value);
      if (next.mode !== mode || byId("choose-topics").disabled) return dialog.close();
      try {
        filterWordBank(bank, selected, next.difficulty, mode === MODE.Hedbanz ? next.playerCount : 2);
      } catch (reason) {
        error.textContent = selected.length ? reason.message : "请至少选择一个题材。";
        error.hidden = false;
        return;
      }
      if (all.checked) delete next.topics;
      else next.topics = selected;
      dialog.close();
      this.#applySettings(next);
    };
    dialog.showModal();
  }

  /** 读取当前设置并向后端请求创建联机房间。 */
  createRoom(spectator = false) {
    const settingsForm = byId("interaction-settings");
    if (!settingsForm.reportValidity()) return;
    const settings = this.readSettingsFromForm();
    this.draftSettings = settings;
    this.#online.send(INTERACTION_REQUEST.Create, { settings, spectator });
  }

  /** 观战不领取游戏座位，不绑定发言和操作接口。 */
  watchRoom(roomId) {
    this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Watch, { roomId }));
  }

  /** 向后端发送加入指定房间和座位的请求。 */
  joinRoom(roomId, seat) {
    this.#runControl(() => {
      this.#online.send(INTERACTION_REQUEST.Join, { roomId, seat });
    });
  }

  /** 为当前联机对局绑定一个专门向后端发送决策的 `Output` 端口。 */
  bindMatchOutput(mode, matchId) {
    if (this.#decisionBinding?.matchId === matchId) {
      return this.#decisionBinding.output;
    }
    this.clearMatchOutput();
    const { Output } = MODES[mode];
    const output = new Output();
    const registration = output._attach(
      (decision, requestId) => {
        this.#online.send(INTERACTION_REQUEST.Move, { matchId, decision, requestId });
      },
      () => [],
      () => [],
    );
    this.#decisionBinding = { matchId, output, registration };
    return output;
  }

  /** 解除局内决策端口绑定。 */
  clearMatchOutput() {
    this.#decisionBinding?.registration.cancel();
    this.#decisionBinding = null;
  }

  /** 从左侧设置控件读取并校验房间设置，保留已入座玩家席位。 */
  readSettingsFromForm() {
    const settingsForm = byId("interaction-settings");
    const mode = settingsForm.elements.namedItem("interaction-mode").value;
    const config = MODES[mode];
    const countInput = byId("player-count");
    let playerCount = countInput.valueAsNumber;
    if (!Number.isInteger(playerCount) || playerCount < config.minPlayers) {
      playerCount = config.minPlayers;
    }
    const maxAllowed = Number(countInput.max) || 24;
    if (playerCount > maxAllowed) {
      playerCount = maxAllowed;
    }

    const previous = this.#online.room?.settings ?? this.draftSettings;
    const aiUserIds = Array(playerCount).fill(null);
    const seatSelects = [...byId("seat-settings").querySelectorAll("select[data-seat-index]")];
    const types = Array.from({ length: playerCount }, (_, index) => {
      if (index === 0 && !this.#online.room) return SEAT_TYPE.Human;
      const select = seatSelects.find((item) => Number(item.dataset.seatIndex) === index);
      const aiId = select ? Number(select.selectedOptions[0]?.dataset.aiUserId) : previous.aiUserIds?.[index];
      if (aiId) {
        aiUserIds[index] = aiId;
        return SEAT_TYPE.AI;
      }
      return select?.value ?? previous.types[index] ?? SEAT_TYPE.Human;
    });
    const botDelay = Number(byId("bot-delay").value);
    const aiVoices = aiUserIds.map((id, index) => {
      if (!id) return false;
      if (previous.aiUserIds?.[index] !== id) return true;
      return settingsForm.querySelector(`[data-voice-index="${index}"]`)?.checked ?? previous.aiVoices?.[index] ?? true;
    });
    const asrId = Number(byId("asr-connection").value);
    const seats = { mode, playerCount, types, aiUserIds, aiVoices, botDelay, difficulty: byId("difficulty").value };
    if (mode === previous.mode && previous.topics) seats.topics = previous.topics;
    if (asrId && types.includes(SEAT_TYPE.AI)) seats.asrId = asrId;

    if (mode === MODE.Undercover) {
      const allowed = getAllowedUndercoverCounts(playerCount);
      const selected = Number(byId("undercover-count").value);
      const undercoverCount = allowed.includes(selected) ? selected : allowed[0];
      return { ...seats, undercoverCount };
    }

    const guessesInput = byId("max-guesses");
    const maxGuesses = Number.isInteger(guessesInput.valueAsNumber) && guessesInput.valueAsNumber >= 1
      ? guessesInput.valueAsNumber
      : HEDBANZ_DEFAULT_MAX_GUESSES;
    return { ...seats, maxGuesses };
  }

  /** 根据服务端下发的待处理请求渲染对应玩家输入控件，提交后发送到后端。 */
  renderDecisionControls(request, seatLabel, phase) {
    const submitDecision = (value) => {
      if (!this.#decisionBinding) return;
      try {
        this.#onActionError(null);
        this.#decisionBinding.output.submitDecision({ type: request.type, value }, request.id);
      } catch (error) {
        this.#onActionError(error);
      }
    };

    if (request.type === INTERACTION_SPEAK) {
      return this.#renderSpeechForm(submitDecision, phase, request, seatLabel);
    }
    if (request.type === UndercoverDecisionType.Vote) {
      return this.#renderUndercoverVoteButtons(request, seatLabel, submitDecision);
    }
    if (request.type === HedbanzDecisionType.AskQuestion) {
      return this.#renderHedbanzAskForm(request, seatLabel, submitDecision);
    }
    if (request.type === HedbanzDecisionType.AnswerQuestion) {
      return this.#renderHedbanzAnswerControls(request, seatLabel, submitDecision);
    }
    if (request.type === HedbanzDecisionType.GuessWord) {
      return this.#renderHedbanzGuessForm(request, submitDecision);
    }
    return element("p", "muted", "等待操作…");
  }

  /** 描述、猜错点评和感言共用发言端口。 */
  #renderSpeechForm(submit, phase, request, seatLabel) {
    const form = element("form", "decision-form");
    const comment = phase === HedbanzPhase.Comment;
    const reflection = phase === HedbanzPhase.Reflection;
    const title = comment ? `${seatLabel(request.targetId)} 猜了「${request.guess}」，请给一句评价或提示，别透露答案。`
      : reflection ? "本局已揭晓，分享一句游戏感言吧。" : `${REQUEST_LABEL[INTERACTION_SPEAK]}（请勿直接说出词语本身）`;
    const label = element("label", "decision-prompt", title);
    const input = element("textarea", "speech-input");
    input.id = "undercover-speech-input";
    input.rows = 2;
    input.required = true;
    input.placeholder = comment ? "输入点评或提示…" : reflection ? "输入赛后感言…" : "输入对当前词语特征的描述…";
    label.htmlFor = input.id;
    const send = element("button", "button button-primary", comment ? "发送点评" : reflection ? "发表感言" : "发送描述");
    send.type = "submit";
    form.append(label, input, element("div", "action-buttons"));
    form.lastChild.append(send);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      submit(text);
    });
    return form;
  }

  /** 谁是卧底第一轮或第二轮加投候选按钮。 */
  #renderUndercoverVoteButtons(request, seatLabel, submit) {
    const container = element("div", "decision-content");
    const promptText = request.runoff
      ? "第二轮加投：请从平票候选人中投出 1 名淘汰目标（将与首轮票数累加）"
      : REQUEST_LABEL[UndercoverDecisionType.Vote];
    container.append(element("p", "decision-prompt", promptText));
    const buttons = element("div", "action-buttons");
    for (const targetId of request.targetIds) {
      buttons.append(button(seatLabel(targetId), () => submit(targetId)));
    }
    container.append(buttons);
    return container;
  }

  /** 额头猜词二元提问表单：可选指定某位玩家或全体其他在场玩家。 */
  #renderHedbanzAskForm(request, seatLabel, submit) {
    const form = element("form", "decision-form");
    form.append(element("p", "decision-prompt", REQUEST_LABEL[HedbanzDecisionType.AskQuestion]));
    const row = element("div", "form-row");
    const targetLabel = document.createElement("label");
    targetLabel.append(document.createTextNode("提问对象"));
    const targetSelect = document.createElement("select");
    targetSelect.append(
      new Option("全体其他在场玩家", ""),
      ...request.targetIds.map((id) => new Option(seatLabel(id), id)),
    );
    targetLabel.append(targetSelect);
    row.append(targetLabel);

    const input = element("input", "text-input");
    input.type = "text";
    input.required = true;
    input.placeholder = "输入可用是/否、有/没有或大/小回答的问题…";
    const send = element("button", "button button-primary", "发起提问");
    send.type = "submit";
    form.append(row, input, element("div", "action-buttons"));
    form.lastChild.append(send);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const question = input.value.trim();
      if (!question) return;
      submit({ question, targetId: targetSelect.value || null });
    });
    return form;
  }

  /** 额头猜词二元解答面板：向回答者显示提问者的问题及提问者额头上的真实词语。 */
  #renderHedbanzAnswerControls(request, seatLabel, submit) {
    const container = element("div", "decision-content");
    container.append(
      element("p", "decision-prompt", `${seatLabel(request.questionerId)} 正在向你提问（对方额头词为「${request.targetWord}」）：`),
      element("blockquote", "decision-quote", request.question),
    );
    const presetButtons = element("div", "action-buttons");
    for (const [positive, negative] of BINARY_ANSWER_PRESETS) {
      presetButtons.append(
        button(positive, () => submit(positive)),
        button(negative, () => submit(negative)),
      );
    }
    const customForm = element("form", "form-row");
    const customInput = element("input", "text-input");
    customInput.type = "text";
    customInput.required = true;
    customInput.placeholder = "或输入其他二元回答…";
    const send = element("button", "button button-primary", "发送回答");
    send.type = "submit";
    customForm.append(customInput, send);
    customForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const answer = customInput.value.trim();
      if (!answer) return;
      submit(answer);
    });
    container.append(presetButtons, customForm);
    return container;
  }

  /** 额头猜词猜词或跳过控制面板。 */
  #renderHedbanzGuessForm(request, submit) {
    const form = element("form", "decision-form");
    form.append(element("p", "decision-prompt", `已收到解答。决定是否猜测你的词语（剩余 ${request.remainingGuesses} 次机会，猜错扣除 1 次）：`));
    const input = element("input", "text-input");
    input.type = "text";
    input.placeholder = "输入你猜测的词语…";
    const send = element("button", "button button-primary", "确认猜词");
    send.type = "submit";
    const skip = button("本轮不猜（跳过）", () => submit(null), "button button-quiet");
    const buttons = element("div", "action-buttons");
    buttons.append(send, skip);
    form.append(input, buttons);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const guess = input.value.trim();
      if (!guess) {
        this.#onActionError(new Error("请输入猜测的词语，或点击「本轮不猜（跳过）」。"));
        return;
      }
      submit(guess);
    });
    return form;
  }

  /** 在人数框旁即时反馈当前玩法的限制，避免失焦校验抢回焦点。 */
  validatePlayerCount() {
    const count = byId("player-count");
    const error = byId("player-count-error");
    const valid = count.validity.valid;
    count.setAttribute("aria-invalid", String(!valid));
    error.hidden = valid;
    error.textContent = valid ? "" : `玩家人数应为 ${count.min} 至 ${count.max} 的整数。`;
    return valid;
  }

  /** 响应左侧游戏设置与座位类型改动，未入房时更新本地草稿，房主等待中实时同步给后端。 */
  #handleSettingsChange() {
    const settingsForm = byId("interaction-settings");
    if (!this.validatePlayerCount()) return;
    if (!settingsForm.reportValidity()) return;
    this.#applySettings(this.readSettingsFromForm());
  }

  #applySettings(settings) {
    this.#onControlError(null);
    const room = this.#online.room;
    if (!room) {
      this.draftSettings = settings;
      this.#onDraftChange();
      return;
    }
    if (room.host && !room.matchId) {
      this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Configure, { settings }));
    }
  }

  /** 执行控制操作并统一处理错误展示。 */
  #runControl(action) {
    try {
      this.#onControlError(null);
      action();
    } catch (error) {
      this.#onControlError(error);
    }
  }
}
