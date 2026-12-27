import assert from "node:assert/strict";
import test from "node:test";
import {
  applyMoveUnchecked,
  createPosition,
  inCheck,
  legalMoves,
  play,
  positionFromFen,
  positionKey,
  positionToFen,
} from "../../resources/scripts/common/games/board/chess.js";
import { chooseMove } from "../../resources/scripts/common/games/board/chess_bot.js";
import { moveNotation } from "../../resources/scripts/common/games/board/board_notation.js";

function perft(position, depth) {
  if (depth === 0) return 1;
  const moves = legalMoves(position);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const move of moves) nodes += perft(applyMoveUnchecked(position, move), depth - 1);
  return nodes;
}

function hasMove(position, from, to, promotion) {
  return legalMoves(position).some(move => move.from === from && move.to === to && (promotion === undefined || move.promotion === promotion));
}

test("将军触发五十回合和棋仍记为加号，只有将死才标井号", () => {
  for (const [fen, expected] of [
    ["7k/8/8/8/8/8/R7/K7 w - - 99 51", "Rh2+"],
    ["7k/5K2/8/8/8/8/R7/8 w - - 99 51", "Rh2#"],
  ]) {
    const position = positionFromFen(fen);
    const move = { from: 48, to: 55 };
    const after = play(position, move);
    assert.ok(after.result);
    assert.equal(moveNotation("chess", position, after, move, legalMoves(position), inCheck(after)), expected);
  }
});

test("标准起始局面和 Kiwipete 复杂局面符合已知 perft 计数", () => {
  const start = createPosition();
  assert.equal(legalMoves(start).length, 20);
  assert.equal(perft(start, 4), 197281);
  const kiwipete = positionFromFen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1");
  assert.equal(legalMoves(kiwipete).length, 48);
  assert.equal(perft(kiwipete, 3), 97862);
  const enPassantAndPins = positionFromFen("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1");
  assert.equal(legalMoves(enPassantAndPins).length, 14);
  assert.equal(perft(enPassantAndPins, 3), 2812);
  const promotions = positionFromFen("r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1");
  assert.equal(perft(promotions, 2), 264);
});

test("FEN 往返、将军限制和输入局面不可变", () => {
  const position = positionFromFen("4k3/8/8/8/8/8/4r3/4K2R w K - 7 21");
  const before = JSON.stringify(position);
  assert.equal(inCheck(position), true);
  assert.ok(legalMoves(position).every(move => !inCheck(applyMoveUnchecked(position, move), 0)));
  assert.equal(JSON.stringify(position), before);
  assert.equal(positionToFen(position), "4k3/8/8/8/8/8/4r3/4K2R w K - 7 21");
  assert.deepEqual(JSON.parse(JSON.stringify(position)), position);
});

test("王车易位要求路径安全且正确移动王和车", () => {
  const open = positionFromFen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  assert.ok(hasMove(open, 60, 62));
  assert.ok(hasMove(open, 60, 58));
  const castled = play(open, { from: 60, to: 62 });
  assert.equal(castled.board[62], 6);
  assert.equal(castled.board[61], 4);
  assert.equal(castled.castling & 3, 0);
  const blockedByAttack = positionFromFen("4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1");
  assert.equal(hasMove(blockedByAttack, 60, 62), false);
  assert.ok(hasMove(blockedByAttack, 60, 58));
});

test("过路兵、升变和对应棋子移除正确", () => {
  const ep = positionFromFen("rnbqkbnr/pppp1ppp/8/4pP2/8/8/PPPPP1PP/RNBQKBNR w KQkq e6 0 3");
  assert.ok(hasMove(ep, 29, 20));
  const captured = play(ep, { from: 29, to: 20 });
  assert.equal(captured.board[20], 1);
  assert.equal(captured.board[28], 0);
  assert.equal(captured.halfmove, 0);
  const promotion = positionFromFen("4k3/P7/8/8/8/8/8/4K3 w - - 0 1");
  const options = legalMoves(promotion).filter(move => move.from === 8 && move.to === 0).map(move => move.promotion).sort();
  assert.deepEqual(options, [2, 3, 4, 5]);
  assert.equal(play(promotion, { from: 8, to: 0, promotion: 5 }).board[0], 5);
});

test("将死、逼和、子力不足、三次重复和五十回合自动判和", () => {
  const mate = positionFromFen("7k/8/5KQ1/8/8/8/8/8 w - - 0 1");
  const mated = play(mate, { from: 22, to: 14 });
  assert.deepEqual(mated.result, { winner: 0, reason: "将死" });

  const stalemate = positionFromFen("k7/8/1QK5/8/8/8/8/8 b - - 0 1");
  assert.deepEqual(legalMoves(stalemate), []);
  assert.equal(inCheck(stalemate), false);

  const lowMaterial = positionFromFen("4k3/8/8/8/8/8/2B5/4K3 w - - 0 1");
  const lowMaterialNext = play(lowMaterial, { from: 50, to: 43 });
  assert.deepEqual(lowMaterialNext.result, { winner: null, reason: "子力不足" });

  let repetition = createPosition();
  const cycle = [[62, 45], [6, 21], [45, 62], [21, 6]];
  for (let round = 0; round < 2; round++) {
    for (const [from, to] of cycle) repetition = play(repetition, { from, to });
  }
  assert.deepEqual(repetition.result, { winner: null, reason: "三次重复局面" });

  const fifty = positionFromFen("4k3/8/8/8/8/8/7R/4K3 w - - 99 50");
  const fiftyNext = play(fifty, { from: 55, to: 47 });
  assert.deepEqual(fiftyNext.result, { winner: null, reason: "五十回合规则" });
});

