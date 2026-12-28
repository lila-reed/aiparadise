import assert from 'node:assert/strict';
import test from 'node:test';
import { findWaits, findWinningHands, isWinningHand } from '../../resources/scripts/common/games/mahjong/mahjong_hand.js';
import { MahjongAction } from '../../resources/scripts/common/games/mahjong/mahjong_constants.js';
import { createMahjongRules } from '../../resources/scripts/common/games/mahjong/mahjong_rules.js';
import { MAHJONG_SUITS, tileSuit } from '../../resources/scripts/common/games/mahjong/mahjong_tiles.js';
import { responseChoices, turnChoices } from '../../resources/scripts/common/games/mahjong/mahjong_turn.js';
import { getMahjongWaitDetails } from '../../resources/scripts/common/games/mahjong/mahjong_wait_details.js';

const baseRules = createMahjongRules();
const missingSuitRules = createMahjongRules('basic', { requireMissingSuit: true });
const standardHand = [0, 1, 2, 0, 1, 2, 9, 10, 11, 9, 10, 11, 27, 27];
const thirteenTileHand = standardHand.slice(0, -1);

test('exports the three stable suit names and maps only suited tiles', () => {
  assert.deepEqual(MAHJONG_SUITS, ['characters', 'bamboo', 'dots']);
  assert.equal(Object.isFrozen(MAHJONG_SUITS), true);
  assert.equal(tileSuit(0), 'characters');
  assert.equal(tileSuit(9), 'bamboo');
  assert.equal(tileSuit(18), 'dots');
  assert.equal(tileSuit(27), null);
  assert.equal(tileSuit(34), null);
});

test('the missing suit is excluded from a winning hand and from fixed melds', () => {
  assert.equal(isWinningHand(standardHand, [], missingSuitRules, null, 'dots'), true);
  assert.equal(isWinningHand(standardHand, [], missingSuitRules, null, 'characters'), false);
  assert.deepEqual(findWinningHands(standardHand, [], missingSuitRules, null, 'characters'), []);
  const bambooHand = [9, 10, 11, 9, 10, 11, 12, 13, 14, 27, 27];
  const melds = [{ type: MahjongAction.Peng, tiles: [0, 0, 0] }];
  assert.equal(isWinningHand(bambooHand, melds, missingSuitRules, null, 'dots'), true);
  assert.equal(isWinningHand(bambooHand, melds, missingSuitRules, null, 'characters'), false);
});

test('the null missing-suit fallback permits at most two numbered suits', () => {
  const threeSuits = [0, 1, 2, 9, 10, 11, 18, 19, 20, 0, 1, 2, 27, 27];
  assert.equal(isWinningHand(threeSuits, [], missingSuitRules), false);
  assert.equal(isWinningHand(threeSuits, [], baseRules), true);
  assert.equal(isWinningHand(standardHand, [], baseRules, null, 'characters'), true);
});

test('waits reject a missing-suit draw and keep valid two-suit waits', () => {
  const waiting = [0, 1, 2, 0, 1, 2, 9, 10, 11, 9, 10, 11, 27];
  assert.deepEqual(findWaits(waiting, [], missingSuitRules, null, 'dots'), [27]);
  assert.deepEqual(findWaits(waiting, [], missingSuitRules, null, 'characters'), []);
  assert.deepEqual(findWaits(waiting, [], baseRules), [27]);
});

test('wait details use the seat missing suit and hide during suit selection or after winning', () => {
  const state = {
    phase: 'discard', wildTile: null,
    players: [{ missingSuit: 'dots', won: false, melds: [], discards: [] }, {}, {}, {}],
    self: { seat: 0, hand: [...thirteenTileHand], melds: [], waits: null, drawnTile: null },
  };
  assert.deepEqual(getMahjongWaitDetails(state, missingSuitRules).map(item => item.tile), [27]);
  assert.deepEqual(getMahjongWaitDetails({ ...state, phase: 'chooseSuit' }, missingSuitRules), []);
  assert.deepEqual(getMahjongWaitDetails({ ...state, players: [{ ...state.players[0], won: true }, {}, {}, {}] }, missingSuitRules), []);
});

test('seven pairs and one-suit hands follow the same missing-suit rule', () => {
  const sevenPairs = [0, 0, 1, 1, 2, 2, 3, 3, 9, 9, 10, 10, 11, 11];
  const pureSuit = [0, 1, 2, 0, 1, 2, 3, 4, 5, 6, 7, 8, 4, 4];
  assert.equal(isWinningHand(sevenPairs, [], missingSuitRules, null, 'dots'), true);
  assert.equal(isWinningHand(sevenPairs, [], missingSuitRules, null, 'characters'), false);
  assert.deepEqual(findWinningHands(sevenPairs, [], missingSuitRules, null, 'characters'), []);
  assert.equal(isWinningHand(pureSuit, [], missingSuitRules, null, 'bamboo'), true);
  assert.equal(isWinningHand(pureSuit, [], missingSuitRules, null, 'characters'), false);
});

test('missing-suit tiles must be discarded first while other-suit claims remain available', () => {
  const player = {
    hand: [0, 0, 9, 10, 11, 12, 13, 14, 15, 16, 17, 27, 27, 28],
    melds: [], waits: null, missingSuit: 'characters',
  };
  const choices = turnChoices(player, { drawnTile: 28, source: null }, missingSuitRules, null, true);
  assert.deepEqual(choices.filter(choice => choice.type === MahjongAction.Discard).map(choice => choice.tile), [0]);
  const missingOffer = responseChoices({ ...player, hand: player.hand.slice(0, -1) },
    { type: MahjongAction.Discard, tile: 0, seat: 0 }, 1, missingSuitRules, null, true);
  assert.ok(!missingOffer.some(choice => [MahjongAction.Peng, MahjongAction.ExposedKong, MahjongAction.Chi].includes(choice.type)));
  const bambooOffer = responseChoices({ ...player, hand: [9, ...player.hand.slice(0, -2)] },
    { type: MahjongAction.Discard, tile: 9, seat: 0 }, 1, missingSuitRules, null, true);
  assert.ok(bambooOffer.some(choice => choice.type === MahjongAction.Peng));
});

test('kongAfterDrawOnly blocks a concealed kong directly after chi or peng', () => {
  const rules = { ...missingSuitRules, kongAfterDrawOnly: true };
  const player = { hand: [9, 9, 9, 9, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4], melds: [], waits: null, missingSuit: 'dots' };
  for (const source of [MahjongAction.Chi, MahjongAction.Peng]) {
    const choices = turnChoices(player, { drawnTile: null, source }, rules, null, true);
    assert.ok(!choices.some(choice => choice.type === MahjongAction.ConcealedKong));
  }
  const afterDraw = turnChoices(player, { drawnTile: 9, source: null }, rules, null, true);
  assert.ok(afterDraw.some(choice => choice.type === MahjongAction.ConcealedKong));
});
