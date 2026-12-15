import {
  MahjongAction as Action, MahjongPhase, MahjongSpecialMeld, MahjongTurnSource, MahjongWinPolicy,
} from "./mahjong_constants.js";
import { findWaits } from "./mahjong_hand.js";
import { scoreWin, settleKong, settleWins } from "./mahjong_score.js";
import { isFlower, isHonor } from "./mahjong_tiles.js";
import {
  KONG_SIZE, SEAT_COUNT, SET_SIZE, honorBank, nextSeat, repeatedMeld, responseChoices, turnChoices, withoutTile,
} from "./mahjong_turn.js";

export { MahjongPhase };

/** 三轮各抓四张，最后一轮各抓一张。 */
const DEAL_BATCHES = [4, 4, 4, 1];
/** 胡牌裁决后，其他应答按此优先级执行。 */
const CLAIM_PRIORITY = [Action.ExposedKong, Action.Peng, Action.Chi];
const ILLEGAL_ACTION = "当前座位不能执行该麻将操作。";
const NO_WINNING_SHAPE = "胡牌必须有合法的拆解。";

/**
 * @typedef {object} MahjongMeld
 * @property {string} type chi、peng、三种杠、honorBank 或 flower。
 * @property {number[]} tiles 固定在鸣牌区的实际牌面。
 * @property {number|null} [fromSeat] 供牌座位。补杠保留原碰的供牌座位。
 * @property {number} [slots] 大同首次亮字固定占用的面子数。
 */

/**
 * @typedef {object} MahjongWin
 * @property {number} seat 赢家座位。
 * @property {number|null} fromSeat 供牌者座位，自摸为 null。
 * @property {number} winningTile 胡张的实际牌面。
 * @property {boolean} robKong 是否抢杠胡。
 * @property {number[]} hand 包含胡张的实际手牌。
 * @property {MahjongMeld[]} melds 赢家已完成的鸣牌。
 * @property {number} fan 包含底番的最终番数。
 * @property {{id:string, fan:number}[]} patterns 所采用拆解的全部正番。
 * @property {object} shape 得分最高的牌型拆解。
 */

/**
 * @typedef {object} MahjongKongRecord
 * @property {number} seat 执行杠或亮字的座位。
 * @property {string} type 杠牌类型。
 * @property {number|null} fromSeat 供牌座位；补杠保留原碰来源，暗杠和亮字为 null。
 * @property {number[]} tiles 该笔杠分对应的牌面。
 * @property {number[]} scores 按座位排列的本笔杠分得失。
 */

/**
 * @typedef {object} MahjongRoundResult
 * @property {MahjongWin[]} wins 每个赢家的胡牌结算。
 * @property {number[]} winScores 按座位排列的胡牌净分，已经应用庄家倍率。
 * @property {number[]} kongScores 按座位排列的额外杠分，流局也结算。
 * @property {MahjongKongRecord[]} kongRecords 本局逐笔杠分记录。
 * @property {number[]} scores 每个座位的本局总净分。
 */

/**
 * @typedef {object} MahjongPlayer
 * @property {number[]} hand 未鸣出的手牌。
 * @property {MahjongMeld[]} melds 固定鸣牌、亮字及补花。
 * @property {number[]} discards 未被他人取走的弃牌。
 * @property {number[]} discardHistory 全部打过的牌，包括被吃碰杠取走的牌。
 * @property {number[]|null} waits 报听锁定的胡口。
 * @property {boolean} opened 是否已处理首次行牌的大同亮字。
 * @property {object} history 本局用于计番的报听、天杠和连杠记录。
 */

/** @returns {MahjongPlayer} 一名玩家本局初始状态。 */
function newPlayer() {
  return {
    hand: [], melds: [], discards: [], discardHistory: [], waits: null, opened: false,
    history: { heavenlyReady: false, heavenlyKong: false, consecutiveKong: false, readyAfter: null },
  };
}

