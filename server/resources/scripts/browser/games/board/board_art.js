import { CAMPS as STAR_CAMPS, HOLES, NEIGHBORS, oppositeCamp } from "../../../common/games/board/halma.js";
import { DENS, RIVER, TRAPS } from "../../../common/games/board/jungle.js";
import { ROADS, RAILS, HEADQUARTERS, CAMPS } from "../../../common/games/board/junqi.js";
import { getBoardVariant } from "../../../common/games/board/board_rules.js";

/** 棋盘逻辑坐标和外框，单位与棋子原图一致。格内棋与交点棋共用同一命中中心。 */
const SIZES = {
  gomoku: [800, 800, 50, 50, 50, 50],
  reversi: [444, 444, 47, 47, 50, 50],
  jungle: [402, 490, 45, 45, 52, 50],
  halma: [700, 762, 50, 34.6, 25, Math.sqrt(3) * 25],
  chess: [444, 444, 47, 47, 50, 50],
  xiangqi: [466, 550, 33, 50, 50, 50],
  junqi: [440, 674, 56, 49, 82, 50],
};
const range = length => Array.from({ length }, (_, i) => i);
const join = values => values.join("");
const line = ([x,y], [u,v]) => `M${x} ${y}L${u} ${v}`;
const at = ([x,y], drawing) => `<g transform="translate(${x} ${y})">${drawing}</g>`;

/** 只旋转位置。字样、兽面与图标始终正向显示。 */
export function layout(id, rotated, camps = [0, 1]) {
  const { width, height } = getBoardVariant(id);
  const [w, h, left, top, dx, dy] = SIZES[id];
  const indices = id === "halma" ? HOLES : range(width * height);
  const centers = [];
  // 每次旋转 60°，第一个视角对应下营；盘面上的字样和座号均保持竖直。
  const viewCamp = camps[Number(rotated)] ?? 0;
  const radians = [0, 3, -2, -1, 2, 1][viewCamp] * Math.PI / 3;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  for (const i of indices) {
    const x = left + i % width * dx;
    const row = Math.floor(i / width);
    const y = top + row * dy + (id === "junqi" && row >= 6 ? 26 : 0);
    if (id === "halma") {
      const u = (i % width - 12) * dx;
      const v = (row - 8) * dy;
      centers[i] = [w / 2 + u * cos - v * sin, h / 2 + u * sin + v * cos];
    } else centers[i] = rotated ? [w - x, h - y] : [x,y];
  }
  return { id, w, h, width, height, indices, centers, rotated, camps, viewCamp };
}

/** 仅绘制与棋子无关的底图，同一棋盘内走棋无需重建。 */
export function boardArt(grid) {
  const { w, h, id } = grid;
  const frame = `<rect x="4" y="4" width="${w - 8}" height="${h - 8}" rx="6" fill="none" stroke="#83491c" opacity=".38"/>
    <rect x="6" y="6" width="${w - 12}" height="${h - 12}" rx="5" fill="none" stroke="#fff2bf" opacity=".38"/>`;
  const art = { gomoku, jungle, halma, reversi: checkerboard, chess: checkerboard, xiangqi, junqi };
  return frame + art[id](grid);
}

/** 在棋盘两侧保留可直接与棋谱核对的坐标。 */
function labels({ id, w, h, width, height, centers }) {
  const size = id === "gomoku" ? 15.5 : 10.8;
  const inset = id === "gomoku" ? 21 : id === "junqi" ? 15 : 11;
  let text = "";
  for (const x of range(width)) {
    const letter = String.fromCharCode((id === "chess" ? 97 : 65) + x);
    const cx = centers[x][0];
    text += `<text x="${cx}" y="${h - inset}">${letter}</text>`;
    if (id === "gomoku") text += `<text x="${cx}" y="${inset + 1}">${letter}</text>`;
  }
  for (const y of range(height)) {
    const cy = centers[y * width][1];
    text += `<text x="${inset + 1}" y="${cy}">${height - y}</text>`;
    if (id === "gomoku") text += `<text x="${w - inset - 1}" y="${cy}">${height - y}</text>`;
  }
  return `<g fill="#573619" font-family="Georgia,serif" font-weight="600" font-size="${size}" text-anchor="middle" dominant-baseline="central">${text}</g>`;
}

