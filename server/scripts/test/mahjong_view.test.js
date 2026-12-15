import assert from "node:assert/strict";
import test from "node:test";
import {
  getRoundScoreDeltas, getScoredKongRecords, requiresDiscardConfirmation,
} from "../../resources/scripts/browser/games/mahjong/mahjong_view.js";

test("显示流局中已结算的杠分", () => {
  const scores = [6, -2, -2, -2];
  assert.deepEqual(getRoundScoreDeltas({ result: { wins: [], scores } }), scores);
  assert.deepEqual(getRoundScoreDeltas({ result: { wins: [{ seat: 0 }], scores } }), scores);
  assert.equal(getRoundScoreDeltas({ result: { wins: [], scores: [0, 0, 0, 0] } }), null);
  assert.equal(getRoundScoreDeltas({ result: null }), null);
});

test("只记录至少有一名玩家获分的杠牌", () => {
  const scored = { scores: [2, -2, 0, 0] };
  const noScore = { scores: [0, 0, 0, 0] };
  assert.deepEqual(getScoredKongRecords([scored, noScore]), [scored]);
});

test("打出宝牌或听牌必须二次确认", () => {
  const waits = new Set([5]);
  assert.equal(requiresDiscardConfirmation(9, 9, waits), true);
  assert.equal(requiresDiscardConfirmation(5, 9, waits), true);
  assert.equal(requiresDiscardConfirmation(4, 9, waits), false);
});
