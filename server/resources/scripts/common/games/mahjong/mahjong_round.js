import {
  MahjongAction as Action, MahjongPhase, MahjongScoreMode, MahjongSpecialMeld, MahjongTurnSource, MahjongWinPolicy,
} from "./mahjong_constants.js";
import { findWaits } from "./mahjong_hand.js";
import { applyOpeningChoices, isOpeningPhase, openingChoices } from "./mahjong_opening.js";
import { RiichiRound } from "./mahjong_riichi.js";
import { scoreWin } from "./mahjong_score.js";
import { MahjongSettlement } from "./mahjong_settlement.js";
import { DRAGON_TILES, WIND_TILES, isFlower, isHonor } from "./mahjong_tiles.js";
import { MahjongWall } from "./mahjong_wall.js";
import {
  KONG_SIZE, SEAT_COUNT, SET_SIZE, forbiddenDiscards, honorBank, matchesMahjongDecision, nextSeat, repeatedMeld, responseChoices,
  turnChoices, withoutTile,
} from "./mahjong_turn.js";

export { MahjongPhase };

/** 三轮各抓四张，最后一轮各抓一张。 */
const DEAL_BATCHES = [4, 4, 4, 1];
/** 胡牌裁决后，其他应答按此优先级执行。 */
const CLAIM_PRIORITY = [Action.ExposedKong, Action.Peng, Action.Chi];
const ILLEGAL_ACTION = "当前座位不能执行该麻将操作。";

/**
 * @typedef {object} MahjongMeld
 * @property {string} type 吃、碰、普通杠、成套字牌、单张杠、亮字或补花。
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
 * @property {number} fan 封顶前的实际番数。
 * @property {number} gain 这次胡牌的收入，不扣除此前支付给其他赢家的胡分。
 * @property {{id:string, fan:number}[]} patterns 采用的番型、役种及计价类别。
 * @property {number} [fu] 立直计分的符数，役满等不计符的牌型为 0。
 * @property {number} [basePoints] 立直基本点或开口翻的赢家底分乘倍数。
 * @property {number} [yakuman] 复合役满的倍数。
 * @property {number[]} [uraIndicators] 确认立直和牌后才公开的里宝指示牌。
 * @property {number} [riichiAward] 领取的立直供托点数。
 * @property {{id:string, seat:number}[]} [liabilities] 按役满分别记录的责任支付座位。
 * @property {number} [bigCount] 可叠加的大胡项数。
 * @property {boolean} [hard] 是否为硬胡。
 * @property {number|null} [liableSeat] 承包者座位。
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
 * @property {{seat:number, reason:string, scores:number[]}[]} kongAdjustments 杠上炮或未听退杠的冲销及转移。
 * @property {boolean} exhausted 是否因牌墙耗尽而结算。
 * @property {{seat:number, flowerPig?:boolean, ready:boolean, maxFan?:number, amount?:number}[]} checks 未胡各家的查牌结果。
 * @property {number[]} checkScores 查叫、花猪或流局听牌收付的净额。
 * @property {number[]} [readyScores] 立直棒交付与领取的净额。
 * @property {number} [riichiPool] 留给下一局的立直供托。
 * @property {number[]} scores 每个座位的本局总净分。
 */

/**
 * @typedef {object} MahjongPlayer
 * @property {number[]} hand 未鸣出的手牌。
 * @property {MahjongMeld[]} melds 固定鸣牌、亮字及补花。
 * @property {number[]} discards 未被他人取走的弃牌。
 * @property {number[]} discardHistory 全部打过的牌，包括被吃碰杠取走的牌。
 * @property {number[]|null} waits 报听锁定的胡口。
 * @property {string|null} missingSuit 四家同时亮明后生效的定缺花色。
 * @property {{sent:number[], received:number[]}|null} exchange 只供本人查看的换牌记录。
 * @property {number|null} passedFan 下次摸牌前不能再胡的最高番数，未过胡为 null。
 * @property {boolean} furiten 同巡或立直后见逃引起的振听。
 * @property {boolean} [discardFuriten] 自己的出牌记录中有成牌张。
 * @property {number|null} readyDiscard 宣言立直时在出牌记录中的下标。
 * @property {number} [finalTile] 分张摸入后选择过的牌。
 * @property {boolean} opened 是否已处理首次行牌的大同亮字。
 * @property {object} history 本局用于计番的报听、天杠和连杠记录。
 */

