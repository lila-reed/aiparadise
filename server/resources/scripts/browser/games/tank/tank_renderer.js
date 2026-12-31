import { TANK_RULES } from '../../../common/games/tank/tank_engine.js';
import { TEAMS } from './tank_ui.js';

const { width: W, height: H } = TANK_RULES;
const TAU = Math.PI * 2;
const THEMES = {
  depot: { base: '#c7a477', light: '#efd19a', edge: '#866848', paint: '#fff1c9', lid: '#67736d', top: '#9ca692' },
  canal: { base: '#73949c', light: '#a5c5c9', edge: '#405866', paint: '#d0eced', lid: '#435e72', top: '#819baa' },
  maze: { base: '#899466', light: '#b7bf86', edge: '#526043', paint: '#ebedbf', lid: '#59645a', top: '#96a084' },
  fort: { base: '#a77d71', light: '#dbb498', edge: '#654749', paint: '#ffe3c9', lid: '#555969', top: '#9297a4' },
};
const SUPPLY_COLORS = { shield: '#58dfef', spread: '#ffbf44', rapid: '#b4fc7a' };

/** 缓存层与主画布共用逻辑坐标，贴图按设备像素密度生成。 */
function makeLayer(scale) {
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  return ctx;
}

function box(ctx, x, y, w, h, radius, fill) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
}

function circle(ctx, x, y, r, fill, stroke, width = 1) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
}

/** 地面细节使用自己的随机序列，完全不消耗战场的随机数。 */
function paintFloor(ctx, state) {
  const theme = THEMES[state.arena];
  let seed = state.seed;
  const random = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296);
  const ground = ctx.createRadialGradient(W * 0.44, H * 0.38, 40, W / 2, H / 2, W * 0.65);
  ground.addColorStop(0, theme.light);
  ground.addColorStop(0.65, theme.base);
  ground.addColorStop(1, theme.edge);
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, W, H);
  // 错落的地砖接缝、螺帽、碎屑，以及磨旧的车道标线。
  for (let y = 0; y < H; y += 48) {
    for (let x = 0; x < W; x += 48) {
      ctx.fillStyle = random() > 0.5 ? '#fffbd809' : '#31281707';
      ctx.fillRect(x + 0.5, y + 0.5, 47, 47);
      ctx.strokeStyle = '#23281216';
      ctx.lineWidth = 0.8;
      ctx.strokeRect(x, y, 48, 48);
      ctx.fillStyle = '#352b212a';
      ctx.fillRect(x - 1, y - 1, 2, 2);
    }
  }
  for (let i = 0; i < 5400; i++) {
    const x = random() * W, y = random() * H;
    ctx.fillStyle = random() > 0.5 ? '#32291f1c' : '#fff5dd29';
    ctx.fillRect(x, y, 0.5 + random() * 2.6, random() * 1.8);
  }
  ctx.save();
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.paint;
  ctx.setLineDash([17, 15]);
  ctx.strokeRect(26, 26, W - 52, H - 52);
  ctx.beginPath();
  ctx.moveTo(W / 2, 28); ctx.lineTo(W / 2, H - 28); ctx.stroke();
  ctx.setLineDash([]);
  circle(ctx, W / 2, H / 2, 44, null, theme.paint, 3);
  circle(ctx, W / 2, H / 2, 35, null, theme.paint, 1.5);
  ctx.fillStyle = theme.paint;
  ctx.fillRect(W / 2 - 13, H / 2 - 2, 26, 4);
  ctx.fillRect(W / 2 - 2, H / 2 - 13, 4, 26);
  ctx.textAlign = 'center';
  ctx.font = '900 38px Consolas, monospace';
  for (const [x, y, angle] of [[67, 68, 0], [W - 67, H - 68, Math.PI]]) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(angle);
    ctx.fillText('0' + (Object.keys(THEMES).indexOf(state.arena) + 1), 0, 13);
    for (let i = 0; i < 4; i++) {
      ctx.transform(1, 0, -0.38, 1, 0, 0);
      ctx.fillRect(38 + i * 10, -12, 5, 24);
      ctx.transform(1, 0, 0.38, 1, 0, 0);
    }
    ctx.restore();
  }
  ctx.restore();
  // 旧履带印和散布在场边的石砾。
  for (let i = 0; i < 15; i++) {
    ctx.save();
    ctx.translate(random() * W, random() * H);
    ctx.rotate(random() * TAU);
    ctx.fillStyle = '#271f1312';
    const length = 9 + Math.floor(random() * 36);
    for (let j = 0; j < length; j++) {
      ctx.fillRect(j * 4.5, -12, 2, 5);
      ctx.fillRect(j * 4.5, 7, 2, 5);
    }
    ctx.restore();
  }
  for (let i = 0; i < 150; i++) {
    const x = random() * W, y = random() * H;
    if (Math.min(x, y, W - x, H - y) > 83 && random() < 0.8) continue;
    for (let j = 0; j < 5; j++) {
      const px = x + random() * 25, py = y + random() * 16, size = 0.5 + random() * 2;
      circle(ctx, px, py + 1.2, size, '#2a241e45');
      circle(ctx, px, py, size, random() < 0.5 ? '#ffefba62' : '#70685577');
    }
  }
  ctx.strokeStyle = '#1e26298c'; ctx.lineWidth = 9; ctx.strokeRect(0, 0, W, H);
  for (const wall of state.walls) paintCover(ctx, wall, theme);
}

