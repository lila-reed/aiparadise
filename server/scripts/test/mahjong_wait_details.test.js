import assert from 'node:assert/strict';
import test from 'node:test';
import { getMahjongDiscardWaitTiles, getMahjongWaitDetails } from '../../resources/scripts/common/games/mahjong/mahjong_wait_details.js';
import { createMahjongRules } from '../../resources/scripts/common/games/mahjong/mahjong_rules.js';
import { MahjongGame } from '../../resources/scripts/common/games/mahjong/mahjong_game.js';
import { MahjongAction } from '../../resources/scripts/common/games/mahjong/mahjong_constants.js';
import { createWall } from '../../resources/scripts/common/games/mahjong/mahjong_tiles.js';
import { scoreWin } from '../../resources/scripts/common/games/mahjong/mahjong_score.js';

const rules = createMahjongRules('basic');
const waitingHand = [0, 1, 2, 9, 10, 11, 18, 19, 20, 4, 5, 6, 27];

function arrangeWall(rules, assignments) {
  const pool = createWall(rules);
  const counts = new Map();
  pool.forEach((tile) => counts.set(tile, (counts.get(tile) ?? 0) + 1));
  const wall = Array(pool.length);
  for (const [index, tile] of assignments) {
    assert.ok((counts.get(tile) ?? 0) > 0);
    counts.set(tile, counts.get(tile) - 1);
    wall[index] = tile;
  }
  const rest = [...counts].flatMap(([tile, count]) => Array(count).fill(tile));
  for (let index = 0; index < wall.length; index++) {
    if (wall[index] === undefined) wall[index] = rest.pop();
  }
  return wall;
}

function makeState(overrides = {}) {
  return {
    wildTile: null,
    players: [
      { discards: [], discardHistory: [], melds: [] },
      { discards: [], discardHistory: [], melds: [] },
      { discards: [], discardHistory: [], melds: [] },
      { discards: [], discardHistory: [], melds: [] },
    ],
    self: {
      seat: 0, hand: waitingHand, waits: null, drawnTile: null, melds: [],
    waitContext: { declaredReady: false, heavenlyReady: false, beforeFirstDiscard: false, readyAfter: null, indicatorTile: null },
    },
    ...overrides,
  };
}

test('preview removes the chosen discard from shape and counts it as a newly public discard', () => {
  const state = makeState({ self: {
    seat: 0, hand: [...waitingHand, 8], waits: null, drawnTile: 8, melds: [],
    waitContext: { declaredReady: false, heavenlyReady: false, beforeFirstDiscard: true, readyAfter: null, indicatorTile: null },
  } });
  const details = getMahjongWaitDetails(state, rules, 8);
  assert.deepEqual(details.map(({ tile }) => tile), [27]);
  assert.equal(details[0].remaining, 3);
  assert.ok(details[0].minFan > 0);
});

test('works with an authoritative game snapshot where melds live on the seat view', () => {
  const assignments = waitingHand.map((tile, index) => [[0, 1, 2, 3, 16, 17, 18, 19, 32, 33, 34, 35, 48][index], tile]);
  assignments.push([52, 8]);
  const game = new MahjongGame({ variant: 'basic', random: () => 0 });
  game.start(arrangeWall(rules, assignments));
  const state = game.getState(0);
  assert.equal(state.self.melds, undefined);
  assert.deepEqual(getMahjongWaitDetails(state, rules, 8).map(({ tile }) => tile), [27]);
});

test('ordinary discard previews follow legal discards and omit the declaration bonuses', () => {
  const withoutDeclaration = createMahjongRules('basic', { allowReady: false, fan: { heavenlyReady: 4 } });
  const positions = [0, 1, 2, 3, 16, 17, 18, 19, 32, 33, 34, 35, 48];
  const assignments = waitingHand.map((tile, index) => [positions[index], tile]);
  assignments.push([52, 8]);
  const game = new MahjongGame({ rules: withoutDeclaration });
  game.start(arrangeWall(withoutDeclaration, assignments));
  const state = game.getState(0);
  const candidates = getMahjongDiscardWaitTiles(state, withoutDeclaration);
  assert.ok(candidates.includes(8));
  assert.deepEqual(getMahjongDiscardWaitTiles({ ...state, self: { ...state.self, legalActions: [] } }, withoutDeclaration), []);
  const [ordinary] = getMahjongWaitDetails(state, withoutDeclaration, 8, false);
  const [declared] = getMahjongWaitDetails(state, withoutDeclaration, 8);
  assert.equal(ordinary.tile, 27);
  assert.equal(ordinary.remaining, 3);
  assert.equal(declared.minFan - ordinary.minFan, 4);
});

