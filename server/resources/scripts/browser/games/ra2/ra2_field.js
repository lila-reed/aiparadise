import { node } from './ra2_ui.js';

const FIELD_SIZE = 560;
const MARGIN = 32;
const GRID_STEPS = 8;
const COLORS = ['#ff8d76', '#78c5ff', '#66e0ab', '#f9d171', '#d8aeff', '#65e5ec', '#ffacd4', '#e3ef9c'];

/** 绘制经验证的公开地形分类，所有标志均为统计图中的几何点。 */
function fieldBackground(lines, x, y) {
  const plane = node('canvas');
  plane.width = plane.height = FIELD_SIZE;
  const ctx = plane.getContext('2d');
  ctx.fillStyle = '#10232c';
  ctx.fillRect(0, 0, FIELD_SIZE, FIELD_SIZE);
  const tiles = node('canvas');
  tiles.width = lines[0].length;
  tiles.height = lines.length;
  const pixels = tiles.getContext('2d');
  lines.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const value = Number(row[i]);
      if (!value) continue;
      pixels.fillStyle = value & 3 ? '#324b49' : '#244961';
      pixels.fillRect(i, j, 1, 1);
    }
  });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tiles, MARGIN, MARGIN, x(tiles.width) - MARGIN, y(tiles.height) - MARGIN);
  ctx.strokeStyle = 'rgba(221,244,248,.10)';
  ctx.fillStyle = '#90afb8';
  ctx.font = '14px monospace';
  ctx.textAlign = 'center';
  for (let i = 0; i <= GRID_STEPS; i++) {
    const col = Math.round((tiles.width - 1) * i / GRID_STEPS);
    const row = Math.round((tiles.height - 1) * i / GRID_STEPS);
    ctx.beginPath();
    ctx.moveTo(x(col), MARGIN);
    ctx.lineTo(x(col), y(tiles.height));
    ctx.moveTo(MARGIN, y(row));
    ctx.lineTo(x(tiles.width), y(row));
    ctx.stroke();
    if (!(i % 2)) {
      ctx.fillText(String(col), x(col), 21);
      ctx.fillText(String(row), 15, y(row) + 5);
    }
  }
  return plane;
}

/** 同一采样帧中以席位着色，指向散点可查最近单位的坐标和生命值。 */
export function createField(board, names, roster) {
  const lines = board?.passability;
  if (!lines?.length || !lines[0].length) return null;
  const host = node('div', 'field');
  const canvas = node('canvas');
  canvas.width = canvas.height = FIELD_SIZE;
  canvas.setAttribute('role', 'img');
  const scale = (FIELD_SIZE - 2 * MARGIN) / Math.max(lines.length, lines[0].length);
  const axis = v => MARGIN + v * scale;
  const background = fieldBackground(lines, axis, axis);
  const ctx = canvas.getContext('2d');
  const legend = node('div', 'legend');
  const detail = node('p', 'minor');
  const items = names.map((name, i) => {
    const row = node('div');
    const mark = node('i');
    mark.style.background = COLORS[i];
    row.append(mark, node('strong', '', (i + 1) + 'P ' + name), node('small', 'minor'));
    legend.append(row);
    return row;
  });
  const hint = '方框为起点，圆点为在场单位。点选位置查看单位详情。';
  legend.append(detail);
  host.append(canvas, legend);
  let positions = [];
  function inspect(event) {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * FIELD_SIZE / rect.width;
    const y = (event.clientY - rect.top) * FIELD_SIZE / rect.height;
    let closest, min = 16 * 16;
    for (const unit of positions) {
      const d = (axis(unit.x) - x) ** 2 + (axis(unit.y) - y) ** 2;
      if (d < min) { min = d; closest = unit; }
    }
    detail.textContent = closest ? closest.player + 'P · ' + closest.type + ' #' + closest.id + ' · 坐标 (' +
      closest.x + ', ' + closest.y + ') · 生命 ' + closest.hp + ' / ' + closest.maxHp : hint;
  }
  canvas.onpointermove = inspect;
  canvas.onpointerdown = inspect;
  return {
    host,
    draw(sample) {
      positions = sample.positions ?? [];
      detail.textContent = hint;
      canvas.setAttribute('aria-label', '第 ' + sample.tick + ' 帧部队分布，共 ' + positions.length + ' 个实体');
      ctx.drawImage(background, 0, 0);
      ctx.lineWidth = 2;
      ctx.font = 'bold 19px monospace';
      const counts = names.map(() => 0);
      for (const unit of positions) {
        const index = unit.player - 1;
        counts[index]++;
        ctx.beginPath();
        ctx.arc(axis(unit.x), axis(unit.y), 4.3, 0, 2 * Math.PI);
        ctx.strokeStyle = '#0e2028';
        ctx.stroke();
        ctx.fillStyle = COLORS[index];
        ctx.fill();
      }
      items.forEach((item, i) => {
        item.lastElementChild.textContent = '第 ' + roster[i].team + ' 队 · ' + counts[i] + ' 个实体';
        const start = board.starts[i];
        if (!start) return;
        const x = axis(start.x), y = axis(start.y);
        ctx.strokeStyle = ctx.fillStyle = COLORS[i];
        ctx.strokeRect(x - 10, y - 10, 20, 20);
        ctx.strokeStyle = '#0e2028';
        ctx.strokeText(String(i + 1), x - 6, y - 15);
        ctx.fillText(String(i + 1), x - 6, y - 15);
      });
    },
  };
}