/** 以碰撞矩形为准画分段钢制掩体，伸出矩形的只有投影。 */
function paintCover(ctx, { x, y, w, h }, theme) {
  ctx.save();
  ctx.translate(x, y);
  if (h > w) {
    ctx.translate(w, 0);
    ctx.rotate(Math.PI / 2);
    [w, h] = [h, w];
  }
  ctx.shadowColor = '#16191bb0'; ctx.shadowBlur = 6;
  ctx.shadowOffsetX = 3; ctx.shadowOffsetY = 6;
  box(ctx, 0, 0, w, h, 4, '#222a28');
  ctx.shadowColor = 'transparent';
  const lid = ctx.createLinearGradient(0, 1, 0, h);
  lid.addColorStop(0, theme.top);
  lid.addColorStop(0.65, theme.lid);
  lid.addColorStop(1, '#414c48');
  box(ctx, 1, 1, w - 2, h - 5, 3, lid);
  ctx.fillStyle = '#ffffff52'; ctx.fillRect(3, 1.5, w - 6, 1.5);
  const bays = Math.max(1, Math.round(w / 43));
  for (let j = 0; j < bays; j++) {
    const left = 5 + j * (w - 10) / bays;
    const span = (w - 10) / bays - 2;
    box(ctx, left, 5, span, h - 13, 2, '#2435368f');
    box(ctx, left + 1.5, 6.5, span - 3, h - 16, 1, theme.lid);
    for (const end of [left + 4, left + span - 4]) {
      for (const v of [9, h - 12]) circle(ctx, end, v, 1.2, '#22302e');
    }
    if (h > 38) {
      for (let v = h / 2 - 7; v <= h / 2 + 5; v += 4) {
        ctx.fillStyle = '#13222392'; ctx.fillRect(left + 7, v, span - 14, 2);
      }
    }
  }
  for (const left of [1, w - 6]) {
    ctx.fillStyle = '#232e2b';
    ctx.fillRect(left, 3, 5, h - 7);
    ctx.fillStyle = '#edb64f';
    for (let i = 5; i <= h - 9; i += 8) {
      ctx.beginPath(); ctx.moveTo(left, i + 2); ctx.lineTo(left + 5, i);
      ctx.lineTo(left + 5, i + 4); ctx.lineTo(left, i + 6); ctx.fill();
    }
  }
  ctx.restore();
}

/** 在选图区域展示真实的掩体轮廓。 */
export function paintMapThumbnail(canvas, state) {
  canvas.width = 240; canvas.height = 144;
  const ctx = canvas.getContext('2d');
  ctx.scale(canvas.width / W, canvas.height / H);
  const theme = THEMES[state.arena];
  ctx.fillStyle = theme.base; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#ffffff77'; ctx.lineWidth = 6;
  ctx.strokeRect(25, 25, W - 50, H - 50);
  for (const { x, y, w, h } of state.walls) box(ctx, x, y, w, h, 3, '#263431');
  for (const tank of state.tanks) circle(ctx, tank.x, tank.y, 23, TEAMS[tank.team].color, '#101c20', 6);
}


