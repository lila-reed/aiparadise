import { playerAvatar } from '../shared/player_card.js';
import { AGENT_EVENT, AGENT_LAB_API, AGENT_RUN_STATUS, HTTP_METHOD, HTTP_STATUS, JSON_MEDIA_TYPE,
  MATCH_MODE, MAX_MATCH_SEED, REPLAY_FILE_EXTENSION, SNAKE01_MATCH } from '../../common/agent_lab_protocol.js';
import { initializeUserBar, renderUserBar } from '../auth/user-bar.js';
import { onAuthSuccess } from '../auth/auth_dialog.js';
import { TANK_GAME, TANK_TEST_MODES } from '../../common/games/tank/tank_protocol.js';
import { RA2_GAME, RA2_OPPONENTS, RA2_REPLAY_EXTENSION } from '../../common/games/ra2/ra2_protocol.js';

const OPTIONS_PATH = `/${AGENT_LAB_API.options}`;
const RUNS_PATH = `/${AGENT_LAB_API.runs}`;
const POLL_MS = 850;
const RETRY_POLL_MS = POLL_MS * 2;
const JSON_INDENT = 2;
const DISPLAY_LOCALE = 'zh-CN';
const ARIA_CURRENT = 'aria-current';
const INPUT_STATUS = {
  loading: '正在读取 Agent 参数…',
  recorded: '该任务保存的参数快照。',
};
const STATUS_LABEL = {
  [AGENT_RUN_STATUS.queued]: '排队中',
  [AGENT_RUN_STATUS.running]: '运行中',
  [AGENT_RUN_STATUS.completed]: '已提交',
  [AGENT_RUN_STATUS.failed]: '未完成',
  [AGENT_RUN_STATUS.interrupted]: '已中断',
};
const EVENT_LABEL = {
  [AGENT_EVENT.queued]: '任务已创建', [AGENT_EVENT.running]: 'Agent 已启动',
  [AGENT_EVENT.candidate]: '保存候选 Bot', [AGENT_EVENT.benchmarkStart]: '开始对照测试',
  [AGENT_EVENT.benchmark]: '对照结果', [AGENT_EVENT.submission]: '提交 Bot',
  [AGENT_EVENT.final]: '任务结束', [AGENT_EVENT.simulation]: '模拟结果',
  [AGENT_EVENT.simulationStart]: '开始模拟', [AGENT_EVENT.simulationError]: '模拟失败', [AGENT_EVENT.toolError]: '工具失败',
  [AGENT_EVENT.toolCall]: '调用工具', [AGENT_EVENT.toolResult]: '工具返回',
  [AGENT_EVENT.stepStart]: '开始步骤', [AGENT_EVENT.stepFinish]: '步骤结束',
  [AGENT_EVENT.textDelta]: 'Agent 回复', [AGENT_EVENT.reasoningDelta]: '模型输出的分析', [AGENT_EVENT.error]: '执行错误',
};
const element = (id) => document.getElementById(id);
const view = {
  notice: element('notice'), aiUser: element('ai-user'), runtime: element('runtime'), game: element('game'), start: element('start'),
  availability: element('availability'), runs: element('runs'), noRuns: element('no-runs'), moreRuns: element('more-runs'),
  empty: element('empty'), logs: element('logs'), events: element('events'), runMeta: element('run-meta'), status: element('status'),
  viewAgentInput: element('view-agent-input'), agentInputDialog: element('agent-input-dialog'),
  agentInputStatus: element('agent-input-status'), agentInputJson: element('agent-input-json'),
  result: element('result'), deliverable: element('deliverable'), launch: element('launch'), source: element('source'),
  simulate: element('simulate'), simulateButton: element('simulate-button'), mode: element('mode'), seed: element('seed'),
  match: element('match'), matchJson: element('match-json'), replayDownloads: element('replay-downloads'),
};
const { notice, aiUser, game, events } = view;
const sourceDetails = view.source.parentElement;
const matchesPerTestByGame = new Map();
view.seed.max = String(MAX_MATCH_SEED);
/** 测试菜单跟随正在查看的历史任务，避免用其他游戏的模拟方式启动。 */
function showTestModes(gameId) {
  if (view.mode.dataset.game === gameId) return;
  view.mode.dataset.game = gameId;
  const modes = gameId === RA2_GAME ? RA2_OPPONENTS : gameId === TANK_GAME ? TANK_TEST_MODES
    : { [MATCH_MODE.solo]: '单人测试', [MATCH_MODE.duel]: '双人测试 · 对阵系统 Bot' };
  view.mode.replaceChildren(...Object.entries(modes).map(([value, name]) => new Option(name, value)));
}
let selected;
let nextPoll;
let cursor = 0;
let active = false;
let loadingRun = false;
let starting = false;
let simulating = false;
let lastText;
let sourceFor;
let knownRuns = [];
const profiles = new Map();
let historyOffset = 0;