/** @returns {MahjongPlayer} 一名玩家本局初始状态。 */
function newPlayer() {
  return {
    hand: [], melds: [], discards: [], discardHistory: [], waits: null, opened: false,
    missingSuit: null, exchange: null, passedFan: null, furiten: false, readyDiscard: null,
    history: { heavenlyReady: false, heavenlyKong: false, consecutiveKong: false, readyAfter: null },
  };
}


/** 四人单局裁判。所有公开视角均由上层游戏复制后交给调用方。 */
export class MahjongRound {
  /** @param {number[]} tiles 洗好且经核验的牌墙。 */
  constructor(tiles, rules, dealer, repeat, exchangeOffset = null, match = {}) {
    /** 本局沿用的配置、庄位及连庄次数。 */
    this.rules = rules;
    this.dealer = dealer;
    this.repeat = repeat;
    /** 风位由开赛至今的换庄次数确定。每局的立直供托可跨流局保留。 */
    this.roundWind = match.roundWind ?? WIND_TILES[0];
    /** 各座位私有状态及本局记账。 */
    this.players = Array.from({ length: SEAT_COUNT }, newPlayer);
    this.settlement = new MahjongSettlement(rules, dealer, repeat, match.riichiPool);
    /** 换牌的接收者偏移量，四家提交之前不公开。 */
    this.exchangeOffset = exchangeOffset;
    /** 牌墙、公开宝牌及是否已有人打出首张牌。 */
    this.wall = new MahjongWall(tiles, rules);
    this.riichi = rules.scoreMode === MahjongScoreMode.Riichi
      ? new RiichiRound(this.players, rules, dealer, this.roundWind, this.wall) : null;
    this.wildTile = this.wall.wildTile;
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
    const drawnTile = this.drawIntoHand(dealer, false);
    if (drawnTile === null) return;
    this.wall.revealWildIndicator();
    this.wildTile = this.wall.wildTile;
    if (rules.exchangeThree) this.phase = MahjongPhase.Exchange;
    else if (rules.requireMissingSuit) this.phase = MahjongPhase.ChooseSuit;
    else this.beginTurn(dealer, drawnTile, null);
  }

  /** 开局暗选的具体内容只保存在裁判的 answers 中，四人齐备后一次性执行。 */
  submitOpening(seat, choice) {
    this.answers.set(seat, choice);
    if (this.answers.size !== SEAT_COUNT) return;
    applyOpeningChoices(this.phase, this.players, this.answers, this.exchangeOffset);
    this.answers.clear();
    this.choices.clear();
    if (this.phase === MahjongPhase.Exchange && this.rules.requireMissingSuit) {
      this.phase = MahjongPhase.ChooseSuit;
    } else {
      // 换牌可能换走庄家第十四张，始终按换完后实际在手的末张作为起手摸入牌。
      this.beginTurn(this.dealer, this.players[this.dealer].hand.at(-1), null);
    }
  }

  /** 单机测试换牌不能重置立直、破坏食替限制或在分张时改牌。 */
  canTestSwap(seat) {
    return this.phase === MahjongPhase.Discard && this.turn?.seat === seat && !this.result && !this.selfDrawOnly
      && !(this.riichi && (this.players[seat].waits || this.turn.forbidden || !this.wall.liveCount));
  }

  /** 按当前回合的有效摸牌顺序返回剩余牌面计数。 */
  getTestingSwapOptions(seat) {
    if (!this.canTestSwap(seat)) return [];
    const counts = new Map();
    for (const index of this.wall.remainingIndices()) {
      const tile = this.wall.tiles[index];
      counts.set(tile, (counts.get(tile) ?? 0) + 1);
    }
    return [...counts].map(([tile, count]) => ({ tile, count })).sort((a, b) => a.tile - b.tile);
  }