/** 车身跟随物理朝向，炮口后坐和履带滚动只影响画面。 */
function paintTank(ctx, tank, player, tick, preview) {
  const { color, dark } = TEAMS[tank.team];
  ctx.save();
  ctx.translate(tank.x, tank.y);
  if (!tank.alive) {
    circle(ctx, 0, 0, 21, '#291f1d49');
    ctx.rotate(tank.angle);
    box(ctx, -14, -12, 26, 23, 5, '#35312d95');
    box(ctx, 1, 4, 17, 5, 2, '#27252385');
    circle(ctx, -3, 1, 8, '#252621af');
    ctx.restore();
    return;
  }
  if (tank.shield || tank.spawnShieldTicks > 0 && !preview) {
    const r = 23 + Math.sin(tick * 0.25);
    circle(ctx, 0, 0, r, '#a9ebff47', '#ebffffc0', 2);
    circle(ctx, 0, 0, r + 2, null, '#27677f8f');
  }
  ctx.save();
  ctx.rotate(tank.angle);
  ctx.shadowColor = '#19140cd0'; ctx.shadowBlur = 5; ctx.shadowOffsetX = 2; ctx.shadowOffsetY = 4;
  box(ctx, -17, -15, 33, 30, 6, '#1c262b');
  ctx.shadowColor = 'transparent';
  for (const y of [-15, 8]) {
    box(ctx, -17, y, 33, 7, 2.5, '#1a272b');
    for (let i = 0; i < 8; i++) {
      box(ctx, -15.5 + i * 3.9, y + 1, 2.6, 5, 0.7, i % 2 ? '#657070' : '#485559');
    }
  }
  box(ctx, -14, -11, 28, 22, 4, dark);
  box(ctx, -13, -10, 26, 18, 3, color);
  box(ctx, -12, -9, 23, 2, 1, '#ffffff78');
  for (const y of [-7, 5]) box(ctx, -15, y, 3, 4, 1, '#ffcf77');
  for (let i = 0; i < 3; i++) box(ctx, -12 + i * 2, -4, 1.2, 8, 0.5, '#132127af');
  const recoil = Math.max(0, tank.cooldown - TANK_RULES.cooldown + 3);
  box(ctx, 3 - recoil, -3.5, 21, 7, 1.5, '#142329');
  box(ctx, 4 - recoil, -2.1, 19, 3.7, 1, '#acbbba');
  box(ctx, 19 - recoil, -4.4, 7, 8.8, 1.5, '#202e35');
  box(ctx, 20 - recoil, -3, 4, 5, 0.8, '#83969a');
  circle(ctx, 0, 0, 9, dark, '#192631', 1.5);
  circle(ctx, 0, -1.3, 7.5, color, '#ffffff49');
  circle(ctx, -1, -1.3, 4.1, dark);
  box(ctx, -3.7, -3.7, 5.4, 3.2, 1.2, '#e1ede47a');
  if (recoil > 0) circle(ctx, 27, 0, 2 + recoil, '#fff4ad');
  ctx.restore();
  const human = player.playerId.startsWith('human-');
  if (human) {
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath(); ctx.arc(0, 0, 23, i * Math.PI / 2 + 0.2, i * Math.PI / 2 + 1.22); ctx.stroke();
    }
  }
  const chars = [...player.nickname];
  const label = chars.length > 9 ? chars.slice(0, 8).join('') + '…' : player.nickname;
  ctx.font = 'bold 13px "Microsoft YaHei UI", system-ui';
  const width = Math.max(39, ctx.measureText(label).width + 24);
  const x = Math.max(width / 2 - tank.x + 3, Math.min(W - width / 2 - tank.x - 3, 0));
  const y = tank.y < 58 ? 37 : -38;
  box(ctx, x - width / 2, y - 10, width, 20, 5, '#0a181df0');
  circle(ctx, x - width / 2 + 9, y, 3.4, color);
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(label, x + 5, y);
  if (tank.power && !tank.powerTicks) circle(ctx, x + width / 2, y - 8, 4, SUPPLY_COLORS[tank.power], '#123b3a', 2);
  ctx.restore();
}