test('remaining copies subtract hand, live discards, and melds without reusing discard history', () => {
  const state = makeState();
  state.players[1].discards.push(27);
  state.players[1].discardHistory.push(27, 27, 27); // 已认领弃牌不能再扣。
  state.players[2].melds.push({ type: 'peng', tiles: [27, 27, 27] });
  assert.equal(getMahjongWaitDetails(state, rules)[0].remaining, 0);
});

test('the exposed indicator entity reduces the remaining count', () => {
  const state = makeState();
  state.self.waitContext.indicatorTile = 27;
  assert.equal(getMahjongWaitDetails(state, rules)[0].remaining, 2);
});

test('concealed opponent kong placeholders do not reveal or consume an assumed face', () => {
  const state = makeState();
  state.players[1].melds.push({ type: 'concealedKong', tiles: [null, null, null, null] });
  assert.equal(getMahjongWaitDetails(state, rules)[0].remaining, 3);
});

test('honor bank makes an honor wait unavailable by ordinary self draw', () => {
  const melds = [{ type: 'honorBank', tiles: [31, 31, 31], slots: 1 }];
  const hand = [0, 1, 2, 9, 10, 11, 18, 19, 20, 27];
  const state = makeState({ self: { seat: 0, hand, waits: null, drawnTile: null, melds,
    waitContext: { declaredReady: false, heavenlyReady: false, readyAfter: null, indicatorTile: null } } });
  state.players[0].melds = melds;
  const ronFan = scoreWin([...hand, 27], melds, rules, null, { winningTile: 27, selfDraw: false }).fan;
  const selfDrawFan = scoreWin([...hand, 27], melds, rules, null, { winningTile: 27, selfDraw: true }).fan;
  assert.ok(selfDrawFan > ronFan);
  assert.equal(getMahjongWaitDetails(state, rules)[0].minFan, ronFan);
});

test('locked waits survive the draw tile and the tile remains included in visible counts', () => {
  const state = makeState({ self: {
    seat: 0, hand: [...waitingHand, 27], waits: [27], drawnTile: 27, melds: [],
    waitContext: { declaredReady: true, heavenlyReady: false, beforeFirstDiscard: false, readyAfter: null, indicatorTile: null },
  } });
  assert.deepEqual(getMahjongWaitDetails(state, rules).map(({ tile }) => tile), [27]);
  assert.equal(getMahjongWaitDetails(state, rules)[0].remaining, 2);
});

test('a declared player can preview the discard that preserves waits instead of winning', () => {
  const state = makeState();
  state.self.hand = [...waitingHand, 27];
  state.self.waits = [27];
  state.self.drawnTile = 27;
  state.self.legalActions = [{ type: MahjongAction.Win }, { type: MahjongAction.Discard, tile: 27 }];
  assert.deepEqual(getMahjongDiscardWaitTiles(state, rules), [27]);
  assert.deepEqual(getMahjongWaitDetails(state, rules, 27, false).map(details => details.tile), [27]);
});

test('minimum fan compares ordinary discard and usual self draw, including ready context', () => {
  const context = { declaredReady: true, heavenlyReady: true, readyAfter: 'chi', indicatorTile: null };
  const state = makeState({ self: { seat: 0, hand: waitingHand, waits: [27], drawnTile: null,
    melds: [], waitContext: context } });
  const details = getMahjongWaitDetails(state, rules);
  assert.equal(details.length, 1);
  assert.ok(details[0].minFan >= rules.fan.declaredReady + rules.fan.heavenlyReady + rules.fan.readyAfterChi);
});
