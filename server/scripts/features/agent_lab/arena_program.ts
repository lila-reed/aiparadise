import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ArenaLive } from './arena_types.js';
import { stagedPairing, stageBrief, WORK_PACING } from './competition_briefing.js';
import { z } from 'zod';
import config from '../../../config/agents/arena.json' with { type: 'json' };
import { AGENT_EVENT, MAX_MATCH_SEED, MAX_REPLAY_PLAYERS } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { snakeBoardRules, SNAKE_BOARDS } from '../../../resources/scripts/common/games/snake01/snake_boards.js';
import { STAGE_SYSTEMS, stageCapacity } from '../../../resources/scripts/common/games/shared/tournament_stages.js';
import { arenaStandings } from '../../../resources/scripts/common/games/shared/arena.js';
import type { GameAgentInput } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { hashSource, type AgentWorkspace } from './agent_workspace.js';
import { arenaCapacity, arenaSource, arenaVersion, type ArenaStage, type ArenaRecord, type ArenaRun, type ArenaTest } from './arena_field.js';
import { arenaBrief, arenaReview, playArena, type ArenaChoice } from './arena_game.js';
import type { CompetitionClock } from './competition_clock.js';

export const ARENA_TOOLS = {
  history: 'list_arena_games', review: 'read_arena_replay', opponents: 'set_sparring', guide: 'arena_guide', repeat: 'repeat_arena_batch',
} as const;
const GUIDES = {
  snake01: new URL('../../../../doc/games/snake01/arena_guide.md', import.meta.url),
  tank: new URL('../../../../doc/games/tank/arena_guide.md', import.meta.url),
};
const SYSTEM = 'system';
const PAGE_SIZE = 8;
const MAX_WINDOW = 12;
const PLAN = z.strictObject({ opponents: z.array(z.string().min(1).max(24)).min(1).max(MAX_REPLAY_PLAYERS) });
const REVIEW = z.strictObject({
  replayId: z.string().min(1).max(48), seat: z.int().min(0).max(MAX_REPLAY_PLAYERS),
  from: z.int().nonnegative(), count: z.int().min(1).max(MAX_WINDOW),
});
function extraTool(handler: string, description: string, properties: object) {
  return {
    handler, description, allowAfterTimeout: false,
    inputSchema: { type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false },
    outputSchema: { type: 'object' as const, properties: { report: { type: 'string' } }, required: ['report'] },
  };
}

/** 每个编程窗口独立使用额度，未配置的项目沿用历史比赛默认值。 */
export function arenaTrainingBudget(settings: Partial<Pick<ArenaStage, 'training' | 'matchesPerTest' | 'opponents' | 'knowledge' | 'reviews'>>) {
  return {
    training: settings.training ?? config.maxTestBatches,
    matchesPerTest: settings.matchesPerTest ?? config.matchesPerTest,
    opponents: settings.opponents ?? true,
    knowledge: settings.knowledge ?? config.maxKnowledgeReads,
    reviews: settings.reviews ?? config.maxReplayReads,
  };
}

/** 余额和通过标记只在同阶段同席位恢复，跨多个排队失败的记录仍保留最后一次实测。 */
export function arenaBudget(attempts: ArenaRun[], limit = config.maxTestBatches) {
  const used = attempts.reduce((n, r) => n + (r.batches ?? new Set(r.tests.map(t => t.batch)).size), 0);
  const draft = attempts.findLast(r => r.actions.some(a => a.type === AGENT_EVENT.candidate && a.hash));
  const hash = draft?.actions.findLast(a => a.type === AGENT_EVENT.candidate)?.hash;
  const verified = attempts.findLast(r => r.tests.length)?.verifiedHash;
  return { used, remaining: Math.max(0, limit - used), draft, hash, passed: Boolean(hash && hash === verified) };
}

