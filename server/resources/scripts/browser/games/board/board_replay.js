import { BoardGame } from "../../../common/games/board/board_game.js";
import { boardSides, getBoardVariant } from "../../../common/games/board/board_rules.js";
import { byId, element } from "../game_dom.js";
import { icon } from "./board_icons.js";

const MAX_REPLAY_BYTES = 4 * 1024 * 1024;

/** 只把裁判的棋谱保存成 JSON。 */
function download(dataset) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(dataset)], { type: "application/json" }));
  link.download = `board-${dataset.variant}-${Date.now()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** 播放控制和实时对局完全分开，回看不会撤掉实战记录。 */
export class BoardReplay {
  game = null;
  rotated = false;
  #timer;
  #handlers;
  #requested;
  #fileToken = 0;

  constructor(handlers) {
    this.#handlers = handlers;
    byId("scoresheet").onclick = () => {
      this.stop();
      byId("history").querySelector(".dialog-error").textContent = "";
      byId("history").showModal();
      this.history();
    };
    byId("open").onclick = () => byId("file").click();
    byId("history").addEventListener("close", () => { this.#fileToken++; });
    byId("file").onchange = event => {
      const file = event.target.files[0];
      event.target.value = "";
      if (file) void this.#import(file);
    };
    byId("save").onclick = () => this.#request(false);
    byId("review").onclick = () => this.#request(true);
    byId("exit-replay").onclick = () => { this.reset(); handlers.exit(); };
    byId("prev").onclick = () => this.#go(this.game.actionCount - 1);
    byId("next").onclick = () => this.#go(this.game.actionCount + 1);
    byId("timeline").oninput = event => this.#go(Number(event.target.value));
    byId("play").onclick = () => {
      if (this.#timer) this.stop();
      else {
        if (this.game.isReplayFinished) this.#go(0);
        this.#schedule();
      }
    };
  }

  /** 棋谱弹窗始终与最近一手同步。 */
  history() {
    if (!byId("history").open) return;
    const { state, online } = this.#handlers.current();
    const { records, variant, position } = state;
    const { name } = getBoardVariant(variant);
    const sides = boardSides(variant, state.playerIds.length);
    const available = records.length > 0 && (!online || position.result);
    const result = online && !position.result ? " · 联机对局结束后可导出或回看" : "";
    byId("summary").textContent = name + " · " + records.length + " 手" + result;
    byId("save").disabled = !this.game && !available;
    byId("review").disabled = !this.game && !available;
    byId("open").disabled = online;
    const list = byId("moves");
    const atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 15;
    list.replaceChildren(...records.map(({ seat, notation }, i) => {
      const row = element("div", "move-line");
      row.append(element("span", "", i + 1), element("span", "", sides[seat]), element("span", "", notation));
      return row;
    }));
    if (!records.length) list.append(element("p", "", "落子后，棋步将记录在这里。"));
    if (atEnd) list.scrollTop = list.scrollHeight;
  }

  #request(review) {
    this.#requested = review;
    if (this.game) this.receive(this.game.exportReplay());
    else this.#handlers.request();
  }

  /** 线上等待服务端签发结算棋谱，本地直接使用裁判导出的数据。 */
  receive(dataset) {
    if (this.#requested) this.#begin(dataset);
    else download(dataset);
  }

  async #import(file) {
    const token = ++this.#fileToken;
    try {
      if (file.size > MAX_REPLAY_BYTES) throw new Error("棋谱文件不能超过 4 MB。");
      const text = await file.text();
      if (token !== this.#fileToken || !byId("history").open || this.#handlers.current().online) return;
      this.#begin(JSON.parse(text));
    } catch (error) {
      if (token === this.#fileToken) this.#handlers.error(error instanceof SyntaxError ? "请导入有效的 JSON 棋谱。" : error);
    }
  }

  #begin(dataset) {
    const game = BoardGame.fromReplay(dataset);
    if (game.isReplayFinished) throw new Error("棋谱没有记录可供回看。");
    this.reset();
    byId("history").close();
    this.#handlers.enter();
    this.game = game;
    this.#handlers.render();
    this.#schedule();
  }

  #go(count) {
    this.stop();
    this.game.seekReplay(count);
    this.#handlers.render();
  }

  #schedule() {
    if (this.game.isReplayFinished) { this.stop(); return; }
    byId("play").innerHTML = icon("pause");
    byId("play").setAttribute("aria-label", "暂停");
    this.#timer = setTimeout(() => {
      this.game.advanceReplay();
      this.#handlers.render(true);
      this.#schedule();
    }, Number(byId("speed").value));
  }

  /** 切换页面、打开棋谱或拖动进度时暂停。 */
  stop() {
    clearTimeout(this.#timer);
    this.#timer = null;
    byId("play").innerHTML = icon("play");
    byId("play").setAttribute("aria-label", "播放");
  }

  reset() {
    this.stop();
    this.game = null;
    this.rotated = false;
    this.#fileToken++;
  }

  /** 已走完的棋谱可以反复播放。 */
  render(state) {
    const { actionCount: count, replayLength: total, records } = state;
    byId("step").textContent = count + " / " + total + " 手";
    byId("timeline").max = total;
    byId("timeline").value = count;
    byId("prev").disabled = !count;
    byId("next").disabled = count === total;
    const record = records.at(-1);
    byId("replay-text").textContent = record
      ? boardSides(state.variant, state.playerIds.length)[record.seat] + "  " + record.notation
      : "开局位置";
  }
}
