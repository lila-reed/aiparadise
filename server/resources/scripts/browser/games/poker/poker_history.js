import { HeartsPhase } from "../../../common/games/poker/hearts/index.js";
import { LandloadPhase, LandloadRole } from "../../../common/games/poker/landload/index.js";
import { HuolongPhase } from "../../../common/games/poker/huolong/index.js";
import { MODE, MODES } from "./poker_page_config.js";
import { formatHuolongRank, huolongTeamName } from "./poker_huolong.js";
import { getPokerCardLabel, groupLandloadPlays } from "./poker_view.js";

const RESULT_STORAGE_KEY = "poker.match-history.v1";
const RESULT_LIMIT = 20;
const PLAY_ROUND_LIMIT = 6;
const DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});

const playDialog = document.getElementById("play-history-dialog");
const matchDialog = document.getElementById("match-history-dialog");
const playContent = document.getElementById("play-history-content");
const matchContent = document.getElementById("match-history-content");
const recentResults = loadRecentResults();
let history = createHistory(null);

/**
 * @typedef {object} PokerHistoryScore
 * @property {string} name 当局的座位显示名。
 * @property {number} delta 本轮积分变化。
 * @property {number} total 结算后的累计积分。
 * @property {number} [levelBefore] 攉龙局前等级，存在时 delta 为局分，total 为局后等级。
 */

/**
 * @typedef {object} PokerHistoryResult
 * @property {string} title 结算的局次或轮次。
 * @property {string} outcome 获胜方和轮次结果。
 * @property {PokerHistoryScore[]} scores 结算时的各座位积分。
 * @property {number|null} date 实时对局的记录时间。
 */

/**
 * @typedef {object} PokerTrickRound
 * @property {object[]} tricks 当前局已打出的牌墩。
 * @property {{playerId: string, cardIds: string[]}|null} dealtBottom 庄家已公开收入手牌的原始底牌。
 */

/** 从当前标签页读取之前结算的积分摘要。 */
function loadRecentResults() {
  const entries = Object.fromEntries(Object.keys(MODES).map((mode) => [mode, []]));
  try {
    const saved = JSON.parse(sessionStorage.getItem(RESULT_STORAGE_KEY));
    for (const mode of Object.keys(entries)) {
      if (Array.isArray(saved?.[mode])) {
        entries[mode] = saved[mode].filter((entry) =>
          typeof entry?.title === "string" && typeof entry.outcome === "string"
          && Array.isArray(entry.scores) && entry.scores.every((score) =>
            typeof score?.name === "string" && Number.isFinite(score.delta) && Number.isFinite(score.total)
            && (mode !== MODE.Huolong || Number.isFinite(score.levelBefore))
          )
        ).slice(0, RESULT_LIMIT);
      }
    }
  } catch {
    // 浏览器禁用存储时仍可查看本页运行期间记录的历史。
  }
  return entries;
}

/** 在实时模式或回放重置时初始化本局历史。 */
function createHistory(game) {
  return {
    game,
    mode: MODE.Hearts,
    state: null,
    seats: [],
    isReplay: false,
    recordedRound: 0,
    /** @type {Map<number, PokerTrickRound>} 最近已结束的吃墩玩法出牌记录。 */
    trickRounds: new Map(),
    /** @type {PokerHistoryResult[]} 已播放的积分结算。 */
    replayResults: [],
  };
}

/** 查询当前对局中玩家的显示名。 */
function nameFor(playerId) {
  return history.seats.find((seat) => seat.id === playerId)?.name ?? playerId;
}

