import { PokerGameOutput } from "../poker_game_ports.js";

/**
 * @typedef {object} HuolongDecisionSink
 * @property {() => void} drawCard 摸取一张牌。
 * @property {() => void} declareTrump 亮出所需的大王。
 * @property {(cardIds: string[]) => void} returnBottomCards 庄家扣牌。
 * @property {(cardIds: string[]) => void} plantJokers 非庄家栽王，空数组表示跳过。
 * @property {(cardIds: string[]) => void} takeBottomCards 选择可任选的同点副牌。
 * @property {(cardIds: string[]) => void} playCards 行牌。
 */

/**
 * 绑定某个座位可以提交的攉龙操作。
 * @extends {PokerGameOutput<HuolongDecisionSink>}
 */
export class HuolongGameOutput extends PokerGameOutput {
  /** 摸取分给自己的下一张牌。 */
  drawCard() {
    this._submit("drawCard");
  }

  /** 亮出比上次定主多一张的大王。 */
  declareTrump() {
    this._submit("declareTrump");
  }

  /** @param {string[]} cardIds 庄家扣回的实体牌。 */
  returnBottomCards(cardIds) {
    this._submit("returnBottomCards", cardIds);
  }

  /** @param {string[]} cardIds 要栽的王，空数组表示跳过。 */
  plantJokers(cardIds) {
    this._submit("plantJokers", cardIds);
  }

  /** @param {string[]} cardIds 只提交需从可选范围内选择的牌。 */
  takeBottomCards(cardIds) {
    this._submit("takeBottomCards", cardIds);
  }

  /** @param {string[]} cardIds 要打出的实体牌。 */
  playCards(cardIds) {
    this._submit("playCards", cardIds);
  }
}
