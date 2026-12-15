import {
  getMahjongWaitDetails, MAHJONG_FAN_NAMES, MahjongAction as Action, MahjongFan as Fan, MahjongSpecialMeld as Meld,
} from "../../../common/games/mahjong/index.js";
import { getMahjongAutomaticDiscard } from "../../../common/games/mahjong/mahjong_turn.js";
import { MahjongPhase as Phase, MahjongTurnSource as TurnSource } from "../../../common/games/mahjong/mahjong_constants.js";
import { getMahjongDiscardWaitTiles } from "../../../common/games/mahjong/mahjong_wait_details.js";
import { TILE_FLOWER_END } from "../../../common/games/mahjong/mahjong_tiles.js";
import { gameMediaUrl } from "../game_media.js";
import { getMahjongDiscardSound, getMahjongMeldSound, getMahjongWinSound } from "./mahjong_audio.js";
import { fitMahjongHand, fitMahjongSeatTiles } from "./mahjong_table_fit.js";

const IMAGE_DIR = new URL("../../../../image/mahjong/", import.meta.url);
const BOT_PORTRAITS = ["claude", "chatgpt", "deepseek", "qwen"];
const TILE_BACKGROUNDS = ["front.png", "back.png", "back_green.png"];
const SUITS = ["wan", "tiao", "tong"];
const SUIT_NAMES = ["万", "条", "筒"];
export const WINDS = ["东", "南", "西", "北"];
const TILE_SUFFIXES = [
  "feng_dong", "feng_nan", "feng_xi", "feng_bei", "jian_zhong", "jian_fa", "jian_bai",
  "hua_chun", "hua_xia", "hua_qiu", "hua_dong", "hua_mei", "hua_lan", "hua_zhu", "hua_ju",
];
const HONOR_NAMES = [...WINDS, "中", "发", "白", "春", "夏", "秋", "冬", "梅", "兰", "竹", "菊"];
const POSITIONS = ["self", "next", "opposite", "previous"];
/** 引擎将首次发牌记录为第一条操作。 */
const INITIAL_DEAL_ACTION_COUNT = 1;
const MELD_ACTION_GROUPS = [
  ["吃", [Action.Chi]], ["碰", [Action.Peng]], ["杠", [Action.ExposedKong, Action.ConcealedKong, Action.AddedKong]],
  ["亮字", [Action.HonorBankKong]],
];
const ACTION_GROUPS = [
  ...MELD_ACTION_GROUPS,
  ["听", [Action.DeclareReady]], ["胡", [Action.Win]],
];
const MELD_LABELS = {
  [Action.Chi]: "吃", [Action.Peng]: "碰", [Action.ExposedKong]: "明杠", [Action.ConcealedKong]: "暗杠",
  [Action.AddedKong]: "补杠", [Action.HonorBankKong]: "亮字杠", [Meld.HonorBank]: "亮字", [Meld.Flower]: "补花",
};
const CALL_MS = 1750;
const byId = id => document.getElementById(id);

/** 按引擎牌面 ID 查找本地牌图与可访问名称。 */
function tileFace(tile) {
  if (!Number.isInteger(tile)) return null;
  if (tile < 27) {
    const suit = Math.floor(tile / 9);
    const rank = tile % 9 + 1;
    return [`${SUITS[suit]}_${rank}`, `${rank}${SUIT_NAMES[suit]}`];
  }
  const index = tile - 27;
  return [TILE_SUFFIXES[index], HONOR_NAMES[index]];
}

/** 为麻将牌的图片文件生成版本化地址。 */
function tileImageUrl(file) {
  return gameMediaUrl(new URL(file, IMAGE_DIR).href);
}

/** 获取内置机器人头像地址。 */
function botPortraitUrl(seat) {
  return gameMediaUrl(`/image/ai/${BOT_PORTRAITS[seat]}/game/mahjong.png`);
}

/** 列出所有麻将牌面、牌底、牌背和内置机器人头像。 */
export function mahjongImageUrls() {
  const faces = Array.from({ length: TILE_FLOWER_END + 1 }, (_, tile) => `${tileFace(tile)[0]}.png`);
  return [...TILE_BACKGROUNDS, ...faces].map(tileImageUrl).concat(BOT_PORTRAITS.map((_, seat) => botPortraitUrl(seat)));
}

