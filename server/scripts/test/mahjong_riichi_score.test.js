import test from 'node:test';
import assert from 'node:assert/strict';
import { MahjongGroupType, MahjongHandKind } from '../../resources/scripts/common/games/mahjong/mahjong_constants.js';
import { RIICHI_FAN_NAMES, scoreRiichi } from '../../resources/scripts/common/games/mahjong/mahjong_riichi_score.js';

const sequence = (...tiles) => ({ type: MahjongGroupType.Sequence, tiles });
const triplet = (...tiles) => ({ type: MahjongGroupType.Triplet, tiles });
const standard = (groups, pair) => ({
  kind: MahjongHandKind.Standard,
  pair,
  groups,
  tiles: [...groups.flatMap(group => group.tiles), pair, pair].sort((a, b) => a - b),
});
const pairs = tiles => ({ kind: MahjongHandKind.SevenPairs, pair: null, groups: [], tiles: tiles.slice().sort((a, b) => a - b) });
const has = (result, id) => result?.patterns.some(pattern => pattern.id === id);

test('exports a namespaced Chinese label for every Japanese yaku and dora pattern', () => {
  assert.ok(Object.keys(RIICHI_FAN_NAMES).every(id => id.startsWith('jp')));
  assert.equal(RIICHI_FAN_NAMES.jpDaisangen, '大三元');
  assert.equal(RIICHI_FAN_NAMES.jpDaisuushii, '大四喜');
  assert.equal(RIICHI_FAN_NAMES.jpSuukantsu, '四杠子');
});

test('scores pinfu, riichi and menzen tsumo with WRC fu and base points', () => {
  const groups = [sequence(0, 1, 2), sequence(9, 10, 11), sequence(18, 19, 20), sequence(3, 4, 5)];
  const shape = standard(groups, 7);
  const tsumo = scoreRiichi(shape.tiles, [], [shape], { winningTile: 5, selfDraw: true, declaredReady: true });
  assert.equal(tsumo.fan, 5);
  assert.equal(tsumo.fu, 20);
  assert.equal(tsumo.basePoints, 2000);
  assert.ok(has(tsumo, 'jpPinfu') && has(tsumo, 'jpRiichi') && has(tsumo, 'jpMenzenTsumo')
    && has(tsumo, 'jpSanshokuDoujun'));

  const ron = scoreRiichi(shape.tiles, [], [shape], { winningTile: 5, declaredReady: true });
  assert.equal(ron.fan, 4);
  assert.equal(ron.fu, 30);
  assert.equal(ron.basePoints, 2000);
});

test('double riichi replaces riichi and open tanyao and value honours are counted correctly', () => {
  const groups = [sequence(1, 2, 3), sequence(4, 5, 6), sequence(10, 11, 12)];
  const melds = [{ type: 'peng', tiles: [13, 13, 13] }];
  const shape = standard(groups, 14);
  const open = scoreRiichi(shape.tiles, melds, [shape], { winningTile: 14, selfDraw: true, doubleRiichi: true });
  assert.ok(has(open, 'jpTanyao'));
  assert.ok(!has(open, 'jpDoubleRiichi'));
  assert.equal(open.fan, 1);

  const closedShape = standard([triplet(27, 27, 27), sequence(0, 1, 2), sequence(9, 10, 11), sequence(18, 19, 20)], 25);
  const value = scoreRiichi(closedShape.tiles, [], [closedShape], {
    winningTile: 25, doubleRiichi: true, seatWind: 27,
  });
  assert.ok(has(value, 'jpDoubleRiichi'));
  assert.ok(!has(value, 'jpRiichi'));
  assert.equal(value.patterns.find(pattern => pattern.id === 'jpYakuhai').fan, 2);
});

test('seven pairs is always 25 fu and dora alone cannot make a winning hand', () => {
  const tiles = [0, 0, 1, 1, 2, 2, 9, 9, 10, 10, 11, 11, 18, 18];
  const result = scoreRiichi(tiles, [], [pairs(tiles)], { winningTile: 18 });
  assert.ok(result);
  assert.equal(result.fu, 25);
  assert.equal(result.fan, 2);
  assert.equal(result.basePoints, 400);

  const noYaku = standard([sequence(0, 1, 2), sequence(3, 4, 5), sequence(12, 13, 14), sequence(22, 23, 24)], 19);
  assert.equal(scoreRiichi(noYaku.tiles, [], [noYaku], { winningTile: 19, doraTiles: [1] }), null);
  const renhou = scoreRiichi(noYaku.tiles, [], [noYaku], { winningTile: 19, renhou: true, doraTiles: [1] });
  assert.ok(has(renhou, 'jpRenhou'));
  assert.equal(renhou.patterns.length, 1);
  assert.equal(renhou.basePoints, 2000);
});

