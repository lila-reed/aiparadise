import { getBoardVariant } from "./board_rules.js";
import { ANIMALS } from "./jungle.js";
import { JUNQI_RULES, PIECE_NAMES } from "./junqi.js";

const XIANGQI = [" 帅仕相马车炮兵", " 将士象马车炮卒"];
const CHESS = ["", "兵", "马", "象", "车", "后", "王"];
const SAN = ["", "", "N", "B", "R", "Q", "K"];

/** 坐标始终从先手方左下角起算，翻转视角不改变棋谱。 */
export function squareName(id, index) {
  const { width, height } = getBoardVariant(id);
  const name = String.fromCharCode(65 + index % width) + (height - Math.floor(index / width));
  return id === "chess" ? name.toLowerCase() : name;
}

/** 公开棋子名称，供无障碍标签、升变选择与棋谱使用。 */
export function pieceName(id, value) {
  if (!value) return "";
  const rank = Math.abs(value);
  if (id === "chess") return CHESS[rank];
  if (id === "xiangqi") return XIANGQI[Number(value < 0)][rank];
  if (id === "jungle") return ANIMALS[rank];
  if (id === "junqi") return value === JUNQI_RULES.unknown ? "暗棋" : PIECE_NAMES[rank];
  return "子";
}

/** 用同类合法走子的出发列或行消除歧义，兵斜吃包含过路兵。 */
function chessNotation(before, move, moves) {
  const { from, to, promotion } = move;
  const piece = before.board[from];
  const rank = Math.abs(piece);
  if (rank === 6 && Math.abs(to - from) === 2) return to > from ? "O-O" : "O-O-O";
  const origin = squareName("chess", from);
  const target = squareName("chess", to);
  let prefix = SAN[rank];
  const capture = before.board[to] || (rank === 1 && from % 8 !== to % 8);
  if (rank === 1 && capture) prefix = origin[0];
  if (rank !== 1) {
    const others = moves.filter(m => m.to === to && m.from !== from && before.board[m.from] === piece);
    if (others.length) {
      const file = others.some(m => m.from % 8 === from % 8);
      const row = others.some(m => Math.floor(m.from / 8) === Math.floor(from / 8));
      prefix += !file ? origin[0] : !row ? origin[1] : origin;
    }
  }
  return prefix + (capture ? "x" : "") + target + (promotion ? "=" + SAN[promotion] : "");
}

/** 红方用汉字序数，黑方用数字。同路多子时标明前后。 */
function xiangqiNotation(before, { from, to }) {
  const piece = before.board[from];
  const red = piece > 0;
  const number = n => red ? "零一二三四五六七八九"[n] : String(n);
  const file = i => number(red ? 9 - i % 9 : i % 9 + 1);
  const siblings = [];
  for (let i = from % 9; i < 90; i += 9) if (before.board[i] === piece) siblings.push(i);
  if (!red) siblings.reverse();
  const name = pieceName("xiangqi", piece);
  const step = (Math.floor(from / 9) - Math.floor(to / 9)) * (red ? 1 : -1);
  const labels = siblings.length === 2 ? "前后" : siblings.length === 3 ? "前中后" : "一二三四五";
  const origin = siblings.length === 1 ? name + file(from) : labels[siblings.indexOf(from)] + name;
  return origin + (step === 0 ? "平" : step > 0 ? "进" : "退") + (from % 9 === to % 9 ? number(Math.abs(step)) : file(to));
}

/** 将裁判已经应用的着法转成简短棋谱，不能使用客户端提供的文字。 */
export function moveNotation(id, before, after, move, moves, check) {
  const { from, to } = move;
  const dest = squareName(id, to);
  if (id === "chess") {
    const mate = after.result?.winner === before.turn;
    return chessNotation(before, move, moves) + (check ? mate ? "#" : "+" : "");
  }
  if (id === "xiangqi") return xiangqiNotation(before, move) + (check ? " 将" : "");
  if (id === "reversi") return dest + " 翻" + after.flipped.length + (after.passed !== null ? " · 停着" : "");
  if (from === -1) {
    if (id === "junqi") {
      const value = after.board[to];
      return "翻 " + dest + " " + (value > 0 ? "红" : "蓝") + pieceName(id, value);
    }
    return dest;
  }
  const action = move.swap ? "⇄" : before.board[to] ? "×" : "–";
  return (id === "halma" ? "" : pieceName(id, before.board[from])) + squareName(id, from) + action + dest;
}
