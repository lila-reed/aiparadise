import { bindPlayerCard } from '../../shared/player_card.js';
import { createPokerDeck, getPokerCard, PokerJoker, PokerRank, PokerSuit } from "../../../common/games/poker/poker_cards.js";
import { HEARTS_TRICKS_PER_ROUND, HeartsPhase } from "../../../common/games/poker/hearts/index.js";
import {
  getLandloadRank, LANDLOAD_PLAYER_COUNT, LandloadPhase, LandloadRole, LandloadSpring,
} from "../../../common/games/poker/landload/index.js";
import {
  getHuolongCard, getHuolongPower, getHuolongSuit, HUOLONG_TRUMP_SUIT, HuolongPhase,
} from "../../../common/games/poker/huolong/index.js";
import { LOCAL_POSITION, MODE, MODES, PLAYER_TYPE } from "./poker_page_config.js";
import { formatHuolongRank, huolongTeamName } from "./poker_huolong.js";
import { gameMediaUrl } from "../game_media.js";

const IMAGE_ROOT = new URL("../../../../image/poker/", import.meta.url);
const BACK_IMAGE = cardImageUrl("back.png");
const PREVIEW_CARDS = ["hearts_k", "spades_a", "diamonds_10"];
const CARD_ORDER = new Map(createPokerDeck(true).map((card, index) => [card, index]));
const AVERAGE_INITIAL_TRUMPS_PER_DECK = 5.25;
const JOKER_RANKS = { [PokerJoker.Black]: PokerRank.Ace + 1, [PokerJoker.Red]: PokerRank.Ace + 2 };
const HUOLONG_SUIT_ORDERS = {
  [PokerSuit.Clubs]: [PokerSuit.Diamonds, PokerSuit.Spades, PokerSuit.Hearts],
  [PokerSuit.Spades]: [PokerSuit.Diamonds, PokerSuit.Clubs, PokerSuit.Hearts],
  [PokerSuit.Diamonds]: [PokerSuit.Clubs, PokerSuit.Hearts, PokerSuit.Spades],
  [PokerSuit.Hearts]: [PokerSuit.Clubs, PokerSuit.Diamonds, PokerSuit.Spades],
  [HUOLONG_TRUMP_SUIT]: [PokerSuit.Clubs, PokerSuit.Diamonds, PokerSuit.Spades, PokerSuit.Hearts],
};
const TABLE_COMPASS = ["south", "west", "north", "east"];
const SUIT_LABELS = { clubs: "梅花", diamonds: "方块", hearts: "红桃", spades: "黑桃" };
const SUIT_SYMBOLS = { clubs: "♣", diamonds: "♦", hearts: "♥", spades: "♠" };
const PASS_LABELS = { left: "左传", right: "右传", across: "对传", hold: "不传" };
const ROLE_LABELS = { [LandloadRole.Landlord]: "地主", [LandloadRole.Farmer]: "农民" };
const COMBINATION_LABELS = {
  single: "单张", pair: "对子", triple: "三张", tripleSingle: "三带一", triplePair: "三带对",
  straight: "顺子", pairStraight: "连对", airplane: "飞机", airplaneSingles: "飞机带单",
  airplanePairs: "飞机带对", fourTwoSingles: "四带两单", fourTwoPairs: "四带两对", bomb: "炸弹", rocket: "王炸",
};

/** 为牌面和牌背文件生成版本化地址。 */
function cardImageUrl(file) {
  return gameMediaUrl(new URL(file, IMAGE_ROOT).href);
}

/** 列出所有扑克图片，包括大小王和牌底。 */
export function pokerImageUrls() {
  const faces = Array.from(CARD_ORDER.keys(), card => getPokerCard(card).imageFile);
  return [BACK_IMAGE, ...["fore.png", "special.png", ...faces].map(cardImageUrl)];
}

/**
 * @param {string} type 斗地主的牌型标识。
 * @returns {string} 牌型中文名称。
 */
export function getCombinationLabel(type) {
  return COMBINATION_LABELS[type];
}