/** 按本席开赛时已完结的正式记录生成只读名单。当前轮其他人、私训、试验稿均不在引用范围内。 */
export class ArenaProgram {
  clock?: CompetitionClock;
  readonly previous?: ArenaRun;
  private readonly opponents = new Map<string, ArenaRun>();
  private readonly games;
  private readonly stage;
  private readonly size: number;
  private readonly slots: number;
  readonly usedBatches: number;
  private readonly attempts: ArenaRun[];
  readonly budget;
  private repeat?: ArenaTest[];
  training?: { batch: number; game: number; map: string; live?: ArenaLive; seat: number };

  constructor(readonly record: ArenaRecord, readonly run: ArenaRun, readonly root: AgentWorkspace,
    readonly workspace: AgentWorkspace, readonly checkpoint: () => Promise<void>, private readonly count: number,
    settings: Partial<Pick<ArenaStage, 'training' | 'matchesPerTest' | 'opponents' | 'knowledge' | 'reviews'>> = record.stages[run.stage],
    protectedPlayers: number[] = []) {
    this.stage = record.stages[run.stage];
    this.budget = arenaTrainingBudget(settings);
    this.size = stageCapacity(this.stage, count);
    this.slots = this.size - this.stage.teamSize;
    this.games = record.games.filter(g => g.index < (run.after ?? record.games.find(g => g.stageIndex === run.stage)?.index ?? record.games.length));
    this.attempts = record.runs.filter(r => r.stage === run.stage && r.afterRound === run.afterRound && r.player === run.player && r.id !== run.id);
    this.usedBatches = arenaBudget(this.attempts, this.budget.training).used;
    const played = new Set(this.games.flatMap(g => g.versions));
    for (const prior of record.runs) {
      if (prior.id === run.id || prior.status !== 'finished' || !prior.hash || prior.stage > run.stage
        || (prior.after ?? 0) >= (run.after ?? record.games.length + 1)) continue;
      if (prior.player === run.player) this.previous = prior;
      else if (played.has(arenaVersion(prior)) && this.budget.opponents && !protectedPlayers.includes(prior.player)) this.opponents.set(arenaVersion(prior), prior);
    }
    // 缺省阵容每位对手仅选最近一次已上场版本，旧版本仍可由工具单独指定。
    const latest = new Map<number, string>();
    for (const [id, prior] of this.opponents) if (prior.stage >= run.stage - 1) latest.set(prior.player, id);
    const recent = [...latest.values()];
    run.opponents = recent.length ? recent.slice(0, this.slots) : [SYSTEM];
  }

  async initialSource() { return this.previous && arenaSource(this.root, this.previous); }

  /** 只恢复同一选手、同一阶段自己写下且哈希吻合的草稿。 */
  async resumedDraft() {
    const { draft, hash } = arenaBudget(this.attempts, this.budget.training);
    if (!draft) return;
    const source = await (await this.root.openChild(draft.id)).readDraft();
    if (hash && hashSource(source) === hash) return source;
  }

  previouslyVerified(source: string) {
    const { passed, hash } = arenaBudget(this.attempts, this.budget.training);
    return passed && hashSource(source) === hash;
  }

  /** 保留逐次提交说明、工具使用和战术结论，不回传内部思考过程。 */
  observe(type: string, payload: object) {
    const data = payload as Record<string, unknown>;
    let text = '';
    if (type === AGENT_EVENT.toolCall) text = String(data.toolName ?? '');
    if (type === AGENT_EVENT.candidate || type === AGENT_EVENT.submission) text = String(data.summary ?? '');
    if (type === AGENT_EVENT.final) text = String(data.result || data.error || '');
    if (type === AGENT_EVENT.toolError || type === AGENT_EVENT.modelRetry) text = String(data.message || '');
    if (type === AGENT_EVENT.finalized) text = '确认交卷';
    if (!text) return;
    const review = type === AGENT_EVENT.toolCall && text === ARENA_TOOLS.review ? REVIEW.safeParse(data.args ?? data.input) : null;
    const item = review?.success ? this.locate(review.data.replayId)?.game : undefined;
    this.run.actions.push({ time: new Date().toISOString(), type, text: text.slice(0, type === AGENT_EVENT.final ? 1400 : 360),
      ...(item && review?.success && review.data.seat <= item.players.length
        && { replayId: item.replayId, seat: review.data.seat, from: review.data.from }),
      hash: typeof data.hash === 'string' ? data.hash : undefined });
  }