test("Bot 找到一步将死和白吃后，限时后仍返回合法动作且不改状态", () => {
  const mate = positionFromFen("7k/8/5KQ1/8/8/8/8/8 w - - 0 1");
  const mateBefore = JSON.stringify(mate);
  const matingMove = chooseMove(mate, { level: "expert", timeMs: 350 });
  assert.deepEqual(matingMove, { from: 22, to: 14 });
  assert.equal(JSON.stringify(mate), mateBefore);

  const queen = positionFromFen("4k3/8/8/8/4q3/8/4R3/4K3 w - - 0 1");
  const capture = chooseMove(queen, { level: "normal", timeMs: 100 });
  assert.ok(capture);
  assert.equal(capture.from, 52);
  assert.equal(capture.to, 36);
  assert.ok(legalMoves(queen).some(move => move.from === capture.from && move.to === capture.to));

  const start = createPosition();
  const startBefore = JSON.stringify(start);
  const started = performance.now();
  const limited = chooseMove(start, { level: "expert", timeMs: 35, nodeLimit: 180 });
  const elapsed = performance.now() - started;
  assert.ok(limited);
  assert.ok(legalMoves(start).some(move => move.from === limited.from && move.to === limited.to && move.promotion === limited.promotion));
  assert.ok(elapsed < 500, `Bot 超过预期时限，耗时 ${elapsed.toFixed(1)} ms`);
  assert.equal(JSON.stringify(start), startBefore);
});

function forcesMateInOneAfterEveryReply(position, firstMove) {
  const afterFirst = applyMoveUnchecked(position, firstMove);
  const replies = legalMoves(afterFirst);
  return replies.length > 0 && replies.every(reply => {
    const afterReply = applyMoveUnchecked(afterFirst, reply);
    return legalMoves(afterReply).some(response => {
      const final = applyMoveUnchecked(afterReply, response);
      return legalMoves(final).length === 0 && inCheck(final, 1);
    });
  });
}

test("固定节点预算可复现，并能发现需预备一步的强制杀棋", () => {
  const position = positionFromFen("6Q1/8/8/8/4K3/8/8/7k w - - 0 1");
  const before = JSON.stringify(position);
  const fastClock = chooseMove(position, { level: "expert", timeMs: 1, nodeLimit: 5000 });
  const longClock = chooseMove(position, { level: "expert", timeMs: 1200, nodeLimit: 5000 });
  assert.deepEqual(fastClock, longClock, "固定节点数必须忽略墙钟预算并稳定给出同一走法");
  assert.deepEqual(fastClock, { from: 36, to: 45 });
  assert.ok(forcesMateInOneAfterEveryReply(position, fastClock), "该走法之后黑方每个合法应手都允许白方下一手将死");
  assert.equal(JSON.stringify(position), before);
});

test("固定节点下开局发展和中局免费吃子选择可复现", () => {
  const opening = createPosition();
  const first = chooseMove(opening, { level: "expert", timeMs: 1, nodeLimit: 10000 });
  const second = chooseMove(opening, { level: "expert", timeMs: 1200, nodeLimit: 10000 });
  assert.deepEqual(first, second);
  assert.deepEqual(first, { from: 57, to: 42 }, "开局开发后翼马，而非走边兵");

  const middle = positionFromFen("r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 2 9");
  const middleMove = chooseMove(middle, { level: "expert", timeMs: 1, nodeLimit: 10000 });
  assert.deepEqual(middleMove, { from: 35, to: 26 }, "白方吃下 c5 黑兵");
  assert.equal(play(middle, middleMove).board[26], 1);
  assert.equal(middle.board[26], -1, "中局测试局面本身保持不变");
});

test("Bot 搜索尊重三次重复和五十回合规则，同时保留第百半回合将死", () => {
  const forcingMate = positionFromFen("6Q1/8/8/8/4K3/8/8/7k w - - 0 1");
  const matingPrep = { from: 36, to: 45 };
  const repeatedKey = positionKey(applyMoveUnchecked(forcingMate, matingPrep));
  const repeated = {
    ...forcingMate,
    history: [positionKey(forcingMate), repeatedKey, repeatedKey],
  };
  const repeatedBefore = JSON.stringify(repeated);
  assert.deepEqual(play(repeated, matingPrep).result, { winner: null, reason: "三次重复局面" });
  const repetitionAware = chooseMove(repeated, { level: "expert", timeMs: 1, nodeLimit: 5000 });
  assert.notDeepEqual(repetitionAware, matingPrep, "Bot 不应把第三次重复误当成仍可强制杀棋");
  assert.equal(JSON.stringify(repeated), repeatedBefore);

  const mateAtFifty = positionFromFen("7k/8/5KQ1/8/8/8/8/8 w - - 99 1");
  const mateMove = chooseMove(mateAtFifty, { level: "expert", timeMs: 1, nodeLimit: 5000 });
  assert.deepEqual(mateMove, { from: 22, to: 14 });
  assert.deepEqual(play(mateAtFifty, mateMove).result, { winner: 0, reason: "将死" });

  const captureAtFifty = positionFromFen("4k3/8/8/8/4q3/8/4R3/4K3 w - - 99 50");
  const capture = chooseMove(captureAtFifty, { level: "expert", timeMs: 1, nodeLimit: 5000 });
  assert.deepEqual(capture, { from: 52, to: 36 }, "吃子重置五十回合计数并保留优势");
  const captured = play(captureAtFifty, capture);
  assert.equal(captured.halfmove, 0);
  assert.equal(captured.result, null);
  assert.equal(chooseMove(positionFromFen("4k3/8/8/8/8/8/8/4K3 w - - 100 51")), null);
});
