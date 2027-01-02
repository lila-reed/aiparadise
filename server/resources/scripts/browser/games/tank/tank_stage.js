import { playerAvatar } from '../../shared/player_card.js';
import { TankPlayback } from '../../../common/games/tank/tank_match.js';
import { TANK_RULES } from '../../../common/games/tank/tank_engine.js';
import { TANK_ARENAS, TANK_POWER_NAMES } from '../../../common/games/tank/tank_protocol.js';
import { TankRenderer } from './tank_renderer.js';
import { clockText, icon, node, TEAMS } from './tank_ui.js';

const STEP_MS = 1000 / TANK_RULES.tickRate;
const MAX_FRAME_MS = 150;

/** 固定模板不含用户或程序输入。 */
const STAGE = `
  <div class="stage-top">
    <div class="stage-title"><span class="signal"></span><strong data-ref="condition"></strong><span data-ref="map"></span></div>
    <div class="stage-clock"><span data-icon="clock"></span><output data-ref="clock"></output></div>
    <div class="stage-tools">
      <button data-ref="sound" class="icon-button" aria-label="开启音效" title="开启音效"><span data-icon="silent"></span></button>
      <button data-ref="expand" class="icon-button" title="全屏" aria-label="全屏"><span data-icon="expand"></span></button>
    </div>
  </div>
  <div class="field-window">
    <canvas aria-label="坦克大战俯视战场" tabindex="0">请使用支持 Canvas 的浏览器。</canvas>
    <div data-ref="overlay" class="intermission" hidden>
      <strong data-ref="headline" role="status"></strong><span data-ref="detail"></span>
      <button data-ref="resume" type="button" class="primary"></button>
    </div>
  </div>
  <div class="transport" data-ref="transport" hidden>
    <button data-ref="toggle" class="icon-button"></button>
    <select data-ref="game" aria-label="选择录像局次" hidden></select>
    <input data-ref="progress" type="range" min="0" value="0" step="1" aria-label="回放进度">
    <output data-ref="elapsed"></output>
    <select data-ref="speed" aria-label="播放速度">
      <option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option>
    </select>
    <button data-ref="save" class="icon-button" title="下载本局录像" aria-label="下载本局录像"><span data-icon="download"></span></button>
  </div>
  <ul class="crew" data-ref="roster" aria-label="战车状态"></ul>`;

/** 本地下载仅含驾驶输入与席位信息。 */
function saveReplay(data) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  link.download = 'tank-' + data.arena + '-' + data.seed + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** 只合成短促的炮声和爆破噪音，等用户点击音效开关后才建立音频上下文。 */
class BattleSounds {
  enabled = false;

  toggle() {
    this.context ??= new AudioContext();
    this.enabled = !this.enabled;
    if (this.enabled) void this.context.resume();
    else void this.context.suspend();
  }

  play(event) {
    if (!this.enabled || !event) return;
    const context = this.context;
    const duration = event === 'shot' ? 0.1 : 0.38;
    const buffer = context.createBuffer(1, Math.floor(context.sampleRate * duration), context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() - 0.5) * (1 - i / samples.length) ** 3;
    const source = context.createBufferSource();
    source.buffer = buffer;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = event === 'shot' ? 1450 : 580;
    source.connect(filter).connect(context.destination);
    source.start();
  }
}