/** 在当前页面查找指定元素。 */
const byId = (id) => document.getElementById(id);
const board = document.querySelector(".board-panel");
const tableSeats = byId("table-seats");
const viewerSeat = byId("viewer-seat");
const autoplayButton = byId("toggle-autoplay");
const tableCards = byId("table-cards");
const handCards = byId("hand-cards");
const playerActions = byId("player-actions");
const openHuolongBottom = byId("open-huolong-bottom");
const huolongBottomDetails = byId("huolong-bottom-details");
let renderedHand = "";
let renderedBottom = "";

/** 保持 DOM 中的牌序，将放不满的一行留在最上方。 */
function foldCardStack(stack) {
  if (!stack.childElementCount || !stack.clientWidth) return;
  // 浏览器根据当前牌区宽度解析 auto-fill，返回每个可用列的实际尺寸。
  const styles = getComputedStyle(stack);
  const tracks = styles.gridTemplateColumns.split(" ");
  const columns = tracks.length;
  if (stack.childElementCount <= columns) {
    const rowWidth = Number.parseFloat(getComputedStyle(stack.firstElementChild).width)
      + (stack.childElementCount - 1) * Number.parseFloat(tracks[0]);
    const offset = (stack.clientWidth - rowWidth) / 2 - Number.parseFloat(styles.paddingInlineStart);
    stack.style.setProperty("--hand-row-offset", `${offset}px`);
  } else {
    stack.style.removeProperty("--hand-row-offset");
  }
  const firstRowSize = stack.childElementCount % columns;
  const nextRow = firstRowSize ? stack.children[firstRowSize] : null;
  const previous = stack.querySelector(".card-row-start");
  if (previous === nextRow) return;
  previous?.classList.remove("card-row-start");
  nextRow?.classList.add("card-row-start");
}

const cardStackObserver = new ResizeObserver((entries) => {
  for (const { target } of entries) foldCardStack(target);
});
cardStackObserver.observe(handCards);

/**
 * 创建带有可选类名和文本的 DOM 元素。
 * @param {string} tag 元素类型。
 * @param {string} [className] CSS 类名。
 * @param {string} [value] 文本内容。
 */
function create(tag, className = "", value = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = value;
  return node;
}

/** 获取牌面和历史列表共用的点数、花色及无障碍名称。 */
export function getPokerCardLabel(cardId) {
  cardId = getHuolongCard(cardId)?.faceId ?? cardId;
  if (cardId === PokerJoker.Black || cardId === PokerJoker.Red) {
    const name = cardId === PokerJoker.Red ? "大王" : "小王";
    return { text: name, name, index: name[0], symbol: name[1], red: cardId === PokerJoker.Red };
  }
  const { suit } = getPokerCard(cardId);
  const index = cardId.slice(cardId.lastIndexOf("_") + 1).toUpperCase();
  return {
    text: `${index}${SUIT_SYMBOLS[suit]}`,
    name: `${SUIT_LABELS[suit]}${index}`,
    index,
    symbol: SUIT_SYMBOLS[suit],
    red: suit === PokerSuit.Hearts || suit === PokerSuit.Diamonds,
  };
}

/**
 * 创建以 fore.png 为牌底的牌面叠层。
 * @param {string} cardId 要显示的牌。
 * @param {boolean} [showIndex] 是否放大显示左上角的点数和花色。
 */
function makeCard(cardId, showIndex = false) {
  const { index, symbol, name, red } = getPokerCardLabel(cardId);
  const face = create("span", "card-face");
  face.setAttribute("role", "img");
  face.setAttribute("aria-label", name);
  const art = create("img");
  art.alt = "";
  art.draggable = false;
  art.src = cardImageUrl((getHuolongCard(cardId) ?? getPokerCard(cardId)).imageFile);
  face.append(art);
  if (showIndex) {
    const label = create("span", red ? "card-index card-index-red" : "card-index");
    label.append(create("span", "", index), create("span", "", symbol));
    face.append(label);
  }
  return face;
}

