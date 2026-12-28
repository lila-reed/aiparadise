import { MahjongKongAdjustment as Adjustment, MahjongKongDiscardPolicy as Policy, MahjongScoreMode } from "./mahjong_constants.js";
import { findWaits } from "./mahjong_hand.js";
import { mouthLiability } from "./mahjong_mouth_score.js";
import { RIICHI_STICK, riichiDraw, riichiLiabilities } from "./mahjong_riichi.js";
import { scoreWin, settleKong, settleWins, winBaseScore } from "./mahjong_score.js";
import { tileSuit } from "./mahjong_tiles.js";
import { nextSeat, SEAT_COUNT } from "./mahjong_turn.js";

/** 创建按座位排列的本局净额。 */
function zeroScores() {
  return Array(SEAT_COUNT).fill(0);
}

/** 合并一笔已经平衡的转账。 */
function addScores(total, scores) {
  scores.forEach((amount, seat) => { total[seat] += amount; });
}

/** 查叫只算理论上能胡的最大基本分，不计自摸、海底、杠上花等临场加番。 */
function checkHand(player, seat, rules, wildTile) {
  const { hand, melds, missingSuit } = player;
  const flowerPig = !!missingSuit && [...hand, ...melds.flatMap(meld => meld.tiles)]
    .some(tile => tileSuit(tile) === missingSuit);
  const waits = flowerPig ? [] : findWaits(hand, melds, rules, wildTile, missingSuit);
  let maxFan = 0;
  for (const winningTile of waits) {
    const score = scoreWin([...hand, winningTile], melds, rules, wildTile, { winningTile, missingSuit });
    maxFan = Math.max(maxFan, score?.fan ?? 0);
  }
  const ready = waits.length > 0;
  return { seat, flowerPig, ready, maxFan, amount: ready ? winBaseScore(maxFan, false, rules) : 0 };
}

/** 按发生顺序记账。每次胡、杠只向当时还在场的座位计分，整局结束才并入比赛总分。 */
export class MahjongSettlement {
  /** 逐次胡牌明细和各家胡分净额。 */
  wins = [];
  winScores = zeroScores();
  /** 立直棒单列，未被领取的供托由下一局继承。 */
  readyScores = zeroScores();
  /** 杠牌原始收付与冲销、转移记录分开，便于回放核对。 */
  kongRecords = [];
  kongAdjustments = [];
  kongScores = zeroScores();
  /** 已退或已转移的杠分不能在查叫时再次退还。 */
  #adjusted = new Set();

  constructor(rules, dealer, repeat, riichiPool = 0) {
    this.rules = rules;
    this.dealer = dealer;
    this.repeat = repeat;
    this.riichiPool = riichiPool;
    this.dealerTenpai = false;
  }

  /** 只有宣言牌未放铳才实际扣款。 */
  deposit(seat) {
    this.readyScores[seat] -= RIICHI_STICK;
    this.riichiPool += RIICHI_STICK;
  }

  /** 已退出行牌和新收付的座位。 */
  get wonSeats() {
    return this.wins.map(win => win.seat);
  }

  /** 杠牌成立后立即入账，被抢的补杠不进入此处。 */
  payKong(seat, type, fromSeat, tiles) {
    const scores = settleKong(seat, type, fromSeat, this.dealer, this.rules, this.wonSeats);
    addScores(this.kongScores, scores);
    this.kongRecords.push({ seat, type, fromSeat, tiles: [...tiles], scores });
  }

  /** 收回已付的杠分，逐笔原路退还，也适用于付款后才胡的座位。 */
  #refund(record, reason) {
    if (this.#adjusted.has(record) || !record.scores[record.seat]) return;
    this.#adjusted.add(record);
    const scores = record.scores.map(amount => -amount || 0);
    addScores(this.kongScores, scores);
    this.kongAdjustments.push({ reason, seat: record.seat, scores });
  }