/** 本地驾驶、纯 Bot 观战、服务器录像共用同一个战场、时间轴和播控。 */
export class TankStage {
  constructor(host, { readControls, onChange, onSelect, beforeStep, onStepError } = {}) {
    this.host = host;
    this.readControls = readControls;
    this.beforeStep = beforeStep;
    this.onStepError = onStepError;
    this.generation = 0;
    this.onChange = onChange;
    this.onSelect = onSelect;
    this.audio = new BattleSounds();
    host.innerHTML = STAGE;
    const refs = this.refs = Object.fromEntries([...host.querySelectorAll('[data-ref]')].map(el => [el.dataset.ref, el]));
    for (const slot of host.querySelectorAll('[data-icon]')) slot.replaceWith(icon(slot.dataset.icon));
    this.canvas = host.querySelector('canvas');
    this.renderer = new TankRenderer(this.canvas);
    refs.sound.hidden = !window.AudioContext;
    refs.sound.onclick = () => {
      this.audio.toggle();
      this.setIcon(refs.sound, this.audio.enabled ? 'sound' : 'silent', this.audio.enabled ? '关闭音效' : '开启音效');
    };
    refs.expand.onclick = () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void host.requestFullscreen().catch(() => {});
    };
    refs.game.onchange = () => this.playGame(Number(refs.game.value));
    refs.resume.onclick = refs.toggle.onclick = () => this.toggle();
    refs.save.onclick = () => saveReplay(this.replay ? this.match.replay : this.match.exportReplay());
    refs.progress.oninput = () => {
      this.stopClock();
      this.match.seek(Number(refs.progress.value));
      this.renderer.reset(this.match.state);
      this.update();
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.running) this.pause();
    });
  }

  get replay() { return this.match instanceof TankPlayback; }
  get finished() { return this.replay ? this.match.finished : Boolean(this.match?.state.result); }

  /** 初始化地图、每车弹药指示和按钮。预览不启动计时。 */
  load(match, preview = false, profiles = []) {
    this.stopClock();
    this.preview = preview;
    this.match = match;
    const { refs } = this;
    const { state, players } = match;
    refs.map.textContent = TANK_ARENAS[state.arena];
    refs.roster.replaceChildren();
    this.crew = state.tanks.map(tank => {
      const player = players[tank.id];
      const row = node('li', 'driver');
      row.style.setProperty('--team', TEAMS[tank.team].color);
      const badge = node('span', 'driver-mark');
      const profile = profiles[tank.id];
      badge.append(profile ? playerAvatar(profile, profile.aiUserId ? 'tank' : undefined) : icon('tank'));
      const info = node('div', 'driver-info');
      const name = node('strong', '', player.nickname);
      name.title = player.nickname;
      const ammo = node('div', 'ammo');
      for (let i = 0; i < TANK_RULES.maxAmmo; i++) ammo.append(node('i'));
      info.append(name, ammo);
      const power = node('small', 'driver-power');
      const kills = node('span', 'kills');
      row.append(badge, info, power, kills);
      refs.roster.append(row);
      return { row, power, ammo, kills };
    });
    refs.roster.style.setProperty('--columns', Math.min(3, players.length === 4 ? 2 : players.length));
    refs.game.hidden = !this.replay || this.games.length < 2;
    refs.progress.hidden = !this.replay;
    refs.progress.max = this.replay ? match.replay.tick : state.maxTicks;
    refs.speed.hidden = !this.replay && players.some(p => p.playerId.startsWith('human-'));
    if (!this.replay) refs.speed.value = '1';
    this.renderer.reset(state);
    if (!preview) this.play();
    else this.update();
  }

  /** 读取一局或整套已经校验的录像。 */
  showReplays(games, index = 0) {
    this.games = games;
    this.refs.game.replaceChildren(...games.map((_, i) => new Option('第 ' + (i + 1) + ' 局', i)));
    this.playGame(index);
  }

  playGame(index) {
    this.refs.game.value = String(index);
    this.load(new TankPlayback(this.games[index]));
    this.onSelect?.(index);
  }

  setIcon(button, key, label) {
    button.replaceChildren(icon(key));
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  stopClock() {
    cancelAnimationFrame(this.frame);
    this.generation++;
    this.running = false;
  }

  pause() {
    this.stopClock();
    this.update();
  }

  toggle() {
    if (!this.match || this.preview) return;
    if (this.running) this.pause();
    else if (this.finished) {
      if (this.replay) this.playGame(Number(this.refs.game.value));
      else this.showReplays([this.match.exportReplay()]);
    } else this.play();
  }

  /** 显示帧率与逻辑帧率分离。后台标签页暂停，不追赶长时间积压的输入。 */
  play() {
    this.stopClock();
    const generation = this.generation;
    this.running = true;
    this.preview = false;
    let previous = performance.now();
    let elapsed = 0;
    const animate = async now => {
      elapsed += Math.min(now - previous, MAX_FRAME_MS) * Number(this.refs.speed.value);
      previous = now;
      if (elapsed >= STEP_MS) {
        while (elapsed >= STEP_MS && !this.finished) {
          elapsed -= STEP_MS;
          if (this.replay) this.match.step();
          else {
            // 只有参赛 Bot 需要远端决策。切换录像或暂停后，迟到的帧不能再推动引擎。
            const decision = this.beforeStep?.(this.match);
            if (decision) {
              try { await decision; }
              catch (error) {
                if (this.generation === generation) {
                  this.pause();
                  this.onStepError?.(error);
                }
                return;
              }
              if (this.generation !== generation) return;
            }
            this.match.step(this.readControls?.());
          }
          this.audio.play(this.renderer.advance(this.match.state));
        }
        if (this.finished) { this.pause(); return; }
        this.draw();
      }
      this.frame = requestAnimationFrame(animate);
    };
    this.update();
    this.frame = requestAnimationFrame(animate);
  }

  /** 切换状态时更新按钮，持续播放时不重建控件或移动焦点。 */
  update() {
    const { refs, preview, finished, replay, running } = this;
    const { state, players } = this.match;
    refs.condition.textContent = preview ? '待命' : finished ? '已结束' : !running ? '暂停' : replay ? '录像' : '交战中';
    this.host.dataset.live = String(running);
    // 暂停查看录像或逐帧拖动时让出战场中央，底部控制条仍可继续播放。
    refs.overlay.hidden = preview || running || (replay && !finished);
    refs.expand.hidden = !document.fullscreenEnabled || preview;
    refs.transport.hidden = preview;
    const label = finished ? replay ? '重新播放' : '回看本局' : running ? '暂停' : '继续';
    this.setIcon(refs.toggle, finished ? 'repeat' : running ? 'pause' : 'play', label);
    refs.resume.replaceChildren(icon(finished ? 'repeat' : 'play'), label);
    if (!refs.overlay.hidden) {
      const { result } = state;
      let headline = finished ? '录像结束' : '已暂停';
      if (result) {
        const winners = state.tanks.filter(tank => tank.team === result.winnerTeam);
        headline = !winners.length ? '平局'
          : (winners.length === 1 ? players[winners[0].id].nickname : TEAMS[result.winnerTeam].name) + '获胜';
      }
      refs.headline.textContent = headline;
      const reason = state.tick >= state.maxTicks ? '时间到' : result ? '战斗结束' : TANK_ARENAS[state.arena];
      refs.detail.textContent = reason + ' · ' + clockText(state.tick);
    }
    this.draw();
    this.onChange?.();
  }

  /** 逐帧绘制战场，仅在弹量或击杀变化时更新相应的文字。 */
  draw() {
    const { match: { state, players }, refs } = this;
    this.renderer.draw(state, players, this.preview);
    const time = clockText(state.maxTicks - state.tick);
    if (refs.clock.value !== time) refs.clock.value = time;
    refs.save.disabled = !this.replay && !state.tick;
    if (this.replay) refs.progress.value = state.tick;
    const elapsed = this.replay ? clockText(state.tick, this.finished ? Math.ceil : Math.floor) + ' / ' + clockText(this.match.replay.tick)
      : '种子 ' + state.seed;
    if (refs.elapsed.value !== elapsed) refs.elapsed.value = elapsed;
    for (const tank of state.tanks) {
      const entry = this.crew[tank.id];
      const power = tank.power ? TANK_POWER_NAMES[tank.power] + (tank.powerTicks ? ' ' + Math.ceil(tank.powerTicks / TANK_RULES.tickRate) : '') : '';
      const key = [tank.alive, tank.ammo, tank.kills, power].join('/');
      if (entry.key === key) continue;
      entry.key = key;
      entry.row.classList.toggle('destroyed', !tank.alive);
      entry.power.textContent = !tank.alive ? tank.forfeited ? '弃权' : '出局' : power;
      entry.kills.textContent = tank.kills + ' 击杀';
      entry.ammo.setAttribute('aria-label', '剩余 ' + tank.ammo + ' 发');
      [...entry.ammo.children].forEach((cell, i) => cell.classList.toggle('loaded', tank.alive && i < tank.ammo));
    }
  }
}
