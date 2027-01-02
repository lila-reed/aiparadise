import { competitionMetrics } from '../../shared/competition_metrics.js';
import { avatarStack, bindPlayerCard } from '../../shared/player_card.js';
import { competitionPreferences } from '../../shared/competition_preferences.js';
import { localExecution } from '../../shared/competition_execution.js';
import { localSpectator } from '../../arena/spectator.js';
import { openAuthDialog } from '../../auth/auth_dialog.js';
import { requireUserBar } from '../../auth/user-bar.js';
import { AGENT_EVENT, AGENT_LAB_API, AGENT_RUN_STATUS, AGENT_RUNTIME, COMPETITION_STATUS, HTTP_METHOD, HTTP_STATUS, JSON_MEDIA_TYPE,
  MAX_REPLAY_PLAYERS, REPLAY_FILE_EXTENSION } from '../../../common/agent_lab_protocol.js';
import { findSnakeRuleError, SNAKE_RULE_FIELDS } from '../../../common/games/snake01/snake_rules.js';
import { SnakeReplayPage } from './snake_replay.js';

const MATCH_API = `${AGENT_LAB_API.root}/${AGENT_LAB_API.matches}`;
const MATCH_PARAM = 'match';
const DEFAULT_AVATAR = '/image/auth/head.png';
const { mastra: MASTRA, codex: CODEX } = AGENT_RUNTIME;
const POLL_MS = 1000;
const MAX_POLL_DELAY_MS = 8000;
const READ_TIMEOUT_MS = 15000;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const STATUS_LABELS = {
  [AGENT_RUN_STATUS.queued]: '排队中',
  [AGENT_RUN_STATUS.running]: '编写中',
  [AGENT_RUN_STATUS.completed]: '已提交',
  [AGENT_RUN_STATUS.failed]: '未提交',
  [AGENT_RUN_STATUS.interrupted]: '已中断',
};
const ARCHIVED_RULES_LABEL = '历史规则';
const MATCH_LABELS = {
  [COMPETITION_STATUS.running]: '编写中',
  [COMPETITION_STATUS.ready]: '可模拟',
  [COMPETITION_STATUS.cancelled]: '已取消',
};

const element = (id) => document.getElementById(id);
const view = {
  rules: element('match-rules'), editRules: element('edit-rules'), ruleDialog: element('rule-dialog'),
  ruleConfiguration: element('match-rule-configuration'),
  ruleForm: element('rule-form'), ruleError: element('rule-error'), ruleFields: element('rule-fields'),
  roster: element('match-roster'), emptyRoster: element('empty-roster'), editRoster: element('edit-roster'),
  countdownTemplate: element('agent-countdown-template'),
  rosterDialog: element('roster-dialog'), rosterForm: element('roster-form'), draftRoster: element('draft-roster'),
  emptyDraft: element('empty-draft'), rosterError: element('roster-error'), eligibleAgent: element('eligible-agent'),
  accountHint: element('account-hint'),
  addAgent: element('add-agent'), start: element('start-match'),
  newMatch: element('new-match'), rematch: element('rematch'), status: element('match-status'), error: element('match-error'),
  cancellation: element('match-cancellation'),
  history: element('match-history'), historyStatus: element('history-status'),
  refreshHistory: element('refresh-history'), moreHistory: element('more-history'),
  work: element('agent-work'), tabs: element('agent-tabs'), log: element('agent-log'),
  raw: element('view-raw-log'), rawDialog: element('raw-log-dialog'), rawTitle: element('raw-log-title'),
  rawStatus: element('raw-log-status'), rawContent: element('raw-log-content'), rawMore: element('more-raw-log'),
  result: element('simulation-result'), summary: element('simulation-summary'),
  failures: element('simulation-failures'),
  play: element('play-simulation'), download: element('download-simulation'),
};

const logs = new Map();
let replay;
let rules;
let maxTurns;
let ruleConfigurations = new Map();
let selectedConfiguration;
let customRules = false;
let eligible = [];
let roster = [];
let draft = [];
let matchId;
let baseMatchId;
let matchStatus;
let cancellation;
let activeTab;
let polling;
let launching = false;
let simulating = false;
let simulation, progress, settings;
const execution = localExecution(renderControls);
const dashboard = competitionMetrics('snake01', async (path, body) => (await request(MATCH_API + path, body)).json(),
  openMatch, text => { view.error.textContent = text; }, async g => {
    if (g.kind === 'official') return playSimulation();
    const id = matchId;
    try {
      const reply = await request(MATCH_API + '/' + id + '/players/' + g.runId + '/tests/' + g.replayId);
      const json = await reply.text();
      if (id === matchId) await replay.loadReplay(json);
    } catch (error) { view.error.textContent = error.message; }
  });