/** 将玩法的结算快照转换为历史列表使用的公开摘要。 */
function createResult(mode, state, isReplay) {
  const playingHearts = mode === MODE.Hearts;
  const date = isReplay ? null : Date.now();
  if (playingHearts) {
    const { roundNumber, scores, moonPlayerId } = state.lastRound;
    const bestScore = Math.min(...scores.map(({ addedPoints }) => addedPoints));
    const roundWinners = scores.filter(({ addedPoints }) => addedPoints === bestScore);
    const roundOutcome = moonPlayerId ? `${nameFor(moonPlayerId)}射月`
      : `${roundWinners.map(({ playerId }) => nameFor(playerId)).join("、")}本轮领先`;
    const outcome = state.phase === HeartsPhase.GameOver
      ? `${state.winnerIds.map(nameFor).join("、")}赢得对局 · ${roundOutcome}` : roundOutcome;
    return {
      title: `第 ${roundNumber} 轮`, outcome, date,
      scores: scores.map(({ playerId, addedPoints, totalScore }) => ({
        name: nameFor(playerId), delta: addedPoints, total: totalScore,
      })),
    };
  }
  if (mode === MODE.Huolong) {
    const result = state.lastRound;
    const team = huolongTeamName(result.winningTeamIndex);
    const win = state.phase === HuolongPhase.GameOver ? "赢得整场" : "本局获胜";
    return {
      title: `第 ${result.roundNumber} 局`, date,
      outcome: `${team}${win} · ${nameFor(result.bottomCollectorId)}抠底 ${result.bottomPoints} 分${result.downgraded ? " · 庄家降级" : ""}`,
      scores: result.teamScores.map((score, index) => ({
        name: huolongTeamName(index),
        delta: score,
        levelBefore: result.levelsBefore[index],
        total: result.levelsAfter[index],
      })),
    };
  }
  const { winningRole, winnerIds, scores } = state.result;
  return {
    title: `第 ${state.roundNumber} 局`,
    outcome: `${winningRole === LandloadRole.Landlord ? "地主" : "农民"}获胜 · ${winnerIds.map(nameFor).join("、")}`,
    date,
    scores: scores.map(({ playerId, delta }, index) => ({
      name: nameFor(playerId), delta, total: state.players[index].score,
    })),
  };
}

/** 随页面快照记录每轮结算，红心大战实时结束时展示历史。 */
export function updatePokerHistory(mode, session, state) {
  const game = session?.game ?? null;
  if (history.game !== game) history = createHistory(game);
  history.mode = mode;
  history.state = state;
  history.seats = session?.seats ?? [];
  history.isReplay = Boolean(session?.replay);
  if (!state || state.roundNumber === history.recordedRound) return;

  const roundEnded = mode === MODE.Hearts
    ? state.phase === HeartsPhase.RoundEnded || state.phase === HeartsPhase.GameOver
    : mode === MODE.Landload ? state.phase === LandloadPhase.GameOver
      : state.phase === HuolongPhase.RoundEnded || state.phase === HuolongPhase.GameOver;
  if (!roundEnded) return;

  history.recordedRound = state.roundNumber;
  if (mode !== MODE.Landload) {
    history.trickRounds.set(state.roundNumber, createTrickRound(mode, state));
    if (history.trickRounds.size > PLAY_ROUND_LIMIT) {
      history.trickRounds.delete(history.trickRounds.keys().next().value);
    }
  }
  const entries = history.isReplay ? history.replayResults : recentResults[mode];
  entries.unshift(createResult(mode, state, history.isReplay));
  if (entries.length > RESULT_LIMIT) entries.pop();
  if (history.isReplay) return;

  try {
    sessionStorage.setItem(RESULT_STORAGE_KEY, JSON.stringify(recentResults));
  } catch {
    // 当前页面内仍保留已记录的积分。
  }
  if (mode === MODE.Hearts && state.phase === HeartsPhase.GameOver) openMatchHistory();
}

/**
 * @param {string} mode 当前玩法。
 * @param {object} state 牌桌公开快照。
 * @returns {PokerTrickRound} 可在历史中展示的局记录。
 */
function createTrickRound(mode, state) {
  const tricks = [...state.completedTricks];
  if (state.currentTrick.length) tricks.push({ plays: state.currentTrick, winnerId: null });
  const dealtBottom = mode === MODE.Huolong && state.dealerId && state.dealtBottomCards.length
    ? { playerId: state.dealerId, cardIds: state.dealtBottomCards } : null;
  return { tricks, dealtBottom };
}

/** 创建只使用文本内容的历史界面元素。 */
function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** 列出一墩或一轮内的玩家动作，包含公开牌面和过牌。 */
function makePlays(plays) {
  const list = element("ol", "history-plays");
  for (const { playerId, cardIds } of plays) {
    const item = element("li", "history-play");
    const cards = element("span", "history-cards");
    for (const id of cardIds) {
      const { text, name, red } = getPokerCardLabel(id);
      const face = element("span", red ? "history-card history-card-red" : "history-card", text);
      face.setAttribute("role", "img");
      face.setAttribute("aria-label", name);
      cards.append(face);
    }
    if (!cardIds.length) cards.append(element("span", "history-muted", "过牌"));
    item.append(element("span", "history-player", nameFor(playerId)), cards);
    list.append(item);
  }
  return list;
}

/** 创建可展开的历史轮次。 */
function makeRound(title, open) {
  const details = element("details", "history-round");
  details.open = open;
  details.append(element("summary", "", title));
  return details;
}