/** 从墙头摸牌，补牌从墙尾取；杠后保留原有的正常摸牌截止位置。 */
class MahjongWall {
  /** @param {number[]} tiles 已验证且已洗好的完整牌墙。 */
  constructor(tiles, rules) {
    /** 未改变顺序的物理牌墙。 */
    // The replay deal action is immutable evidence of the original shuffled order.
    this.tiles = [...tiles];
    /** 下一张头摸、尾摸位置。 */
    this.head = 0;
    this.tail = tiles.length - 1;
    /** 预留区第一张的固定位置。 */
    this.stop = tiles.length - rules.reserveTiles;
    /** 展示宝牌的实际牌不会再被抓走。 */
    this.indicator = rules.useWildTile ? this.stop : null;
  }

  /** 剩余可正常摸牌数。补牌只有用尽预留区才会碰到活牌。 */
  get liveCount() {
    return Math.max(0, Math.min(this.stop, this.tail + 1) - this.head);
  }

  /** 补牌时跨过展示中的宝牌。 */
  get replacementIndex() {
    return this.tail === this.indicator ? this.tail - 1 : this.tail;
  }

  /** 从墙头或墙尾取一张；无可用牌时返回 null。 */
  draw(replacement) {
    if (!replacement) return this.liveCount > 0 ? this.tiles[this.head++] : null;
    const index = this.replacementIndex;
    if (index < this.head) return null;
    this.tail = index - 1;
    return this.tiles[index];
  }
}

/** 按正常摸牌顺序及补牌顺序返回牌墙中尚未取出的实体位置。 */
function remainingWallIndices(wall) {
  const indices = [];
  const liveEnd = Math.min(wall.stop, wall.tail + 1);
  for (let index = wall.head; index < liveEnd; index++) indices.push(index);
  for (let index = wall.tail; index >= Math.max(wall.head, wall.stop); index--) {
    if (index !== wall.indicator) indices.push(index);
  }
  return indices;
}

/** 四人单局裁判。所有公开视角均由上层游戏复制后交给调用方。 */
export class MahjongRound {
  /** @param {number[]} tiles 洗好且经核验的牌墙。 */
  constructor(tiles, rules, dealer, repeat) {
    /** 本局沿用的配置、庄位及连庄次数。 */
    this.rules = rules;
    this.dealer = dealer;
    this.repeat = repeat;
    /** 各座位私有状态及杠分。 */
    this.players = Array.from({ length: SEAT_COUNT }, newPlayer);
    this.kongScores = Array(SEAT_COUNT).fill(0);
    /** 每笔杠分的执行座位、牌面及逐座位净额。 */
    this.kongRecords = [];
    /** 牌墙、公开宝牌及是否已有人打出首张牌。 */
    this.wall = new MahjongWall(tiles, rules);
    this.wildTile = rules.useWildTile ? this.wall.tiles[this.wall.indicator] : null;
    this.beforeFirstDiscard = true;
    /** turn 保存行牌者、实际摸入牌、是否杠后补牌和最近鸣牌来源。 */
    this.turn = null;
    /** offer 保存待响应的打牌或补杠。choices、answers 仅属于裁判。 */
    this.offer = null;
    /** @type {{seat: number, index: number}|null} 最近一次打出的牌在该座位出牌记录中的位置。 */
    this.lastDiscard = null;
    this.choices = new Map();
    this.answers = new Map();
    /** 单局结算，包括赢家、赢分、杠分及合计。 */
    this.result = null;
    this.phase = MahjongPhase.Discard;

    for (const batch of DEAL_BATCHES) {
      for (let offset = 0; offset < SEAT_COUNT; offset++) {
        const player = this.players[nextSeat(dealer, offset)];
        for (let n = 0; n < batch; n++) player.hand.push(this.wall.draw(false));
      }
    }
    for (let offset = 0; offset < SEAT_COUNT; offset++) {
      const seat = nextSeat(dealer, offset);
      const player = this.players[seat];
      const flowers = player.hand.filter(isFlower);
      player.hand = player.hand.filter(tile => !isFlower(tile));
      for (const tile of flowers) {
        player.melds.push({ type: MahjongSpecialMeld.Flower, tiles: [tile] });
        this.drawIntoHand(seat, true);
      }
    }
    this.beginDraw(dealer);
  }

