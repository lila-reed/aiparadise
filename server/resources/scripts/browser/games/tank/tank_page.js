import { initializeUserBar } from '../../auth/user-bar.js';
import { createTankGame, tankView, TANK_RULES } from '../../../common/games/tank/tank_engine.js';
import { ArenaChallenge } from '../../arena/challenge.js';
import TankBot from '../../../common/games/tank/tank_bot.js';
import { TankMatch, tankReplayGames } from '../../../common/games/tank/tank_match.js';
import { TANK_ARENAS } from '../../../common/games/tank/tank_protocol.js';
import { TankStage } from './tank_stage.js';
import { paintMapThumbnail } from './tank_renderer.js';
import { element, icon, node, selectChoice, setupTankPage } from './tank_ui.js';

/** 每项依出生位列出阵营。P1 优先在左侧，P2 可选对手或队友。 */
const FORMATIONS = [
  ['单挑　1 对 1', [0, 1]],
  ['小队战　2 对 2', [0, 0, 1, 1]],
  ['小队战　3 对 3', [0, 0, 0, 1, 1, 1]],
  ['突围　1 对 2', [0, 0, 1]],
  ['突围　1 对 3', [0, 0, 0, 1]],
  ['突围　1 对 4', [0, 0, 0, 0, 1]],
  ['突围　1 对 5', [0, 0, 0, 0, 0, 1]],
  ['以少胜多　2 对 3', [0, 0, 0, 1, 1]],
  ['以少胜多　2 对 4', [0, 0, 0, 0, 1, 1]],
  ['三队交锋　2 对 2 对 2', [0, 0, 2, 2, 1, 1]],
  ...[3, 4, 5, 6].map(count => ['自由混战　' + count + ' 辆车', Array.from({ length: count }, (_, i) => i)]),
];
const CALLSIGNS = ['赤狐', '闪电', '猎鹰', '灰狼', '极光', '夜隼'];
const KEYSETS = [
  ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'Space', 'KeyE'],
  ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Slash'],
];
const REPLAY_BYTE_LIMIT = 12 * 1024 * 1024;
const formation = element('formation');
const drivers = element('drivers');
const cooperate = element('cooperate');
const seed = element('seed');
const start = element('start');
const guide = element('guide');
const keys = new Set();
const taps = new Set();
const touches = new Map();
const stage = new TankStage(element('stage'), { readControls, onChange: updatePanel, beforeStep, onStepError });
const challenge = new ArenaChallenge('tank', () => { if (stage.preview) preview(); });
let challenger;
const touchPad = element('touch-pad');
let mouseTarget;
let arena = 'canal';
let humans = 1;
let seats = [];

let localUser;
setupTankPage();
void initializeUserBar(user => {
  localUser = user;
  if (stage.preview) preview();
});

/** 避免短促点击在相邻物理帧之间丢失。 */
function readControls() {
  const active = code => keys.has(code) || taps.has(code) || [...touches.values()].includes(code);
  const actions = [];
  seats.slice(0, KEYSETS.length).forEach((seat, index) => {
    const [forward, back, left, right, fire, use] = KEYSETS[index];
    actions[seat] = {
      turn: Number(active(right)) - Number(active(left)),
      throttle: Number(active(forward)) - Number(active(back)),
      fire: active(fire), use: active(use),
    };
  });
  if (seats.length === 3 && mouseTarget) {
    const tank = stage.match.state.tanks[seats[2]];
    const dx = mouseTarget.x - tank.x;
    const dy = mouseTarget.y - tank.y;
    const distance = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx) - tank.angle;
    const delta = Math.atan2(Math.sin(angle), Math.cos(angle));
    actions[tank.id] = {
      turn: distance < 4 ? 0 : Math.max(-1, Math.min(1, delta * TANK_RULES.tickRate / TANK_RULES.turnSpeed)),
      throttle: Math.max(0, Math.cos(delta)) * Math.min(1, Math.max(0, (distance - TANK_RULES.radius) / 55)),
      fire: active('MouseFire'), use: active('MouseUse'),
    };
  }
  taps.clear();
  return actions;
}

function releaseControls() {
  keys.clear();
  taps.clear();
  touches.clear();
  mouseTarget = null;
  for (const button of document.querySelectorAll('[data-control]')) button.classList.remove('held');
}