  private readsLeft(key: 'knowledge' | 'reviews') {
    const field = key === 'knowledge' ? 'knowledgeUsed' : 'reviewsUsed';
    const used = this.attempts.reduce((n, r) => n + (r[field] ?? 0), this.run[field] ?? 0);
    return Math.max(0, this.budget[key] - used);
  }

  canUse(handler: string) {
    return handler === ARENA_TOOLS.guide ? this.readsLeft('knowledge') > 0
      : handler === ARENA_TOOLS.review ? this.readsLeft('reviews') > 0 : true;
  }

  consume(handler: string) {
    if (!this.canUse(handler)) throw new Error('本轮该工具次数已用完');
    if (handler === ARENA_TOOLS.guide) this.run.knowledgeUsed = (this.run.knowledgeUsed ?? 0) + 1;
    if (handler === ARENA_TOOLS.review) this.run.reviewsUsed = (this.run.reviewsUsed ?? 0) + 1;
  }

  async guide() { return { report: await readFile(GUIDES[this.record.game], 'utf8') }; }

  history(raw: unknown) {
    const { offset } = z.strictObject({ offset: z.int().nonnegative() }).parse(raw);
    const { record, run } = this;
    const table = arenaStandings(record.stages, record.entrants.length, record.seed, this.games,
      arenaCapacity(record.game), record.scoring, run.stage);
    const page = this.games.slice().reverse().slice(offset, offset + PAGE_SIZE);
    return { report: JSON.stringify({
      me: run.player + 1, profiles: record.entrants.map((e, i) => ({ player: i + 1, name: e.name })),
      previousStandings: table.tables[run.afterRound !== undefined ? run.stage : run.stage - 1]?.rows.map(({ players, rank, points, wins, score }) =>
        ({ players: players.map((p: number) => p + 1), rank, points, wins, kills: score })),
      slots: this.slots, available: [SYSTEM, ...this.opponents.keys()], selected: run.opponents, repeatBatch: this.repeat?.[0].batch,
      games: page.map(g => arenaBrief(g, record, run.player)),
      nextOffset: offset + page.length < this.games.length ? offset + page.length : null,
      myTests: [...this.attempts, run].flatMap(r => r.tests.map(t => ({
        ref: 'T' + (t.index + 1), batch: t.batch, replayId: t.replayId, rank: t.ranks[t.seat], versions: t.versions,
        map: t.map, reason: t.highlights?.[t.seat]?.reason, survival: t.stats[t.seat].survival,
      }))),
    }) };
  }

  async setOpponents(raw: unknown) {
    const { opponents } = PLAN.parse(raw);
    const chosen = opponents.filter(id => id !== SYSTEM);
    if (opponents.length > this.slots || chosen.some(id => !this.opponents.has(id)) || new Set(chosen.map(id => this.opponents.get(id)?.player)).size !== chosen.length) {
      throw new Error('仅可选择 list_arena_games 中已上场的历史版本，不可重复或超过 ' + this.slots + ' 个敌方席位');
    }
    this.run.opponents = opponents;
    this.repeat = undefined;
    await this.checkpoint();
    return { report: JSON.stringify({ selected: opponents, systemFill: this.slots - opponents.length }) };
  }

  get canRepeat() {
    return [...this.attempts, this.run].some(r => r.tests.some(t =>
      r.tests.filter(other => other.batch === t.batch).length === this.budget.matchesPerTest));
  }