  /** 按当前回合的有效摸牌顺序返回剩余牌面计数。 */
  getTestingSwapOptions(seat) {
    if (this.phase !== MahjongPhase.Discard || this.turn?.seat !== seat || this.result) return [];
    const counts = new Map();
    for (const index of remainingWallIndices(this.wall)) {
      const tile = this.wall.tiles[index];
      counts.set(tile, (counts.get(tile) ?? 0) + 1);
    }
    return [...counts].map(([tile, count]) => ({ tile, count })).sort((a, b) => a.tile - b.tile);
  }

  /** 按有效摸牌顺序选中牌墙实体，并与当前手牌实体互换。 */
  swapTileForTesting(seat, handTile, wallTile) {
    if (this.phase !== MahjongPhase.Discard || this.turn?.seat !== seat || this.result) return false;
    if (!Number.isInteger(handTile) || !Number.isInteger(wallTile)) return false;
    const player = this.players[seat];
    const handIndex = player.hand.lastIndexOf(handTile);
    if (handIndex < 0) return false;
    const wallIndex = remainingWallIndices(this.wall).find(index => this.wall.tiles[index] === wallTile);
    if (wallIndex === undefined) return false;
    const drawnInstance = handIndex === player.hand.length - 1 && handTile === this.turn.drawnTile;
    [player.hand[handIndex], this.wall.tiles[wallIndex]] = [this.wall.tiles[wallIndex], player.hand[handIndex]];
    // 花牌和已有亮字组接收的字牌沿用正常补牌处理。
    if (isFlower(wallTile) || (this.isBankHonor(wallTile) && honorBank(player))) {
      player.hand.splice(handIndex, 1);
      const replacementTile = this.drawIntoHand(seat, true, wallTile);
      if (replacementTile === null || this.result) {
        this.choices.delete(seat);
        return true;
      }
      const appendedIndex = player.hand.lastIndexOf(replacementTile);
      player.hand.splice(appendedIndex, 1);
      player.hand.splice(handIndex, 0, replacementTile);
      if (drawnInstance) this.turn.drawnTile = replacementTile;
    } else if (drawnInstance) this.turn.drawnTile = wallTile;
    if (player.waits !== null) {
      const updatedWaits = findWaits(
        withoutTile(player.hand, this.turn.drawnTile), player.melds, this.rules, this.wildTile,
      );
      if (updatedWaits.length !== player.waits.length
        || !updatedWaits.every((tile, index) => tile === player.waits[index])) {
        player.waits = null;
        player.history.heavenlyReady = false;
        player.history.readyAfter = null;
      }
    }
    this.choices.delete(seat);
    return true;
  }

  /** 是否还有一张实际可用的杠补牌。 */
  get canReplace() {
    return this.wall.replacementIndex >= this.wall.head;
  }

  /** 判断牌面是否按当前规则参与自动亮字和摸字补牌。 */
  isBankHonor(tile) {
    return isHonor(tile) && tile !== this.wildTile;
  }

  /** 返回听口番型所需的本家过程记录与公开宝牌指示牌，不暴露牌墙内容。 */
  getWaitScoringContext(seat) {
    const player = this.players[seat];
    if (!player) return null;
    return {
      ...player.history,
      declaredReady: player.waits !== null,
      readyAfter: player.history.readyAfter,
      pendingReadyAfter: this.turn?.seat === seat ? this.turn.source : null,
      heavenlyReady: player.history.heavenlyReady,
      beforeFirstDiscard: this.beforeFirstDiscard,
      indicatorTile: this.wall.indicator === null ? null : this.wall.tiles[this.wall.indicator],
    };
  }