/** 将空白牌面和透明牌字合成；暗杠用相同尺寸的牌背。 */
export function tileElement(tile, wildTile = null) {
  const item = document.createElement("span");
  item.className = "mj-tile";
  item.setAttribute("role", "img");
  const face = tileFace(tile);
  item.setAttribute("aria-label", face?.[1] ?? "牌背");
  item.title = item.getAttribute("aria-label");
  if (!face) item.dataset.back = "";
  else {
    const image = new Image();
    image.src = tileImageUrl(`${face[0]}.png`);
    image.alt = "";
    item.append(image);
    if (tile === wildTile) item.dataset.wild = "";
  }
  return item;
}

/** 通过座位旋转视图，座位 0 仍是裁判的东位。 */
function positionOf(seat, viewer) {
  return POSITIONS[(seat + 4 - viewer) % 4];
}

/** 优先使用当前操作上下文确定胡法，也兼容关闭相关番型的配置。 */
export function winLabel(win, offer) {
  if (win.fromSeat === null) {
    if (win.patterns.some(pattern => pattern.id === Fan.kongFlower)) return "杠上开花";
    if (win.patterns.some(pattern => pattern.id === Fan.lastTileDraw)) return "海底捞月";
    if (win.patterns.some(pattern => pattern.id === Fan.heavenlyWin)) return "天胡";
    return "自摸";
  }
  return win.robKong || offer?.type === Action.AddedKong || win.patterns.some(pattern => pattern.id === Fan.robKong) ? "抢杠胡" : "炮胡";
}

/** 计分显示去掉浮点均分留下的小数误差。 */
export function formatScore(score, signed = false) {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, signDisplay: signed ? "exceptZero" : "auto" }).format(score);
}

/** 结算时显示本局分数；流局也可能产生杠分。 */
export function getRoundScoreDeltas(state) {
  const result = state?.result;
  if (!result || (!result.wins.length && !result.scores.some(score => score !== 0))) return null;
  return result.scores;
}

/** 仅保留至少有一名玩家获得正杠分的杠牌记录。 */
export function getScoredKongRecords(records) {
  return records.filter(record => record.scores.some(score => score > 0));
}

/** 报听牌或宝牌必须二次点击确认打出。 */
export function requiresDiscardConfirmation(tile, wildTile, waitTiles) {
  return tile === wildTile || waitTiles.has(tile);
}

/** 将各个胡口的牌面与对应余牌、最低番数放在同一列。 */
function waitCards(waits, wildTile) {
  const cards = document.createElement("span");
  cards.className = "mj-wait-cards";
  if (!waits.length) cards.textContent = "—";
  for (const { tile, remaining, minFan } of waits) {
    const card = document.createElement("span");
    card.className = "mj-wait-card";
    card.toggleAttribute("data-depleted", remaining === 0);
    const count = document.createElement("small");
    count.textContent = `余 ${remaining} 张`;
    const fan = document.createElement("small");
    fan.textContent = minFan === null ? "— 番" : `${formatScore(minFan)} 番起`;
    fan.title = "最低番数";
    card.append(tileElement(tile, wildTile), count, fan);
    cards.append(card);
  }
  return cards;
}

/** 由外部裁判提供状态，负责渲染座位、牌河和合法决策。 */
export class MahjongView {
  /** 裁判状态、界面选择和提交函数。 */
  #data;
  #submit;
  #group = null;
  #revision = null;
  #previous = null;
  #buttons = [];
  #seatElements;
  #playSound;
  #selectedIndex = null;
  #discardWaitTiles = new Set();
  #waitRevision = null;
  #waits = [];