/** 显示登录用户头像，其他座位使用身份占位符。 */
function makeAvatar(seat) {
  const type = seat?.type;
  const avatar = create("span", "avatar", type === PLAYER_TYPE.Human ? "人" : type === PLAYER_TYPE.Bot ? "机" : "·");
  if (seat?.avatarPath) {
    const image = create("img");
    image.alt = "";
    image.src = seat.avatarPath;
    avatar.replaceChildren(image);
  }
  return bindPlayerCard(avatar, seat?.name && (seat.occupied !== false || seat.isAI) ? { ...seat, isAI: seat.isAI ?? (seat.type === PLAYER_TYPE.Bot) } : null);
}

/** 返回一名玩家在牌桌和计分栏上的简短公开状态。 */
function seatDetail(mode, state, player, seat) {
  if (player && (state.roundNumber || state.dealNumber)) {
    const role = mode === MODE.Landload ? ROLE_LABELS[player.role] : undefined;
    const detail = role ? `${role} · ` : "";
    return `${detail}${player.handSize} 张`;
  }
  return seat.type === PLAYER_TYPE.Human ? "本地玩家" : seat.type === PLAYER_TYPE.Bot ? "初学者 Bot" : "";
}

/**
 * @param {HTMLElement} avatar 已渲染的玩家头像。
 * @param {number} score 玩家本局得分。
 * @param {boolean} isDealer 该玩家是否为本局庄家。
 */
function makeHuolongPortrait(avatar, score, isDealer) {
  const portrait = create("span", "seat-portrait");
  portrait.append(avatar);
  if (isDealer) {
    const badge = create("span", "seat-dealer-badge", "庄");
    badge.setAttribute("aria-label", "庄家");
    portrait.append(badge);
  }
  portrait.append(create("span", "seat-score", `${score} 分`));
  return portrait;
}

/** 刷新实际座位、牌背、攉龙得分和当前行动标记。 */
function renderSeats(mode, state, seats) {
  const nodes = seats.map((seat) => {
    const player = state?.players.find((entry) => entry.playerId === seat.id);
    const current = state?.currentPlayerId === seat.id;
    const passing = mode === MODE.Hearts && state?.phase === HeartsPhase.Passing;
    const acting = current || (passing && player && !player.hasPassed);
    const status = passing ? (player?.hasPassed ? "已提交" : "待换牌") : current ? "行动中" : "";
    const node = seat.landscapePosition === LOCAL_POSITION ? viewerSeat : create("div");
    node.className = `seat seat-${seat.position}${acting ? " seat-active" : ""}`;
    node.dataset.landscapePosition = seat.landscapePosition;
    const detail = seatDetail(mode, state, player, seat);
    const avatar = makeAvatar(seat);
    const portrait = mode === MODE.Huolong && player && state.roundNumber
      ? makeHuolongPortrait(avatar, player.score, state.dealerId === seat.id) : avatar;
    const name = create("strong", "seat-label", seat.name);
    name.title = seat.name;
    const content = [portrait, name];
    const statusLabel = create("small", "seat-state compact-only", status);
    statusLabel.toggleAttribute("data-idle", !status);
    content.push(statusLabel);
    if (detail) content.push(create("small", "seat-detail", detail));
    if (player?.handSize) {
      const back = create("img", "seat-back");
      back.src = BACK_IMAGE;
      back.alt = "";
      content.push(back);
    }
    if (node === viewerSeat) {
      for (const child of [...node.children]) if (child !== autoplayButton) child.remove();
    }
    node.prepend(...content);
    return node;
  });
  for (const child of [...tableSeats.children]) if (child !== viewerSeat) child.remove();
  tableSeats.append(...nodes.filter((node) => node !== viewerSeat));
}

/** 按自由首引划分斗地主每轮出牌和过牌。 */
export function groupLandloadPlays(history) {
  const rounds = [];
  let passes = 0;
  for (const play of history) {
    if (!rounds.length || passes === LANDLOAD_PLAYER_COUNT - 1) rounds.push([]);
    rounds.at(-1).push(play);
    passes = play.combination === null ? passes + 1 : 0;
  }
  return rounds;
}

