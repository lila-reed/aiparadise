/**
 * 手动离线对测。相同开局交换先后手，并由棋馆裁判重新播放每一局。
 * 使用 node server/scripts/test/board_bot_benchmark.mjs [--clock] [棋种 ...]。
 */
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { BOARD_VARIANTS, BoardGame, chooseBoardMove, getBoardVariant } from '../../resources/scripts/common/games/board/index.js';

const MAX_PLIES = 500;
const NODES = { easy: 1_200, expert: 12_000 };
const { values, positionals } = parseArgs({ options: { clock: { type: 'boolean' } }, allowPositionals: true });
const variants = positionals.length ? positionals.map(getBoardVariant) : BOARD_VARIANTS;
const openings = values.clock ? [1] : [1, 2, 3];

/** 只用于重现对测的翻棋排列和前几手，不影响联机房的随机源。 */
function randomSource(seed) {
  let state = Math.imul(seed, 0x34abc21);
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/** 军棋用三副相同种子的暗盘。明棋分别从标准开局和两手、四手后的局面开始。 */
function setup(variant, seed) {
  const random = randomSource(seed);
  const game = new BoardGame({ variant, random });
  if (variant === 'junqi') return game;
  for (let i = 0; i < (seed - 1) * 2; i++) {
    let moves = game.getState(game.turn).self.legalActions;
    // 五子棋开局集中在天元附近的五乘五区域。
    if (variant === 'gomoku') {
      moves = moves.filter(({ to }) => Math.abs(to % 15 - 7) <= 2 && Math.abs(Math.floor(to / 15) - 7) <= 2);
    }
    game.submitAction(game.turn, moves[Math.floor(random() * moves.length)]);
  }
  return game;
}

/** 两个 Bot 都只能使用各自的玩家快照。防止在对测中读到军棋暗子。 */
function play(variant, seed, expert) {
  const game = setup(variant, seed);
  while (!game.finished && game.actionCount < MAX_PLIES) {
    const level = game.turn === expert ? 'expert' : 'easy';
    const position = game.getState(game.turn).position;
    const move = chooseBoardMove(variant, position, level, values.clock ? {} : { nodeLimit: NODES[level] });
    assert.ok(move, `${variant} 第 ${game.actionCount + 1} 手没有返回走法`);
    game.submitAction(game.turn, move);
  }
  const replay = BoardGame.fromReplay(JSON.parse(JSON.stringify(game.exportReplay())));
  replay.seekReplay(game.actionCount);
  const final = game.getState();
  assert.deepEqual(replay.getState().position, final.position);
  assert.deepEqual(replay.getState().records, final.records);
  const result = final.position.result;
  if (!result) return '未结束';
  if (result.winner === null) return '和';
  return result.winner === expert ? '胜' : '负';
}

console.log(values.clock ? '使用页面各档思考时间' : '固定每手节点上限，高手 12000，入门 1200');
for (const { id, name } of variants) {
  const record = { 胜: 0, 和: 0, 负: 0, 未结束: 0 };
  for (const seed of openings) {
    for (const expert of [0, 1]) record[play(id, seed, expert)]++;
  }
  console.log(name, '高手战绩', record);
}
