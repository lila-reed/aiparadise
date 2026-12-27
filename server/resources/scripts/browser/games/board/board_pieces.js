import { seatForPiece } from "../../../common/games/board/halma.js";
import { pieceName } from "../../../common/games/board/board_notation.js";
import { JUNQI_RULES } from "../../../common/games/board/junqi.js";

/** 所有棋子使用同一组矢量材质，切换棋盘大小不重复载入位图。 */
const GLAZES = {
  ink: ["#77848c", "#303b40", "#0d1519", "#20272d"],
  snow: ["#fff", "#fffefa", "#deded9", "#f9f6ec"],
  red: ["#ffe4b8", "#e96044", "#96271d", "#b44027"],
  blue: ["#cdfbff", "#4396ce", "#194888", "#497cbd"],
  green: ["#e4ffeb", "#50bc5a", "#16562e", "#267b5c"],
  purple: ["#f8ddff", "#ac76df", "#552885", "#743bb1"],
  cyan: ["#ecffff", "#22d9dc", "#05686a", "#13a5ae"],
  yellow: ["#fffcd3", "#ffc945", "#b47321", "#d99b2b"],
  boxwood: ["#fff4cb", "#ffe5af", "#d99b54", "#f4c57e"],
};

/** 国际象棋六种剪影，以 48×48 为基准。线条继承棋子阵营色。 */
const CHESS_PATHS = [
  "",
  '<path d="M-10 11Q-10 5-5 2L-5-3A8 8 0 1 1 5-3L5 2Q10 5 10 11Z"/><path d="M-7-2H7"/>',
  '<path d="M-13 12Q-12 4-5 0L-4-5-11 1Q-15 5-19 0L-20-3-10-14-10-21-5-17C11-18 17-6 15 12Z"/><path d="M0-13Q10-10 10 8M-17-3l1 1"/><circle cx="-8" cy="-10" r="1.5" fill="currentColor" stroke="none"/>',
  '<circle cy="-18" r="2.6"/><path d="M-10 11-7 3Q-15-3 0-16 15-3 7 3L10 11ZM-7 3H7M4-11-1-4"/>',
  '<path d="M-11 12-9-6-14-9V-18H-8V-13H-3V-18H3V-13H8V-18H14V-9L9-6 11 12ZM-10-6H10M-10 7H10"/>',
  '<path d="M-12 7-17-12-8-3-9-16-3-4 0-18 3-4 9-16 8-3 17-12 12 7 13 12H-13ZM-12 6Q0 2 12 6"/>'
    + [[-17,-12],[-9,-16],[0,-18],[9,-16],[17,-12]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="2.3"/>`).join(""),
  '<path d="M-11 11-12 6C-27-13-7-14 0-6 7-14 27-13 12 6L11 11ZM-12 6Q0 2 12 6M0-5V3"/><path d="M0-21V-9M-5-17H5" stroke-width="5.5"/><path d="M0-21V-9M-5-17H5" stroke="currentColor" stroke-width="2.8"/>',
];

/** 小动物面部特征。眼鼻沿用统一基线，让不同等级即使在小屏上也能辨别。 */
const FACES = [
  "",
  '<circle cx="-9" cy="-8" r="6"/><circle cx="9" cy="-8" r="6"/><path d="M-10 0q0-11 10-10 11 1 10 11L0 12Z"/>',
  '<path d="M-12 1v-14l8 5h8l8-5V2Q0 17-12 1Z"/><path d="m-7 4-8-1m8 4-7 2M7 4l8-1M7 7l7 2"/>',
  '<path d="M-10-6Q-18-4-13 5l6-6M10-6Q18-4 13 5L7-1"/><ellipse cy="0" rx="11" ry="10"/><path d="M-2 7q2 11 5 0" fill="#f5917a"/>',
  '<path d="M-13-13-5-9H5l8-4-2 10 3 6L0 12-14 3l3-6Z"/><path d="m-9-5 6 2M9-5 3-3M0 6l-3-8h6Z" fill="#faf2d6"/>',
  '<circle cx="-9" cy="-7" r="4"/><circle cx="9" cy="-7" r="4"/><ellipse rx="12" ry="10"/><path d="M-6-5h1m4-2h2m4 2h1M-9 2h1M9 2H8" stroke-width="2.8"/>',
  '<circle cx="-10" cy="-9" r="4"/><circle cx="10" cy="-9" r="4"/><ellipse rx="13" ry="11"/><path d="m-12 1 4 2m20-2-4 2M0-10v5m-6-4 2 3m10-3L4-6" stroke-width="2.4"/>',
  '<path d="M0-15 5-12 12-11 13-5 16 1 11 5 9 12 3 12 0 16-5 12-11 11-12 6-16 2-14-5-10-12-5-11Z" fill="#884027"/><circle cy="-1" r="10"/>',
  '<path d="M-7-8Q-18-12-15-1t9 9M7-8Q18-12 15-1T6 8"/><path d="M-4 6Q-11 3-9-5q1-6 9-6t9 6Q11 3 4 6q-1 5 6 2Q7 17-2 12Z"/><path d="M-6 3-8 9-3 6M6 3 8 9 3 6" fill="#fffbdf"/>',
];
const COLORS = ["", "#c9c4b7", "#f8e0b4", "#c98b4e", "#97a6aa", "#f8ca5a", "#f39b3c", "#ffc461", "#a4bec5"];

/** 给兽棋保留中文名，以图形和文字共同传达等级。 */
function face(rank) {
  return `<g fill="${COLORS[rank]}" stroke="#462d20" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round">
    ${FACES[rank]}<g fill="#322a25" stroke="none">
    ${rank === 8 ? "" : '<ellipse fill="#fff2d3" cy="4" rx="6.5" ry="4"/><path d="M-3 3Q0 1 3 3L0 6Z"/>'}
    <ellipse cx="-5" cy="-1" rx="1.5" ry="2.2"/><ellipse cx="5" cy="-1" rx="1.5" ry="2.2"/></g></g>`;
}

/** 柔光瓷子和玻璃弹珠。 */
function stone(name) {
  return `<circle cy="1.7" r="21.4" fill="#110c09" opacity=".38"/><circle r="21.2" fill="url(#yl-${name})" stroke="${GLAZES[name][2]}" stroke-width=".8"/>`;
}

/** 供主棋盘与玩法选择的缩略图共用。 */
export function paintDefinitions() {
  return Object.entries(GLAZES).map(([name, [light, base, deep, rim]]) =>
    `<radialGradient id="yl-${name}" cx="33%" cy="23%" r="81%">
       <stop stop-color="${light}"/><stop offset=".38" stop-color="${base}"/>
       <stop offset=".87" stop-color="${deep}"/><stop offset="1" stop-color="${rim}"/>
     </radialGradient>`).join("") + `
    <linearGradient id="yl-ivory" x2=".7" y2="1"><stop stop-color="white"/><stop offset=".6" stop-color="#fffaea"/><stop offset="1" stop-color="#d6c098"/></linearGradient>
    <linearGradient id="yl-ebony" x2=".5" y2="1"><stop stop-color="#495056"/><stop offset=".5" stop-color="#232d2f"/><stop offset="1" stop-color="#0c1717"/></linearGradient>
    <linearGradient id="yl-back" x2=".2" y2="1"><stop stop-color="#38816e"/><stop offset="1" stop-color="#163f3e"/></linearGradient>`;
}

/** 翻棋使用木牌，牌背不依赖暗子种类或所属阵营。 */
function military(value) {
  const covered = value === JUNQI_RULES.unknown;
  const color = value > 0 ? "#ad2e1e" : "#173d74";
  const content = covered
    ? '<path d="m0-12 3.1 7.8 8.6.6-6.6 5.5L7.3 10 0 5.6-7.3 10l2.2-8.1-6.6-5.5 8.6-.6z" fill="#ecd397"/>'
    : `<text y="7.2" text-anchor="middle" font-size="20.5" font-weight="850" fill="${color}">${pieceName("junqi", value)}</text>`;
  return `<rect x="-32" y="-16" width="64" height="37" rx="5" fill="${covered ? "#0d302b" : "#985623"}"/>
    <rect x="-32" y="-19" width="64" height="37" rx="5" fill="url(#yl-${covered ? "back" : "ivory"})" stroke="#775838" stroke-width=".8"/>
    <rect x="-29" y="-16" width="58" height="31" rx="3.4" fill="none" stroke="${covered ? "#cba468" : color}" opacity=".8"/>${content}`;
}

/** 绘制以原点为中心、一步 50 单位的棋子，外围调用负责坐标变换。 */
export function piece(id, value, playerCount = 2) {
  const rank = Math.abs(value);
  const first = value > 0;
  const ink = first ? "#a63421" : "#302c23";
  if (id === "junqi") return military(value);
  if (id === "chess") {
    const color = first ? "#362b22" : "#f6e5bd";
    return `<g stroke="${color}" color="${rank === 6 ? first ? "#fff9eb" : "#151f1e" : color}" stroke-linejoin="round" stroke-linecap="round"
      stroke-width="${first ? 1.7 : 1.25}" fill="url(#yl-${first ? "ivory" : "ebony"})">
      ${CHESS_PATHS[rank]}<path d="M-11 11h22q4 0 4 4l2 2v2h-34v-2l2-2q0-4 4-4ZM-15 15h30"/></g>`;
  }
  if (id === "xiangqi") {
    return `${stone("boxwood")}<circle r="18" fill="#ffe6b4" stroke="${ink}" stroke-width=".8"/>
      <circle r="16.5" fill="none" stroke="${ink}" stroke-width=".5"/>
      <text y="10" text-anchor="middle" font-size="29" font-family="KaiTi,STKaiti,serif" font-weight="bold"
        fill="${ink}">${pieceName(id, value)}</text>`;
  }
  if (id === "jungle") {
    const color = first ? "#a23424" : "#21528f";
    return `${stone(first ? "red" : "blue")}
      <circle r="18.1" fill="#fff5d8" stroke="#ffda88" stroke-width=".5"/>
      <g transform="translate(0 -3) scale(.93)">${face(rank)}</g>
      <rect x="-12" y="7.2" width="24" height="14" rx="6" fill="${color}"/>
      <text y="18.6" text-anchor="middle" font-size="12.3" font-weight="800" fill="white">${pieceName(id, value)}${rank}</text>`;
  }
  if (id === "halma") {
    const seat = seatForPiece(value);
    const color = ["red", "blue", "green", "purple", "yellow", "cyan"][seat];
    const number = playerCount > 2 ? `<text text-anchor="middle" y="6" fill="#fff" stroke="#24160066"
      stroke-width="2.3" paint-order="stroke" font-size="18" font-weight="bold">${seat + 1}</text>` : "";
    return `<g transform="scale(.91)">${stone(color)}${number}</g>`;
  }
  const finish = first ? "ink" : "snow";
  return id === "reversi" ? `${stone(finish)}<circle r="18.5" fill="${first ? "#283032" : "#fdfbf4"}" opacity=".72"/>` : stone(finish);
}

/** 七枚玩法图标取自棋桌上的真实棋具。 */
export function gameIcon(id) {
  const designs = {
    gomoku: `<g transform="translate(-9 -6) scale(.92)">${stone("snow")}</g><g transform="translate(9 7)">${stone("ink")}</g>`,
    reversi: `<rect x="-26" y="-26" width="52" height="52" rx="7" fill="#3f946e" stroke="#16553e" stroke-width="2"/>
      <path d="M-26 0h52M0-26v52" stroke="#124633" stroke-width="2"/>
      ${[-13,13].flatMap(x => [-13,13].map(y => `<g transform="translate(${x} ${y}) scale(.51)">${stone(x === y ? "snow" : "ink")}</g>`)).join("")}`,
    jungle: `<g transform="scale(1.96)">${face(6)}</g>`,
    halma: `<g transform="translate(0 -12) scale(.73)">${stone("yellow")}</g><g transform="translate(-13 10) scale(.73)">${stone("blue")}</g>
      <g transform="translate(13 10) scale(.73)">${stone("red")}</g>`,
    chess: `<g transform="translate(2 1) scale(1.35)">${piece("chess", -2)}</g>`,
    xiangqi: `<g transform="scale(1.26)">${piece("xiangqi", 1)}</g>`,
    junqi: `<g transform="rotate(-12) scale(.84 1.12)">${military(99)}</g>`,
  };
  return `<svg class="game-icon" viewBox="-32 -32 64 64" aria-hidden="true">${designs[id]}</svg>`;
}