  /** 只允许复用本人同阶段完整的训练批次。下一次实战仍使用当前草稿并消耗一批额度。 */
  repeatBatch(raw: unknown) {
    const { batch } = z.strictObject({ batch: z.int().nonnegative() }).parse(raw);
    if (!batch) {
      this.repeat = undefined;
      return { report: '已恢复轮换出生位和新随机种子。' };
    }
    const games = [...this.attempts, this.run].flatMap(r => r.tests.filter(t => t.batch === batch));
    if (games.length !== this.budget.matchesPerTest || games.some(g => g.versions.length !== this.size
      || g.versions[g.seat] !== 'draft' || g.versions.some((v, i) => i !== g.seat && v !== SYSTEM && !this.opponents.has(v)))) {
      throw new Error('只能选择本人本阶段已完整结束的训练批次。请从 list_arena_games 的 myTests 中读取 batch。');
    }
    this.repeat = games;
    return { report: '下一次 test_bot 使用第 ' + batch + ' 批的地图、种子、陪练和座位，随后恢复轮换。' };
  }

  /** 短编号在当前可读清单中解析。模型不能通过路径、其他人的训练编号或尚未结算的局序访问文件。 */
  private locate(id: string) {
    const official = this.games.find(g => g.replayId === id || 'G' + (g.index + 1) === id);
    if (official) return { game: official };
    for (const run of [this.run, ...this.attempts]) {
      const game = run.tests.find(g => g.replayId === id || 'T' + (g.index + 1) === id);
      if (game) return { game, run };
    }
  }

  async review(raw: unknown) {
    const { replayId, seat, from, count } = REVIEW.parse(raw);
    const result = this.locate(replayId);
    if (!result) throw new Error('只能查看本人本窗口训练或此前已结束的正式比赛。用 list_arena_games(offset=0) 核对 ref 或 replayId。');
    const workspace = !result.run ? this.root : result.run === this.run ? this.workspace : await this.root.openChild(result.run.id);
    return arenaReview(this.record, workspace, result.game, this.run.player, seat, from, count);
  }

  /** 用本阶段规则替代旧单场对照说明。只公开 Bot 接口和允许的参考资料。 */
  async spec(raw: { rules: string; botInterface: string; exampleBot: string }) {
    const rules = raw.rules.split('\n## 赛制')[0].split('## 需要记录的数据')[0]
      .split('- 固定对照包含')[0];
    return { ...raw, rules: rules + '\n本场以以下规则为准。\n' + this.brief(),
      exampleBot: this.record.game === 'tank' ? '最小可运行示例见 botInterface。' : raw.exampleBot };
  }