/** 构造一个任务及其子资源的 API 路径。 */
function runPath(id, ...segments) {
  return [RUNS_PATH, id, ...segments].join('/');
}

/** 为历史记录和当前结果生成每局的下载链接。 */
function showReplayDownloads(list, runId, matches) {
  list.replaceChildren(...matches.map(({ replayId, id = replayId, seed }, index) => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = `${AGENT_LAB_API.root}${runPath(runId, AGENT_LAB_API.tests, id)}`;
    const gameId = view.mode.dataset.game ?? SNAKE01_MATCH.gameId;
    link.download = `${gameId}-${id}${gameId === RA2_GAME ? RA2_REPLAY_EXTENSION : REPLAY_FILE_EXTENSION}`;
    link.textContent = `下载第 ${index + 1} 局回放（种子 ${seed}）`;
    item.append(link);
    if (gameId === RA2_GAME) {
      const review = document.createElement('a');
      review.href = 'ra2_match.html?' + new URLSearchParams({ run: runId, replay: id });
      review.target = '_blank';
      review.rel = 'noopener';
      review.textContent = '查看复盘 ↗';
      item.append(' · ', review);
    }
    return item;
  }));
}

/** 只显示对局摘要，较大的原生录像按需下载。 */
function showSimulation(runId, matches) {
  view.matchJson.textContent = JSON.stringify(matches.map(({ summary }) => summary), null, JSON_INDENT);
  showReplayDownloads(view.replayDownloads, runId, matches);
  view.match.hidden = false;
}

/** 判断任务状态是否还需要轮询。 */
function isRunActive(status) {
  return status === AGENT_RUN_STATUS.queued || status === AGENT_RUN_STATUS.running;
}

/** 读取同源 API，并以登录状态控制页面入口。 */
async function api(path, body) {
  const result = await fetch(`${AGENT_LAB_API.root}${path}`, body === undefined ? undefined : {
    method: HTTP_METHOD.post, headers: { 'Content-Type': JSON_MEDIA_TYPE }, body: JSON.stringify(body),
  });
  if (result.status === HTTP_STATUS.unauthorized) {
    renderUserBar();
    aiUser.disabled = true;
    game.disabled = true;
    view.start.disabled = true;
  }
  const data = await result.json();
  if (!result.ok) {
    const error = new Error(data.error || '请求失败');
    error.status = result.status;
    throw error;
  }
  return data;
}

/** 更新页面消息区域。 */
function showNotice(message = '') {
  notice.textContent = message;
  notice.hidden = !message;
}

/** 更新开始按钮，阻止同时提交同一个任务。 */
function updateLaunch() {
  view.start.disabled = !aiUser.value || !view.runtime.value || !game.value || aiUser.disabled || starting || active;
}