  /** 按有效摸牌顺序选中牌墙实体，并与当前手牌实体互换。 */
  swapTileForTesting(seat, handTile, wallTile) {
    if (!this.canTestSwap(seat)) return false;
    if (!Number.isInteger(handTile) || !Number.isInteger(wallTile)) return false;
    const player = this.players[seat];
    const handIndex = player.hand.lastIndexOf(handTile);
    if (handIndex < 0) return false;
    const wallIndex = [...this.wall.remainingIndices()].find(index => this.wall.tiles[index] === wallTile);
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
        withoutTile(player.hand, this.turn.drawnTile), player.melds, this.rules, this.wildTile, player.missingSuit,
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
    if (this.rules.selfDrawEnd && this.wall.liveCount <= this.rules.selfDrawEnd) return false;
    return this.rules.kongDrawFromFront ? this.wall.liveCount > 0 : this.wall.replacementIndex >= this.wall.head;
  }

  /** 分张时轮流摸最后几张，摸到的牌不再打出。 */
  get selfDrawOnly() {
    return this.turn?.source === null && this.wall.liveCount < this.rules.selfDrawEnd;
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
      indicatorTile: this.wall.indicatorTile,
      discardedWilds: this.wildTile == null ? 0 : player.discardHistory.filter(tile => tile === this.wildTile).length,
      ...this.riichi?.context(seat),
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
    this.finish(true);
    return null;
  }

  /** 摸牌并进入打牌阶段，自摸和补杠仅在有摸入牌的回合开放。 */
  beginDraw(seat, kong = null) {
    this.players[seat].passedFan = null;
    const drawnTile = this.drawIntoHand(seat, kong !== null && !this.rules.kongDrawFromFront);
    if (drawnTile !== null) this.beginTurn(seat, drawnTile, kong ? MahjongTurnSource.Kong : null, kong);
  }

  /** 开始该座位的打牌机会，在首次打牌前处理大同亮字。 */
  beginTurn(seat, drawnTile, source, meld = source) {
    this.phase = MahjongPhase.Discard;
    this.choices.clear();
    this.turn = { seat, drawnTile, source, meld };
    this.riichi?.enterTurn(seat, source !== null);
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
      this.settlement.payKong(seat, MahjongSpecialMeld.HonorBank, null, honors.slice(start, start + SET_SIZE));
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
    if (isOpeningPhase(this.phase)) {
      if (this.answers.has(seat)) return [];
      if (!this.choices.has(seat)) this.choices.set(seat, openingChoices(this.phase, this.players[seat].hand));
      return this.choices.get(seat);
    }
    if (this.phase === MahjongPhase.Discard && this.turn.seat === seat) {
      if (!this.choices.has(seat)) {
        const player = this.players[seat];
        const actions = turnChoices(
          player, this.turn, this.rules, this.wildTile, this.canReplace,
          player.discardHistory.length === 0, {
            indicatorTile: this.wall.indicatorTile, selfDrawOnly: this.selfDrawOnly,
            lastDraw: this.selfDrawOnly || this.wall.liveCount === 0, afterKong: this.turn.source === MahjongTurnSource.Kong,
          },
        );
        this.choices.set(seat, this.withWinDetails(seat, null, this.turn.drawnTile, actions));
      }
      return this.choices.get(seat);
    }
    if (this.phase === MahjongPhase.Response && !this.answers.has(seat)) {
      return this.choices.get(seat) ?? [];
    }
    return [];
  }

  /** 给当前可胡选项附加裁判计算的番型预览，不改变实际提交动作。 */
  withWinDetails(seat, fromSeat, winningTile, choices) {
    return choices.flatMap(choice => {
      if (choice.type !== Action.Win) return choice;
      if (fromSeat !== null && this.riichi) {
        this.riichi.completed.add(seat);
        if (this.riichi.isFuriten(seat)) return [];
      }
      const score = this.win(seat, fromSeat, winningTile, false);
      if (!score) return [];
      const { fan, patterns, fu, basePoints, bigCount, yakuman } = score;
      return { ...choice, fan, patterns, ...(fu != null ? { fu, basePoints } : {}),
        ...(yakuman ? { yakuman } : {}),
        ...(bigCount != null ? { bigCount } : {}) };
    });
  }