/** 将吃墩玩法的已出牌按发牌局次和牌墩排列。 */
function renderTrickPlays(mode, state) {
  const rounds = new Map(history.trickRounds);
  const isHearts = mode === MODE.Hearts;
  const current = createTrickRound(mode, state);
  if (current.tricks.length || current.dealtBottom) {
    rounds.set(state.roundNumber, current);
  }
  return [...rounds.entries()].slice(-PLAY_ROUND_LIMIT).reverse().map(([round, { tricks, dealtBottom }], index) => {
    const details = makeRound(`第 ${round} ${isHearts ? "轮" : "局"}`, index === 0);
    const content = element("div", "history-round-content");
    if (dealtBottom) {
      const bottom = element("section", "history-trick history-dealt-bottom");
      bottom.append(element("h3", "", "庄家收入手牌的底牌"), makePlays([dealtBottom]));
      content.append(bottom);
    }
    for (let trickIndex = tricks.length - 1; trickIndex >= 0; trickIndex -= 1) {
      const { winnerId, points, plays } = tricks[trickIndex];
      const outcome = winnerId ? `${nameFor(winnerId)}收墩 · ${isHearts ? "罚" : "+"} ${points} 分` : "出牌中";
      const trick = element("section", "history-trick");
      trick.append(element("h3", "", `第 ${trickIndex + 1} 墩 · ${outcome}`),
        makePlays(plays.map(({ playerId, cardId, cardIds }) => ({ playerId, cardIds: cardIds ?? [cardId] }))));
      content.append(trick);
    }
    details.append(content);
    return details;
  });
}

/** 打开当前可见的出牌历史。 */
export function openPlayHistory() {
  const { mode, state } = history;
  let rounds = [];
  if (state && mode !== MODE.Landload) {
    rounds = renderTrickPlays(mode, state);
  } else if (state) {
    const plays = groupLandloadPlays(state.playHistory);
    rounds = plays.slice(-PLAY_ROUND_LIMIT).reverse().map((turns, index) => {
      const details = makeRound(`第 ${state.roundNumber} 局 · 第 ${plays.length - index} 轮`, index === 0);
      details.append(makePlays(turns));
      return details;
    });
  }
  playContent.replaceChildren(...(rounds.length ? rounds : [element("p", "history-muted", "还没有出牌记录。")]));
  if (!playDialog.open) playDialog.showModal();
}

/** 生成一轮的得分变化和累计积分。 */
function makeScores(scores, mode) {
  const table = element("table", "history-scores");
  const header = element("tr");
  const huolong = mode === MODE.Huolong;
  for (const label of huolong ? ["队伍", "本局得分", "等级变化"] : ["玩家", "增减", "累计"]) {
    header.append(element("th", "", label));
  }
  const head = element("thead");
  head.append(header);
  const body = element("tbody");
  for (const { name, delta, total, levelBefore } of scores) {
    const row = element("tr");
    const player = element("th", "", name);
    player.scope = "row";
    const change = !huolong && delta > 0 ? `+${delta}` : String(delta);
    const result = huolong ? `${formatHuolongRank(levelBefore)} → ${formatHuolongRank(total)}` : String(total);
    row.append(player, element("td", "", change), element("td", "", result));
    body.append(row);
  }
  table.append(head, body);
  return table;
}

/** 打开当前玩法的实时历史或已经播放的回放结算。 */
export function openMatchHistory() {
  const { mode, isReplay } = history;
  const entries = isReplay ? history.replayResults : recentResults[mode];
  const content = [element("p", "history-muted", `${MODES[mode].title} · ${isReplay ? "当前回放" : "最近结算"}`)];
  for (const result of entries) {
    const entry = element("article", "history-result");
    const heading = element("div", "history-result-heading");
    heading.append(element("h3", "", result.title));
    const date = new Date(result.date ?? NaN);
    if (Number.isFinite(date.getTime())) {
      const time = element("time", "history-muted", DATE_FORMAT.format(date));
      time.dateTime = date.toISOString();
      heading.append(time);
    }
    entry.append(heading, element("p", "history-outcome", result.outcome), makeScores(result.scores, mode));
    content.push(entry);
  }
  if (!entries.length) content.push(element("p", "history-muted", "还没有结算记录。"));
  matchContent.replaceChildren(...content);
  if (!matchDialog.open) matchDialog.showModal();
}

/** 弹窗打开时暂停自动行牌和回放。 */
export function isPokerHistoryOpen() {
  return playDialog.open || matchDialog.open;
}