/** 把不可用的模型配置原因显示在选择器下方。 */
async function loadOptions() {
  const data = await api(OPTIONS_PATH);
  aiUser.replaceChildren(new Option('选择 AI 用户', ''));
  for (const { id, matchesPerTest } of data.games) matchesPerTestByGame.set(id, matchesPerTest);
  game.replaceChildren(...data.games.map((entry) => new Option(entry.name, entry.id)));
  const requestedGame = new URL(location.href).searchParams.get('game');
  if (data.games.some(entry => entry.id === requestedGame)) game.value = requestedGame;
  for (const user of data.aiUsers) {
    profiles.set(user.id, user);
    const option = new Option(user.available ? user.name : `${user.name}（不可用）`, user.id);
    option.disabled = !user.available;
    aiUser.append(option);
  }
  /** 按用户的实际连接限制后端。 */
  const portrait = document.getElementById('lab-profile');
  const refreshProfile = () => {
    const user = data.aiUsers.find(item => item.id === Number(aiUser.value));
    portrait.replaceChildren(...(user ? [playerAvatar({ ...user, runtime: view.runtime.value }, game.value)] : []));
  };
  game.onchange = view.runtime.onchange = refreshProfile;
  const selectRuntime = () => {
    const user = data.aiUsers.find(item => item.id === Number(aiUser.value));
    view.runtime.replaceChildren(...Object.entries(user?.models ?? {}).map(([id, model]) =>
      new Option((id === 'codex' ? 'Codex' : 'Mastra') + ' · ' + model, id)));
    if (user) view.runtime.value = user.runtime;
    view.runtime.disabled = !user?.available;
    refreshProfile();
    updateLaunch();
  };
  aiUser.onchange = selectRuntime;
  const available = data.aiUsers.filter((user) => user.available);
  if (available.length === 1) aiUser.value = String(available[0].id);
  selectRuntime();
  aiUser.disabled = available.length === 0;
  game.disabled = data.games.length === 0;
  const warnings = data.aiUsers.filter((user) => !user.available).map((user) => `${user.name}：${user.reason}`);
  const { availability } = view;
  availability.textContent = warnings.join('。') || (available.length ? '' : '数据库中没有可用的 AI 用户。可从管理员页面创建 AI 角色。');
  availability.hidden = !availability.textContent;
  updateLaunch();
}

