import assert from 'node:assert/strict';
import test from 'node:test';
import { findWaits, findWinningHands, isJiangTile, isOpenMeld, isWinningHand } from '../../resources/scripts/common/games/mahjong/mahjong_hand.js';
import { MahjongAction, MahjongHandKind, MahjongSpecialMeld } from '../../resources/scripts/common/games/mahjong/mahjong_constants.js';
import { createMahjongRules } from '../../resources/scripts/common/games/mahjong/mahjong_rules.js';

const standard = [0, 1, 2, 0, 1, 2, 9, 10, 11, 9, 10, 11, 27, 27];

test('riichi requires distinct seven pairs and exactly the thirteen orphan kinds', () => {
  const riichi = createMahjongRules('riichi');
  const repeatedQuadPairs = [0, 0, 0, 0, 1, 1, 2, 2, 9, 9, 10, 10, 27, 27];
  assert.equal(isWinningHand(repeatedQuadPairs, [], { ...riichi, strictOrphans: false }), false);
  assert.ok(!findWinningHands(repeatedQuadPairs, [], riichi).some(shape => shape.kind === MahjongHandKind.SevenPairs));

  const looseThirteen = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33, 4];
  assert.equal(isWinningHand(looseThirteen, [], { ...riichi, strictOrphans: false }), true);
  assert.equal(isWinningHand(looseThirteen, [], riichi), false);
  const wildcardDuplicate = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33, 4];
  const strictShapes = findWinningHands(wildcardDuplicate, [], riichi, 4);
  assert.ok(strictShapes.some(shape => shape.kind === MahjongHandKind.ThirteenOrphans));
  assert.ok(strictShapes.filter(shape => shape.kind === MahjongHandKind.ThirteenOrphans)
    .every(shape => shape.tiles.every(tile => [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33].includes(tile))));
});

test('wuhan rules require an open meld and a 258 pair except for the listed big shapes', () => {
  const wuhan = createMahjongRules('wuhan');
  const closed258 = [0, 1, 2, 0, 1, 2, 9, 10, 11, 9, 10, 11, 1, 1];
  assert.equal(isWinningHand(closed258, [], wuhan), false);
  const openMelds = [{ type: MahjongAction.Peng, tiles: [27, 27, 27] }];
  const open258 = [0, 1, 2, 9, 10, 11, 18, 19, 20, 4, 4];
  assert.equal(isWinningHand(open258, openMelds, wuhan), true);
  assert.equal(isOpenMeld(openMelds[0]), true);
  assert.equal(isJiangTile(1), true);
  assert.equal(isJiangTile(0), false);

  const exposedChi = [{ type: MahjongAction.Chi, tiles: [6, 7, 8] }];
  const threeSets = [0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0];
  assert.equal(isWinningHand(threeSets, exposedChi, wuhan), true);
  const closedBigPungs = [0, 0, 0, 9, 9, 9, 18, 18, 18, 27, 27, 27, 29, 29];
  assert.equal(isWinningHand(closedBigPungs, [], { ...wuhan, requireOpen: false, requireAllSuits: false }), true);
});

test('wuhan loose jiang permits a nonstandard hand and returns only the concealed tile faces', () => {
  const wuhan = createMahjongRules('wuhan');
  const exposedPung = [{ type: MahjongAction.Peng, tiles: [1, 1, 1] }];
  const hand = [1, 4, 4, 7, 7, 10, 10, 13, 13, 16, 33];
  const shapes = findWinningHands(hand, exposedPung, wuhan, 33);
  const loose = shapes.find(shape => shape.kind === MahjongHandKind.LooseJiang);
  assert.ok(loose);
  assert.equal(loose.tiles.length, hand.length);
  assert.ok(loose.tiles.every(tile => isJiangTile(tile)));
});

test('small-win joker cap is bypassed only by a big win context', () => {
  const rules = { ...createMahjongRules(), maxWildForSmallWin: 1 };
  const twoWilds = [0, 1, 2, 0, 1, 2, 9, 10, 11, 9, 10, 11, 33, 33];
  assert.equal(isWinningHand(twoWilds, [], rules, 33), false);
  assert.equal(isWinningHand(twoWilds, [], rules, 33, null, { afterKong: true, selfDraw: true }), true);
  assert.equal(isWinningHand(twoWilds, [], rules, 33, null, { afterKong: true, selfDraw: false }), false);
  assert.equal(isWinningHand(twoWilds, [], rules, 33, null, { lastDraw: true, selfDraw: true }), true);
  assert.equal(isWinningHand(twoWilds, [], rules, 33, null, { robKong: true, selfDraw: false }), true);
});