/** 15 路交叉点与星位。 */
function gomoku(grid) {
  const lines = range(15).map(i => 50 * (i + 1)).map(n => `M50 ${n}h700M${n} 50v700`);
  const stars = [200, 600].flatMap(x => [200, 600].map(y => [x, y])).concat([[400,400]]);
  return `${labels(grid)}
    <rect x="50" y="50" width="700" height="700" fill="none" stroke="#683b15" stroke-width="2.4"/>
    <path d="${join(lines)}" fill="none" stroke="#523113" stroke-width="1.45"/>
    <g fill="#382310">${join(stars.map(([x,y]) => `<circle cx="${x}" cy="${y}" r="5.8"/>`))}</g>`;
}

/** 黑白棋翻面和西洋棋双色格。 */
function checkerboard(grid) {
  const { id, indices, centers } = grid;
  const chess = id === "chess";
  const dark = chess ? "#548076" : "#228065";
  const light = chess ? "#f2e4c5" : "#268669";
  const squares = join(indices.map(i => {
    const fill = (Math.floor(i / 8) + i) % 2 === 0 ? light : dark;
    return at(centers[i], `<rect x="-25" y="-25" width="50" height="50" fill="${fill}" stroke="${chess ? fill : "#123d31"}" stroke-width="${chess ? .5 : 1}"/>`);
  }));
  const pins = chess ? "" : join([122,322].flatMap(x => [122,322].map(y => `<circle cx="${x}" cy="${y}" r="3" fill="#153c2c"/>`)));
  return `${labels(grid)}${squares}${pins}<rect x="22" y="22" width="400" height="400" fill="none" stroke="#4f371f" stroke-width="2"/>`;
}

/** 象棋九宫、将台、炮台与河界。 */
function xiangqi({ centers: c }) {
  let path = join(range(10).map(y => line(c[y * 9], c[y * 9 + 8])));
  for (let x = 0; x < 9; x++) path += line(c[x], c[36+x]) + line(c[45+x], c[81+x]);
  for (const i of [3,66]) path += line(c[i], c[i+20]) + line(c[i+2], c[i+18]);
  let markings = "";
  for (const i of [19,25,27,29,31,33,35,54,56,58,60,62,64,70]) {
    for (const d of [-1, 1]) {
      if (c[i][0] + 10 * d < 33 || c[i][0] + 10 * d > 433) continue;
      markings += at(c[i], `<path transform="scale(${d} 1)" d="M4 13V4h9M4-13V-4h9"/>`);
    }
  }
  const names = join(range(9).map(i => `<text x="${c[i][0]}" y="${c[i][1] === 50 ? 22 : 537}">${i+1}</text>
    <text x="${c[i+81][0]}" y="${c[i][1] === 50 ? 537 : 22}">${"九八七六五四三二一"[i]}</text>`));
  return `<g stroke="#543413" fill="none" stroke-width="1.25"><rect x="29" y="46" width="408" height="458" stroke-width="2.7"/>
    <rect x="33" y="50" width="400" height="450"/><path d="${path}"/>${markings}</g>
    <g text-anchor="middle" fill="#603710" font-size="12" font-weight="bold">${names}</g>
    <g fill="#573419" text-anchor="middle" font-family="KaiTi,STKaiti,serif" font-weight="bold" font-size="33" letter-spacing="10">
      <text x="140" y="287">楚河</text><text transform="rotate(180 333 275)" x="330" y="287">汉界</text></g>`;
}

/** 兽棋棋盘的波纹、陷阱和双方兽穴。 */
function jungle(grid) {
  const { centers, indices } = grid;
  const tiles = join(indices.map(i => {
    const water = RIVER.includes(i);
    const den = DENS.indexOf(i);
    const trap = TRAPS.findIndex(arr => arr.includes(i));
    const sign = den >= 0 ? den : trap;
    const color = sign === 0 ? "#a53c24" : "#255d97";
    let fill = (Math.floor(i / 7) + i % 7) % 2 === 0 ? "#f0dfac" : "#ead6a0";
    let symbol = "";
    if (water) {
      fill = "#7fc5cf";
      symbol = '<path d="M-19-4q5 5 10 0t10 0t10 0t9 0M-15 4q5 5 10 0t10 0t10 0" fill="none" stroke="#d8f5e9" stroke-width="2"/>';
    } else if (sign !== -1) {
      fill = sign === 0 ? "#f3b892" : "#b8d5dc";
      symbol = den >= 0
        ? `<path d="M-16 14v-19l16-12 16 12v19Z" fill="${color}"/><text y="8" fill="white">穴</text>`
        : `<circle r="16" fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="4 2"/><text y="5" fill="${color}">陷</text>`;
    }
    return at(centers[i], `<rect x="-26" y="-25" width="52" height="50" fill="${fill}" stroke="${water ? "#59a5b5" : "#a7885f"}"/>${symbol}`);
  }));
  return `${labels(grid)}<g text-anchor="middle" font-size="15" font-weight="bold">${tiles}</g>`;
}