/** 读取发起者最近的任务。 */
async function loadRuns(older = false) {
  const { runs, hasMore } = await api(older ? `${RUNS_PATH}?${AGENT_LAB_API.offsetParam}=${historyOffset}` : RUNS_PATH);
  historyOffset = (older ? historyOffset : 0) + runs.length;
  knownRuns = older ? [...new Map([...knownRuns, ...runs].map((run) => [run.id, run])).values()] : runs;
  active = knownRuns.some((run) => isRunActive(run.status));
  view.noRuns.hidden = knownRuns.length > 0;
  view.moreRuns.hidden = !hasMore;
  view.runs.replaceChildren(...knownRuns.map((run) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${run.ai_name} · ${run.game} · ${STATUS_LABEL[run.status]}`;
    button.setAttribute(ARIA_CURRENT, String(selected === run.id));
    button.addEventListener('click', () => selectRun(run.id, run.status));
    const profile = profiles.get(run.ai_user_id);
    if (profile) {
      item.classList.add('pc-field');
      item.append(playerAvatar(profile, run.game));
    }
    item.append(button);
    return item;
  }));
  updateLaunch();
  return runs;
}

/** 添加一个服务端事件。连续文本片段在同一条中渲染。 */
function appendEvent(event) {
  const { type, data, created_at: time } = event;
  const label = EVENT_LABEL[type] || type;
  const text = (type === AGENT_EVENT.textDelta || type === AGENT_EVENT.reasoningDelta) && (data.text ?? data.textDelta);
  if (typeof text === 'string') {
    if (lastText?.type === type) {
      lastText.node.textContent += text;
      return;
    }
  }
  lastText = undefined;
  const row = document.createElement('li');
  const details = document.createElement('details');
  const heading = document.createElement('summary');
  const body = document.createElement('pre');
  const localTime = new Date(`${time.replace(' ', 'T')}Z`).toLocaleTimeString(DISPLAY_LOCALE, { hour12: false });
  heading.textContent = `${localTime} · ${label}${data.toolName ? ` · ${data.toolName}` : ''}`;
  body.textContent = typeof text === 'string' ? text : JSON.stringify(data, null, JSON_INDENT);
  if (typeof text === 'string') lastText = { type, node: body };
  if ((type === AGENT_EVENT.simulation && data.id) || (type === AGENT_EVENT.benchmark && data.matches?.[0]?.replayId)) {
    const list = document.createElement('ul');
    showReplayDownloads(list, selected, data.matches ?? [data]);
    row.append(list);
  }
  if (view.mode.dataset.game === RA2_GAME) {
    if (type === AGENT_EVENT.simulationStart) view.match.hidden = true;
    if (type === AGENT_EVENT.simulation) {
      showSimulation(selected, data.matches ?? [data]);
      showNotice();
    }
    if (type === AGENT_EVENT.simulationError) showNotice(data.message);
  }
  details.append(heading, body);
  row.prepend(details);
  events.append(row);
}

/** 按游标展示新记录，任务完成后暴露已提交的 Bot。 */
async function refreshRun(id) {
  if (selected !== id || loadingRun) return;
  loadingRun = true;
  try {
    const data = await api(`${runPath(id)}?${AGENT_LAB_API.afterParam}=${cursor}`);
    if (selected !== id) return;
    showTestModes(data.run.game);
    for (const event of data.events) {
      appendEvent(event);
      cursor = event.id;
    }
    const { run } = data;
    view.empty.hidden = true;
    view.logs.hidden = false;
    view.runMeta.hidden = false;
    view.runMeta.textContent = `${run.ai_name} · ${run.game} · ${run.model}`;
    const { status } = view;
    status.hidden = false;
    status.dataset.status = run.status;
    status.textContent = STATUS_LABEL[run.status];
    view.result.textContent = [run.result, run.error].filter(Boolean).join('\n\n');
    view.result.hidden = !view.result.textContent;
    view.deliverable.hidden = run.status !== AGENT_RUN_STATUS.completed;
    const matchesPerTest = matchesPerTestByGame.get(run.game) ?? 1;
    view.simulate.hidden = matchesPerTest < 1;
    view.simulateButton.textContent = data.simulating ? '联机对战中…' : `运行 ${matchesPerTest} 局模拟`;
    view.simulateButton.disabled = Boolean(data.simulating || simulating);
    const running = isRunActive(run.status);
    if (running) active = true;
    else if (active) await loadRuns();
    updateLaunch();
    if (data.hasMore || running || active || simulating || data.simulating) schedule(id, data.hasMore ? 0 : POLL_MS);
  } catch (error) {
    if (selected === id) {
      showNotice(error.message);
      if (error.status !== HTTP_STATUS.unauthorized && error.status !== HTTP_STATUS.notFound) schedule(id, RETRY_POLL_MS);
    }
  } finally {
    loadingRun = false;
    if (selected && selected !== id) schedule(selected, 0);
  }
}

/** 安排一次轮询，并兼容快速切换任务。 */
function schedule(id, delay) {
  if (selected !== id) return;
  clearTimeout(nextPoll);
  nextPoll = setTimeout(() => { void refreshRun(id); }, delay);
}

/** 按需读取当前任务的参数快照。 */
async function showAgentInput() {
  const id = selected;
  const { agentInputDialog, agentInputStatus, agentInputJson } = view;
  if (!id || agentInputDialog.open) return;
  agentInputStatus.textContent = INPUT_STATUS.loading;
  agentInputJson.textContent = '';
  agentInputJson.hidden = true;
  agentInputDialog.showModal();
  try {
    const { input } = await api(runPath(id, AGENT_LAB_API.input));
    if (selected !== id || !agentInputDialog.open) return;
    agentInputStatus.textContent = INPUT_STATUS.recorded;
    agentInputJson.textContent = JSON.stringify(input, null, JSON_INDENT);
    agentInputJson.hidden = false;
  } catch (error) {
    if (selected === id && agentInputDialog.open) agentInputStatus.textContent = error.message;
  }
}

/** 切换任务，同时清空旧任务的源码和结果。 */
function selectRun(id, status) {
  selected = id;
  view.agentInputDialog.close();
  view.viewAgentInput.hidden = false;
  cursor = 0;
  lastText = undefined;
  sourceFor = undefined;
  sourceDetails.open = false;
  view.source.textContent = '';
  view.match.hidden = true;
  view.deliverable.hidden = true;
  view.result.hidden = true;
  if (status) {
    view.status.hidden = false;
    view.status.dataset.status = status;
    view.status.textContent = STATUS_LABEL[status];
  }
  events.replaceChildren();
  showNotice();
  schedule(id, 0);
  for (const button of view.runs.querySelectorAll(`button[${ARIA_CURRENT}="true"]`)) button.setAttribute(ARIA_CURRENT, 'false');
  document.activeElement?.closest(`#${view.runs.id} button`)?.setAttribute(ARIA_CURRENT, 'true');
}

aiUser.addEventListener('change', updateLaunch);
game.addEventListener('change', updateLaunch);
view.viewAgentInput.addEventListener('click', showAgentInput);
view.moreRuns.addEventListener('click', async () => {
  const button = view.moreRuns;
  button.disabled = true;
  try { await loadRuns(true); }
  catch (error) { showNotice(error.message); }
  finally { button.disabled = false; }
});
view.launch.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (starting || view.start.disabled) return;
  starting = true;
  updateLaunch();
  showNotice();
  try {
    const { id } = await api(RUNS_PATH, { aiUserId: Number(aiUser.value), runtime: view.runtime.value, game: game.value });
    active = true;
    selectRun(id, AGENT_RUN_STATUS.queued);
    await loadRuns();
  } catch (error) { showNotice(error.message); }
  finally { starting = false; updateLaunch(); }
});