/** 操作仅在实战时接管键盘，不影响设置表单与对话框。 */
window.addEventListener('keydown', event => {
  if (guide.open || stage.preview || !stage.match || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.code === 'KeyP') {
    event.preventDefault();
    if (!event.repeat && !stage.finished) stage.toggle();
    return;
  }
  if (!stage.running || stage.replay || !KEYSETS.slice(0, humans).some(set => set.includes(event.code))) return;
  event.preventDefault();
  keys.add(event.code);
  if (!event.repeat) taps.add(event.code);
});
window.addEventListener('keyup', event => keys.delete(event.code));
window.addEventListener('blur', () => {
  releaseControls();
  if (stage.running && !stage.replay && humans) stage.pause();
});

/** P3 使用战场坐标指向驾驶，移出画布立即释放油门和鼠标按键。 */
function pointAt(event) {
  if (humans !== 3 || !stage.running || stage.replay || event.pointerType !== 'mouse') return;
  const rect = stage.canvas.getBoundingClientRect();
  mouseTarget = {
    x: (event.clientX - rect.left) * TANK_RULES.width / rect.width,
    y: (event.clientY - rect.top) * TANK_RULES.height / rect.height,
  };
  for (const [bit, code] of [[1, 'MouseFire'], [2, 'MouseUse']]) {
    if (event.buttons & bit) {
      if (!keys.has(code)) taps.add(code);
      keys.add(code);
    } else keys.delete(code);
  }
}
for (const type of ['pointerdown', 'pointermove', 'pointerup']) stage.canvas.addEventListener(type, pointAt);
stage.canvas.onpointerleave = () => {
  mouseTarget = null;
  keys.delete('MouseFire');
  keys.delete('MouseUse');
};
stage.canvas.oncontextmenu = event => {
  if (humans === 3 && stage.running && !stage.replay) event.preventDefault();
};
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement === stage.host) stage.host.append(touchPad);
  else stage.host.after(touchPad);
  releaseControls();
});

for (const button of document.querySelectorAll('[data-control]')) {
  button.addEventListener('pointerdown', event => {
    if (!stage.running || stage.replay) return;
    event.preventDefault();
    button.setPointerCapture(event.pointerId);
    touches.set(event.pointerId, button.dataset.control);
    taps.add(button.dataset.control);
    button.classList.add('held');
  });
  button.addEventListener('lostpointercapture', event => {
    touches.delete(event.pointerId);
    if (![...touches.values()].includes(button.dataset.control)) button.classList.remove('held');
  });
}

/** 随机种子保留在面板内，同样的阵容可在同一地形重开。 */
function randomize() {
  seed.value = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
}

function updatePanel() {
  releaseControls();
  const { preview, running, replay, finished } = stage;
  if (finished || replay) challenge.close();
  element('options').disabled = !preview;
  element('reset').hidden = preview;
  element('import').disabled = running;
  element('controls-hint').hidden = replay;
  touchPad.hidden = !humans || preview || replay || finished;
  stage.host.dataset.mouse = String(humans === 3 && running && !replay);
  element('second-controls').hidden = humans < 2;
  element('third-controls').hidden = humans !== 3;
  element('controls-hint').firstElementChild.hidden = !humans;
  start.replaceChildren(icon(preview ? 'play' : finished ? 'repeat' : running ? 'pause' : 'play'),
    preview ? humans ? '开始对战' : '开始观战' : finished ? replay ? '重新播放' : '再来一局' : running ? '暂停' : '继续');
  element('setup-hint').textContent = replay ? '可选择局次，拖动进度条定位，或下载当前一局。'
    : humans === 3 ? '第三位玩家用鼠标指向驾驶，左键开火、右键使用道具。'
    : humans ? '最后存活的一方获胜。小心反弹的炮弹和友军火力。' : '所有车辆由 Bot 操控。可调整倍速，也可随时下载录像。';
}

/** 每到决策帧只请求一次，暂停、继续可复用相同帧的结果。 */
function beforeStep({ state }) {
  const agent = challenger;
  if (!agent || state.tick % TANK_RULES.decisionTicks) return;
  if (!state.tanks[agent.id].alive) {
    if (challenge.path) challenge.close();
    return;
  }
  if (state.tick !== agent.tick) {
    agent.tick = state.tick;
    agent.pending = challenge.decide(tankView(state, agent.id)).then(command => { agent.command = command; });
  }
  return agent.pending;
}

function onStepError(error) {
  preview();
  element('notice').textContent = error.message;
  element('notice').hidden = false;
}

