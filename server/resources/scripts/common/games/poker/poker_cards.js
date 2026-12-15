/** 标准扑克牌的四种花色，值与牌面资源的文件名前缀一致。 */
export const PokerSuit = Object.freeze({
  Clubs: "clubs",
  Diamonds: "diamonds",
  Hearts: "hearts",
  Spades: "spades",
});

/** 标准点数。这里把 A 编码为 14，具体玩法可以另行定义大小顺序。 */
export const PokerRank = Object.freeze({
  Two: 2,
  Three: 3,
  Four: 4,
  Five: 5,
  Six: 6,
  Seven: 7,
  Eight: 8,
  Nine: 9,
  Ten: 10,
  Jack: 11,
  Queen: 12,
  King: 13,
  Ace: 14,
});

/** 可选的小王和大王标识。 */
export const PokerJoker = Object.freeze({
  Black: "joker_black",
  Red: "joker_red",
});

/** @type {Readonly<Partial<Record<number, string>>>} 人头牌和 A 在文件名中的点数缩写。 */
const FACE_RANK_LABELS = Object.freeze({
  [PokerRank.Jack]: "j",
  [PokerRank.Queen]: "q",
  [PokerRank.King]: "k",
  [PokerRank.Ace]: "a",
});

/**
 * @typedef {object} PokerCard
 * @property {string} id 可直接序列化的牌标识，与牌面图片的文件名主干一致。
 * @property {string|null} suit 花色，大小王为 null。
 * @property {number|null} rank 点数，大小王为 null。
 * @property {string} imageFile 扑克牌图片资源目录中的牌面文件名。
 */

/**
 * 创建一张不可修改的牌面数据。
 * @param {string} id 牌标识。
 * @param {string|null} suit 花色。
 * @param {number|null} rank 点数。
 * @returns {Readonly<PokerCard>} 牌面数据。
 */
function createCard(id, suit, rank) {
  return Object.freeze({ id, suit, rank, imageFile: `${id}.png` });
}

const STANDARD_CARDS = Object.values(PokerSuit).flatMap((suit) =>
  Object.values(PokerRank).map((rank) => {
    const label = FACE_RANK_LABELS[rank] ?? rank;
    return createCard(`${suit}_${label}`, suit, rank);
  })
);
const JOKER_CARDS = Object.values(PokerJoker).map((id) => createCard(id, null, null));
const CARDS_BY_ID = new Map([...STANDARD_CARDS, ...JOKER_CARDS].map((card) => [card.id, card]));

/**
 * 查询牌面数据。
 * @param {string} cardId 牌标识。
 * @returns {Readonly<PokerCard>|null} 已知牌的不可修改数据，未知标识返回 null。
 */
export function getPokerCard(cardId) {
  return CARDS_BY_ID.get(cardId) ?? null;
}

/**
 * 生成一副独立的牌标识数组。
 * @param {boolean} [includeJokers=false] 是否加入大小王。
 * @returns {string[]} 按花色和点数排列的牌。
 */
export function createPokerDeck(includeJokers = false) {
  const cards = includeJokers ? [...STANDARD_CARDS, ...JOKER_CARDS] : STANDARD_CARDS;
  return cards.map((card) => card.id);
}

/** 保留扑克 API，洗牌算法也可直接用于其他牌类游戏。 */
export { randomIndex as getPokerRandomIndex, shuffleDeck as shufflePokerDeck } from "../shared/shuffle.js";

/**
 * 验证一整副牌，按座位逐张发给玩家，并保留剩余的底牌。
 * @param {string[]} deck 完整的牌组，顺序即发牌顺序。
 * @param {number} playerCount 发牌的座位数。
 * @param {number} handSize 每个座位应收到的张数。
 * @param {boolean} [includeJokers=false] 玩法是否使用大小王。
 * @returns {{hands: string[][], remainingCards: string[]}} 手牌和底牌的独立数组。
 */
export function dealPokerHands(deck, playerCount, handSize, includeJokers = false) {
  const expectedCards = createPokerDeck(includeJokers);
  const actualCards = new Set(deck);
  if (deck.length !== expectedCards.length || expectedCards.some((cardId) => !actualCards.has(cardId))) {
    throw new RangeError("发牌必须使用符合当前规则的一整副扑克牌。");
  }
  const dealtCount = playerCount * handSize;
  if (!Number.isInteger(playerCount) || playerCount <= 0 || !Number.isInteger(handSize) || handSize <= 0
    || dealtCount > deck.length) {
    throw new RangeError("座位数或手牌张数无效。");
  }

  /** @type {string[][]} */
  const hands = Array.from({ length: playerCount }, () => []);
  for (let index = 0; index < dealtCount; index += 1) {
    hands[index % playerCount].push(deck[index]);
  }
  return { hands, remainingCards: deck.slice(dealtCount) };
}