  /**
   * 摸到花牌或需移入亮字组的字牌时连续从尾部补牌，直至获得可留在手里的牌。
   * @param {number} seat 摸牌座位。
   * @param {boolean} replacement 是否从墙尾补牌。
   * @param {number|null} [startingTile] 已从指定墙位取出的首张牌；省略时按 replacement 抽牌。
   * @returns {number|null} 最终进入手牌的普通牌；牌墙耗尽时返回 null。
   */
  drawIntoHand(seat, replacement, startingTile = this.wall.draw(replacement)) {
    const player = this.players[seat];
    const bank = honorBank(player);
    let tile = startingTile;
    while (tile !== null) {
      if (isFlower(tile)) {
        player.melds.push({ type: MahjongSpecialMeld.Flower, tiles: [tile] });
      } else if (bank && this.isBankHonor(tile)) {
        bank.tiles.push(tile);
      } else {
        player.hand.push(tile);
        return tile;
      }
      tile = this.wall.draw(true);
    }
    this.finish([]);
    return null;
  }

  /** 摸牌并进入打牌阶段，自摸和补杠仅在有摸入牌的回合开放。 */
  beginDraw(seat, kong = null) {
    const drawnTile = this.drawIntoHand(seat, kong !== null);
    if (drawnTile !== null) this.beginTurn(seat, drawnTile, kong ? MahjongTurnSource.Kong : null, kong);
  }

  /** 开始该座位的打牌机会，在首次打牌前处理大同亮字。 */
  beginTurn(seat, drawnTile, source, meld = source) {
    this.phase = MahjongPhase.Discard;
    this.choices.clear();
    this.turn = { seat, drawnTile, source, meld };
    const player = this.players[seat];
    if (player.opened) return;
    player.opened = true;
    if (!this.rules.datongHonors) return;
    const honors = player.hand.filter(tile => this.isBankHonor(tile));
    if (honors.length < SET_SIZE) return;
    player.hand = player.hand.filter(tile => !this.isBankHonor(tile));
    const slots = Math.floor(honors.length / SET_SIZE);
    player.melds.push({ type: MahjongSpecialMeld.HonorBank, tiles: honors, slots });
    for (let slot = 0; slot < slots; slot++) {
      const start = slot * SET_SIZE;
      this.payKong(seat, MahjongSpecialMeld.HonorBank, null, honors.slice(start, start + SET_SIZE));
    }
    const missing = honors.length % SET_SIZE;
    for (let n = 0; n < missing; n++) {
      const tile = this.drawIntoHand(seat, true);
      if (tile === null) return;
      if (drawnTile !== null) this.turn.drawnTile = tile;
    }
  }

  /** 某座位可提交的操作；每个打牌回合只计算一次报听和杠选项。 */
  legalActions(seat) {
    if (this.phase === MahjongPhase.Discard && this.turn.seat === seat) {
      if (!this.choices.has(seat)) {
        const player = this.players[seat];
        this.choices.set(seat, turnChoices(
          player, this.turn, this.rules, this.wildTile, this.canReplace,
          player.discardHistory.length === 0,
        ));
      }
      return this.withWinDetails(seat, null, this.turn.drawnTile, this.choices.get(seat));
    }
    if (this.phase === MahjongPhase.Response && !this.answers.has(seat)) {
      return this.withWinDetails(seat, this.offer.seat, this.offer.tile, this.choices.get(seat) ?? []);
    }
    return [];
  }

  /** 给当前可胡选项附加裁判计算的番型预览，不改变实际提交动作。 */
  withWinDetails(seat, fromSeat, winningTile, choices) {
    return choices.map(choice => {
      if (choice.type !== Action.Win) return choice;
      const { fan, patterns } = this.win(seat, fromSeat, winningTile);
      return { ...choice, fan, patterns };
    });
  }