test('dora count includes melds, ura requires riichi, and kiriage reaches mangan', () => {
  const groups = [sequence(1, 2, 3), sequence(4, 5, 6), sequence(10, 11, 12)];
  const melds = [{ type: 'peng', tiles: [13, 13, 13] }];
  const shape = standard(groups, 14);
  const noReady = scoreRiichi(shape.tiles, melds, [shape], { winningTile: 14, doraTiles: [13], uraDoraTiles: [14] });
  assert.equal(noReady.patterns.find(pattern => pattern.id === 'jpDora').fan, 3);
  assert.ok(!has(noReady, 'jpUraDora'));

  const pinfuHand = standard([sequence(0, 1, 2), sequence(10, 11, 12), sequence(20, 21, 22), sequence(3, 4, 5)], 7);
  const kiriage = scoreRiichi(pinfuHand.tiles, [], [pinfuHand], {
    winningTile: 5, declaredReady: true, doraTiles: [0], uraDoraTiles: [1],
  });
  assert.equal(kiriage.fan, 4);
  assert.equal(kiriage.fu, 30);
  assert.equal(kiriage.basePoints, 2000);
});

test('scores common sequence and terminal yaku with open reductions', () => {
  const groups = [sequence(0, 1, 2), sequence(6, 7, 8), sequence(18, 19, 20)];
  const melds = [{ type: 'chi', tiles: [3, 4, 5] }];
  const shape = standard(groups, 8);
  const result = scoreRiichi(shape.tiles, melds, [shape], { winningTile: 8 });
  assert.ok(has(result, 'jpIttsuu'));
  assert.equal(result.patterns.find(pattern => pattern.id === 'jpIttsuu').fan, 1);

  const junchanShape = standard(groups, 8);
  const junchan = scoreRiichi(junchanShape.tiles, [{ type: 'chi', tiles: [24, 25, 26] }], [junchanShape], {
    winningTile: 8,
  });
  assert.ok(has(junchan, 'jpJunchan'));
  assert.equal(junchan.patterns.find(pattern => pattern.id === 'jpJunchan').fan, 2);
});

test('scores event yaku independently and suppresses haitei when winning after a quad', () => {
  const shape = standard([sequence(0, 1, 2), sequence(9, 10, 11), sequence(18, 19, 20), sequence(3, 4, 5)], 7);
  const rinshan = scoreRiichi(shape.tiles, [], [shape], {
    winningTile: 5, selfDraw: true, doubleRiichi: true, ippatsu: true, afterKong: true, lastDraw: true,
  });
  assert.ok(has(rinshan, 'jpDoubleRiichi'));
  assert.ok(!has(rinshan, 'jpRiichi'));
  assert.ok(!has(rinshan, 'jpIppatsu') && has(rinshan, 'jpRinshan'));
  assert.ok(!has(rinshan, 'jpHaitei'));

  const unbroken = scoreRiichi(shape.tiles, [], [shape], {
    winningTile: 5, selfDraw: true, doubleRiichi: true, ippatsu: true,
  });
  assert.ok(has(unbroken, 'jpIppatsu'));

  const houtei = scoreRiichi(shape.tiles, [], [shape], { winningTile: 5, lastDiscard: true });
  assert.ok(has(houtei, 'jpHoutei'));
});

test('scores little dragons, honroutou and open/closed flush han values', () => {
  const dragons = standard([
    triplet(31, 31, 31), triplet(32, 32, 32), sequence(0, 1, 2), sequence(9, 10, 11),
  ], 33);
  const shousangen = scoreRiichi(dragons.tiles, [], [dragons], { winningTile: 33 });
  assert.ok(has(shousangen, 'jpShousangen'));
  assert.equal(shousangen.patterns.find(pattern => pattern.id === 'jpYakuhai').fan, 2);

  const honroutouTiles = [0, 0, 8, 8, 9, 9, 17, 17, 18, 18, 26, 26, 27, 27];
  const honroutou = scoreRiichi(honroutouTiles, [], [pairs(honroutouTiles)], { winningTile: 27 });
  assert.ok(has(honroutou, 'jpHonroutou'));
  assert.equal(honroutou.patterns.find(pattern => pattern.id === 'jpChiitoitsu').fan, 2);

  const halfFlush = standard([triplet(0, 0, 0), sequence(1, 2, 3), sequence(4, 5, 6), sequence(27, 27, 27)], 28);
  const halfResult = scoreRiichi(halfFlush.tiles, [], [halfFlush], { winningTile: 28 });
  assert.equal(halfResult.patterns.find(pattern => pattern.id === 'jpHonitsu').fan, 3);
});