/** 三种补给以独立颜色和图形区分。 */
function paintSupply(ctx, pickup, tick) {
  const color = SUPPLY_COLORS[pickup.type];
  ctx.save();
  ctx.translate(pickup.x, pickup.y);
  circle(ctx, 0, 0, 19 + 2 * Math.cos(tick / 6), null, '#fefdfbaa', 1.5);
  ctx.shadowColor = '#172f33aa'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 3;
  box(ctx, -13, -13, 26, 26, 7, '#11232c');
  ctx.shadowColor = 'transparent';
  box(ctx, -11, -11, 22, 22, 5, color);
  ctx.fillStyle = '#16292c';
  if (pickup.type === 'shield') {
    ctx.beginPath(); ctx.moveTo(-7, -6); ctx.lineTo(0, -8); ctx.lineTo(7, -6);
    ctx.quadraticCurveTo(8, 5, 0, 8); ctx.quadraticCurveTo(-8, 5, -7, -6); ctx.fill();
  } else if (pickup.type === 'rapid') {
    ctx.beginPath(); ctx.moveTo(1, -9); ctx.lineTo(-7, 1); ctx.lineTo(-1, 1);
    ctx.lineTo(-3, 9); ctx.lineTo(7, -2); ctx.lineTo(1, -2); ctx.fill();
  } else {
    for (const angle of [-0.52, 0, 0.52]) {
      ctx.save(); ctx.rotate(angle); box(ctx, -1.7, -9, 3.4, 7, 1.7, '#16292c'); ctx.restore();
    }
    circle(ctx, 0, 5, 2.8, '#16292c');
  }
  ctx.restore();
}

/** 只投影公开状态。画布不修改游戏，播放录像也使用相同的渲染路径。 */
export class TankRenderer {
  constructor(canvas) {
    this.scale = Math.min(2, Math.max(1, Math.ceil(window.devicePixelRatio || 1)));
    canvas.width = W * this.scale;
    canvas.height = H * this.scale;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.ctx.scale(this.scale, this.scale);
    this.floor = makeLayer(this.scale);
  }

  /** 重建静态地面并清空上一局特效。 */
  reset(state) {
    paintFloor(this.floor, state);
    this.last = state.tanks.map(tank => ({ ...tank }));
    this.bursts = [];
    this.shot = state.nextBulletId;
  }

  /** 物理步结束时采样履带与爆炸点，回放快进不会漏掉短暂事件。 */
  advance(state) {
    let explosion = false;
    for (const tank of state.tanks) {
      const prev = this.last[tank.id];
      if (prev.alive && !tank.alive) {
        this.bursts.push({ x: tank.x, y: tank.y, tick: state.tick });
        explosion = true;
      }
      if (prev.alive && Math.hypot(tank.x - prev.x, tank.y - prev.y) > 1) {
        const ctx = this.floor;
        ctx.save();
        ctx.translate(prev.x, prev.y); ctx.rotate(prev.angle);
        ctx.fillStyle = '#26261721';
        for (const y of [-13, 8]) ctx.fillRect(-7, y, 2.6, 5);
        ctx.restore();
      }
      Object.assign(prev, tank);
    }
    this.bursts = this.bursts.filter(burst => state.tick - burst.tick < 18);
    const fired = state.nextBulletId !== this.shot;
    this.shot = state.nextBulletId;
    return explosion ? 'explosion' : fired ? 'shot' : null;
  }

  /** 渲染当前帧，爆炸按物理帧计时，暂停时保持静止。 */
  draw(state, players, preview = false) {
    const ctx = this.ctx;
    ctx.drawImage(this.floor.canvas, 0, 0, W, H);
    for (const pickup of state.pickups) paintSupply(ctx, pickup, state.tick);
    for (const alive of [false, true]) {
      for (const tank of state.tanks) {
        if (tank.alive === alive) paintTank(ctx, tank, players[tank.id], state.tick, preview);
      }
    }
    for (const bullet of state.bullets) {
      const { x, y, vx, vy, owner } = bullet;
      const { color } = TEAMS[state.tanks[owner].team];
      ctx.beginPath(); ctx.moveTo(x - vx / 18, y - vy / 18); ctx.lineTo(x, y);
      ctx.lineWidth = 5; ctx.strokeStyle = color + 'b5'; ctx.stroke();
      circle(ctx, x, y, 4.6, '#fff7cc', '#412920', 1.5);
      circle(ctx, x, y, 2.4, color);
    }
    for (const burst of this.bursts) {
      const age = (state.tick - burst.tick) / 18;
      ctx.save();
      ctx.translate(burst.x, burst.y);
      ctx.globalAlpha = 1 - age;
      circle(ctx, 0, 0, 14 + 33 * age, '#fa90295e', '#fff7a0', 2);
      for (let i = 0; i < 13; i++) {
        ctx.rotate(TAU / 13);
        const distance = 8 + (28 + (i * 13) % 35) * age;
        const size = (1 - age) * (i % 3 ? 5 : 12);
        circle(ctx, distance, 0, size, i % 3 ? '#fff0a1' : '#ff763b');
      }
      ctx.restore();
    }
  }
}
