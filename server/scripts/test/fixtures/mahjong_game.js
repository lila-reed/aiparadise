import assert from "node:assert/strict";
import {
  MahjongGame, MahjongAction as A, MahjongPhase as Phase, createMahjongRules, createWall,
} from "../../../resources/scripts/common/games/mahjong/index.js";

/**
 * 按抓牌实际顺序排出指定牌例，其余位置以固定种子填满，保留整副牌的份数。
 * @param {ReturnType<typeof createMahjongRules>} rules
 * @param {{hands?: (number[]|null)[], draws?: number[], tail?: number[], indicator?: number, lastDraw?: number}} [fixture]
 * @returns {number[]} 已验证份数的完整牌墙。
 */
export function arrange(rules, { hands = [], draws = [], tail = [], indicator, lastDraw } = {}) {
  const pool = createWall(rules);
  const wall = Array(pool.length).fill(null);
  function place(index, tile) {
    assert.equal(wall[index], null);
    const pos = pool.indexOf(tile);
    assert.notEqual(pos, -1, `牌例中没有剩余的牌面 ${tile}`);
    pool.splice(pos, 1);
    wall[index] = tile;
  }
  for (const [seat, hand] of hands.entries()) {
    hand?.forEach((tile, i) => place(i < 12 ? Math.floor(i / 4) * 16 + seat * 4 + i % 4 : 48 + seat, tile));
  }
  draws.forEach((tile, i) => place(52 + i + Number(rules.wildFromNext && i > 0), tile));
  tail.forEach((tile, i) => place(wall.length - 1 - i, tile));
  if (indicator !== undefined) place(rules.wildFromNext ? 53 : wall.length - rules.reserveTiles, indicator);
  if (lastDraw !== undefined) place(wall.length - rules.reserveTiles - 1, lastDraw);
  let seed = 983;
  for (let i = pool.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor(seed / 2 ** 32 * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return wall.map(tile => tile ?? pool.pop());
}

/** 创建牌桌并发指定牌。 */
export function deal(variant, fixture, overrides = {}) {
  const game = new MahjongGame({ variant, rules: overrides });
  game.start(arrange(createMahjongRules(variant, overrides), fixture));
  return game;
}

/** 读取指定座位已经验证的选项。 */
export function options(game, seat, type) {
  return game.getState(seat).self.legalActions.filter(action => action.type === type);
}

/** 收集一张牌的应答。倒序提交，验证优先级与通信到达次序无关。 */
export function respond(game, decisions = {}) {
  for (const seat of [3, 2, 1, 0]) {
    if (game.phase === Phase.Response && options(game, seat, A.Pass).length) {
      game.submitAction(seat, decisions[seat] ?? { type: A.Pass });
    }
  }
}

/** 指定座位打掉刚摸的牌，跳过其余座位对此的应答。 */
export function discardDraw(game, seat) {
  const { drawnTile } = game.getState(seat).self;
  game.submitAction(seat, { type: A.Discard, tile: drawnTile });
  respond(game);
}