  /** @param {(decision: object) => void} submit 提交合法选项。 @param {(sound: string, voice: string) => void} playSound 播放动作语音。 */
  constructor(submit, playSound = () => {}) {
    this.#submit = submit;
    this.#playSound = playSound;
    this.#seatElements = WINDS.map(() => this.#makeSeat());
    byId("mj-seat-zones").append(...this.#seatElements.map(seat => seat.zone));
    new ResizeObserver(() => this.#fitTiles()).observe(byId("mj-table"));
    byId("mj-table-emblem").append(...[0, 31, 19].map(tile => tileElement(tile)));
    this.#buttons = ACTION_GROUPS.map(([label, types]) => this.#actionButton(label, types));
    this.#buttons.push(this.#actionButton("过", [Action.Pass]));
    byId("mj-actions").append(...this.#buttons.map(entry => entry.button));
    const form = byId("mj-ready-form");
    form.addEventListener("change", () => {
      byId("mj-ready-submit").disabled = !form.querySelector("input:checked");
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      const selected = form.querySelector("input:checked");
      if (!selected) return;
      const choice = this.#legalActions.find(action => action.type === Action.DeclareReady
        && action.tile === Number(selected.value));
      byId("mj-ready-confirm").close();
      if (choice) this.#submit(choice);
    });
  }

  /** 保留头像与操作按钮节点，让状态刷新不打断按钮焦点。 */
  #makeSeat() {
    const zone = document.createElement("section");
    zone.className = "mj-seat";
    const player = document.createElement("div");
    player.className = "mj-player";
    const avatar = document.createElement("div");
    avatar.className = "mj-avatar";
    const portrait = new Image();
    portrait.alt = "";
    const wind = document.createElement("span");
    const dealer = document.createElement("b");
    dealer.className = "mj-seat-badge";
    dealer.textContent = "庄";
    const ready = document.createElement("b");
    ready.className = "mj-seat-badge mj-ready";
    ready.textContent = "报听";
    const name = document.createElement("span");
    name.className = "mj-seat-name";
    const roundScore = document.createElement("strong");
    roundScore.className = "mj-seat-round-score";
    roundScore.hidden = true;
    avatar.append(portrait, wind, dealer, ready, roundScore);
    player.append(avatar, name);
    const river = document.createElement("div");
    river.className = "mj-river";
    const riverWin = document.createElement("div");
    riverWin.className = "mj-river-win";
    riverWin.setAttribute("role", "status");
    riverWin.tabIndex = 0;
    riverWin.hidden = true;
    const melds = document.createElement("div");
    melds.className = "mj-melds";
    const meldGroups = document.createElement("div");
    meldGroups.className = "mj-meld-groups";
    const revealedHand = document.createElement("div");
    revealedHand.className = "mj-revealed-hand";
    revealedHand.setAttribute("role", "group");
    revealedHand.setAttribute("aria-label", "结算手牌");
    melds.append(meldGroups, revealedHand);
    const tiles = document.createElement("div");
    tiles.className = "mj-seat-tiles";
    tiles.append(river, melds);
    zone.append(player, tiles);
    return { zone, portrait, wind, dealer, ready, name, roundScore, river, riverWin, melds, meldGroups, revealedHand };
  }

  /** 为各类操作绑定持久按钮。 */
  #actionButton(label, types) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mj-button";
    button.textContent = label;
    button.toggleAttribute("data-win", types.includes(Action.Win));
    button.addEventListener("click", () => this.#pickAction(types));
    return { button, types };
  }

  /** 页面切换对局或回放位置后，清理上一个请求的候选牌。 */
  render(data) {
    const revision = [data.identity, data.state?.actionCount, data.state?.self?.seat, data.canAct].join(":");
    if (revision !== this.#revision) {
      this.#group = null;
      this.#selectedIndex = null;
      this.#discardWaitTiles = new Set(data.canAct && !getMahjongAutomaticDiscard(data.state)
        ? getMahjongDiscardWaitTiles(data.state, data.rules) : []);
      const dialog = byId("mj-ready-confirm");
      if (dialog.open) dialog.close();
      this.#revision = revision;
    }
    this.#data = data;
    this.#updateTable();
    this.#renderHand();
    this.#renderSelection();
    this.#renderActions();
    this.#renderWaits();
    this.#fitTiles();
    this.#notifyCalls(data.state, data.identity);
    this.#renderPinnedCalls();
  }

  /** 画面旋转或换牌后，按未旋转的实际宽高重新适配。 */
  #fitTiles() {
    fitMahjongSeatTiles(byId("mj-table"), this.#seatElements);
    fitMahjongHand(byId("mj-hand"));
  }