/** 六角星共 121 孔。三角形顶点从实际棋孔取值，点击和绘图共用邻接表。 */
function halma({ centers, camps: origins, viewCamp }) {
  const colors = ["#c34729", "#3677ab", "#23895d", "#8553b4", "#d69923", "#079caf"];
  const palette = STAR_CAMPS.map((_, camp) => colors[origins.indexOf(camp)] ?? "#baa268");
  const star = [12,118,124,220,324,318,412,306,300,204,100,106].map(i => centers[i].join(",")).join(" ");
  const camps = join(STAR_CAMPS.map((holes, index) => {
    const points = holes.filter(i => NEIGHBORS[i].filter(j => holes.includes(j)).length === 2);
    const coords = points.map(i => centers[i].join(",")).join(" ");
    const target = index === oppositeCamp(viewCamp);
    const rim = target ? `<polygon points="${coords}" stroke="#fff7cb" stroke-width="49" stroke-linejoin="round" fill="none"/>` : "";
    return rim + `<polygon points="${coords}" fill="${palette[index]}" stroke="${palette[index]}" stroke-width="39" stroke-linejoin="round" opacity=".58"/>`;
  }));
  const lines = join(HOLES.flatMap(i => NEIGHBORS[i].filter(j => j > i).map(j => line(centers[i], centers[j]))));
  const holes = join(HOLES.map(i => {
    const index = STAR_CAMPS.findIndex(camp => camp.includes(i));
    return at(centers[i], `<circle cy="2" r="15.5" fill="#ffedb6"/><circle r="15.6" fill="#744621"/>
      <circle cy="2" r="13.5" fill="${palette[index] ?? "#c88c49"}" stroke="#443722" stroke-opacity=".35"/>`);
  }));
  return `<polygon points="${star}" fill="#fff1c0" stroke="#fff1c0" stroke-linejoin="round" stroke-width="47"/>
    ${camps}<path d="${lines}" stroke="#8f6b3b" stroke-width="1.7"/>${holes}`;
}

/** 按规则边表绘制铁路枕木、单步公路、行营及大本营。 */
function junqi(grid) {
  const { centers, indices } = grid;
  const roads = join(ROADS.map(([a,b]) => line(centers[a], centers[b])));
  const rails = join(RAILS.map(([a,b]) => line(centers[a], centers[b])));
  const posts = join(indices.map(i => {
    if (CAMPS.includes(i)) return at(centers[i], '<ellipse rx="23" ry="18" stroke="#3f6244" stroke-width="2" fill="#d5e2bd"/><text y="5" fill="#33553e">行营</text>');
    const hq = HEADQUARTERS.includes(i);
    return at(centers[i], `<rect x="-26" y="-14" rx="2" width="52" height="28" fill="${hq ? "#e6b486" : "#f2e4bc"}" stroke="#947247"/>
      ${hq ? '<text y="5" fill="#95471e">大本营</text>' : '<circle r="2.5" fill="#947247"/>'}`);
  }));
  return `<rect x="9" y="9" width="422" height="656" rx="4" fill="#efd9a1"/>${labels(grid)}
    <g fill="none" stroke="#534530"><path d="${roads}" stroke-width="1.8"/>
    <path d="${rails}" stroke-width="9"/><path d="${rails}" stroke-width="5" stroke="#f4deaa" stroke-dasharray="5 4"/></g>
    <g text-anchor="middle" font-weight="700" font-size="14">${posts}
    <g font-size="16" fill="#88582f" letter-spacing="5"><text x="140" y="343">山界</text><text x="304" y="343">山界</text></g></g>`;
}