/** 在对应座位旁单排显示一手牌，或显示过牌提示。 */
function makeSeatPlay(seat, cards, combination = null, current = false) {
  const group = create("div", `table-play table-play-${seat.position}`);
  group.dataset.landscapePosition = seat.landscapePosition;
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", `${seat.name}${cards.length ? "出牌" : "过牌"}`);
  group.toggleAttribute("data-current", current);
  const row = create("div", "table-play-row");
  group.append(row);
  if (!cards.length) {
    group.toggleAttribute("data-pass", true);
    const pass = create("div", "table-pass");
    pass.append(create("strong", "", "过牌"));
    row.append(pass);
  } else {
    const faces = create("div", "table-play-faces");
    row.dataset.play = cards.join(" ");
    if (cards.length > 1) row.tabIndex = 0;
    faces.append(...cards.map((cardId) => makeCard(cardId, true)));
    row.append(faces);
  }
  if (combination) group.append(create("small", "table-play-label", getCombinationLabel(combination.type)));
  return group;
}

/** 绘制准备牌面、吃墩牌面和当前阶段放在桌上的底牌。 */
function renderTable(mode, state, seats, nameFor, selected, bottom) {
  const center = create("div", "table-center");
  if (!state || state.phase === HeartsPhase.Ready) {
    const fan = create("div", "idle-cards");
    fan.append(...PREVIEW_CARDS.map((cardId) => makeCard(cardId)));
    center.append(fan, create("p", "table-caption", "等待开局"));
    tableCards.replaceChildren(center);
    return "等待开局";
  }

  const groups = [];
  let caption = "";
  if (mode !== MODE.Landload) {
    const lastTrick = state.completedTricks.at(-1);
    const showingLast = state.currentTrick.length === 0 && lastTrick;
    const shown = showingLast ? lastTrick.plays : state.currentTrick;
    for (const { playerId, cardId, cardIds } of shown) {
      const seat = seats.find((entry) => entry.id === playerId);
      groups.push(makeSeatPlay(seat, cardIds ?? [cardId]));
    }
    caption = showingLast ? `${nameFor(lastTrick.winnerId)} 收墩 · +${lastTrick.points} 分`
      : state.phase === HeartsPhase.Passing ? `换牌 · ${PASS_LABELS[state.passDirection]}三张`
      : `第 ${state.completedTricks.length + 1} 墩`;
    if (mode === MODE.Huolong) {
      if (state.phase === HuolongPhase.Drawing) caption = `摸牌中 · 剩余 ${state.drawRemaining} 张`;
      else if (state.phase === HuolongPhase.Redeal) caption = "未定出主花色";
      else if (state.phase === HuolongPhase.ReturningBottom) caption = "庄家扣底";
      else if (state.phase === HuolongPhase.PlantingJokers) caption = "依次询问栽王";
      else if (state.phase === HuolongPhase.TakingBottom) {
        caption = `已亮 ${state.pendingJokers.map((id) => getPokerCardLabel(id).name).join("、")} · 选回底牌`;
      }
      if (bottom && [HuolongPhase.ReturningBottom, HuolongPhase.PlantingJokers, HuolongPhase.TakingBottom].includes(state.phase)) {
        const dealer = seats.find((seat) => seat.id === state.dealerId);
        const group = create("div", `table-play table-play-${dealer.position} huolong-seat-bottom`);
        group.dataset.landscapePosition = dealer.landscapePosition;
        group.append(...bottom.map(makeBottomRow));
        groups.push(group);
      }
    }
  } else {
    const latest = groupLandloadPlays(state.playHistory).at(-1) ?? [];
    const playsBySeat = new Map(latest.map((play) => [play.playerId, play]));
    for (const seat of seats) {
      const play = playsBySeat.get(seat.id);
      if (play) groups.push(makeSeatPlay(seat, play.cardIds, play.combination, state.currentPlay?.playerId === seat.id));
    }
    if (state.phase === LandloadPhase.Bidding) {
      caption = state.bids.length ? state.bids.map(({ playerId, score }) => `${nameFor(playerId)} ${score ? `${score} 分` : "不叫"}`).join(" · ") : "等待叫分";
    } else if (!state.currentPlay) {
      caption = state.phase === LandloadPhase.Redeal ? "三家不叫，等待重发" : "自由首引";
      if (state.bottomCards.length) center.classList.add("table-center-with-bottom");
    }
  }
  const scrollOffsets = new Map(Array.from(tableCards.querySelectorAll(".table-play-row[data-play]"), (row) => [
    row.dataset.play, row.scrollLeft,
  ]));
  tableCards.replaceChildren(...groups);
  for (const row of tableCards.querySelectorAll(".table-play-row[data-play]")) {
    if (scrollOffsets.has(row.dataset.play)) row.scrollLeft = scrollOffsets.get(row.dataset.play);
  }
  if (mode === MODE.Landload && state.bottomCards.length > 0) {
    const bottom = create("div", "bottom-cards");
    bottom.append(create("span", "", "底牌"), ...state.bottomCards.map((cardId) => {
      const face = makeCard(cardId);
      face.classList.toggle("card-selected", selected.has(cardId));
      return face;
    }));
    tableCards.append(bottom);
  }
  if (caption) {
    center.append(create("p", "table-caption", caption));
    tableCards.append(center);
  }
  return caption;
}