  /** 先验证操作属于当前座位的选项，再改变手牌或应答记录。 */
  submit(seat, command) {
    const choice = this.legalActions(seat).find(action => action.type === command.type
      && action.tile === command.tile && action.start === command.start);
    if (!choice) throw new Error(ILLEGAL_ACTION);
    if (this.phase === MahjongPhase.Response) {
      this.answers.set(seat, choice);
      if (this.answers.size === this.choices.size) this.resolveOffer();
      return;
    }
    const player = this.players[seat];
    const { type, tile } = choice;
    switch (type) {
      case Action.Win:
        this.finish([this.win(seat, null, this.turn.drawnTile)]);
        return;
      case Action.ConcealedKong:
        player.hand = withoutTile(player.hand, tile, KONG_SIZE);
        player.melds.push(repeatedMeld(type, tile, KONG_SIZE, null));
        player.history.heavenlyKong ||= this.beforeFirstDiscard;
        this.completeKong(seat, type, null, tile);
        return;
      case Action.AddedKong:
        if (this.rules.allowRobKong) this.openOffer(seat, tile, type);
        else this.completeAddedKong(seat, tile);
        return;
      case Action.HonorBankKong: {
        const tiles = choice.tiles;
        for (const tile of tiles) player.hand = withoutTile(player.hand, tile);
        player.melds.push({ type: MahjongSpecialMeld.HonorBank, tiles, slots: 1 });
        this.payKong(seat, MahjongSpecialMeld.HonorBank, null, tiles);
        this.choices.delete(seat);
        return;
      }
      case Action.Discard:
      case Action.DeclareReady:
        player.hand = withoutTile(player.hand, tile);
        if (type === Action.DeclareReady) {
          player.waits = findWaits(player.hand, player.melds, this.rules, this.wildTile);
          player.history.heavenlyReady = this.beforeFirstDiscard;
          player.history.readyAfter = this.turn.source;
        }
        this.beforeFirstDiscard = false;
        this.recordDiscard(seat, tile);
        this.openOffer(seat, tile, Action.Discard);
    }
  }

  /** 更新实际牌河和出牌记录。鸣牌取走牌时，最近出牌标记仍留在记录中。 */
  recordDiscard(seat, tile) {
    const player = this.players[seat];
    this.lastDiscard = { seat, index: player.discardHistory.length };
    player.discards.push(tile);
    player.discardHistory.push(tile);
  }

  /** 所有可响应玩家均可选择过；无可选响应时直接推进。 */
  openOffer(seat, tile, type) {
    this.phase = MahjongPhase.Response;
    this.offer = { seat, tile, type };
    this.choices.clear();
    this.answers.clear();
    for (let offset = 1; offset < SEAT_COUNT; offset++) {
      const other = nextSeat(seat, offset);
      const choices = responseChoices(this.players[other], this.offer, other, this.rules, this.wildTile, this.canReplace);
      if (choices.length) this.choices.set(other, choices);
    }
    if (!this.choices.size) this.resolveOffer();
  }

  /** 应答齐备才裁决。按座次遍历确保提交先后不会改变抢胡和吃碰优先级。 */
  resolveOffer() {
    const { seat, tile, type } = this.offer;
    const order = [...this.choices.keys()];
    const winners = order.filter(other => this.answers.get(other).type === Action.Win)
      .map(other => this.win(other, seat, tile));
    if (winners.length) {
      if (this.rules.winPolicy === MahjongWinPolicy.HighestFan) winners.sort((a, b) => b.fan - a.fan);
      if (type === Action.AddedKong) {
        this.players[seat].hand = withoutTile(this.players[seat].hand, tile);
        this.recordDiscard(seat, tile);
      }
      this.finish(this.rules.winPolicy === MahjongWinPolicy.Multiple ? winners : winners.slice(0, 1));
      return;
    }
    this.offer = null;
    if (type === Action.AddedKong) {
      this.completeAddedKong(seat, tile);
      return;
    }
    for (const priority of CLAIM_PRIORITY) {
      const other = order.find(index => this.answers.get(index).type === priority);
      if (other !== undefined) {
        this.claimDiscard(other, this.answers.get(other), seat, tile);
        return;
      }
    }
    this.beginDraw(nextSeat(seat));
  }

