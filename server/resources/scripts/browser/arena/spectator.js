import { TankRenderer } from '../games/tank/tank_renderer.js';
import { TEAMS } from '../games/tank/tank_ui.js';
import { button, node } from '../shared/tournament_ui.js';

const FRAME_MS = 100;
const RETRY_MS = 1000;
const CELL = 24;
const sprites = new Map();

/** 与原生蛇场使用相同的左下原点、棋盘和蛇身素材。 */
function snakeFrame(canvas, { width, height, beans, players }) {
  if (canvas.width !== width * CELL || canvas.height !== height * CELL) {
    canvas.width = width * CELL;
    canvas.height = height * CELL;
  }
  const ctx = canvas.getContext('2d');
  function tile(file, x, y) {
    if (!sprites.has(file)) {
      const img = new Image();
      img.src = '/image/snake01/' + file + '.png';
      sprites.set(file, img);
    }
    const sprite = sprites.get(file);
    if (sprite.naturalWidth) ctx.drawImage(sprite, x * CELL, (height - 1 - y) * CELL, CELL, CELL);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    tile(!x || !y || x === width - 1 || y === height - 1 ? 'wall1' : 'floor' + ((x + y) % 2 + 1), x, y);
  }
  for (const { x, y } of beans) tile('bean' + ((x + y) % 3 + 1), x, y);
  players.forEach((player, i) => {
    if (!player.isAlive) return;
    for (const { x, y } of player.segments) {
      tile('snake_' + (x === player.position.x && y === player.position.y ? 'head' : 'body') + (i % 9 + 1), x, y);
    }
  });
}

/** 只读最新帧。关闭窗口、跳过帧和重新连接均不向 Worker 发送控制指令。 */
export function localSpectator(tank) {
  const watch = document.getElementById('watch-live');
  const dialog = node('dialog', 'local-spectator');
  const status = node('span'), canvas = node('canvas'), scores = node('div', 'live-scores');
  const heading = node('header');
  dialog.setAttribute('aria-label', '正式赛实时观战');
  heading.append(node('strong', '', '实时观战'), status, button('退出观战', () => dialog.close()));
  dialog.append(heading, canvas, scores);
  document.body.append(dialog);
  let url, timer, connection, renderer, last;
  function draw(frame) {
    const { state, index, tick } = frame;
    const fresh = !last || last.index !== index || last.tick > tick;
    status.textContent = '第 ' + (index + 1) + ' 局 · ' + tick + (tank ? ' 帧' : ' 回合');
    if (tank) {
      renderer ??= new TankRenderer(canvas);
      if (fresh) renderer.reset(state);
      else if (tick !== last.tick) renderer.advance(state);
      renderer.draw(state, state.tanks.map(t => ({ nickname: t.nickname, playerId: String(t.id) })));
    } else snakeFrame(canvas, state);
    canvas.hidden = false;
    const players = tank ? state.tanks : state.players;
    scores.replaceChildren(...players.map((p, i) => {
      const badge = node('span');
      if (tank) badge.style.borderColor = TEAMS[p.team].color;
      else {
        const head = node('img');
        head.alt = '';
        head.src = '/image/snake01/snake_head' + (i % 9 + 1) + '.png';
        badge.append(head);
      }
      const stats = tank ? p.kills + ' 击杀' : '长度 ' + p.length + ' · 体力 ' + p.health;
      const alive = tank ? p.alive : p.isAlive;
      badge.append(p.nickname + ' · ' + (alive ? stats : '已出局'));
      return badge;
    }));
    last = frame;
  }
  async function receive(signal) {
    let delay = FRAME_MS;
    try {
      if (!document.hidden) {
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
        if (!response.ok) throw new Error();
        const { frame } = await response.json();
        if (signal.aborted) return;
        if (frame) draw(frame);
        else { status.textContent = '正在等待比赛画面…'; delay = 350; }
      } else delay = RETRY_MS;
    } catch {
      if (signal.aborted) return;
      status.textContent = '画面中断，正在重连…';
      delay = RETRY_MS;
    }
    if (!signal.aborted) timer = setTimeout(() => receive(signal), delay);
  }
  function disconnect() {
    connection?.abort();
    clearTimeout(timer);
    last = undefined;
  }
  function open() {
    if (!url || dialog.open) return;
    disconnect();
    status.textContent = '正在连接比赛…';
    canvas.hidden = true;
    scores.replaceChildren();
    dialog.showModal();
    connection = new AbortController();
    void receive(connection.signal);
  }
  watch.onclick = open;
  dialog.onclose = () => { if (!dialog.open) disconnect(); };
  return {
    update(next) {
      if (next === url) return;
      url = next;
      watch.hidden = !url;
      disconnect();
      dialog.close();
      if (url && !document.querySelector('dialog[open]') && !location.hash) open();
    },
  };
}