test('recognizes concealed triplets and scores WRC yakuman stacking', () => {
  const shape = standard([
    triplet(0, 0, 0), triplet(9, 9, 9), triplet(18, 18, 18), sequence(1, 2, 3),
  ], 27);
  const result = scoreRiichi(shape.tiles, [{ type: 'chi', tiles: [4, 5, 6] }], [shape], {
    winningTile: 27,
  });
  assert.ok(has(result, 'jpSanankou'));

  const dragons = standard([
    triplet(31, 31, 31), triplet(32, 32, 32), triplet(33, 33, 33), triplet(27, 27, 27),
  ], 28);
  const yakuman = scoreRiichi(dragons.tiles, [], [dragons], { winningTile: 28 });
  assert.equal(yakuman.yakuman, 3);
  assert.equal(yakuman.basePoints, 24000);
  assert.ok(has(yakuman, 'jpDaisangen') && has(yakuman, 'jpTsuuiisou') && has(yakuman, 'jpSuuankou'));
});

test('finds kokushi, nine gates and WRC single yakuman values', () => {
  const orphans = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33, 0];
  const kokushi = scoreRiichi(orphans, [], [{ kind: MahjongHandKind.ThirteenOrphans, pair: null, groups: [], tiles: orphans }], {
    winningTile: 0,
  });
  assert.equal(kokushi.yakuman, 1);
  assert.equal(kokushi.basePoints, 8000);
  assert.ok(has(kokushi, 'jpKokushi'));

  const chuurenShape = standard([
    triplet(0, 0, 0), sequence(0, 1, 2), sequence(3, 4, 5), sequence(6, 7, 8),
  ], 8);
  const chuurenTiles = chuurenShape.tiles;
  const chuuren = scoreRiichi(chuurenTiles, [], [chuurenShape], { winningTile: 8 });
  assert.ok(has(chuuren, 'jpChuuren'));
  assert.equal(chuuren.basePoints, 8000);
});

test('recognizes four winds, four quads, all green and heavenly blessings', () => {
  const winds = standard([
    triplet(27, 27, 27), triplet(28, 28, 28), triplet(29, 29, 29), sequence(0, 1, 2),
  ], 30);
  const littleWinds = scoreRiichi(winds.tiles, [], [winds], { winningTile: 30 });
  assert.ok(has(littleWinds, 'jpShousuushii'));
  assert.equal(littleWinds.yakuman, 1);

  const bigWinds = standard([
    triplet(27, 27, 27), triplet(28, 28, 28), triplet(29, 29, 29), triplet(30, 30, 30),
  ], 27);
  const windYakuman = scoreRiichi(bigWinds.tiles, [], [bigWinds], { winningTile: 27 });
  assert.ok(has(windYakuman, 'jpDaisuushii'));

  const quadMelds = [0, 9, 18, 27].map(face => ({ type: 'concealedKong', tiles: [face, face, face, face] }));
  const quadShape = { kind: MahjongHandKind.Standard, pair: 31, groups: [], tiles: [31, 31] };
  const fourQuads = scoreRiichi(quadShape.tiles, quadMelds, [quadShape], { winningTile: 31 });
  assert.ok(has(fourQuads, 'jpSuukantsu'));

  const green = standard([
    triplet(10, 10, 10), triplet(11, 11, 11), triplet(12, 12, 12), triplet(32, 32, 32),
  ], 16);
  assert.ok(has(scoreRiichi(green.tiles, [], [green], { winningTile: 16 }), 'jpRyuuiisou'));

  const blessing = standard([sequence(0, 1, 2), sequence(9, 10, 11), sequence(18, 19, 20), sequence(3, 4, 5)], 7);
  const tenhou = scoreRiichi(blessing.tiles, [], [blessing], { winningTile: 5, selfDraw: true, heavenlyWin: true, seatWind: 27 });
  const chiihou = scoreRiichi(blessing.tiles, [], [blessing], { winningTile: 5, selfDraw: true, earthlyWin: true, seatWind: 28 });
  assert.ok(has(tenhou, 'jpTenhou'));
  assert.ok(has(chiihou, 'jpChiihou'));
});

test('renhou is a non-stacking mangan alternative and best decomposition wins', () => {
  const groups = [sequence(0, 1, 2), sequence(9, 10, 11), sequence(18, 19, 20), sequence(3, 4, 5)];
  const shape = standard(groups, 7);
  const renhou = scoreRiichi(shape.tiles, [], [shape], { winningTile: 5, renhou: true });
  assert.ok(has(renhou, 'jpRenhou'));
  assert.equal(renhou.basePoints, 2000);

  const ambiguousTiles = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7];
  const sevenPairs = pairs(ambiguousTiles);
  const standardShape = standard([
    sequence(1, 2, 3), sequence(1, 2, 3), sequence(4, 5, 6), sequence(4, 5, 6),
  ], 7);
  const best = scoreRiichi(ambiguousTiles, [], [sevenPairs, standardShape], { winningTile: 7 });
  assert.equal(best.shape, standardShape);
});