/**
 * @param {object|null} state 攉龙牌桌公开状态。
 * @param {object|null} privateState 当前视角的私有状态。
 * @param {Set<string>} selected 已选的牌。
 */
function getHuolongBottom(state, privateState, selected) {
  if (!state?.dealtBottomCards.length) return null;
  const returning = state.phase === HuolongPhase.ReturningBottom;
  const isDealer = privateState?.self?.playerId === state.dealerId;
  const returned = returning && isDealer ? [...selected] : privateState?.self?.bottomCards ?? state.bottomCards;
  return [
    { label: "庄家收取的底牌", cards: state.dealtBottomCards, size: state.bottomSize },
    { label: returning ? "庄家待还底牌" : "庄家还回的底牌", cards: returned, size: state.bottomSize },
  ];
}

/** 渲染一排底牌，未公开或未选满的位置用牌背补齐。 */
function makeBottomRow({ label, cards, size }) {
  const group = create("section", "huolong-bottom-line");
  const caption = create("h3", "huolong-bottom-label", label);
  const row = create("div", "huolong-bottom-row");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", cards.length === size ? `${size} 张` : `${size - cards.length} 张牌背`);
  row.style.setProperty("--bottom-overlap-count", size - 1);
  row.append(...cards.map((id) => makeCard(id, true)));
  for (let index = cards.length; index < size; index++) {
    const back = create("img", "huolong-bottom-back");
    back.src = BACK_IMAGE;
    back.alt = "";
    row.append(back);
  }
  group.append(caption, row);
  return group;
}

/** 保持查看窗口与当前局进度和当前视角一致。 */
function renderHuolongBottom(mode, bottom) {
  openHuolongBottom.hidden = mode !== MODE.Huolong;
  openHuolongBottom.disabled = !bottom;
  const key = JSON.stringify(bottom);
  if (key === renderedBottom) return;
  huolongBottomDetails.replaceChildren(...(bottom ?? []).map(makeBottomRow));
  if (!bottom && byId("huolong-bottom-dialog").open) byId("huolong-bottom-dialog").close();
  renderedBottom = key;
}

/** 以正负号表示斗地主的积分。 */
function signedScore(score) {
  return score > 0 ? `+${score}` : String(score);
}

/**
 * @param {import("../../../common/games/poker/huolong/huolong_types.js").HuolongState|null} state 攉龙公开快照。
 * @param {(id: string|null|undefined) => string|null|undefined} nameFor 座位显示名查询。
 * @param {import("../../../common/games/poker/huolong/huolong_types.js").HuolongState|null} privateState 当前座位视角。
 */