const viewer = localSpectator(false);
let historyEntries = [];
let historyHasMore = false;
let historyLoading = false;
let historyOffset = 0;
let historyRefreshQueued = false;
let rawSelection;
let reconnectDelay = POLL_MS;

/** 访问登录会话下的比赛 API。 */
async function request(url, body) {
  let response;
  try {
    response = await fetch(url, body === undefined ? { signal: AbortSignal.timeout(READ_TIMEOUT_MS) } : {
      method: HTTP_METHOD.post, headers: { 'Content-Type': JSON_MEDIA_TYPE }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('连接服务器失败，请检查网络后重试。');
  }
  if (response.ok) return response;
  if (response.status === HTTP_STATUS.unauthorized) {
    void openAuthDialog({ required: true }).then(() => {
      if (matchId) schedulePoll(0);
    });
  }
  const data = await response.json().catch(() => ({}));
  const error = new Error(data.error ?? '请求失败，请稍后重试。');
  error.status = response.status;
  throw error;
}

/** 格式化 SQLite 和比赛归档中保存的 UTC 时间。 */
function localDate(value) {
  return new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
}

/** 显示可载入的历史比赛，并标识当前查看的记录。 */
function renderHistory() {
  view.history.replaceChildren(...historyEntries.map((entry) => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    const detail = document.createElement('small');
    button.type = 'button';
    button.className = 'button button-secondary';
    button.setAttribute('aria-current', String(entry.id === matchId));
    button.disabled = launching || simulating;
    button.textContent = localDate(entry.createdAt).toLocaleString('zh-CN', { hour12: false });
    detail.textContent = `${entry.playerCount} 人 · ${MATCH_LABELS[entry.status]}`;
    detail.prepend(avatarStack(entry.portraits, entry.playerCount));
    button.append(detail);
    button.addEventListener('click', () => {
      if (entry.id === matchId) schedulePoll(0);
      else void openMatch(entry.id);
    });
    row.append(button);
    return row;
  }));
}

/** 分页读取历史记录，并在无法读取时保留已展示的页。 */
async function loadHistory(reset = false) {
  if (historyLoading) {
    historyRefreshQueued ||= reset;
    return;
  }
  historyLoading = true;
  view.refreshHistory.disabled = view.moreHistory.disabled = true;
  try {
    const offset = reset ? 0 : historyOffset;
    const url = `${MATCH_API}/${AGENT_LAB_API.history}?${AGENT_LAB_API.offsetParam}=${offset}`;
    const { matches, hasMore } = await (await request(url)).json();
    if (reset) historyEntries = [];
    const knownIds = new Set(historyEntries.map(({ id }) => id));
    historyEntries.push(...matches.filter(({ id }) => !knownIds.has(id)));
    historyOffset = offset + matches.length;
    historyHasMore = hasMore;
    view.historyStatus.textContent = historyEntries.length ? '' : '暂无历史比赛。';
    renderHistory();
  } catch (error) { view.historyStatus.textContent = error.message; }
  finally {
    historyLoading = false;
    view.refreshHistory.disabled = view.moreHistory.disabled = false;
    view.moreHistory.hidden = !historyHasMore;
    if (historyRefreshQueued) {
      historyRefreshQueued = false;
      void loadHistory(true);
    }
  }
}

/** 显示规则及模拟回合上限。 */
function renderRules() {
  const options = [...ruleConfigurations.values()].map(({ id, name }) =>
    new Option(matchId && id === selectedConfiguration?.id ? selectedConfiguration.name : name, id));
  if ((matchId || baseMatchId) && !ruleConfigurations.has(selectedConfiguration?.id)) {
    const archived = new Option(selectedConfiguration?.name ?? ARCHIVED_RULES_LABEL, selectedConfiguration?.id ?? '');
    archived.disabled = true;
    options.unshift(archived);
  }
  view.ruleConfiguration.replaceChildren(...options);
  view.ruleConfiguration.value = selectedConfiguration?.id ?? '';
  const fields = SNAKE_RULE_FIELDS.map(({ key, label }) => [label, rules[key]]);
  fields.push(['模拟回合上限', maxTurns]);
  view.rules.replaceChildren(...fields.flatMap(([label, value]) => {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    return [term, description];
  }));
}

/** 从目录载入规则和回合上限作为新比赛的初始设置。 */
function selectRuleConfiguration(configuration) {
  selectedConfiguration = configuration;
  rules = configuration.rules;
  maxTurns = configuration.maxTurns;
  customRules = false;
}

/** 根据当前席位的服务端读数显示余量和暂停状态。 */
function renderCountdown(row, player) {
  const { countdown, status } = player;
  const existing = row.querySelector('.agent-countdown');
  if (countdown?.remainingMs == null) {
    existing?.remove();
    return;
  }
  const timer = existing ?? view.countdownTemplate.content.firstElementChild.cloneNode(true);
  const [time, label] = timer.children;
  const seconds = Math.ceil(countdown.remainingMs / MS_PER_SECOND);
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  time.dateTime = `PT${seconds}S`;
  time.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}`;
  label.textContent = seconds === 0 ? '已到时' : status === AGENT_RUN_STATUS.queued ? '待开始'
    : !isActive(player) ? '已停止' : countdown.paused ? '已暂停' : '';
  if (!existing) row.append(timer);
}

/** 重新打开弹窗时刷新各用户的可用连接。 */
function updateCandidates(data) {
  eligible = data.aiUsers;
}

/** 检查当前身份与计费方式能否组合，服务端在报名时再次鉴权。 */
function seatIssue(player) {
  const candidate = eligible.find(item => item.id === player.id);
  if (!candidate) return '选手已不可用，请移除';
  if (!candidate.models[player.runtime]) return '该用户没有对应模型连接，请更换后端或联系管理员';
}

/** 每个下拉框都通过选手名和字段名标识。 */
function seatField(row, player, title, options, value, change) {
  const field = document.createElement('div');
  field.className = 'setting-field';
  const label = document.createElement('label');
  const select = document.createElement('select');
  label.textContent = title;
  label.htmlFor = select.id = `seat-${player.id}-${row.childElementCount}`;
  select.setAttribute('aria-label', `${player.name} · ${title}`);
  select.append(...options);
  select.value = value;
  select.addEventListener('change', () => {
    change(select.value);
    view.rosterError.textContent = '';
    renderDraft();
    element(select.id)?.focus();
  });
  field.append(label, select);
  row.append(field);
}

/** 选手的计费方式和模型顺序统一在管理员资料页配置。 */
function seatSettings(player, candidate) {
  const row = document.createElement('div');
  row.className = 'seat-settings';
  const options = [new Option('Mastra', MASTRA), new Option('Codex', CODEX)];
  for (const option of options) option.disabled = !candidate.models[option.value];
  seatField(row, player, 'Agent 后端', options, player.runtime, value => { player.runtime = value; });
  const model = document.createElement('p');
  model.className = 'settings-hint';
  model.textContent = candidate.models[player.runtime] ?? '当前后端不可用';
  row.append(model);
  return row;
}

/** 创建选手头像和昵称行，比赛期间附倒计时，弹窗可附移除按钮。 */
function rosterRow(player, remove) {
  const row = document.createElement('li');
  const avatar = document.createElement('img');
  avatar.alt = '';
  avatar.src = player.avatarPath || DEFAULT_AVATAR;
  avatar.addEventListener('error', () => { avatar.src = DEFAULT_AVATAR; }, { once: true });
  const name = document.createElement('span');
  name.className = 'seat-name';
  name.textContent = player.name;
  const candidate = eligible.find(item => item.id === player.id);
  if (!remove) {
    const detail = document.createElement('small');
    const model = matchId ? player.model : candidate?.models[player.runtime];
    detail.textContent = [player.runtime === CODEX ? 'Codex' : 'Mastra', matchId && player.subscription ? '订阅' : '', model ?? '不可用'].filter(Boolean).join(' · ');
    name.append(detail);
  }
  row.append(bindPlayerCard(avatar, { ...candidate, ...player }, 'snake01'), name);
  renderCountdown(row, player);
  if (remove) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-secondary';
    button.textContent = '移除';
    button.setAttribute('aria-label', `移除 ${player.name}`);
    button.addEventListener('click', remove);
    row.append(button);
    if (candidate) row.append(seatSettings(player, candidate));
  }
  return row;
}

/** 将已确认的席位名单显示在左侧。 */
function renderRoster() {
  view.roster.replaceChildren(...roster.map((player) => rosterRow(player)));
  view.emptyRoster.hidden = roster.length > 0;
}

/** 更新报名弹窗和剩余候选名单。 */
function renderDraft() {
  const remaining = eligible.filter(({ id }) => !draft.some((player) => player.id === id));
  const selected = view.eligibleAgent.value;
  view.eligibleAgent.replaceChildren(new Option(remaining.length ? '请选择一位 AI Agent' : '暂无更多可用选手', ''),
    ...remaining.map(({ name, id, model }) => new Option(`${name} · ${model ?? '不可用'}`, id)));
  if (remaining.some(({ id }) => String(id) === selected)) view.eligibleAgent.value = selected;
  view.eligibleAgent.disabled = !remaining.length || draft.length >= MAX_REPLAY_PLAYERS;
  view.addAgent.disabled = view.eligibleAgent.disabled || !view.eligibleAgent.value;
  view.emptyDraft.hidden = draft.length > 0;
  view.accountHint.hidden = draft.length === 0;
  view.accountHint.textContent = '显示各后端的首选模型。连接失败时按 AI 用户资料中的顺序尝试后续配置。';
  view.draftRoster.replaceChildren(...draft.map((player) => rosterRow(eligible.some(({ id }) => id === player.id)
    ? player : { ...player, name: `${player.name}（当前不可用）` }, () => {
    draft = draft.filter(({ id }) => id !== player.id);
    view.rosterError.textContent = '';
    renderDraft();
  })));
}

/** 创建规则弹窗输入框，和服务器使用同一份范围定义。 */
function createRuleFields() {
  return Object.fromEntries(SNAKE_RULE_FIELDS.map(({ key, id, label, min, max }) => {
    const field = document.createElement('div');
    field.className = 'setting-field';
    const caption = document.createElement('label');
    caption.htmlFor = id;
    caption.textContent = label;
    const input = document.createElement('input');
    Object.assign(input, { id, type: 'number', step: '1', min, max, required: true });
    field.append(caption, input);
    view.ruleFields.append(field);
    return [key, input];
  }));
}

const ruleInputs = createRuleFields();

/** 标记无效输入并显示第一项规则错误。 */
function showRuleIssue(rules) {
  const issue = findSnakeRuleError(rules, roster.length);
  view.ruleError.textContent = issue?.message ?? '';
  for (const [key, input] of Object.entries(ruleInputs)) input.setAttribute('aria-invalid', String(issue?.key === key));
  return issue;
}

/** 读取规则弹窗当前数值。 */
function readRuleFields() {
  return Object.fromEntries(Object.entries(ruleInputs).map(([key, input]) => [key, input.valueAsNumber]));
}

/** 判断选手是否仍在执行或等待模型运行。 */
function isActive({ status }) {
  return status === AGENT_RUN_STATUS.queued || status === AGENT_RUN_STATUS.running;
}

/** 根据任务进度更新操作按钮、统计和失败信息。 */
function renderControls() {
  const active = roster.some(isActive);
  const completed = roster.filter(({ status }) => status === AGENT_RUN_STATUS.completed).length;
  const editable = Boolean(rules) && !matchId && !launching;
  view.editRules.disabled = view.editRoster.disabled = !editable;
  view.ruleConfiguration.disabled = !editable;
  const hasUnavailablePlayers = !matchId && roster.some(seatIssue);
  const invalidConfiguration = editable && selectedConfiguration && !ruleConfigurations.has(selectedConfiguration.id);
  const ruleIssue = editable && findSnakeRuleError(rules, roster.length);
  view.start.disabled = !editable || roster.length === 0 || hasUnavailablePlayers || Boolean(invalidConfiguration || ruleIssue || execution.issue);
  view.start.hidden = element('execution').hidden = Boolean(matchId);
  view.start.textContent = execution.autoPlay ? '开始比赛' : '开始编程';
  const ready = matchStatus === COMPETITION_STATUS.ready && !progress?.running && !simulating;
  execution.waiting(ready ? { id: matchId, playback: settings?.playback, rematch: Boolean(simulation) } : null, launchOfficial);
  view.newMatch.hidden = !matchId || active || launching;
  view.newMatch.disabled = simulating;
  view.rematch.hidden = !matchId || !roster.length || active || launching;
  view.rematch.disabled = simulating;
  for (const button of view.history.querySelectorAll('button')) button.disabled = launching || simulating;
  view.cancellation.textContent = cancellation ? `${cancellation.player} · ${cancellation.message}` : '';
  if (launching) view.status.textContent = '正在创建比赛…';
  else if (simulating) view.status.textContent = '正在开赛…';
  else if (progress?.error) view.status.textContent = progress.error;
  else if (progress?.running && !active) view.status.textContent = progress.playback === 'live' ? '正式赛进行中，可随时重新观战。' : '正在模拟比赛…';
  else if (!matchId) view.status.textContent = hasUnavailablePlayers ? '选手或账户已不可用，请在参赛选手选择中重新配置。'
    : invalidConfiguration ? '历史规则配置已不可用，请选择一项当前规则。'
    : ruleIssue?.message ?? (roster.length ? '选手已就绪，可以开始比赛。' : '请先选择参赛选手。');
  else if (matchStatus === COMPETITION_STATUS.cancelled) view.status.textContent = active ? '比赛已取消，正在结束其他选手的任务。' : '比赛已取消。';
  else if (active) view.status.textContent = `已提交 ${completed} / ${roster.length}，Agent 正在编写 Bot。`;
  else if (!roster.length) view.status.textContent = '正在读取比赛记录…';
  else if (completed === roster.length) view.status.textContent = simulation ? '比赛已结束，可回放或使用同一批 Bot 重赛。' : '选手已交卷，等待确认开赛。';
  else view.status.textContent = `已提交 ${completed} / ${roster.length}。请在选手页签查看未提交原因。`;
}

/** 创建一席的页签和可缓存的记录视图。 */
function createLog(player) {
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'button button-secondary';
  tab.id = `agent-${player.runId}`;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', view.log.id);
  tab.addEventListener('click', () => selectTab(player.runId));
  view.tabs.append(tab);
  const notes = document.createElement('p');
  const entries = document.createElement('div');
  const content = document.createElement('div');
  content.append(notes, entries);
  const log = { tab, notes, entries, content, cursor: 0, lastText: null };
  logs.set(player.runId, log);
  return log;
}

/** 切换已存在的选手日志，保持每个席位自己的游标。 */
function selectTab(id, refresh = true) {
  activeTab = id;
  for (const [runId, log] of logs) {
    log.tab.setAttribute('aria-selected', String(runId === id));
    log.tab.tabIndex = runId === id ? 0 : -1;
  }
  const { tab, content } = logs.get(id);
  view.log.setAttribute('aria-labelledby', tab.id);
  view.log.replaceChildren(content);
  if (refresh) schedulePoll(0);
}

/** 将最新选手状态同步到页签和错误信息。 */
function updateLogs() {
  view.work.hidden = !roster.length;
  for (const player of roster) {
    const log = logs.get(player.runId) ?? createLog(player);
    log.tab.textContent = `${player.name} · ${STATUS_LABELS[player.status]}`;
    log.notes.textContent = player.error || (log.cursor ? '' : '正在读取操作记录…');
  }
  if (!activeTab && roster.length) selectTab(roster[0].runId, false);
}

/** 用自然语言显示消息和工具步骤，合并连续的文本片段。 */
function appendEvent(log, { type, text, toolName, created_at: time }) {
  const delta = type === AGENT_EVENT.textDelta || type === AGENT_EVENT.reasoningDelta;
  if (delta && log.lastText?.type === type) {
    log.lastText.body.appendData(text);
    return;
  }
  const entry = document.createElement('p');
  entry.className = 'agent-log-entry';
  const timestamp = document.createElement('time');
  timestamp.textContent = `${localDate(time).toLocaleTimeString('zh-CN', { hour12: false })} · `;
  const body = document.createTextNode(toolName ? `调用工具 ${toolName}` : text);
  entry.append(timestamp, body);
  log.lastText = delta ? { type, body } : null;
  log.entries.append(entry);
}

/** 显示最近一场模拟的结果及可重用录像文件。 */
function renderSimulation() {
  view.result.hidden = !simulation;
  if (!simulation) return;
  const { summary, id } = simulation;
  const winner = roster.find(({ runId }) => runId === summary.winner)?.name;
  let result = winner ? `${winner} 获胜` : '无人获胜';
  if (summary.truncated) result = summary.timeLimitReached ? '已达模拟时限' : '已达回合上限';
  view.summary.textContent = `${result} · ${summary.turns} 回合`;
  view.failures.replaceChildren(...roster.filter(({ runId }) => summary.botFailures?.[runId]).map(({ name, runId }) => {
    const entry = document.createElement('li');
    entry.textContent = `${name} · Bot 执行失败 · ${summary.botFailures[runId]}`;
    return entry;
  }));
  view.download.href = `${MATCH_API}/${matchId}/${AGENT_LAB_API.replays}/${id}`;
  view.download.download = `snake01-${id}${REPLAY_FILE_EXTENSION}`;
}

/** 从服务器加载并播放当前模拟的归档录像。 */
async function playSimulation() {
  if (!simulation) return;
  const selected = simulation;
  try {
    view.error.textContent = '';
    const response = await request(view.download.href);
    const json = await response.text();
    if (selected === simulation) await replay.loadReplay(json);
  } catch (error) {
    if (selected === simulation) view.error.textContent = error.message;
  }
}

/** 仅在原始记录弹窗中读取并展示完整的已保存事件。 */
async function loadRawLog() {
  const selection = rawSelection;
  if (!selection || selection.loading) return;
  selection.loading = true;
  view.rawMore.disabled = true;
  view.rawStatus.textContent = '正在读取原始记录…';
  try {
    const { url, cursor } = selection;
    const page = await (await request(`${url}?${AGENT_LAB_API.afterParam}=${cursor}`)).json();
    if (rawSelection !== selection || !view.rawDialog.open) return;
    for (const event of page.events) view.rawContent.append(`${JSON.stringify(event, null, 2)}\n\n`);
    selection.cursor = page.nextAfter;
    view.rawStatus.textContent = selection.cursor ? '' : '暂无原始记录。';
    view.rawMore.textContent = page.hasMore ? '加载更多' : '刷新记录';
    view.rawMore.hidden = !page.hasMore && !isActive(page);
  } catch (error) {
    if (rawSelection === selection) {
      view.rawStatus.textContent = error.message;
      view.rawMore.textContent = '重试';
      view.rawMore.hidden = false;
    }
  } finally {
    if (rawSelection === selection) view.rawMore.disabled = false;
    selection.loading = false;
  }
}

/** 避免一场比赛同时发起多个轮询。 */
function schedulePoll(delay) {
  clearTimeout(polling);
  polling = setTimeout(() => { void refreshMatch(); }, delay);
}

let refreshing = false;
let refreshRequested = false;

/** 更新各席位状态，并分页读取当前选中席位的记录。 */
async function refreshMatch() {
  if (refreshing) {
    refreshRequested = true;
    return;
  }
  const id = matchId;
  if (!id) return;
  refreshing = true;
  try {
    const path = `${MATCH_API}/${encodeURIComponent(id)}`;
    const data = await (await request(path)).json();
    if (matchId !== id) return;
    const firstRead = logs.size === 0;
    rules = data.rules;
    maxTurns = data.maxTurns;
    selectedConfiguration = data.configuration;
    customRules = false;
    roster = data.players;
    matchStatus = data.status;
    settings = data.execution;
    progress = data.progress;
    viewer.update(progress?.running && progress.playback === 'live' ? path + '/view' : null);
    cancellation = data.cancellation;
    const restart = data.cancellation && !data.simulation && !data.progress?.running && data.status !== 'running';
    dashboard({ id, players: roster, simulation: data.simulation?.id, finished: Boolean(data.simulation?.summary), restart,
      resume: restart && !roster.some(p => p.status !== 'completed' && p.countdown?.remainingMs === 0) });
    const historyEntry = historyEntries.find((entry) => entry.id === id);
    if (historyEntry && historyEntry.status !== data.status) {
      historyEntry.status = data.status;
      renderHistory();
    }
    if (firstRead) {
      renderRules();
      renderRoster();
      if (!replay.hasStarted) replay.resetReplay(rules.width, rules.height);
    } else roster.forEach((player, index) => renderCountdown(view.roster.children[index], player));
    if (data.simulation && (!simulation || data.simulation.createdAt > simulation.createdAt)) {
      simulation = data.simulation;
      renderSimulation();
    }
    updateLogs();
    renderControls();
    const runId = activeTab;
    const log = logs.get(runId);
    if (!log) return;
    const events = await (await request(`${path}/${AGENT_LAB_API.players}/${runId}?${AGENT_LAB_API.afterParam}=${log.cursor}`)).json();
    if (matchId !== id) return;
    for (const event of events.events) {
      appendEvent(log, event);
    }
    log.cursor = events.nextAfter;
    log.notes.textContent = roster.find((player) => player.runId === runId)?.error || (log.entries.childElementCount ? '' : '暂无操作记录。');
    if (runId !== activeTab || events.hasMore) schedulePoll(0);
    else if (roster.some(isActive) || progress?.running) schedulePoll(POLL_MS);
    reconnectDelay = POLL_MS;
    if (view.error.dataset.pollError) {
      delete view.error.dataset.pollError;
      view.error.textContent = '';
    }
  } catch (error) {
    if (matchId !== id) return;
    view.error.dataset.pollError = 'true';
    if (error.status === HTTP_STATUS.notFound) {
      view.error.textContent = '无法读取这场比赛。请从历史列表选择记录，或新建比赛。';
    } else if (error.status !== HTTP_STATUS.unauthorized) {
      view.error.textContent = `${error.message}正在重新连接比赛。`;
      schedulePoll(reconnectDelay);
      reconnectDelay = Math.min(MAX_POLL_DELAY_MS, reconnectDelay * 2);
    }
  } finally {
    refreshing = false;
    if (refreshRequested) {
      refreshRequested = false;
      schedulePoll(0);
    }
  }
}

/** 将比赛写入页面地址，刷新或重新打开时可以恢复。 */
function setMatchId(id) {
  matchId = id;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(MATCH_PARAM, id);
  else url.searchParams.delete(MATCH_PARAM);
  history.replaceState(null, '', url);
}

/** 释放上一场比赛的显示状态，保留当前的规则草稿。 */
function resetMatchView() {
  dashboard(null);
  viewer.update();
  progress = undefined;
  clearTimeout(polling);
  reconnectDelay = POLL_MS;
  logs.clear();
  view.tabs.replaceChildren();
  view.log.replaceChildren();
  view.work.hidden = true;
  activeTab = undefined;
  simulation = undefined;
  matchStatus = undefined;
  cancellation = undefined;
  rawSelection = undefined;
  if (view.rawDialog.open) view.rawDialog.close();
  view.error.textContent = '';
  delete view.error.dataset.pollError;
  renderSimulation();
}

/** 载入一场已登记的比赛，使用它的规则、选手和日志。 */
async function openMatch(id) {
  resetMatchView();
  baseMatchId = undefined;
  roster = [];
  setMatchId(id);
  renderHistory();
  renderRoster();
  renderControls();
  replay.resetReplay(rules?.width, rules?.height);
  await refreshMatch();
}

const preferences = competitionPreferences('snake01-single', () => !matchId && ({
  ...execution.settings(), configId: selectedConfiguration.id, rules: customRules ? rules : undefined,
}), ['execution']);

function restoreRules() {
  selectRuleConfiguration(ruleConfigurations.values().next().value);
  execution.reset();
  preferences.restore(saved => {
    const configuration = ruleConfigurations.get(saved.configId);
    if (!configuration) return;
    selectRuleConfiguration(configuration);
    execution.reset(saved);
    if (saved.rules && !findSnakeRuleError(saved.rules, 0)) {
      rules = saved.rules;
      customRules = true;
    }
  });
}

/** 生成新的可编辑报名草稿，或复制所查看比赛的规则和名单。 */
function prepareNewMatch(fromHistory) {
  if (fromHistory) execution.reset(settings);
  else restoreRules();
  baseMatchId = fromHistory ? matchId : undefined;
  roster = fromHistory ? roster.map(({ id, name, avatarPath, runtime }) => ({ id, name, avatarPath, runtime })) : [];
  resetMatchView();
  setMatchId(null);
  renderHistory();
  renderRules();
  renderRoster();
  renderControls();
  replay.resetReplay(rules.width, rules.height);
}

view.ruleConfiguration.addEventListener('change', () => {
  const configuration = ruleConfigurations.get(view.ruleConfiguration.value);
  if (!configuration) return;
  baseMatchId = undefined;
  selectRuleConfiguration(configuration);
  preferences.save();
  renderRules();
  renderControls();
  if (!replay.hasStarted) replay.resetReplay(rules.width, rules.height);
});

view.editRules.addEventListener('click', () => {
  for (const [key, input] of Object.entries(ruleInputs)) input.value = rules[key];
  showRuleIssue(rules);
  view.ruleDialog.showModal();
});
view.ruleForm.addEventListener('input', () => showRuleIssue(readRuleFields()));
element('cancel-rules').addEventListener('click', () => view.ruleDialog.close());
view.ruleForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const values = readRuleFields();
  const issue = showRuleIssue(values);
  if (issue) {
    ruleInputs[issue.key].focus();
    return;
  }
  rules = values;
  customRules = true;
  preferences.save();
  renderRules();
  if (!replay.hasStarted) replay.resetReplay(rules.width, rules.height);
  view.ruleDialog.close();
});

view.editRoster.addEventListener('click', async () => {
  draft = roster.map(player => ({ ...player }));
  view.rosterError.textContent = '';
  view.eligibleAgent.value = '';
  renderDraft();
  view.rosterDialog.showModal();
  try {
    updateCandidates(await (await request(MATCH_API)).json());
    if (view.rosterDialog.open) renderDraft();
    if (!matchId) renderRoster();
    renderControls();
  } catch (error) {
    if (view.rosterDialog.open) view.rosterError.textContent = error.message;
  }
});
view.eligibleAgent.addEventListener('change', () => { view.addAgent.disabled = !view.eligibleAgent.value; });
view.addAgent.addEventListener('click', () => {
  const player = eligible.find(({ id }) => id === Number(view.eligibleAgent.value));
  if (!player) return;
  draft.push({ ...player });
  renderDraft();
});
element('cancel-roster').addEventListener('click', () => view.rosterDialog.close());
view.rosterForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const invalid = draft.find(seatIssue);
  if (invalid) {
    view.rosterError.textContent = `${invalid.name} · ${seatIssue(invalid)}`;
    return;
  }
  const issue = findSnakeRuleError(rules, draft.length);
  if (issue) {
    view.rosterError.textContent = issue.message;
    return;
  }
  roster = draft;
  view.error.textContent = '';
  renderRoster();
  renderControls();
  view.rosterDialog.close();
});

view.tabs.addEventListener('keydown', (event) => {
  const order = [...logs.keys()];
  const index = order.indexOf(activeTab);
  const target = { ArrowRight: (index + 1) % order.length, ArrowLeft: (index - 1 + order.length) % order.length,
    Home: 0, End: order.length - 1 }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  selectTab(order[target]);
  logs.get(activeTab).tab.focus();
});
view.start.addEventListener('click', async () => {
  launching = true;
  view.error.textContent = '';
  renderControls();
  try {
    const { id } = await (await request(MATCH_API, {
      ...execution.settings(), configId: selectedConfiguration?.id, rules: customRules ? rules : undefined,
      seats: roster.map(({ id, runtime }) => ({ aiUserId: id, runtime })), baseMatchId,
    })).json();
    await openMatch(id);
  } catch (error) { view.error.textContent = error.message; }
  finally {
    launching = false;
    renderControls();
    void loadHistory(true);
  }
});
async function launchOfficial(playback) {
  if (simulating || progress?.running) return;
  const id = matchId;
  simulating = true;
  view.error.textContent = '';
  renderControls();
  try {
    await request(MATCH_API + '/' + id + '/' + AGENT_LAB_API.replays, { playback });
    if (matchId === id) await refreshMatch();
  } catch (error) { view.error.textContent = error.message; }
  finally { simulating = false; renderControls(); }
}
view.play.addEventListener('click', playSimulation);
view.newMatch.addEventListener('click', () => prepareNewMatch(false));
view.rematch.addEventListener('click', () => prepareNewMatch(true));
view.refreshHistory.addEventListener('click', () => { void loadHistory(true); });
view.moreHistory.addEventListener('click', () => { void loadHistory(); });
view.raw.addEventListener('click', () => {
  if (!matchId || !activeTab) return;
  const player = roster.find(({ runId }) => runId === activeTab);
  rawSelection = { cursor: 0, url: `${MATCH_API}/${matchId}/${AGENT_LAB_API.players}/${activeTab}/${AGENT_LAB_API.events}` };
  view.rawTitle.textContent = `${player.name}的原始记录`;
  view.rawContent.replaceChildren();
  view.rawMore.hidden = true;
  view.rawDialog.showModal();
  void loadRawLog();
});
view.rawMore.addEventListener('click', () => { void loadRawLog(); });
view.rawDialog.addEventListener('close', () => { if (!view.rawDialog.open) rawSelection = undefined; });

/** 登录后初始化回放和比赛选项，支持从页面地址恢复比赛。 */
async function initialize() {
  preferences.identify(await requireUserBar());
  replay = new SnakeReplayPage();
  replay.resetReplay();
  element('clear-replay').addEventListener('click', () => replay.resetReplay(rules?.width, rules?.height));
  try {
    const data = await (await request(MATCH_API)).json();
    ruleConfigurations = new Map(data.configurations.map((configuration) => [configuration.id, configuration]));
    restoreRules();
    updateCandidates(data);
    renderRules();
    replay.resetReplay(rules.width, rules.height);
    renderControls();
    void loadHistory(true);
    const id = new URLSearchParams(location.search).get(MATCH_PARAM);
    if (id) await openMatch(id);
  } catch (error) {
    view.status.textContent = '';
    view.error.textContent = error.message;
  }
}

void initialize();
