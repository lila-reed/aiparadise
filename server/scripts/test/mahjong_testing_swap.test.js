import assert from "node:assert/strict";
import test from "node:test";
import {
  MahjongAction as A, MahjongGame, MahjongGameInput, MahjongPhase as Phase,
  MahjongSpecialMeld, createMahjongRules, createWall,
} from "../../resources/scripts/common/games/mahjong/index.js";

function fixedWall(variant, placements = [], overrides = {}) {
  const rules = createMahjongRules(variant, overrides);
  const wall = createWall(rules);
  const reserved = new Set();
  for (const [index, tile] of placements) {
    const source = wall.findIndex((value, sourceIndex) => value === tile && !reserved.has(sourceIndex));
    assert.notEqual(source, -1);
    [wall[index], wall[source]] = [wall[source], wall[index]];
    reserved.add(index);
  }
  return { rules, wall };
}

function cloneState(game, seat = 0) {
  const state = structuredClone(game.getState(seat));
  delete state.isReplay;
  delete state.isReplayFinished;
  return state;
}

function readyWall() {
  const wall = createWall(createMahjongRules("basic"));
  const hand = [0, 0, 0, 9, 10, 11, 18, 19, 20, 27, 27, 5, 6];
  const positions = hand.map((_, index) => index < 12
    ? Math.floor(index / 4) * 16 + (index % 4) : 48);
  const placements = [...hand.map((tile, index) => [positions[index], tile]),
    [52, 33], [53, 28], [54, 29], [55, 30], [56, 0]];
  const reserved = new Set();
  for (const [index, tile] of placements) {
    const source = wall.findIndex((value, sourceIndex) => value === tile && !reserved.has(sourceIndex));
    assert.notEqual(source, -1);
    [wall[index], wall[source]] = [wall[source], wall[index]];
    reserved.add(index);
  }
  return wall;
}

function discardDraw(game, seat) {
  const drawnTile = game.getState(seat).self.drawnTile;
  game.submitAction(seat, { type: A.Discard, tile: drawnTile });
  for (const responder of [0, 1, 2, 3]) {
    if (game.phase !== Phase.Response) break;
    if (game.getState(responder).self?.legalActions.some(action => action.type === A.Pass)) {
      game.submitAction(responder, { type: A.Pass });
    }
  }
}

test("testing swap is opt-in, seat-bound, and leaves failed attempts unchanged", () => {
  const { wall } = fixedWall("basic");
  const disabled = new MahjongGame();
  disabled.start(wall);
  assert.deepEqual(disabled.getTestingSwapOptions(0), []);
  assert.throws(() => disabled.swapTileForTesting(0, disabled.getState(0).self.drawnTile, wall[53]));

  const game = new MahjongGame({ allowTestingTileSwap: true });
  game.start(wall);
  const initial = cloneState(game);
  assert.deepEqual(game.getTestingSwapOptions(1), []);
  assert.deepEqual(game.getTestingSwapOptions(null), []);
  const before = cloneState(game);
  assert.throws(() => game.swapTileForTesting(0, 999, wall[53]));
  assert.throws(() => game.swapTileForTesting(0, game.getState(0).self.drawnTile, -1));
  assert.deepEqual(cloneState(game), before);

  const replay = MahjongGame.createReplay(game.exportReplayDataset());
  assert.deepEqual(replay.getTestingSwapOptions(0), []);
  assert.equal(replay.advanceReplay(), true);
  assert.deepEqual(cloneState(replay), initial);
});

test("head swap uses first matching live tile, preserves original deal order, notifies, and replays", async () => {
  const { wall } = fixedWall("basic");
  const originalWall = [...wall];
  const game = new MahjongGame({ allowTestingTileSwap: true });
  const input = new MahjongGameInput();
  game.registerInput(input, 0);
  game.start(wall);
  const originalDeal = game.exportReplayDataset().actions[0].wall;
  const handTile = game.getState(0).self.drawnTile;
  const nextTile = wall[53];
  const notifications = [];
  input.onStateChanged(state => notifications.push(state));
  const counts = game.getTestingSwapOptions(0);
  assert.deepEqual(counts, [...counts].sort((a, b) => a.tile - b.tile));
  game.swapTileForTesting(0, handTile, nextTile);
  await Promise.resolve();
  assert.equal(game.getState(0).self.drawnTile, nextTile);
  assert.ok(notifications.length > 0);
  assert.deepEqual(wall, originalWall);
  assert.deepEqual(game.exportReplayDataset().actions[0].wall, originalDeal);
  assert.equal(game.getState(0).players[0].handSize, 14);
  assert.deepEqual(game.getState(0).players[0].discardHistory, []);
  const history = game.getState(0).players[0].discardHistory;
  game.submitAction(0, { type: A.Discard, tile: nextTile });
  for (const seat of [1, 2, 3]) {
    if (game.phase === Phase.Response && game.getState(seat).self?.legalActions.some(action => action.type === A.Pass)) {
      game.submitAction(seat, { type: A.Pass });
    }
  }
  assert.equal(game.getState(1).self.drawnTile, handTile);
  assert.deepEqual(game.getState(0).players[0].discardHistory, [...history, nextTile]);

  const dataset = game.exportReplayDataset();
  const replay = MahjongGame.createReplay(dataset);
  while (replay.advanceReplay()) { /* replay actions */ }
  assert.deepEqual(cloneState(replay, 1), cloneState(game, 1));
});