function getHuolongStats(state, nameFor, privateState) {
  const dealer = state?.players.find(({ playerId }) => playerId === state.dealerId);
  const dealerTeam = dealer && state.teams.find(({ teamIndex }) => teamIndex === dealer.teamIndex);
  const attackingTeam = dealer && state.teams.find(({ teamIndex }) => teamIndex !== dealer.teamIndex);
  const summary = [
    ["庄家等级", formatHuolongRank(dealerTeam?.level)], ["闲家等级", formatHuolongRank(attackingTeam?.level)],
    ["闲家得分", attackingTeam ? `${attackingTeam.score} 分` : "—", "match-stat-points"],
  ];
  const stats = [
    ["局数", state?.roundNumber || "—"], ["庄家", nameFor(state?.dealerId) || "—"],
    ...summary,
    ["闲家胜利线", state?.targetScore ?? "—"], ["庄家得分", dealerTeam ? `${dealerTeam.score} 分` : "—"],
    ["主花色", SUIT_LABELS[state?.trumpSuit] ?? "—"], ["主点数", formatHuolongRank(state?.trumpRank)],
    ["本墩首引", nameFor(state?.leaderId) || "—"],
    ...(privateState?.self && state?.roundNumber ? [["当前手牌主牌", privateState.self.trumpCount]] : []),
  ];
  return { stats, summary };
}

/** 将同一组公开数据项绘制到完整或简要面板。 */
function renderStats(id, stats) {
  byId(id).replaceChildren(...stats.map(([label, value, className]) => {
    const row = create("div", className);
    row.append(create("dt", "", label), create("dd", "", String(value)));
    return row;
  }));
}

/** 显示行动者、规则统计和各座位的公开积分。 */
function renderInfo(mode, state, seats, turn, nameFor, privateState) {
  byId("turn-player").textContent = turn.title;
  byId("turn-note").textContent = turn.note;
  byId("scores-title").textContent = mode === MODE.Landload ? "累计积分" : "玩家积分";
  if (mode === MODE.Huolong) {
    const { stats, summary } = getHuolongStats(state, nameFor, privateState);
    renderStats("match-stats", stats);
    renderStats("summary-stats", summary);
  } else if (mode === MODE.Hearts) {
    const summary = [
      ["轮次", state?.roundNumber || "—"],
      ["已完成墩数", `${state?.completedTricks.length ?? 0}/${HEARTS_TRICKS_PER_ROUND}`],
      ["终局分数", state?.scoreLimit ?? turn.scoreLimit],
    ];
    renderStats("match-stats", summary);
    renderStats("summary-stats", summary);
  } else {
    const summary = [
      ["局数", state?.roundNumber || "—"], ["最高叫分", state?.highestBid || "—"],
      ["当前倍数", `×${state?.multiplier ?? 1}`],
    ];
    renderStats("match-stats", [summary[0], ["发牌次数", state?.dealNumber || "—"], ...summary.slice(1)]);
    renderStats("summary-stats", summary);
  }

  byId("score-list").replaceChildren(...seats.map((seat, index) => {
    const player = state?.players[index];
    const isCurrent = state?.currentPlayerId === seat.id;
    const row = create("div", `score-row score-${seat.position}${isCurrent ? " score-row-active" : ""}`);
    const name = create("div");
    let detail = seatDetail(mode, state, player, seat);
    let score = player?.score ?? 0;
    if (mode === MODE.Hearts && state?.roundNumber) detail = `本轮罚分 ${player.capturedPoints}`;
    if (mode === MODE.Landload) {
      const bid = state?.bids.find((entry) => entry.playerId === seat.id);
      if (bid && !player.role) detail = bid.score ? `叫 ${bid.score} 分` : "不叫";
      if (state?.result) detail = `本局 ${signedScore(state.result.scores[index].delta)}`;
      score = signedScore(score);
    }
    if (mode === MODE.Huolong && state?.roundNumber) {
      detail = `${huolongTeamName(player.teamIndex)}${state.dealerId === player.playerId ? " · 庄家" : ""}`;
    }
    name.append(create("strong", "", seat.name), create("small", "", detail));
    row.append(makeAvatar(seat), name, create("span", "score-value", String(score)));
    return row;
  }));

  const result = byId("match-result");
  let outcome = "";
  if (mode === MODE.Hearts && state?.phase === HeartsPhase.GameOver) {
    outcome = `${state.winnerIds.map(nameFor).join("、")}获胜`;
  } else if (mode === MODE.Hearts && state?.phase === HeartsPhase.RoundEnded) {
    outcome = state.lastRound.moonPlayerId ? `${nameFor(state.lastRound.moonPlayerId)}射月` : "本轮积分已结算";
  } else if (mode === MODE.Landload && state?.result) {
    const { winnerIds, winningRole, spring } = state.result;
    const bonus = spring === LandloadSpring.Spring ? " · 春天" : spring === LandloadSpring.ReverseSpring ? " · 反春天" : "";
    outcome = `${ROLE_LABELS[winningRole]}获胜 · ${winnerIds.map(nameFor).join("、")}${bonus}`;
  } else if (mode === MODE.Huolong && [HuolongPhase.RoundEnded, HuolongPhase.GameOver].includes(state?.phase)) {
    const summary = state.lastRound;
    const team = huolongTeamName(summary.winningTeamIndex);
    outcome = `${team}${state.phase === HuolongPhase.GameOver ? "赢得整场" : "本局获胜"} · ${nameFor(summary.bottomCollectorId)}抠底 ${summary.bottomPoints} 分`;
    if (summary.levelsGained) outcome += ` · 升 ${summary.levelsGained} 级`;
    if (summary.downgraded) outcome += " · 庄家降级";
  }
  result.textContent = outcome;
  result.hidden = !outcome;
}