  private brief() {
    const s = this.stage;
    const table = s.placementPoints?.join('、') ?? '每严格领先一队得 1 分';
    return [
      '第 ' + (this.run.stage + 1) + '/' + this.record.stages.length + ' 阶段，' + STAGE_SYSTEMS[s.system as keyof typeof STAGE_SYSTEMS]
        + '。报名选手 P' + (this.run.player + 1) + '。每局最多 ' + this.size + ' 人，每队 ' + s.teamSize + ' 人。'
        + (['single', 'double'].includes(s.system) ? '按淘汰签表推进。' : '共 ' + s.rounds + ' 轮。'),
      stageBrief(s, this.count, this.run.stage === this.record.stages.length - 1 && this.record.scoring !== 'sum'),
      stagedPairing(this.record.stages, this.record.entrants, this.run.player, this.record.seed, this.games, arenaCapacity(this.record.game)),
      '地图池 ' + s.maps.join('、') + '。单局上限 ' + (s.turnLimit ?? this.record.maxTurns) + (this.record.game === 'tank' ? ' 帧' : ' 回合')
        + '。各局出生位会变化。',
      ...(this.record.game === 'snake01' ? [
        '棋盘 ' + s.maps.map(map => {
          const { width, height } = snakeBoardRules(s.rules, map);
          return map + '（' + SNAKE_BOARDS[map as keyof typeof SNAKE_BOARDS] + '，' + width + '×' + height + '）';
        }).join('、') + '。生命与豆子参数 ' + JSON.stringify(s.rules),
      ] : []),
      '超时结算 ' + ({ native: '游戏默认', draw: '存活队判平', remaining: this.record.game === 'tank' ? '按存活坦克数' : '按存活蛇总长度',
        destroyed: '按全队击杀数' }[s.timeoutRule ?? 'native']) + '。已淘汰队保留出局顺序。',
      ...(this.run.afterRound ? ['第 ' + this.run.afterRound + ' 轮后中场，分析此前正式局再改进自己的上场版本。'] : []),
      ...(s.teamSize > 1 ? ['队友模式 ' + (s.partnerMode ?? 'fixed') + (s.partnerMode && s.partnerMode !== 'fixed'
        ? '，按个人累计积分。' : '，按固定队伍累计积分。') + (this.record.game === 'snake01'
          ? '用 output.players 中的 teamId 辨别队友，仍会撞到友军，友军出局不算击杀。' : '辨认友军，避免误伤。')] : []),
      ...(s.gamesPerRound ? ['每轮 ' + s.gamesPerRound + ' 场。'] : []),
      ...(s.roundRules && ['single', 'double'].includes(s.system) ? ['每场 BO' + (s.bestOf ?? 5)
        + (s.melee ? '，打满后按名次积分。' : '，先过半即胜。')] : []),
      ...(s.roundRules && s.system === 'swiss' ? ['按大场战绩配对。晋级或淘汰局默认 BO3，其余 BO1。自定义组别 '
        + JSON.stringify(s.swissBestOf ?? {}) + (s.swissSeed ? '。继承前半 1-0、后半 0-1。' : '。')] : []),
      s.melee ? '混战主要按存活排位，积分从首名到末名为 ' + table + '，并列取所占名次中最低分。' : '两队交手胜 3 分、平 1 分、负 0 分。',
      (s.swissWinsRequired ? '只在同战绩组内交手。达到 ' + s.swissWinsRequired + ' 胜晋级、' + s.swissWinsRequired + ' 负淘汰。晋级者负场少者在前，同负场并列。'
        : '积分相同依次比较胜场、击杀和种子位。') + (this.record.scoring === 'sum' ? '所有阶段积分相加。' : '末阶段定最终名次。'),
    ].join('\n');
  }

