import { DEFAULT_TRAINING_CONCURRENCY, PLAYBACK_LABELS, MAX_TRAINING_CONCURRENCY } from '../../common/games/shared/competition_execution.js';
import { button, node } from './tournament_ui.js';
const element = id => document.getElementById(id);

function field(text, control) {
  const label = node('label', '', text);
  label.append(control);
  return label;
}

function modes(id) {
  const select = node('select');
  select.id = id;
  for (const [key, label] of Object.entries(PLAYBACK_LABELS)) select.add(new Option(label, key));
  return select;
}

/** 比赛共用开赛设置。等待时可以重新选择模式，无需再次运行首轮 Agent。 */
export function executionControls(validate) {
  const box = element('execution');
  const grid = node('div', 'rule-grid');
  const limit = node('input');
  limit.id = 'training-concurrency';
  limit.type = 'number';
  limit.required = true;
  limit.min = 1;
  limit.max = MAX_TRAINING_CONCURRENCY;
  limit.value = DEFAULT_TRAINING_CONCURRENCY;
  const when = node('select');
  when.id = 'start-policy';
  when.add(new Option('自动开赛', 'auto'));
  when.add(new Option('等我确认', 'manual'));
  const mode = modes('playback');
  const hint = node('p', 'hint');
  grid.append(field('同时训练上限（局）', limit), field('首轮交卷后', when), field('正式赛方式', mode));
  box.append(node('h3', '', '训练与开赛'), grid, hint);
  const ready = element('start-form');
  const choice = modes('start-playback');
  const start = button('开始正式赛', () => {}, 'primary');
  start.id = 'start-official';
  const info = node('p', 'hint');
  const heading = node('strong');
  ready.append(heading, field('正式赛方式', choice), start, info);
  let online = false, live = false;
  function hints() {
    const note = select => select.value === 'live'
      ? '按正常速度逐局观战，关闭或断线后可重新进入。'
      : '按服务器最高速度模拟，结束后可查看录像。' + (live ? '' : ' 当前服务未启用受邀观战。');
    hint.textContent = (limit.disabled ? '' : '所有选手共用上限，等待和训练期间暂停编程计时。') + note(mode);
    info.textContent = note(choice);
  }
  choice.onchange = hints;
  grid.oninput = () => { hints(); validate(); };
  return {
    settings() { return { ...this.rules(), autoPlay: this.autoPlay }; },
    reset(settings = {}, locked = false) {
      limit.value = settings.trainingConcurrency ?? DEFAULT_TRAINING_CONCURRENCY;
      limit.disabled = limit.parentElement.hidden = when.parentElement.hidden = locked;
      when.value = settings.autoPlay === false ? 'manual' : 'auto';
      mode.value = live && settings.playback === 'live' ? 'live' : 'simulate';
      hints();
    },
    service(server) {
      online = Boolean(server?.available);
      live = online && Boolean(server.spectator);
      for (const select of [mode, choice]) {
        select.querySelector('[value="live"]').disabled = !live;
        if (!live) select.value = 'simulate';
      }
      start.disabled = !online;
      hints();
    },
    get issue() {
      return !limit.validity.valid ? '同时训练上限应为 1 至 ' + limit.max + ' 的整数。' : '';
    },
    get autoPlay() { return when.value === 'auto'; },
    rules() {
      return { trainingConcurrency: limit.valueAsNumber, playback: mode.value };
    },
    waiting(record, launch) {
      ready.hidden = !record;
      if (!record) { delete ready.dataset.match; return; }
      heading.textContent = record.rematch ? '沿用已交卷的 Bot' : '全部交卷，等待开赛';
      start.textContent = record.rematch ? '重新比赛' : '开始正式赛';
      if (ready.dataset.match !== record.id) {
        ready.dataset.match = record.id;
        choice.value = record.playback ?? 'simulate';
        if (online && !live) choice.value = 'simulate';
        hints();
      }
      start.onclick = async () => {
        start.disabled = true;
        try { await launch(choice.value); }
        finally { start.disabled = !online; }
      };
    },
  };
}

/** 本地引擎直接提供只读观战帧，无需额外的联机服务。 */
export function localExecution(validate) {
  const controls = executionControls(validate);
  controls.service({ available: true, spectator: true });
  return controls;
}

/** 观战方式独立于赛制。已开出的房间不中断，选择会在下一轮第一局前生效。 */
export function roundPlayback(send, warn) {
  const box = node('div', 'start-form');
  box.hidden = true;
  const status = node('strong');
  const select = modes('round-mode');
  const pause = new Option('暂停，等我确认', 'pause');
  select.add(pause);
  const label = field('下一轮起', select);
  const hint = node('p', 'hint');
  box.append(status, label, hint);
  element('start-form').after(box);
  let key, pending = false, applied;
  return {
    value: () => select.value,
    render(id, running, current = 'simulate', next, live = true) {
      box.hidden = !id;
      if (!id) { key = undefined; return; }
      const target = id + '/' + running;
      pause.disabled = pause.hidden = !running;
      select.querySelector('[value=live]').disabled = !live;
      status.textContent = running ? '本轮 · ' + PLAYBACK_LABELS[current] : '接续已保存的赛程';
      label.firstChild.textContent = running ? '下一轮起' : '继续方式';
      if (target !== key || running && !pending && document.activeElement !== select) {
        applied = next || current;
        select.value = !live && applied === 'live' ? 'simulate' : applied;
        key = target;
      }
      hint.textContent = running ? '同轮内保持当前方式。可在轮末暂停，确认后再开下一轮。' : '已完成的正式局不会重打。';
      select.onchange = async () => {
        if (!running) return;
        pending = select.disabled = true;
        try {
          await send(id, select.value);
          if (key === target) {
            applied = select.value;
            hint.textContent = '已设置，下轮开始前生效。';
          }
        } catch (error) {
          if (key === target) { select.value = applied; warn(error.message); }
        } finally { pending = select.disabled = false; }
      };
    },
  };
}