/** 以同样的种子生成缩略图和战场，切换设置不消耗游戏时间。 */
function preview() {
  challenge.close();
  challenger = null;
  formation.options[0].disabled = humans === 3;
  if (humans === 3 && formation.value === '0') formation.value = String(FORMATIONS.findIndex(([, teams]) => new Set(teams).size === 3 && teams.length === 3));
  const teams = FORMATIONS[Number(formation.value)][1];
  const first = teams.length - 1;
  const canCooperate = humans >= 2 && teams.some((team, i) => team === teams[first] && i !== first);
  element('cooperate-row').hidden = !canCooperate;
  const options = { arena, teams, seed: seed.checkValidity() ? Number(seed.value) : 0 };
  const state = createTankGame(options);
  const second = canCooperate && cooperate.checked ? teams.indexOf(teams[first])
    : state.tanks.filter(tank => tank.team !== teams[first]).sort((a, b) => b.x - a.x)[0].id;
  seats = [first, second].slice(0, humans);
  if (humans === 3) {
    const remaining = state.tanks.filter(tank => !seats.includes(tank.id));
    const third = remaining.find(tank => !seats.some(seat => teams[seat] === tank.team)) ?? remaining[0];
    seats.push(third.id);
  }
  const players = teams.map((_, id) => {
    const human = seats.indexOf(id) + 1;
    return human ? { playerId: 'human-' + human, nickname: '玩家 ' + human }
      : { playerId: 'bot-' + id, nickname: CALLSIGNS[id] };
  });
  const controllers = teams.map((_, id) => seats.includes(id) ? null : new TankBot());
  if (challenge.selected) {
    const id = teams.findIndex((team, i) => !seats.includes(i) && team !== teams[seats[0]]);
    if (id >= 0) {
      const agent = challenger = { id, tick: -1 };
      controllers[id] = { decide: () => agent.command };
      players[id].nickname = challenge.selected.nickname;
      challenge.hint.textContent = '对手为 ' + challenge.selected.nickname + '。暂停超过 90 秒需重新开局。';
    } else challenge.hint.textContent = '请调整对战阵型，给玩家 1 留一个机器人对手。';
  }
  const profiles = players.map((_, id) => id === seats[0] ? localUser : id === challenger?.id ? challenge.selected : null);
  stage.load(new TankMatch(options, players, controllers), true, profiles);
  selectChoice(drivers, humans);
  selectChoice(element('arenas'), arena);
  for (const button of element('arenas').children) {
    paintMapThumbnail(button.querySelector('canvas'), createTankGame({ ...options, arena: button.dataset.value }));
  }
  element('notice').hidden = true;
}

for (const [value, label] of Object.entries(TANK_ARENAS)) {
  const button = node('button', 'map-option');
  button.type = 'button';
  button.dataset.value = value;
  button.append(document.createElement('canvas'), node('span', '', label));
  button.onclick = () => { arena = value; preview(); };
  element('arenas').append(button);
}
for (const button of drivers.children) {
  button.onclick = () => { humans = Number(button.dataset.value); preview(); };
}
formation.replaceChildren(...FORMATIONS.map(([name], i) => new Option(name, i)));
formation.value = challenge.direct ? '0' : '1';
formation.onchange = cooperate.onchange = seed.oninput = preview;
element('random').onclick = () => { randomize(); preview(); };
element('reset').onclick = () => { if (!seed.checkValidity()) randomize(); preview(); };
element('open-guide').onclick = () => { if (stage.running) stage.pause(); guide.showModal(); };
start.onclick = async () => {
  if (stage.preview || (stage.finished && !stage.replay)) {
    if (!seed.reportValidity()) return;
    if (stage.finished) preview();
    try {
      challenge.validate();
      if (challenge.selected) {
        element('options').disabled = element('import').disabled = start.disabled = true;
        await challenge.open(challenger?.id ?? -1, stage.match.state.seed);
        if (!challenge.path) return;
      }
    } catch (error) {
      onStepError(error);
      return;
    } finally { start.disabled = false; }
    stage.play();
  } else stage.toggle();
  if (stage.running) {
    stage.canvas.focus({ preventScroll: true });
    if (window.innerWidth < 950) stage.host.scrollIntoView({ block: 'start' });
  }
};

const input = element('replay-input');
element('import').onclick = () => input.click();
input.onchange = async () => {
  const [file] = input.files;
  if (!file) return;
  try {
    if (file.size > REPLAY_BYTE_LIMIT) throw new Error('录像文件不能超过 12 MB');
    const games = tankReplayGames(JSON.parse(await file.text()));
    element('notice').hidden = true;
    stage.showReplays(games);
  } catch (error) {
    element('notice').textContent = error instanceof SyntaxError ? '文件不是有效的 JSON 录像。' : error.message;
    element('notice').hidden = false;
  } finally { input.value = ''; }
};

randomize();
preview();