test("tail swap is consumed by a replacement draw and replay restores it", () => {
  const { wall } = fixedWall("basic", [[0, 0], [16, 0], [32, 0], [48, 0], [52, 1]]);
  const originalWall = [...wall];
  const game = new MahjongGame({ allowTestingTileSwap: true });
  game.start(wall);
  const drawnTile = game.getState(0).self.drawnTile;
  const tailTile = wall.at(-1);
  game.swapTileForTesting(0, drawnTile, tailTile);
  assert.equal(game.getState(0).self.drawnTile, tailTile);
  assert.ok(game.getState(0).self.legalActions.some(action => action.type === A.ConcealedKong && action.tile === 0));
  game.submitAction(0, { type: A.ConcealedKong, tile: 0 });
  assert.equal(game.getState(0).self.drawnTile, drawnTile);
  assert.deepEqual(wall, originalWall);

  const replay = MahjongGame.createReplay(game.exportReplayDataset());
  while (replay.advanceReplay()) { /* replay actions */ }
  assert.deepEqual(cloneState(replay), cloneState(game));
});

test("flower swap enters the meld and uses the ordinary replacement path", () => {
  const { wall } = fixedWall("basic", [[53, 34]], { includeFlowers: true });
  const originalWall = [...wall];
  const game = new MahjongGame({ allowTestingTileSwap: true, rules: { includeFlowers: true } });
  game.start(wall);
  const handTile = game.getState(0).self.drawnTile;
  const before = game.getTestingSwapOptions(0);
  game.swapTileForTesting(0, handTile, 34);
  const state = game.getState(0);
  assert.ok(state.players[0].melds.some(meld => meld.type === MahjongSpecialMeld.Flower && meld.tiles.includes(34)));
  assert.equal(state.players[0].handSize, 14);
  assert.equal(state.self.drawnTile, game.getState(0).self.hand.at(-1));
  const after = game.getTestingSwapOptions(0);
  const beforeFlowerCount = before.find(option => option.tile === 34)?.count ?? 0;
  const afterFlowerCount = after.find(option => option.tile === 34)?.count ?? 0;
  assert.ok(afterFlowerCount < beforeFlowerCount);
  assert.deepEqual(wall, originalWall);
});

test("bright-honor swap joins the existing bank and draws from the replacement wall", () => {
  const { wall } = fixedWall("datong", [[0, 27], [16, 27], [32, 27], [53, 28]]);
  const originalWall = [...wall];
  const game = new MahjongGame({ allowTestingTileSwap: true, variant: "datong" });
  game.start(wall);
  const handTile = game.getState(0).self.drawnTile;
  game.swapTileForTesting(0, handTile, 28);
  const state = game.getState(0);
  const bank = state.players[0].melds.find(meld => meld.type === MahjongSpecialMeld.HonorBank);
  assert.ok(bank?.tiles.includes(28));
  assert.equal(state.players[0].handSize, 11);
  assert.equal(state.self.drawnTile, state.self.hand.at(-1));
  assert.deepEqual(wall, originalWall);
});

test("ready is cleared when exchanging a non-drawn hand tile changes the locked waits", () => {
  const game = new MahjongGame({ allowTestingTileSwap: true });
  game.start(readyWall());
  game.submitAction(0, { type: A.DeclareReady, tile: 33 });
  for (const seat of [1, 2, 3]) discardDraw(game, seat);
  assert.deepEqual(game.getState(0).self.waits, [4, 7]);
  assert.ok(game.getState(0).self.legalActions.some(action => action.type === A.Discard && action.tile === 0));
  game.swapTileForTesting(0, 9, 8);
  const state = game.getState(0);
  assert.equal(state.self.waits, null);
  assert.equal(state.self.waitContext.heavenlyReady, false);
  assert.equal(state.self.waitContext.readyAfter, null);
});

test("displayed indicator is excluded from remaining swap counts", () => {
  const overrides = { useWildTile: true };
  const rules = createMahjongRules("basic", overrides);
  const indicatorIndex = createWall(rules).length - rules.reserveTiles;
  const { wall } = fixedWall("basic", [[indicatorIndex, 33]], overrides);
  const game = new MahjongGame({ allowTestingTileSwap: true, rules: overrides });
  game.start(wall);
  const expectedCount = wall.reduce((count, tile, index) => {
    const isRemaining = (index >= 53 && index < indicatorIndex)
      || (index > indicatorIndex && index < wall.length);
    return count + (isRemaining && tile === 33 ? 1 : 0);
  }, 0);
  assert.equal(game.getTestingSwapOptions(0).find(option => option.tile === 33)?.count, expectedCount);
});
