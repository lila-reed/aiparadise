import assert from 'node:assert/strict';
import test from 'node:test';
import { findWaits, findWinningHands, isWinningHand } from '../../resources/scripts/common/games/mahjong/mahjong_hand.js';

const baseRules = {
  includeHonors: true,
  includeFlowers: false,
  datongHonors: false,
  fan: { sevenPairs: 4, thirteenOrphans: 4 },
};

function hand(...tiles) {
  return tiles;
}

test('拆解标准胡型并保留所有可计番结构', () => {
  const cards = hand(0, 1, 2, 0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27);
  const results = findWinningHands(cards, [], baseRules);
  assert.ok(results.length >= 1);
  assert.ok(results.every((result) => result.kind === 'standard'));
  assert.ok(results.some((result) => result.pair === 27 && result.groups.length === 4));
  assert.equal(results[0].tiles.length, 14);
  assert.equal(isWinningHand(cards, [], baseRules), true);
});

test('七对与十三幺由规则番值开关控制', () => {
  const sevenPairs = hand(0, 0, 1, 1, 2, 2, 9, 9, 10, 10, 18, 18, 27, 27);
  assert.ok(findWinningHands(sevenPairs, [], baseRules).some((result) => result.kind === 'sevenPairs'));
  assert.ok(!findWinningHands(sevenPairs, [], { ...baseRules, fan: { sevenPairs: 0 } })
    .some((result) => result.kind === 'sevenPairs'));

  const sevenPairsWithTwoWilds = hand(0, 0, 1, 1, 2, 2, 9, 9, 10, 10, 18, 18, 33, 33);
  assert.ok(findWinningHands(sevenPairsWithTwoWilds, [], baseRules, 33)
    .some((result) => result.kind === 'sevenPairs' && result.tiles.includes(4)));

  const thirteenOrphans = hand(0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33, 0);
  assert.ok(findWinningHands(thirteenOrphans, [], baseRules)
    .some((result) => result.kind === 'thirteenOrphans' && result.tiles.length === 14));

  const arbitraryThirteenth = hand(0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33, 4);
  assert.ok(findWinningHands(arbitraryThirteenth, [], baseRules)
    .some((result) => result.kind === 'thirteenOrphans' && result.tiles.includes(4)));
});

test('宝牌可代替任意牌，包括字牌将与特殊胡型', () => {
  const cards = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 5, 33, 33);
  const results = findWinningHands(cards, [], baseRules, 33);
  assert.ok(results.some((result) => result.kind === 'standard' && result.pair === 33));
  assert.equal(isWinningHand(cards, [], baseRules, 33), true);

  const orphanWithMissingAndAny = hand(0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 33, 33, 33);
  assert.ok(findWinningHands(orphanWithMissingAndAny, [], baseRules, 33)
    .some((result) => result.kind === 'thirteenOrphans' && result.tiles.includes(4)));
});

test('鸣牌固定占组且不参与拆牌，杠牌按一组、花牌不占组', () => {
  const melds = [
    { type: 'exposedKong', tiles: [6, 6, 6, 6] },
    { type: 'flower', tiles: [34] },
  ];
  const cards = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27);
  const result = findWinningHands(cards, melds, { ...baseRules, includeFlowers: true });
  assert.ok(result.some((item) => item.kind === 'standard'));
  assert.equal(result[0].groups.length, 3);
  assert.ok(!result[0].tiles.includes(6));
  assert.ok(!result[0].tiles.includes(34));
});

test('拒绝超过四张的牌及不完整或非法固定鸣牌', () => {
  assert.deepEqual(findWinningHands(hand(0, 0, 0, 0, 0, 1, 2, 9, 10, 11, 18, 19, 20, 27), [], baseRules), []);
  assert.deepEqual(findWinningHands(hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27), [
    { type: 'peng', tiles: [27, 27, 27] },
  ], baseRules), []);
});

test('大同无亮字时禁止字作将，碰字不能冒充亮字', () => {
  const cards = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 5, 27, 27);
  const rules = { ...baseRules, datongHonors: true };
  assert.equal(isWinningHand(cards, [], baseRules), true);
  assert.deepEqual(findWinningHands(cards, [], rules), []);
  const peng = [{ type: 'peng', tiles: [27, 27, 27] }];
  const pairedHonor = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 28, 28);
  assert.deepEqual(findWinningHands(pairedHonor, peng, rules), []);
  const bright = [{ type: 'honorBank', tiles: [27, 28, 29], slots: 1 }];
  const withBright = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27);
  assert.ok(findWinningHands(withBright, bright, rules).some((result) => result.pair === 27));
});

test('三张宝牌可独立组成任意顺或刻，相同面子集合只列一次', () => {
  const cards = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 28, 28, 33, 33, 33);
  const shapes = findWinningHands(cards, [], baseRules, 33);
  assert.ok(shapes.some(s => s.groups.some(g => g.type === 'triplet' && g.tiles[0] === 32)));
  assert.ok(shapes.some(s => s.groups.some(g => g.type === 'sequence' && g.tiles[0] === 23)));
  assert.equal(new Set(shapes.map(s => JSON.stringify(s))).size, shapes.length);
});

test('听口用快速存在性判断，包含亮字后的字牌炮胡口', () => {
  const cards = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 27);
  const melds = [{ type: 'honorBank', tiles: [30, 31, 32], slots: 1 }];
  const rules = { ...baseRules, datongHonors: true };
  const waits = findWaits(cards, melds, rules);
  assert.ok(waits.includes(27));
  assert.deepEqual(waits, waits.slice().sort((left, right) => left - right));
  for (const tile of waits) assert.equal(isWinningHand(cards.concat(tile), melds, rules), true);
});

test('宝牌指示牌占掉一张时不会把第4张指示牌列为听口', () => {
  const cards = hand(0, 1, 2, 9, 10, 11, 18, 19, 20, 33, 33, 33, 27);
  const waits = findWaits(cards, [], { ...baseRules, useWildTile: true }, 33);
  assert.ok(!waits.includes(33));
});

test('听口快速存在判断与完整拆解在固定种子手牌上保持一致', () => {
  let seed = 0x51a7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let sample = 0; sample < 12; sample += 1) {
    const cards = [];
    const counts = new Array(34).fill(0);
    while (cards.length < 13) {
      const tile = Math.floor(random() * 34);
      if (counts[tile] === 4) continue;
      counts[tile] += 1;
      cards.push(tile);
    }
    const waits = findWaits(cards, [], baseRules);
    for (let tile = 0; tile < 34; tile += 1) {
      const fast = isWinningHand(cards.concat(tile), [], baseRules);
      assert.equal(waits.includes(tile), fast);
      if (fast) assert.equal(findWinningHands(cards.concat(tile), [], baseRules).length > 0, true);
    }
  }
});