test('wuhan can scan waits with four physical jokers without expanding every joker assignment', () => {
  const wuhan = createMahjongRules('wuhan');
  const melds = [{ type: MahjongAction.Peng, tiles: [1, 1, 1] }];
  const hand = [33, 33, 33, 1, 4, 7, 10, 13, 16, 19];
  const waits = findWaits(hand, melds, wuhan, 33);
  assert.ok(waits.length > 0);
  assert.ok(waits.every(Number.isInteger));
});

test('dongbei requires all three suits, an edge or honor, and a pung', () => {
  const dongbei = createMahjongRules('dongbei');
  const hand = [9, 10, 11, 18, 19, 20, 21, 22, 23, 31, 31];
  const openPung = [{ type: MahjongAction.Peng, tiles: [0, 0, 0] }];
  assert.equal(isWinningHand(hand, openPung, dongbei), true);
  const openChi = [{ type: MahjongAction.Chi, tiles: [0, 1, 2] }];
  const noPung = [9, 10, 11, 18, 19, 20, 21, 22, 23, 27, 27];
  assert.equal(isWinningHand(noPung, openChi, dongbei), false);
  const dragonPair = [9, 10, 11, 18, 19, 20, 21, 22, 23, 31, 31];
  assert.equal(isWinningHand(dragonPair, openChi, dongbei), true);
});

test('special wind and dragon kongs occupy one meld slot, single kong occupies none', () => {
  const rules = { ...createMahjongRules(), requirePung: true };
  const windKong = { type: MahjongSpecialMeld.WindKong, tiles: [27, 28, 29, 30] };
  const afterWind = [0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27];
  assert.equal(isWinningHand(afterWind, [windKong], rules), true);
  const badWindKong = { type: MahjongSpecialMeld.WindKong, tiles: [27, 28, 29] };
  assert.equal(isWinningHand(afterWind, [badWindKong], rules), false);
  const dragonKong = { type: MahjongSpecialMeld.DragonKong, tiles: [31, 32, 33] };
  assert.equal(isWinningHand(afterWind, [dragonKong], rules), true);
  const single = { type: MahjongSpecialMeld.SingleKong, tiles: [31] };
  assert.equal(isWinningHand(standard, [single], { ...rules, requirePung: false }), true);
  assert.equal(isWinningHand(standard, [single], { ...rules, requireOpen: true }), false);
});

test('wild-from-next reserves the indicator face and red center cannot be a wait or joker', () => {
  const successor = { ...createMahjongRules(), useWildTile: true, wildFromNext: true };
  const needsRed = [0, 1, 2, 0, 1, 2, 9, 10, 11, 9, 10, 11, 31];
  assert.ok(findWaits(needsRed, [], successor, 32, null, { indicatorTile: 31 }).includes(31));
  assert.ok(!findWaits(needsRed, [], { ...successor, redCenterKong: true }, 32, null, { indicatorTile: 31 }).includes(31));
  const redAsWild = [0, 1, 2, 0, 1, 2, 9, 10, 11, 9, 10, 11, 31, 31];
  assert.equal(isWinningHand(redAsWild, [], { ...successor, redCenterKong: true }, 31), false);
});

test('waits include the all-caller discard win but not its self-draw shape', () => {
  const rules = { ...createMahjongRules(), maxWildForSmallWin: 0 };
  const melds = [
    { type: MahjongAction.Peng, tiles: [0, 0, 0] },
    { type: MahjongAction.Chi, tiles: [9, 10, 11] },
    { type: MahjongAction.Peng, tiles: [18, 18, 18] },
    { type: MahjongAction.Peng, tiles: [27, 27, 27] },
  ];
  assert.ok(findWaits([33], melds, rules, 33).includes(0));
  assert.equal(isWinningHand([33, 33], melds, rules, 33, null, { selfDraw: false }), true);
  assert.equal(isWinningHand([33, 33], melds, rules, 33, null, { selfDraw: true }), false);
});
