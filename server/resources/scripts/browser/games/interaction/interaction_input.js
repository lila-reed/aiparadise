import { INTERACTION_SPEAK } from "../../../common/games/interaction/index.js";
import {
  INTERACTION_DEFAULT_BOT_DELAY,
  INTERACTION_REQUEST,
} from "../../../common/games/interaction/interaction_online_protocol.js";
import {
  getAllowedUndercoverCounts,
  UndercoverDecisionType,
} from "../../../common/games/interaction/undercover/index.js";
import { HedbanzDecisionType } from "../../../common/games/interaction/hedbanz/index.js";
import { byId, button, element } from "./interaction_dom.js";
import {
  BINARY_ANSWER_PRESETS,
  HEDBANZ_DEFAULT_MAX_GUESSES,
  MODE,
  MODES,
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

    byId("create-interaction-room").addEventListener("click", () => {
      this.#runControl(() => this.createRoom());
    });
    byId("leave-interaction-room").addEventListener("click", () => {
      this.#runControl(() => this.#online.send(INTERACTION_REQUEST.Leave));
    });
    byId("start-game").addEventListener("click", () => {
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

    settingsForm.addEventListener("change", () => {
      this.#handleSettingsChange();
    });
  }

  /** 读取当前设置并向后端请求创建联机房间。 */
  createRoom() {
    const settingsForm = byId("interaction-settings");
    if (!settingsForm.reportValidity()) return;
    const settings = this.readSettingsFromForm();
    this.draftSettings = settings;
    this.#online.send(INTERACTION_REQUEST.Create, { settings });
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

    const existingTypes = this.#online.room?.settings?.types ?? this.draftSettings.types;
    const seatSelects = [...byId("seat-settings").querySelectorAll("select[data-seat-index]")];
    const types = Array.from({ length: playerCount }, (_, index) => {
      if (index === 0) return SEAT_TYPE.Human;
      const select = seatSelects.find((item) => Number(item.dataset.seatIndex) === index);
      if (select) return select.value;
      return existingTypes[index] ?? SEAT_TYPE.Human;
    });
    const botDelay = Number(byId("bot-delay").value);

    if (mode === MODE.Undercover) {
      const allowed = getAllowedUndercoverCounts(playerCount);
      const selected = Number(byId("undercover-count").value);
      const undercoverCount = allowed.includes(selected) ? selected : allowed[0];
      return { mode, playerCount, types, botDelay, undercoverCount };
    }

    const guessesInput = byId("max-guesses");
    const maxGuesses = Number.isInteger(guessesInput.valueAsNumber) && guessesInput.valueAsNumber >= 1
      ? guessesInput.valueAsNumber
      : HEDBANZ_DEFAULT_MAX_GUESSES;
    return { mode, playerCount, types, botDelay, maxGuesses };
  }

  /** 根据服务端下发的待处理请求渲染对应玩家输入控件，提交后发送到后端。 */
  renderDecisionControls(request, seatLabel) {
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
      return this.#renderUndercoverSpeechForm(submitDecision);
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

  /** 谁是卧底描述词条输入框。 */
  #renderUndercoverSpeechForm(submit) {
    const form = element("form", "decision-form");
    const label = element("label", "decision-prompt", `${REQUEST_LABEL[INTERACTION_SPEAK]}（请勿直接说出词语本身）`);
    const input = element("textarea", "speech-input");
    input.id = "undercover-speech-input";
    input.rows = 2;
    input.required = true;
    input.placeholder = "输入对当前词语特征的描述…";
    label.htmlFor = input.id;
    const send = element("button", "button button-primary", "发送描述");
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

  /** 响应左侧游戏设置与座位类型改动，未入房时更新本地草稿，房主等待中实时同步给后端。 */
  #handleSettingsChange() {
    const settingsForm = byId("interaction-settings");
    if (!settingsForm.reportValidity()) return;
    const settings = this.readSettingsFromForm();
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