  /** 先验证操作属于当前座位的选项，再改变手牌或应答记录。 */
  submit(seat, command) {
    const choices = this.legalActions(seat);
    const choice = choices.find(action => matchesMahjongDecision(action, command));
    if (!choice) throw new Error(ILLEGAL_ACTION);
    if (isOpeningPhase(this.phase)) return this.submitOpening(seat, choice);
    const player = this.players[seat];
    if (this.rules.passWinRestriction && choice.type !== Action.Win) {
      const passed = choices.find(action => action.type === Action.Win);
      if (passed) player.passedFan = passed.fan;
    }
    if (this.phase === MahjongPhase.Response) {
      this.answers.set(seat, choice);
      if (this.answers.size === this.choices.size) this.resolveOffer();
      return;
    }
    const { type, tile } = choice;
    switch (type) {
      case Action.Pass:
        // 仅分张阶段能在本人行牌时过。保留这张暗牌，不进入可被响应的牌河。
        player.finalTile = player.hand.pop();
        this.beginDraw(this.nextActive(seat));
        return;
      case Action.Win:
        this.acceptWins([this.win(seat, null, this.turn.drawnTile)]);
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
      case Action.SingleKong:
      case Action.WindKong:
      case Action.DragonKong: {
        const tiles = type === Action.SingleKong ? [tile] : type === Action.WindKong ? WIND_TILES : DRAGON_TILES;
        for (const face of tiles) player.hand = withoutTile(player.hand, face);
        player.melds.push({ type, tiles: [...tiles], fromSeat: null });
        // 喜杠恰好三张，只固定一副面子，既不补牌也不虚构杠上花。
        if (type === Action.DragonKong) {
          this.settlement.payKong(seat, type, null, tiles);
          this.turn.meld = type;
          if (tiles.includes(this.turn.drawnTile) && !player.hand.includes(this.turn.drawnTile)) this.turn.drawnTile = null;
          this.choices.delete(seat);
        } else this.completeKong(seat, type, null, tile, tiles);
        return;
      }
      case Action.HonorBankKong: {
        const tiles = choice.tiles;
        for (const tile of tiles) player.hand = withoutTile(player.hand, tile);
        player.melds.push({ type: MahjongSpecialMeld.HonorBank, tiles, slots: 1 });
        this.settlement.payKong(seat, MahjongSpecialMeld.HonorBank, null, tiles);
        this.choices.delete(seat);
        return;
      }
      case Action.Discard:
      case Action.DeclareReady:
        player.hand = withoutTile(player.hand, tile);
        if (type === Action.DeclareReady) {
          player.waits = findWaits(player.hand, player.melds, this.rules, this.wildTile, player.missingSuit,
            { indicatorTile: this.wall.indicatorTile });
          player.history.heavenlyReady = this.beforeFirstDiscard;
          player.history.readyAfter = this.turn.source;
        }
        this.beforeFirstDiscard = false;
        this.recordDiscard(seat, tile);
        this.riichi?.discard(seat, type === Action.DeclareReady);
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

  /** 只在至少还有两家行牌时调用。跨过此前已胡的玩家。 */
  nextActive(seat) {
    const won = this.settlement.wonSeats;
    let next = nextSeat(seat);
    while (won.includes(next)) next = nextSeat(next);
    return next;
  }

  /** 所有可响应玩家均可选择过；无可选响应时直接推进。 */
  openOffer(seat, tile, type) {
    this.phase = MahjongPhase.Response;
    this.offer = { seat, tile, type };
    this.choices.clear();
    this.answers.clear();
    const followingSeat = this.nextActive(seat);
    const won = this.settlement.wonSeats;
    for (let offset = 1; offset < SEAT_COUNT; offset++) {
      const other = nextSeat(seat, offset);
      if (won.includes(other)) continue;
      const player = this.players[other];
      const actions = responseChoices(player, this.offer, other, this.rules, this.wildTile, this.canReplace, followingSeat, {
        indicatorTile: this.wall.indicatorTile, robKong: type === Action.AddedKong,
        winOnly: (this.riichi || this.rules.selfDrawEnd > 0) && this.wall.liveCount <= this.rules.selfDrawEnd,
      });
      let choices = this.withWinDetails(other, seat, tile, actions);
      if (player.passedFan !== null) {
        choices = choices.filter(choice => choice.type !== Action.Win || choice.fan > player.passedFan);
      }
      if (choices.some(choice => choice.type !== Action.Pass)) this.choices.set(other, choices);
    }
    if (!this.choices.size) this.resolveOffer();
  }

  /** 应答齐备才裁决。按座次遍历确保提交先后不会改变抢胡和吃碰优先级。 */
  resolveOffer() {
    const { seat, tile, type } = this.offer;
    const order = [...this.choices.keys()];
    const winners = order.filter(other => this.answers.get(other).type === Action.Win)
      .map(other => this.win(other, seat, tile));
    const source = this.players[seat];
    if (this.riichi && type === Action.Discard && source.readyDiscard === source.discardHistory.length - 1) {
      if (winners.length) this.riichi.cancelDeclaration(seat);
      else this.settlement.deposit(seat);
    }
    if (winners.length) {
      if (this.rules.winPolicy === MahjongWinPolicy.HighestFan) winners.sort((a, b) => b.fan - a.fan);
      if (type === Action.AddedKong) {
        this.players[seat].hand = withoutTile(this.players[seat].hand, tile);
        this.recordDiscard(seat, tile);
      }
      this.acceptWins(this.rules.winPolicy === MahjongWinPolicy.Multiple ? winners : winners.slice(0, 1));
      return;
    }
    this.riichi?.passCompletedHands();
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
    this.beginDraw(this.nextActive(seat));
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
    else {
      this.beginTurn(seat, null, choice.type);
      if (this.riichi) this.turn.forbidden = forbiddenDiscards(choice, tile);
    }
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

  /** 连杠起点只附在本次杠摸的回合上，普通摸牌或吃碰即中断。 */
  completeKong(seat, type, fromSeat, tile, tiles = Array(KONG_SIZE).fill(tile)) {
    const consecutive = this.turn.seat === seat && this.turn.source === MahjongTurnSource.Kong;
    if (consecutive) this.players[seat].history.consecutiveKong = true;
    const start = consecutive ? this.turn.kongStart : this.settlement.kongRecords.length;
    if (type !== Action.SingleKong) this.settlement.payKong(seat, type, fromSeat, tiles);
    this.beginDraw(seat, type);
    if (this.turn) this.turn.kongStart = start;
  }

  /** 使用真实的摸打/杠上下文计算每名赢家的最佳番型与得分。 */
  win(seat, fromSeat, winningTile, confirmed = true) {
    const player = this.players[seat];
    const selfDraw = fromSeat === null;
    const context = {
      ...this.riichi?.context(seat, selfDraw, confirmed), indicatorTile: this.wall.indicatorTile,
      discardedWilds: this.wildTile == null ? 0 : player.discardHistory.filter(tile => tile === this.wildTile).length,
      ...player.history, winningTile, selfDraw, declaredReady: player.waits !== null, missingSuit: player.missingSuit,
      robKong: this.offer?.type === Action.AddedKong, afterKong: this.turn.source === MahjongTurnSource.Kong,
      lastDraw: selfDraw && (this.selfDrawOnly || ((this.turn.source === null || this.rules.kongDrawFromFront) && this.wall.liveCount === 0)),
      lastDiscard: !selfDraw && this.offer?.type === Action.Discard && this.wall.liveCount === 0,
      heavenlyWin: this.beforeFirstDiscard && this.turn.source === null && selfDraw,
    };
    const hand = selfDraw ? player.hand : [...player.hand, winningTile];
    const score = scoreWin(hand, player.melds, this.rules, this.wildTile, context);
    if (!score) return null;
    return {
      seat, fromSeat, winningTile, robKong: context.robKong,
      ...(context.uraIndicators ? { uraIndicators: context.uraIndicators } : {}),
      hand: [...hand], melds: player.melds.map(meld => ({ ...meld, tiles: [...meld.tiles] })), ...score,
    };
  }

  /** 多响按座次同时结算。继续行牌时从本次最后一名赢家之后的在场者开始。 */
  acceptWins(wins) {
    this.settlement.payWins(wins, this.turn.kongStart, this.players, this.wildTile, this.wall.indicatorTile);
    if (!this.rules.continueAfterWin || this.settlement.wins.length >= SEAT_COUNT - 1) {
      this.finish(false);
      return;
    }
    this.beforeFirstDiscard = false;
    this.offer = null;
    this.answers.clear();
    this.beginDraw(this.nextActive(wins.at(-1).seat));
  }

  /** 结算各次胡分、杠分和可选的流局查牌，停止向各座位提供操作。 */
  finish(exhausted) {
    this.result = this.settlement.finish(this.players, this.wildTile, exhausted);
    this.phase = MahjongPhase.RoundEnded;
    this.turn = null;
    this.offer = null;
    this.choices.clear();
    this.answers.clear();
  }
}