  /** 一次性取走弃牌及对应手牌。吃碰后由叫牌者继续出牌。 */
  claimDiscard(seat, choice, fromSeat, tile) {
    const player = this.players[seat];
    this.players[fromSeat].discards.pop();
    if (choice.type === Action.Chi) {
      const tiles = [choice.start, choice.start + 1, choice.start + 2];
      for (const value of tiles) {
        if (value !== tile) player.hand = withoutTile(player.hand, value);
      }
      player.melds.push({ type: choice.type, tiles, fromSeat });
    } else {
      const count = choice.type === Action.ExposedKong ? KONG_SIZE : SET_SIZE;
      player.hand = withoutTile(player.hand, tile, count - 1);
      player.melds.push(repeatedMeld(choice.type, tile, count, fromSeat));
    }
    if (choice.type === Action.ExposedKong) this.completeKong(seat, choice.type, fromSeat, tile);
    else this.beginTurn(seat, null, choice.type);
  }

  /** 只有未被抢胡时才将原碰升为杠，并向原出牌者结算。 */
  completeAddedKong(seat, tile) {
    const player = this.players[seat];
    const meld = player.melds.find(group => group.type === Action.Peng && group.tiles[0] === tile);
    player.hand = withoutTile(player.hand, tile);
    meld.type = Action.AddedKong;
    meld.tiles.push(tile);
    this.completeKong(seat, meld.type, meld.fromSeat, tile);
  }

  /** 记录每笔杠的零和净额，流局仍保留。 */
  payKong(seat, type, fromSeat, tiles = []) {
    const delta = settleKong(seat, type, fromSeat, this.dealer, this.rules);
    delta.forEach((amount, index) => { this.kongScores[index] += amount; });
    this.kongRecords.push({ seat, type, fromSeat, tiles: [...tiles], scores: [...delta] });
  }

  /** 收杠分并从墙尾补牌，连杠只在同一座位的连续杠后产生。 */
  completeKong(seat, type, fromSeat, tile) {
    if (this.turn.seat === seat && this.turn.source === MahjongTurnSource.Kong) {
      this.players[seat].history.consecutiveKong = true;
    }
    this.payKong(seat, type, fromSeat, Array(KONG_SIZE).fill(tile));
    this.beginDraw(seat, type);
  }

  /** 使用真实的摸打/杠上下文计算每名赢家的最佳番型与得分。 */
  win(seat, fromSeat, winningTile) {
    const player = this.players[seat];
    const selfDraw = fromSeat === null;
    const context = {
      ...player.history, winningTile, selfDraw, declaredReady: player.waits !== null,
      robKong: this.offer?.type === Action.AddedKong, afterKong: this.turn.source === MahjongTurnSource.Kong,
      lastDraw: selfDraw && this.turn.source === null && this.wall.liveCount === 0,
      heavenlyWin: this.beforeFirstDiscard && this.turn.source === null && selfDraw,
    };
    const hand = selfDraw ? player.hand : [...player.hand, winningTile];
    const score = scoreWin(hand, player.melds, this.rules, this.wildTile, context);
    if (!score) throw new Error(NO_WINNING_SHAPE);
    return {
      seat, fromSeat, winningTile, robKong: context.robKong,
      hand: [...hand], melds: player.melds.map(meld => ({ ...meld, tiles: [...meld.tiles] })), ...score,
    };
  }

  /** 结算胡分和已经发生的杠分，停止向各座位提供操作。 */
  finish(wins) {
    const winScores = settleWins(wins, this.dealer, this.repeat, this.rules);
    const scores = winScores.map((amount, seat) => amount + this.kongScores[seat]);
    const kongRecords = this.kongRecords.map(record => ({
      ...record, tiles: [...record.tiles], scores: [...record.scores],
    }));
    this.result = { wins, winScores, kongScores: [...this.kongScores], kongRecords, scores };
    this.phase = MahjongPhase.RoundEnded;
    this.turn = null;
    this.offer = null;
    this.choices.clear();
    this.answers.clear();
  }
}
