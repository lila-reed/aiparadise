import { MahjongAction as Action } from "./mahjong_constants.js";
import { findWaits } from "./mahjong_hand.js";
import { DRAGON_TILES, WIND_TILES, nextIndicatorFace } from "./mahjong_tiles.js";

export const RIICHI_STICK = 1000;
const NOTEN_POOL = 3000;
const POINT_UNIT = 100;
const YAKUMAN_BASE = 8000;

/** 一局内的振听、立直宣言及第一巡记录。牌型等待与是否有役分开判断。 */
export class RiichiRound {
  constructor(players, rules, dealer, roundWind, wall) {
    this.players = players;
    this.rules = rules;
    this.dealer = dealer;
    this.roundWind = roundWind;
    this.wall = wall;
    this.interrupted = false;
    /** 这次出牌或补杠完成其牌型的座位。结算应答后才进入振听。 */
    this.completed = new Set();
  }

  /** 东家为庄，每次移庄轮换自风。 */
  seatWind(seat) {
    return WIND_TILES[(seat - this.dealer + WIND_TILES.length) % WIND_TILES.length];
  }

  /** 这里只给出公开加番牌。 */
  get doraTiles() {
    return this.wall.indicators().map(tile => nextIndicatorFace(tile));
  }

  /** 里宝牌只有立直和牌成立时才加入计分，暗听、预览和弃和均不公开。 */
  context(seat, selfDraw, confirmed) {
    const player = this.players[seat];
    const firstTurn = !this.interrupted && !player.discardHistory.length;
    const first = firstTurn && seat !== this.dealer;
    const hidden = confirmed && player.waits !== null ? this.wall.indicators(true) : [];
    return {
      seatWind: this.seatWind(seat), roundWind: this.roundWind, doraTiles: this.doraTiles,
      canDoubleRiichi: firstTurn, earthlyWin: first && selfDraw === true, renhou: first && selfDraw === false,
      ...(hidden.length ? { uraIndicators: hidden, uraDoraTiles: hidden.map(tile => nextIndicatorFace(tile)) } : {}),
    };
  }

  /** 吃碰杠中断所有一发与第一巡。摸牌或副露解除本人的临时振听。 */
  enterTurn(seat, called) {
    if (called) {
      this.interrupted = true;
      for (const player of this.players) player.history.ippatsu = false;
    }
    const player = this.players[seat];
    if (!player.waits) player.furiten = false;
  }

  /** 字面听口里只要有一张自己打过的牌，整手都不能荣和。被鸣走的牌也要计算。 */
  discard(seat, declaring) {
    const player = this.players[seat];
    player.history.ippatsu = declaring;
    if (declaring) {
      player.readyDiscard = player.discardHistory.length - 1;
      player.history.doubleRiichi = !this.interrupted && player.readyDiscard === 0;
    }
    const waits = player.waits ?? findWaits(player.hand, player.melds, this.rules);
    player.discardFuriten = waits.some(tile => player.discardHistory.includes(tile));
  }

  /** 宣言牌被荣和，立直不成立。 */
  cancelDeclaration(seat) {
    const player = this.players[seat];
    player.waits = null;
    player.readyDiscard = null;
    player.history.ippatsu = false;
    player.history.doubleRiichi = false;
  }

  /** 包括无役时错过的成牌和未抢的补杠。立直后一直保留至局末。 */
  passCompletedHands() {
    for (const seat of this.completed) this.players[seat].furiten = true;
    this.completed.clear();
  }

  /** 舍牌振听或同巡振听都只限制荣和。 */
  isFuriten(seat) {
    const player = this.players[seat];
    return !!(player.furiten || player.discardFuriten);
  }
}

/** 从已公开的副露顺序判断包牌。加杠保留碰牌来源，第四杠则看实际成立的时序。 */
export function riichiLiabilities(win, records) {
  const liabilities = [];
  for (const { id } of win.patterns) {
    let last;
    if (id === "jpDaisangen" || id === "jpDaisuushii") {
      const faces = id === "jpDaisangen" ? DRAGON_TILES : WIND_TILES;
      const sets = win.melds.filter(meld => faces.includes(meld.tiles[0]));
      if (sets.length === faces.length) last = sets.at(-1);
    } else if (id === "jpSuukantsu") {
      const kongs = records.filter(record => record.seat === win.seat);
      if (kongs.length === 4 && kongs.at(-1).type === Action.ExposedKong) last = kongs.at(-1);
    }
    if (Number.isInteger(last?.fromSeat)) liabilities.push({ id, seat: last.fromSeat });
  }
  return liabilities;
}

/** 先按家向上进百。役满包牌只改变相应役满的付款人，本场棒只付一次。 */
export function riichiPayments(win, dealer, repeat, payers) {
  const { seat, fromSeat, basePoints, liabilities = [] } = win;
  const ronFactor = seat === dealer ? 6 : 4;
  const normal = basePoints - liabilities.length * YAKUMAN_BASE;
  const payments = Array(WIND_TILES.length).fill(0);
  const roundUp = value => Math.ceil(value / POINT_UNIT) * POINT_UNIT;
  if (fromSeat !== null) {
    payments[fromSeat] += roundUp(normal * ronFactor) + repeat * POINT_UNIT * 3;
    for (const liable of liabilities) {
      const share = YAKUMAN_BASE * ronFactor / 2;
      payments[liable.seat] += share;
      payments[fromSeat] += share;
    }
  } else {
    const single = liabilities.length === 1 && !normal;
    for (const payer of payers) {
      payments[payer] = roundUp(normal * (seat === dealer || payer === dealer ? 2 : 1));
      if (!single) payments[payer] += repeat * POINT_UNIT;
    }
    for (const liable of liabilities) {
      payments[liable.seat] += YAKUMAN_BASE * ronFactor + (single ? repeat * POINT_UNIT * 3 : 0);
    }
  }
  return payments;
}

/** 形式听牌也算听。牌墙耗尽时，未听一方合付 3000 点给听牌一方。 */
export function riichiDraw(players, rules) {
  const checks = players.map(({ hand, melds, waits }, seat) => ({
    seat, ready: (waits ?? findWaits(hand, melds, rules)).length > 0,
  }));
  const count = checks.filter(check => check.ready).length;
  const scores = checks.map(check => {
    if (!count || count === players.length) return 0;
    return check.ready ? NOTEN_POOL / count : -NOTEN_POOL / (players.length - count);
  });
  return { checks, scores };
}