/**
 * 攉龙按有效花色分组，组内按牌力排列；其余玩法按点数排列。
 * @param {string} mode 当前玩法。
 * @param {string[]} cards 当前视角的实体牌。
 * @param {object|null} trump 已定主时的主牌配置。
 */
function orderHand(mode, cards, trump) {
  const suits = HUOLONG_SUIT_ORDERS[trump?.suit ?? HUOLONG_TRUMP_SUIT];
  return cards.map((id) => {
    const physicalCard = getHuolongCard(id);
    const faceId = physicalCard?.faceId ?? id;
    const rank = trump ? getHuolongPower(id, trump)
      : mode === MODE.Landload ? getLandloadRank(id) : getPokerCard(faceId).rank ?? JOKER_RANKS[faceId];
    const suit = trump ? getHuolongSuit(id, trump) : physicalCard?.suit ?? HUOLONG_TRUMP_SUIT;
    // 主牌不在副牌列表中，索引为 -1，自然排在最前。
    const suitOrder = mode === MODE.Huolong ? suits.indexOf(suit) : 0;
    return { id, suitOrder, rank, faceOrder: CARD_ORDER.get(faceId), deckNumber: physicalCard?.deckNumber ?? 0 };
  }).sort((a, b) => a.suitOrder - b.suitOrder || b.rank - a.rank || a.faceOrder - b.faceOrder || a.deckNumber - b.deckNumber)
    .map(({ id }) => id);
}