  /** 最后一次更新后的玩家名字和合法操作都来自当前视角。 */
  get #legalActions() {
    const { canAct, state } = this.#data;
    return canAct && !getMahjongAutomaticDiscard(state) ? state?.self?.legalActions ?? [] : [];
  }

  /** 渲染当前座位映射、头像、实际可见的鸣牌及仍在各家牌河的弃牌。 */
  #updateTable() {
    const { state, names, avatars, bots, viewer, turn, caption, modeLabel, scorePlayers, rules } = this.#data;
    byId("mj-table-title").textContent = modeLabel;
    byId("mj-table-status").textContent = turn;
    byId("mj-round-caption").textContent = caption;
    byId("mj-wild-info").hidden = rules?.useWildTile !== true;
    byId("mj-wild-tile").replaceChildren(state?.wildTile == null
      ? document.createTextNode("开局后翻出") : tileElement(state.wildTile, state.wildTile));
    byId("mj-table-emblem").hidden = Boolean(state?.roundNumber);
    // 响应期间仍指向供牌者，避免公开哪些座位有应答机会。
    const activeSeat = state?.result ? null : state?.offer?.seat ?? state?.currentSeat;
    const arrow = byId("mj-turn-arrow");
    byId("mj-turn-marker").hidden = activeSeat == null;
    byId("mj-auto-discard-hint").hidden = !getMahjongAutomaticDiscard(state) || state.isReplay;
    byId("mj-table-core").hidden = activeSeat != null;
    if (activeSeat != null) arrow.dataset.position = positionOf(activeSeat, viewer);
    const scores = [];
    const roundScores = getRoundScoreDeltas(state);
    for (let seat = 0; seat < WINDS.length; seat++) {
      const player = state?.players[seat];
      const item = this.#seatElements[seat];
      item.zone.dataset.position = positionOf(seat, viewer);
      const name = names[seat] || WINDS[seat] + "位";
      item.zone.setAttribute("aria-label", name);
      item.zone.toggleAttribute("data-active", activeSeat === seat);
      item.name.textContent = name;
      item.name.title = name;
      item.wind.textContent = WINDS[seat];
      const avatar = avatars[seat] ?? (bots.includes(seat) ? botPortraitUrl(seat) : null);
      if (avatar && item.portrait.getAttribute("src") !== avatar) item.portrait.src = avatar;
      item.portrait.hidden = !avatar;
      item.wind.hidden = Boolean(avatar);
      item.dealer.hidden = seat !== (state?.dealer ?? 0);
      item.ready.hidden = !player?.declaredReady;
      const delta = roundScores?.[seat];
      item.roundScore.hidden = !Number.isFinite(delta);
      item.roundScore.toggleAttribute("data-negative", delta < 0);
      item.roundScore.toggleAttribute("data-zero", delta === 0);
      item.roundScore.textContent = item.roundScore.hidden ? "" : formatScore(delta, true);
      item.roundScore.title = item.roundScore.hidden ? "" : `本局得分 ${item.roundScore.textContent}`;
      item.river.setAttribute("aria-label", `${name}的牌河`);
      item.melds.setAttribute("aria-label", `${name}的鸣牌`);
      item.melds.hidden = seat === viewer;
      const revealed = Boolean(state?.result && Array.isArray(player?.hand));
      item.melds.toggleAttribute("data-revealed", revealed && seat !== viewer);
      item.revealedHand.replaceChildren(...(revealed && seat !== viewer
        ? [...player.hand].sort((a, b) => a - b).map(tile => this.#meldCell(tile, state.wildTile)) : []));
      item.river.replaceChildren(...(player?.discardHistory ?? player?.discards ?? []).map((tile, index) => {
        const cell = document.createElement("span");
        cell.className = "mj-river-cell";
        const node = tileElement(tile, state.wildTile);
        if (state.lastDiscard?.seat === seat && state.lastDiscard.index === index) {
          cell.dataset.latest = "";
          node.setAttribute("aria-label", `最近出牌：${node.getAttribute("aria-label")}`);
        }
        cell.append(node);
        return cell;
      }));
      const win = seat === viewer ? null : state?.result?.wins.find(entry => entry.seat === seat);
      item.riverWin.hidden = !win;
      if (win) {
        const title = document.createElement("strong");
        title.textContent = `${winLabel(win)} · ${formatScore(win.fan)} 番`;
        const patterns = document.createElement("small");
        patterns.textContent = win.patterns.filter(({ fan }) => fan > 0)
          .map(({ id, fan }) => `${MAHJONG_FAN_NAMES[id] ?? id} ${formatScore(fan)} 番`).join(" · ");
        item.riverWin.replaceChildren(title, patterns);
        item.river.append(item.riverWin);
      }
      item.meldGroups.replaceChildren(...(player?.melds ?? []).map(meld => {
        const group = document.createElement("span");
        group.className = "mj-meld";
        group.setAttribute("role", "group");
        group.title = MELD_LABELS[meld.type] ?? "";
        group.setAttribute("aria-label", group.title || "鸣牌");
        group.append(...meld.tiles.map((tile, index) => this.#meldCell(
          !state.result && seat === viewer && meld.type === Action.ConcealedKong && index === 0 ? null : tile, state.wildTile,
        )));
        return group;
      }));
      const score = document.createElement("div");
      const wind = document.createElement("dt");
      const points = document.createElement("dd");
      wind.textContent = WINDS[seat];
      points.textContent = formatScore(scorePlayers?.[seat]?.score ?? player?.score ?? 0);
      score.append(wind, points);
      scores.push(score);
    }
    byId("mj-mini-scores").replaceChildren(...scores);
  }

  /** 用同一牌格放置鸣牌和结算亮出的手牌，沿用各座位的朝向。 */
  #meldCell(tile, wildTile) {
    const cell = document.createElement("span");
    cell.className = "mj-meld-cell";
    cell.append(tileElement(tile, wildTile));
    return cell;
  }

  /** 手牌排序并分隔摸入牌。可打出的牌支持鼠标、触控和键盘选中确认。 */
  #renderHand() {
    const hand = byId("mj-hand");
    const state = this.#data.state;
    hand.toggleAttribute("data-revealed", Boolean(state?.result));
    const focusedIndex = hand.contains(document.activeElement) ? document.activeElement.dataset.index : null;
    if (!state?.self) {
      const note = document.createElement("span");
      note.className = "mj-hand-placeholder";
      note.textContent = "手牌将在开局后显示";
      hand.setAttribute("aria-label", "我的手牌");
      hand.replaceChildren(note);
      return;
    }
    const tiles = state.self.hand.map((tile, index) => ({ tile, index }));
    const lastDraw = state.self.hand.lastIndexOf(state.self.drawnTile);
    if (lastDraw >= 0) tiles.splice(lastDraw, 1);
    tiles.sort((a, b) => a.tile - b.tile);
    if (lastDraw >= 0) tiles.push({ tile: state.self.drawnTile, index: lastDraw });
    const discards = new Map(this.#legalActions.filter(action => action.type === Action.Discard)
      .map(action => [action.tile, action]));
    const items = tiles.map(({ tile, index }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mj-hand-button";
      button.dataset.index = index;
      button.toggleAttribute("data-drawn", index === lastDraw);
      button.disabled = !discards.has(tile);
      const suggestsWait = !button.disabled && this.#discardWaitTiles.has(tile);
      button.toggleAttribute("data-wait-discard", suggestsWait);
      const needsConfirmation = !button.disabled && requiresDiscardConfirmation(tile, state.wildTile, this.#discardWaitTiles);
      button.toggleAttribute("data-confirm-discard", needsConfirmation);
      button.setAttribute("aria-label", `${tileFace(tile)[1]}${index === lastDraw ? "，摸入" : ""}`
        + `${suggestsWait ? "，打出后可听" : ""}${tile === state.wildTile ? "，宝牌" : ""}`
        + `${needsConfirmation ? "，需再次点击确认" : ""}`);
      button.toggleAttribute("data-blocked", button.disabled && discards.size > 0);
      button.append(tileElement(tile, state.wildTile));
      if (!button.disabled) button.addEventListener("click", () => this.#selectDiscard(index, tile));
      return button;
    });
    const ownMelds = Number.isInteger(this.#data.viewer) ? this.#seatElements[this.#data.viewer]?.meldGroups : null;
    const meldGroups = ownMelds ? [...ownMelds.children] : [];
    hand.setAttribute("aria-label", meldGroups.length ? "我的手牌与鸣牌" : "我的手牌");
    hand.replaceChildren(...meldGroups, ...items);
    if (focusedIndex != null) items.find(item => item.dataset.index === focusedIndex)?.focus({ preventScroll: true });
  }

  /** 仅带听牌提示的手牌需要二次确认，其余牌一次点击即打出。 */
  #selectDiscard(index, tile) {
    const discard = this.#legalActions.find(action => action.type === Action.Discard && action.tile === tile);
    if (!discard || this.#data.state.self.hand[index] !== tile) return;
    if (!requiresDiscardConfirmation(tile, this.#data.state.wildTile, this.#discardWaitTiles) || index === this.#selectedIndex) {
      this.#selectedIndex = null;
      this.#renderSelection();
      this.#submit(discard);
      return;
    }
    this.#selectedIndex = index;
    this.#renderSelection();
  }

  /** 高亮实体选中牌，并按普通弃牌预演听口，供确认之前查看。 */
  #renderSelection() {
    const { state, rules } = this.#data;
    const selected = this.#selectedIndex !== null;
    byId("mj-wait-guide").hidden = this.#discardWaitTiles.size === 0;
    const hint = byId("mj-discard-hint");
    hint.hidden = !selected;
    const tile = selected ? state.self.hand[this.#selectedIndex] : null;
    if (selected) {
      const isWildTile = tile === state.wildTile;
      hint.textContent = isWildTile
        ? `这是宝牌${this.#discardWaitTiles.has(tile) ? "，打出后可听" : ""}，再次点击确认打出`
        : "再次点击选中的牌可以出牌";
    }
    for (const button of byId("mj-hand").querySelectorAll("[data-confirm-discard]")) {
      button.setAttribute("aria-pressed", String(selected && Number(button.dataset.index) === this.#selectedIndex));
    }
    const panel = byId("mj-discard-preview");
    panel.hidden = !this.#discardWaitTiles.has(tile);
    if (panel.hidden) {
      panel.replaceChildren();
      return;
    }
    const title = document.createElement("strong");
    title.textContent = `打出 ${tileFace(tile)[1]} 后听牌`;
    panel.replaceChildren(title, waitCards(getMahjongWaitDetails(state, rules, tile, false), state.wildTile));
  }

  /** 报听一律通过确认框，其他操作在有唯一选项时直接提交。 */
  #pickAction(types) {
    const choices = this.#legalActions.filter(action => types.includes(action.type));
    if (types.includes(Action.DeclareReady)) {
      this.#openReadyConfirmation(choices);
      return;
    }
    if (choices.length === 1 && !types.includes(Action.HonorBankKong)) {
      this.#submit(choices[0]);
      return;
    }
    this.#group = this.#group === types ? null : types;
    this.#renderActions();
    byId("mj-choice").querySelector("button")?.focus({ preventScroll: true });
  }

  /** 并排显示弃牌及其胡口。即使只有一个选项，也需确认才提交。 */
  #openReadyConfirmation(choices) {
    if (!choices.length) return;
    const { state, rules } = this.#data;
    const rows = choices.map(({ tile }) => {
      const row = document.createElement("label");
      row.className = "mj-ready-option";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "ready-tile";
      radio.value = tile;
      radio.checked = choices.length === 1;
      radio.setAttribute("aria-label", `打出${tileFace(tile)[1]}后报听`);

      const discard = document.createElement("span");
      discard.className = "mj-ready-discard";
      const discardLabel = document.createElement("small");
      discardLabel.textContent = "打出";
      discard.append(discardLabel, tileElement(tile, state.wildTile));
      const details = document.createElement("span");
      const waits = getMahjongWaitDetails(state, rules, tile);
      details.className = "mj-ready-waits";
      const detailsLabel = document.createElement("small");
      detailsLabel.textContent = `听 ${waits.length} 口`;
      details.append(detailsLabel, waitCards(waits, state.wildTile));
      row.append(radio, discard, details);
      return row;
    });
    byId("mj-ready-options").replaceChildren(...rows);
    byId("mj-ready-submit").disabled = choices.length !== 1;
    byId("mj-ready-confirm").showModal();
    rows[0].querySelector("input").focus({ preventScroll: true });
  }

  /** 更新可用操作，展开时直接用牌图显示具体吃、杠的候选。 */
  #renderActions() {
    const choices = this.#legalActions;
    const calls = MELD_ACTION_GROUPS.filter(([, types]) => choices.some(action => types.includes(action.type)))
      .map(([label]) => `可${label}`).join("、");
    const meldHint = byId("mj-meld-hint");
    meldHint.hidden = !calls;
    if (meldHint.textContent !== calls) meldHint.textContent = calls;
    const win = choices.find(action => action.type === Action.Win);
    const winHint = byId("mj-win-hint");
    winHint.hidden = win?.fan == null;
    winHint.replaceChildren();
    if (!winHint.hidden) {
      const total = document.createElement("strong");
      total.textContent = `可胡 · ${formatScore(win.fan)} 番`;
      if (this.#discardWaitTiles.size) {
        const alternatives = document.createElement("small");
        alternatives.className = "mj-win-alternatives";
        const faces = [...this.#discardWaitTiles].map(tile => tileFace(tile)[1]);
        alternatives.textContent = `过胡可打 ${faces.join("、")} 继续听牌`;
        winHint.append(total, alternatives);
      } else winHint.append(total);
      const patterns = document.createElement("small");
      patterns.textContent = (win.patterns ?? []).filter(({ fan }) => fan > 0)
        .map(({ id, fan }) => `${MAHJONG_FAN_NAMES[id] ?? id} ${formatScore(fan)} 番`).join(" · ");
      if (patterns.textContent) winHint.append(patterns);
    }
    for (const { button, types } of this.#buttons) {
      const available = choices.some(action => types.includes(action.type));
      button.hidden = (types.includes(Action.Pass) || types.includes(Action.HonorBankKong)) && !available;
      button.disabled = !available;
      button.setAttribute("aria-pressed", String(types === this.#group));
    }
    const box = byId("mj-choice");
    const options = this.#group ? choices.filter(action => this.#group.includes(action.type)) : [];
    box.hidden = options.length === 0;
    box.replaceChildren(...options.map(action => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "mj-button";
      const tiles = action.type === Action.Chi ? [action.start, action.start + 1, action.start + 2]
        : action.type === Action.HonorBankKong ? action.tiles : [action.tile ?? this.#data.state?.offer?.tile];
      const label = MELD_LABELS[action.type];
      item.setAttribute("aria-label", `${label} ${tiles.map(tile => tileFace(tile)?.[1]).join(" ")}`);
      if (label && action.type !== Action.Chi) item.append(label);
      item.append(...tiles.map(tile => tileElement(tile, this.#data.state?.wildTile)));
      item.addEventListener("click", () => this.#submit(action.type === Action.HonorBankKong ? { type: action.type } : action));
      return item;
    }));
  }

  /** 使用与报听确认框相同的胡口、活张和最低番计算。 */
  #renderWaits() {
    const { state, rules } = this.#data;
    const key = this.#revision;
    if (key !== this.#waitRevision) {
      this.#waitRevision = key;
      this.#waits = state?.self && rules && !state.result ? getMahjongWaitDetails(state, rules) : [];
    }
    const panel = byId("mj-mini-state");
    const remain = document.createElement("span");
    remain.textContent = `余牌 ${state?.remainingDraws ?? "—"} 张`;
    panel.replaceChildren(remain);
    const tableWaits = byId("mj-table-waits");
    tableWaits.hidden = this.#waits.length === 0;
    tableWaits.replaceChildren();
    if (!tableWaits.hidden) {
      const label = document.createElement("strong");
      label.textContent = `听 ${this.#waits.length} 口`;
      tableWaits.append(label, waitCards(this.#waits, state?.wildTile));
    }
    const fullWaits = byId("mj-full-waits");
    if (fullWaits) fullWaits.replaceChildren(waitCards(this.#waits, state?.wildTile));
  }

  /** 为刚执行的操作播报语音，以及短暂显示补花以外的特殊提示。 */
  #notifyCalls(state, identity) {
    const before = this.#previous?.identity === identity ? this.#previous.state : null;
    this.#previous = { state, identity };
    const overlay = byId("mj-announcements");
    if (!state) {
      overlay.replaceChildren();
      return;
    }
    if (state.isReplay) return;
    if (!before) {
      if (state.actionCount === INITIAL_DEAL_ACTION_COUNT) this.#playInitialHonorBankSounds(state);
      return;
    }
    if (before.roundNumber !== state.roundNumber) {
      overlay.replaceChildren();
      this.#playInitialHonorBankSounds(state);
      return;
    }
    if (before.actionCount > state.actionCount) {
      overlay.replaceChildren();
      return;
    }
    if (before.actionCount === state.actionCount) return;
    for (const player of state.players) {
      const prior = before.players[player.seat];
      const voice = this.#data.voices[player.seat];
      const oldDiscards = prior.discardHistory ?? prior.discards;
      const newDiscards = player.discardHistory ?? player.discards;
      for (const tile of newDiscards.slice(oldDiscards.length)) {
        this.#playSound(getMahjongDiscardSound(tile), voice);
      }
      const reports = player.melds.flatMap((meld, index) => {
        const old = prior.melds[index];
        const label = MELD_LABELS[meld.type];
        if (!old || old.type !== meld.type || old.tiles.length !== meld.tiles.length) {
          const sound = getMahjongMeldSound(meld.type);
          const repeats = meld.type === Meld.HonorBank && old?.type === Meld.HonorBank
            ? Math.max(meld.tiles.length - old.tiles.length, 0) : 1;
          for (let repeat = 0; sound && repeat < repeats; repeat++) this.#playSound(sound, voice);
        }
        return label && meld.type === Meld.HonorBank && !old
          ? [label] : [];
      });
      if (player.declaredReady && !prior.declaredReady) {
        reports.push("报听");
        this.#playSound("tingpai", voice);
      }
      const win = !before.result && state.result?.wins.find(entry => entry.seat === player.seat);
      if (win) this.#playSound(getMahjongWinSound(win, before.offer), voice);
      if (reports.length && !state.result) this.#showCall(player.seat, reports.join(" · "), false, false);
    }
  }

  /** 为新一局已经亮出的字牌播放杠牌音效。 */
  #playInitialHonorBankSounds(state) {
    const sound = getMahjongMeldSound(Meld.HonorBank);
    if (!sound) return;
    for (const player of state.players) {
      if (player.melds.some(meld => meld.type === Meld.HonorBank)) {
        this.#playSound(sound, this.#data.voices[player.seat]);
      }
    }
  }

  /** 吃碰杠保持到该家弃牌，胡牌保持到结算画面结束。 */
  #renderPinnedCalls() {
    const { state } = this.#data;
    const calls = new Map();
    for (const win of state?.result?.wins ?? []) {
      if (win.seat !== this.#data.viewer) continue;
      calls.set(win.seat, { label: `${winLabel(win)} · ${formatScore(win.fan)} 番`, winning: true });
    }
    if (!state?.result && (state?.phase === Phase.Discard || state?.offer?.type === Action.AddedKong)) {
      const source = state.turnSource;
      const label = source === TurnSource.Kong ? MELD_LABELS[state.turnMeld] ?? "杠" : MELD_LABELS[source];
      if (label) calls.set(state.currentSeat, { label, winning: false });
    }
    for (const item of byId("mj-announcements").querySelectorAll("[data-pinned]")) {
      if (!calls.has(Number(item.dataset.seat))) item.remove();
    }
    for (const [seat, { label, winning }] of calls) this.#showCall(seat, label, true, winning);
  }

  /** 固定播报位置随视角更新，同一提示只进入一次动画。 */
  #showCall(seat, label, pinned, winning) {
    const overlay = byId("mj-announcements");
    const position = positionOf(seat, this.#data.viewer);
    const previous = overlay.querySelector(`[data-seat="${seat}"]`);
    if (previous?.textContent === label && previous.hasAttribute("data-pinned") === pinned) {
      previous.dataset.position = position;
      return;
    }
    previous?.remove();
    const item = document.createElement("span");
    item.className = "mj-callout";
    item.dataset.seat = seat;
    item.dataset.position = position;
    item.toggleAttribute("data-pinned", pinned);
    item.toggleAttribute("data-win", winning);
    item.textContent = label;
    item.setAttribute("aria-label", `${this.#data.names[seat]} ${label}`);
    overlay.append(item);
    if (!pinned) setTimeout(() => item.remove(), CALL_MS);
  }
}