  configure(input: GameAgentInput) {
    const { run } = this;
    const batchLimit = this.budget.training;
    const seconds = run.previousAttempt ? Math.ceil(run.previousAttempt.remainingMs / 1000) : run.limitSeconds;
    const budget = '可用编程时间 ' + seconds + ' 秒，还可训练 ' + Math.max(0, batchLimit - this.usedBatches)
      + ' 批，每批 ' + this.budget.matchesPerTest + ' 局。战术资料剩余 ' + this.readsLeft('knowledge') + ' 次，录像读取剩余 '
      + this.readsLeft('reviews') + ' 次。次数为 0 时跳过对应操作，只使用当前允许的工具。'
      + (batchLimit ? '' : '本窗口不提供训练，保存后直接提交，提交时自动检查沙箱加载。');
    input.skills = [];
    input.instructions = [...config.instructions, ...config[this.record.game], budget, WORK_PACING,
      '有具体问题时读 arena_guide，其内容固定。复盘最多连续读取三次，再改稿或训练。',
      ...(input.runtime === 'codex' ? ['按当前 allowed 给出 next 和 params，工具由比赛宿主执行。交卷确认后再返回 final。'] : [])].join('\n');
    input.defaultOptions.maxSteps = Math.max(config.maxSteps, 8 + batchLimit * 5);
    input.defaultOptions.modelSettings.maxOutputTokens = config.maxOutputTokens;
    input.runOptions = { timeLimitSeconds: run.limitSeconds, maxTestBatches: batchLimit, matchesPerTest: batchLimit ? this.budget.matchesPerTest : 0,
      taskPrompt: [this.brief(), budget, this.previous
        ? '已保留本人上次提交。先 read_bot 和 list_arena_games(offset=0) 查看原稿与战绩。'
          + (this.canUse(ARENA_TOOLS.review) ? '从表现差的一局用 read_arena_replay 复盘。' : '')
          + (batchLimit ? '本轮默认陪练为 ' + run.opponents.join('、') + '。先实测旧版，再针对观察改稿并验证，最后提交。'
            + (this.budget.opponents ? '可用 set_sparring 更换陪练。' : '') : '本轮无需训练，修改后可直接提交。')
        : this.attempts.some(r => r.actions.some(a => a.type === AGENT_EVENT.candidate))
          ? '断线续赛。宿主已尝试恢复本阶段你自己的草稿，先查看测试反馈、read_bot 和 get_game_spec，修正后再战。'
          : '首阶段请独立设计，训练时其他席位由系统 Bot 控制。尽早提交有效版本，再从失败录像找改进点。',
      ].join('\n') };
    input.tools = structuredClone(input.tools);
    for (const tool of Object.values(input.tools)) tool.allowAfterTimeout = false;
    input.tools.get_game_spec.description = '读取本阶段规则、公开接口与最小示例。';
    input.tools.get_remaining_time.description = '主动调用获取实际剩余编程毫秒 remainingMs，避免自行估算。只有 test_bot 暂停计时。';
    if (batchLimit) input.tools.test_bot.description = '用当前草稿实战，每批换位，结果含名次、统计和每局 replayId。可重复测试，计时暂停直到录像写好。';
    input.tools.submit_bot.description = batchLimit ? '提交当前已通过实测的草稿，summary 简述策略和依据。之后可再次修改与提交。'
      : '提交当前草稿，自动检查模块能否加载。summary 简述策略和依据。';
    input.tools.finalize_bot.description = '提前交卷，锁定最近有效提交。不能再次修改。';
    const t = ARENA_TOOLS;
    if (!batchLimit) delete input.tools.test_bot;
    if (!this.budget.knowledge) delete input.tools[t.guide];
    if (!this.budget.reviews) delete input.tools[t.review];
    if (this.budget.knowledge) input.tools[t.guide] = extraTool(t.guide, '读取本游戏的战术、接口易错点与复盘知识卡。', {});
    if (batchLimit) input.tools[t.repeat] = extraTool(t.repeat, '仅下一次 test_bot 对照本人本阶段的指定训练批次，复用地图、种子、对手及座位。重测也扣一批额度。batch=0 取消。更换陪练也会取消。', {
      batch: { type: 'integer', minimum: 0 },
    });
    input.tools[t.history] = extraTool(t.history, '获得上一阶段排名、可陪练版本、正式录像与自己的训练索引。offset 从 0 开始，最新在前。', { offset: { type: 'integer', minimum: 0 } });
    if (this.budget.opponents && batchLimit) input.tools[t.opponents] = extraTool(t.opponents, '使用 available 中的历史版本填入敌方席位，如 ["S1-P2","S1-P3"]。空位由 system 陪练。仅限本届早先已上场版本。', {
      opponents: { type: 'array', items: { type: 'string' } },
    });
    if (this.budget.reviews) input.tools[t.review] = extraTool(t.review, 'replayId 建议填战报中的短编号 ref（T1 为本人训练，G1 为往轮正式赛），也接受完整录像 ID。seat=0 跟踪本人，或按 versions 顺序从 1 指定座位。from=0 看至出局或终局，或从 1 起指定帧。count 为 1 至 12。', {
      replayId: { type: 'string' }, seat: { type: 'integer', minimum: 0 }, from: { type: 'integer', minimum: 0 },
      count: { type: 'integer', minimum: 1, maximum: MAX_WINDOW },
    });
    return input;
  }

