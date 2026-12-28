import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreWin, settleKong, settleWins, winBaseScore } from '../../resources/scripts/common/games/mahjong/mahjong_score.js';
import { createMahjongRules } from '../../resources/scripts/common/games/mahjong/mahjong_rules.js';

const plainRules = overrides => createMahjongRules('basic', overrides);

test('flat base scoring keeps the fixed fan and supports the self-draw bonus', () => {
  const rules = plainRules({ baseScoreMultiplier: 3, selfDrawBonus: 1 });
  assert.equal(winBaseScore(0, false, rules), 0);
  assert.equal(winBaseScore(2, false, rules), 6);
  assert.equal(winBaseScore(2, true, rules), 9);
  assert.equal(winBaseScore(6, true, { ...rules, fanLimit: 3 }), 12);
});

test('doubling scoring gives a zero-fan win one base unit and adds the self-draw bonus', () => {
  const rules = plainRules({ doublePerFan: true, baseScoreMultiplier: 1, selfDrawBonus: 1 });
  assert.equal(winBaseScore(0, false, rules), 1);
  assert.equal(winBaseScore(0, true, rules), 2);
  assert.equal(winBaseScore(3, false, rules), 8);
});

test('a flat hand has zero raw fan and omits fixed base fan only in doubling mode', () => {
  const fan = Object.fromEntries(Object.keys(createMahjongRules().fan).map(id => [id, 0]));
  const rules = plainRules({ doublePerFan: true, baseScoreMultiplier: 1, fan });
  const hand = [0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 5, 27, 27];
  const result = scoreWin(hand, [], rules);
  assert.equal(result.fan, 0);
  assert.ok(!result.patterns.some(item => item.id === 'baseFan'));
  assert.equal(winBaseScore(result.fan, false, rules), 1);
});

test('fan cap applies before exponential scoring', () => {
  const rules = plainRules({ doublePerFan: true, fanLimit: 3, baseScoreMultiplier: 2 });
  assert.equal(winBaseScore(9, false, rules), 16);
  assert.equal(winBaseScore(2, false, { ...rules, fanLimit: 0 }), 8);
});

test('counts roots from four identical tiles, including a kong and a seven-pairs quad', () => {
  const rules = plainRules({ fan: { root: 2 } });
  const kong = { type: 'exposedKong', tiles: [0, 0, 0, 0] };
  const withKong = scoreWin([1, 2, 3, 9, 10, 11, 18, 19, 20, 27, 27], [kong], rules);
  assert.equal(withKong.patterns.find(item => item.id === 'root')?.fan, 2);

  const sevenPairs = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5];
  const result = scoreWin(sevenPairs, [], rules);
  assert.equal(result.patterns.find(item => item.id === 'root')?.fan, 2);

  const wildRules = createMahjongRules('basic', { useWildTile: true, fan: { root: 2 } });
  const wild = scoreWin([0, 0, 0, 33, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5], [], wildRules, 33);
  assert.ok(!wild.patterns.some(item => item.id === 'root'));
});

test('golden hook stacks with all pungs when only the pair remains in hand', () => {
  const rules = plainRules({ fan: { goldenHook: 5, allPungs: 2 } });
  const melds = [
    { type: 'peng', tiles: [0, 0, 0] },
    { type: 'exposedKong', tiles: [9, 9, 9, 9] },
    { type: 'concealedKong', tiles: [18, 18, 18, 18] },
    { type: 'addedKong', tiles: [27, 27, 27, 27] },
  ];
  const result = scoreWin([31, 31], melds, rules);
  assert.equal(result.patterns.find(item => item.id === 'goldenHook')?.fan, 5);
  assert.equal(result.patterns.find(item => item.id === 'allPungs')?.fan, 2);
});

test('last-tile discard is recorded independently of last-tile draw', () => {
  const rules = plainRules({ fan: { lastTileDraw: 4, lastTileDiscard: 6 } });
  const hand = [0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 5, 27, 27];
  const draw = scoreWin(hand, [], rules, null, { lastDraw: true, selfDraw: true });
  const discard = scoreWin(hand, [], rules, null, { lastDiscard: true, selfDraw: false });
  assert.ok(draw.patterns.some(item => item.id === 'lastTileDraw'));
  assert.ok(!draw.patterns.some(item => item.id === 'lastTileDiscard'));
  assert.ok(!discard.patterns.some(item => item.id === 'lastTileDraw'));
  assert.ok(discard.patterns.some(item => item.id === 'lastTileDiscard'));
});

test('multi-winner settlement excludes seats already paid in an earlier win wave', () => {
  const rules = plainRules({
    baseScoreMultiplier: 1,
    dealerBonus: false,
    discardSourceLossMultiplier: 1,
    discardOtherLossMultiplier: 0,
  });
  assert.deepEqual(settleWins([
    { seat: 0, fromSeat: 3, fan: 1 },
    { seat: 2, fromSeat: 3, fan: 1 },
  ], 0, 0, rules, [1]), [1, 0, 1, -2]);
});

test('kong settlement skips previously winning seats as payers', () => {
  const rules = plainRules({
    kongPayments: {
      ...createMahjongRules().kongPayments,
      concealedKong: { amount: 2, payer: 'all', dealerDouble: false },
    },
  });
  assert.deepEqual(settleKong(0, 'concealedKong', null, 3, rules, [1]), [4, 0, -2, -2]);
});

test('existing fixed-fan scoring remains linear and conserves payment totals', () => {
  const rules = createMahjongRules('basic', { baseScoreMultiplier: 2, dealerBonus: false });
  const result = settleWins([{ seat: 1, fromSeat: 2, fan: 3 }], 0, 0, rules);
  assert.equal(result.reduce((sum, score) => sum + score, 0), 0);
  assert.equal(result[1], 6);
});