sourceDetails.addEventListener('toggle', async () => {
  const id = selected;
  if (!sourceDetails.open || !id || sourceFor === id) return;
  try {
    const data = await api(runPath(id, AGENT_LAB_API.source));
    if (selected === id) {
      sourceFor = id;
      view.source.textContent = data.source;
    }
  } catch (error) { if (selected === id) showNotice(error.message); }
});

view.simulate.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = selected;
  if (!id || simulating) return;
  simulating = true;
  let background = false;
  view.simulateButton.disabled = true;
  view.match.hidden = true;
  showNotice('正在模拟对局…');
  const { value: seed } = view.seed;
  try {
    const data = await api(runPath(id, AGENT_LAB_API.tests), { mode: view.mode.value, ...(seed === '' ? {} : { seed: Number(seed) }) });
    if (selected !== id) return;
    if (data.running) {
      background = true;
      showNotice('对战在后台运行，完成后可从任务记录下载各局录像。');
      return;
    }
    showSimulation(id, data.matches ?? [data]);
    showNotice();
  } catch (error) { if (selected === id) showNotice(error.message); }
  finally {
    simulating = false;
    view.simulateButton.disabled = background && selected === id;
    if (selected) schedule(selected, 0);
  }
});

/** 登录后重新载入实验台的选项与历史。 */
async function loadLab() {
  try {
    profiles.clear();
    await loadOptions();
    const runs = await loadRuns();
    if (runs.length) selectRun(runs[0].id, runs[0].status);
  } catch (error) { showNotice(error.message); }
}

await initializeUserBar();
onAuthSuccess(loadLab);
await loadLab();