  /** 训练同样轮转出生位；系统队友不占历史对手名额。录像全部写好才向模型返回。 */
  async benchmark(source: string, batch: number, signal: AbortSignal) {
    const { run, record, stage, size } = this;
    if (!this.budget.training || batch > this.budget.training) throw new Error('本轮训练额度已用完');
    run.batches = batch - this.usedBatches;
    const hash = hashSource(source);
    const tests: ArenaTest[] = [];
    const repeat = this.repeat;
    // 对照复测不跳过原定的地图或出生位，下一批新局继续轮换。
    const fresh = [...this.attempts, run].reduce((n, r) => n + r.tests.filter(t => t.repeatOf === undefined).length, 0);
    this.repeat = undefined;
    run.verifiedHash = undefined;
    let fired = false, drove = false;
    const choices: ArenaChoice[] = [{ draft: source, player: run.player }, ...Array(stage.teamSize - 1).fill(null),
      ...run.opponents.map(id => this.opponents.get(id) ?? null)];
    while (choices.length < size) choices.push(null);
    try {
      for (let i = 0; i < this.budget.matchesPerTest; i++) {
        const sample = (batch - 1) * this.budget.matchesPerTest + i;
        const base = repeat?.[i];
        const seat = base?.seat ?? (fresh + i) % size;
        const roster = base ? base.versions.map((v, j) => j === seat ? choices[0] : v === SYSTEM ? null : this.opponents.get(v)!)
          : choices.slice(size - seat).concat(choices.slice(0, size - seat));
        const map = base?.map ?? stage.maps[(fresh + i) % stage.maps.length];
        const draw = {
          stageIndex: run.stage, stage: stage.name || '第' + (run.stage + 1) + '阶段', index: sample, round: batch,
          players: roster.map(choice => choice?.player ?? -1),
          teams: base?.teams ?? roster.map((_, j) => 1 + Math.floor(((j - seat + size) % size) / stage.teamSize)),
          map, seed: base?.seed ?? randomInt(MAX_MATCH_SEED + 1),
        };
        this.training = { batch, game: i + 1, map, seat };
        const { result, replay } = await playArena(record, this.root, draw, roster, signal, live => {
          if (this.training) this.training.live = live;
        });
        if (record.game === 'tank' && Array.isArray(replay.commands)) {
          for (const [, id, turn, throttle, fire] of replay.commands) if (id === seat) {
            drove ||= Boolean(turn || throttle);
            fired ||= Boolean(fire);
          }
        }
        await this.workspace.writeReplay(result.replayId, replay);
        const test = { ...result, batch, hash, seat, repeatOf: base?.index };
        tests.push(test);
        run.tests.push(test);
        await this.checkpoint();
        signal.throwIfAborted();
      }
    } finally { this.training = undefined; }
    const matches = tests.map((t, i) => {
      const game = arenaBrief(t, record, run.player);
      const base = repeat?.[i] && arenaBrief(repeat[i], record, run.player);
      return { ...game, failure: t.botFailures['seat-' + (t.seat + 1)], comparison: base?.mine && game.mine && {
        ref: base.ref, pointsDelta: game.mine.points - base.mine.points, killsDelta: game.mine.kills - base.mine.kills,
        survivalDelta: game.mine.stats.survival - base.mine.stats.survival,
      } };
    });
    const passed = matches.every(t => !t.failure) && (record.game !== 'tank' || fired && drove);
    if (passed) {
      run.verifiedHash = hash;
      await this.checkpoint();
    }
    const report = JSON.stringify({ matches, passed,
      advice: passed ? '运行检查通过，可立即提交。再用录像验证策略。' : matches.some(t => t.failure)
        ? '运行异常，请查本人 failure。interrupted 通常是单次决策超时，限制搜索次数、减少每步枚举后再测。'
        : '整批必须有驾驶和开火操作。检查转向、射界和开火阈值。' });
    return { passed, report, matches };
  }
}