  /** 杠上炮按配置原路退回本杠，或将本次连杠收入均分给本轮赢家，尾差由点炮者补。 */
  #adjustKongDiscard(wins, start) {
    const { kongDiscardPolicy } = this.rules;
    if (kongDiscardPolicy === Policy.Keep) return;
    if (kongDiscardPolicy === Policy.Refund) {
      this.#refund(this.kongRecords.at(-1), Adjustment.KongDiscard);
      return;
    }
    const seat = wins[0].fromSeat;
    const records = this.kongRecords.slice(start);
    const income = records.reduce((total, record) => total + record.scores[seat], 0);
    if (!income) return;
    const share = Math.ceil(income / wins.length);
    const scores = zeroScores();
    for (const win of wins) scores[win.seat] = share;
    scores[seat] = -share * wins.length;
    records.forEach(record => this.#adjusted.add(record));
    addScores(this.kongScores, scores);
    this.kongAdjustments.push({ reason: Adjustment.Transfer, seat, scores });
  }

  /** 同一张牌的多位赢家一起结算，仅首批赢家决定下局首胡庄位。 */
  payWins(wins, kongStart, players = [], wildTile = null, indicatorTile = null) {
    if (!this.wins.length) this.firstDealer = wins.length === 1 ? wins[0].seat : wins[0].fromSeat;
    if (this.rules.liability) {
      for (const win of wins) {
        if (this.rules.scoreMode === MahjongScoreMode.Riichi) win.liabilities = riichiLiabilities(win, this.kongRecords);
        if (this.rules.scoreMode === MahjongScoreMode.Mouth) {
          win.liableSeat = mouthLiability(win, players, this.rules, wildTile, indicatorTile);
        }
      }
    }
    const scores = settleWins(wins, this.dealer, this.repeat, this.rules, this.wonSeats, players, wildTile);
    addScores(this.winScores, scores);
    if (this.riichiPool) {
      this.readyScores[wins[0].seat] += this.riichiPool;
      wins[0].riichiAward = this.riichiPool;
      this.riichiPool = 0;
    }
    if (wins[0].fromSeat !== null && !wins[0].robKong && kongStart != null) {
      this.#adjustKongDiscard(wins, kongStart);
    }
    for (const win of wins) this.wins.push({ ...win, gain: scores[win.seat] });
  }

  /** 普通轮庄、首胡坐庄两种方式均按本局记录决定，不能把之后的赢家当成一炮多响。 */
  get nextDealer() {
    if (!this.wins.length && this.rules.scoreMode === MahjongScoreMode.Riichi && !this.dealerTenpai) return nextSeat(this.dealer);
    if (!this.wins.length) return this.dealer;
    if (this.rules.firstWinnerDeals) return this.firstDealer;
    return this.wonSeats.includes(this.dealer) ? this.dealer : nextSeat(this.dealer);
  }

  /** 只有牌墙耗尽且尚有多家在场才查牌。花猪与无叫分开处理，避免对同一座位重复罚分。 */
  finish(players, wildTile, exhausted) {
    const { checkReady, refundUnreadyKongs, flowerPigPenalty } = this.rules;
    const checks = [];
    const checkScores = zeroScores();
    if (exhausted && this.rules.scoreMode === MahjongScoreMode.Riichi) {
      const draw = riichiDraw(players, this.rules);
      checks.push(...draw.checks);
      addScores(checkScores, draw.scores);
      this.dealerTenpai = checks[this.dealer].ready;
    } else if (exhausted && (checkReady || refundUnreadyKongs || flowerPigPenalty)) {
      const won = this.wonSeats;
      players.forEach((player, seat) => {
        if (!won.includes(seat)) checks.push(checkHand(player, seat, this.rules, wildTile));
      });
      for (const payer of checks) {
        if (payer.ready) continue;
        if (refundUnreadyKongs) {
          for (const record of this.kongRecords) {
            if (record.seat === payer.seat) this.#refund(record, Adjustment.Unready);
          }
        }
        for (const other of checks) {
          if (other.flowerPig || other.seat === payer.seat) continue;
          const amount = payer.flowerPig && flowerPigPenalty ? flowerPigPenalty
            : checkReady && other.ready ? other.amount : 0;
          checkScores[payer.seat] -= amount;
          checkScores[other.seat] += amount;
        }
      }
    }
    const scores = this.winScores.map((amount, seat) => amount + this.kongScores[seat] + checkScores[seat] + this.readyScores[seat]);
    return {
      wins: this.wins, winScores: this.winScores, kongScores: this.kongScores, kongRecords: this.kongRecords,
      kongAdjustments: this.kongAdjustments, exhausted, checks, checkScores, scores,
      ...(this.rules.scoreMode === MahjongScoreMode.Riichi ? { readyScores: this.readyScores, riichiPool: this.riichiPool } : {}),
    };
  }
}