/** 更新手牌、选中状态和适用于当前回合的操作按钮。 */
function renderHand(mode, state, hand, selected, actions, isActionAvailable) {
  byId("hand-count").textContent = hand.cards.length ? `${hand.title} ${hand.cards.length} 张` : "";
  byId("hand-note").textContent = hand.note;
  const trump = mode === MODE.Huolong && state?.trumpRank != null
    ? { suit: state.trumpSuit ?? HUOLONG_TRUMP_SUIT, rank: state.trumpRank, constantTrumpTwo: state.rules.constantTrumpTwo } : null;
  const key = JSON.stringify([mode, trump, hand.cards]);
  if (key !== renderedHand) {
    /** @param {string} cardId 可选择的牌标识。 */
    const makeHandButton = (cardId) => {
      const button = create("button", "hand-card");
      const face = makeCard(cardId, true);
      button.type = "button";
      button.dataset.card = cardId;
      const copy = getHuolongCard(cardId)?.deckNumber;
      const name = face.getAttribute("aria-label");
      button.setAttribute("aria-label", copy ? `${name}，第 ${copy} 副` : name);
      button.append(face);
      return button;
    };
    handCards.replaceChildren(...orderHand(mode, hand.cards, trump).map(makeHandButton));
    foldCardStack(handCards);
    renderedHand = key;
  }
  handCards.toggleAttribute("data-interactive", isActionAvailable);
  for (const button of handCards.querySelectorAll("button[data-card]")) {
    const selectable = hand.selectable.has(button.dataset.card);
    button.setAttribute("aria-disabled", String(!selectable));
    button.tabIndex = selectable ? 0 : -1;
    button.setAttribute("aria-pressed", String(selected.has(button.dataset.card)));
  }
  const previousFocus = playerActions.contains(document.activeElement) ? document.activeElement.dataset.action : null;
  const buttons = actions.map(({ command, label, enabled = true, primary = false }) => {
    const button = create("button", primary ? "button button-primary" : "button", label);
    button.type = "button";
    button.dataset.action = command;
    button.disabled = !enabled;
    return button;
  });
  playerActions.replaceChildren(...buttons);
  buttons.find((button) => !button.disabled && button.dataset.action === previousFocus)?.focus({ preventScroll: true });
}

/** 只旋转横屏牌桌的显示方位，固定当前视角为南位。 */
function orientSeats(seats, viewer) {
  const compass = seats.length === TABLE_COMPASS.length ? TABLE_COMPASS : TABLE_COMPASS.filter((position) => position !== "north");
  const origin = compass.indexOf(seats.find(({ id }) => id === viewer)?.position ?? LOCAL_POSITION);
  return seats.map((seat) => ({
    ...seat,
    landscapePosition: compass[(compass.indexOf(seat.position) - origin + compass.length) % compass.length],
  }));
}

/**
 * 把状态快照和当前操作渲染为牌桌。
 * @param {object} view 页面控制器给出的当前视图。
 */
export function renderPokerView({ mode, state, privateState, seats, turn, hand, selected, actions, rules, viewer, isActionAvailable }) {
  const nameFor = (id) => seats.find((seat) => seat.id === id)?.name ?? id;
  board.dataset.mode = mode;
  byId("table-title").textContent = MODES[mode].title;
  byId("table-suit").textContent = MODES[mode].suit;
  byId("table-status").textContent = turn.status;
  const tableTurn = byId("table-turn-state");
  const turnText = [turn.title, turn.note].filter(Boolean).join(" · ");
  if (tableTurn.textContent !== turnText) tableTurn.textContent = turnText;
  const orientedSeats = orientSeats(seats, viewer);
  renderSeats(mode, state, orientedSeats);
  const bottom = mode === MODE.Huolong ? getHuolongBottom(state, privateState, selected) : null;
  const caption = renderTable(mode, state, orientedSeats, nameFor, selected, bottom);
  const captionText = caption && caption !== turn.title && caption !== turn.note ? ` · ${caption}` : "";
  const tableTurnCaption = byId("table-turn-caption");
  if (tableTurnCaption.textContent !== captionText) tableTurnCaption.textContent = captionText;
  renderHuolongBottom(mode, bottom);
  renderHand(mode, state, hand, selected, actions, isActionAvailable);
  byId("huolong-hand-stats").hidden = mode !== MODE.Huolong;
  if (mode === MODE.Huolong) {
    const self = privateState?.self;
    byId("huolong-trump-count").textContent =
      `主牌 ${self?.trumpCount ?? "—"} 张/${self?.initialTrumpCount ?? "—"} 张`;
    const deckCount = state?.rules.deckCount ?? rules.deckCount;
    byId("huolong-average-trump-count").textContent = `平均初始主牌：${deckCount * AVERAGE_INITIAL_TRUMPS_PER_DECK} 张`;
  }
  renderInfo(mode, state, seats, turn, nameFor, privateState);
}
