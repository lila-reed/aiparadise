import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ArenaLive } from './arena_types.js';
import { z } from 'zod';
import config from '../../../config/agents/arena.json' with { type: 'json' };
import { AGENT_EVENT, MAX_MATCH_SEED, MAX_REPLAY_PLAYERS } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { STAGE_SYSTEMS, stageCapacity } from '../../../resources/scripts/common/games/shared/tournament_stages.js';
import { arenaStandings } from '../../../resources/scripts/common/games/shared/arena.js';
import type { GameAgentInput } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { hashSource, type AgentWorkspace } from './agent_workspace.js';
import { arenaCapacity, arenaSource, arenaVersion, type ArenaRecord, type ArenaRun, type ArenaTest } from './arena_field.js';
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

/** 余额和通过标记只在同阶段同席位恢复，跨多个排队失败的记录仍保留最后一次实测。 */
export function arenaBudget(attempts: ArenaRun[]) {
  const used = attempts.reduce((n, r) => n + (r.batches ?? new Set(r.tests.map(t => t.batch)).size), 0);
  const draft = attempts.findLast(r => r.actions.some(a => a.type === AGENT_EVENT.candidate && a.hash));
  const hash = draft?.actions.findLast(a => a.type === AGENT_EVENT.candidate)?.hash;
  const verified = attempts.findLast(r => r.tests.length)?.verifiedHash;
  return { used, remaining: Math.max(0, config.maxTestBatches - used), draft, hash, passed: Boolean(hash && hash === verified) };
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
  private repeat?: ArenaTest[];
  training?: { batch: number; game: number; map: string; live?: ArenaLive; seat: number };

  constructor(readonly record: ArenaRecord, readonly run: ArenaRun, readonly root: AgentWorkspace,
    readonly workspace: AgentWorkspace, readonly checkpoint: () => Promise<void>, count: number) {
    this.stage = record.stages[run.stage];
    this.size = stageCapacity(this.stage, count);
    this.slots = this.size - this.stage.teamSize;
    this.games = record.games.filter(g => g.stageIndex < run.stage);
    this.attempts = record.runs.filter(r => r.stage === run.stage && r.player === run.player && r.id !== run.id);
    this.usedBatches = arenaBudget(this.attempts).used;
    const played = new Set(this.games.flatMap(g => g.versions));
    for (const prior of record.runs) {
      if (prior.stage >= run.stage || prior.status !== 'finished' || !prior.hash) continue;
      if (prior.player === run.player) this.previous = prior;
      else if (played.has(arenaVersion(prior))) this.opponents.set(arenaVersion(prior), prior);
    }
    const recent = [...this.opponents].filter(([, r]) => r.stage === run.stage - 1).map(([id]) => id);
    run.opponents = recent.length ? recent.slice(0, this.slots) : [SYSTEM];
  }

  async initialSource() { return this.previous && arenaSource(this.root, this.previous); }

  /** 只恢复同一选手、同一阶段自己写下且哈希吻合的草稿。 */
  async resumedDraft() {
    const { draft, hash } = arenaBudget(this.attempts);
    if (!draft) return;
    const source = await (await this.root.openChild(draft.id)).readDraft();
    if (hash && hashSource(source) === hash) return source;
  }

  previouslyVerified(source: string) {
    const { passed, hash } = arenaBudget(this.attempts);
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

  async guide() { return { report: await readFile(GUIDES[this.record.game], 'utf8') }; }

  history(raw: unknown) {
    const { offset } = z.strictObject({ offset: z.int().nonnegative() }).parse(raw);
    const { record, run } = this;
    const table = arenaStandings(record.stages, record.entrants.length, record.seed, this.games,
      arenaCapacity(record.game), record.scoring);
    const page = this.games.slice().reverse().slice(offset, offset + PAGE_SIZE);
    return { report: JSON.stringify({
      me: run.player + 1, profiles: record.entrants.map((e, i) => ({ player: i + 1, name: e.name })),
      previousStandings: table.tables[run.stage - 1]?.rows.map(({ players, rank, points, wins, score }) =>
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
    if (opponents.length > this.slots || chosen.some(id => !this.opponents.has(id)) || new Set(chosen).size !== chosen.length) {
      throw new Error('仅可选择 list_arena_games 中已上场的历史版本，不可重复或超过 ' + this.slots + ' 个敌方席位');
    }
    this.run.opponents = opponents;
    this.repeat = undefined;
    await this.checkpoint();
    return { report: JSON.stringify({ selected: opponents, systemFill: this.slots - opponents.length }) };
  }

  get canRepeat() {
    return [...this.attempts, this.run].some(r => r.tests.some(t =>
      r.tests.filter(other => other.batch === t.batch).length === config.matchesPerTest));
  }

  /** 只允许复用本人同阶段完整的训练批次。下一次实战仍使用当前草稿并消耗一批额度。 */
  repeatBatch(raw: unknown) {
    const { batch } = z.strictObject({ batch: z.int().nonnegative() }).parse(raw);
    if (!batch) {
      this.repeat = undefined;
      return { report: '已恢复轮换出生位和新随机种子。' };
    }
    const games = [...this.attempts, this.run].flatMap(r => r.tests.filter(t => t.batch === batch));
    if (games.length !== config.matchesPerTest || games.some(g => g.versions.length !== this.size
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
    if (!result) throw new Error('只能查看本人本阶段训练或此前已结束阶段的正式比赛。用 list_arena_games(offset=0) 核对 ref 或 replayId。');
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
      '地图池 ' + s.maps.join('、') + '。单局上限 ' + this.record.maxTurns + (this.record.game === 'tank' ? ' 帧' : ' 回合')
        + '。各局出生位会变化。' + (this.record.game === 'snake01' ? '棋盘和体力参数 ' + JSON.stringify(s.rules) : ''),
      s.melee ? '混战主要按存活排位，积分从首名到末名为 ' + table + '，并列取所占名次中最低分。' : '两队交手胜 3 分、平 1 分、负 0 分。',
      '积分相同依次比较胜场、击杀和种子位。' + (this.record.scoring === 'sum' ? '所有阶段积分相加。' : '末阶段定最终名次。')
        + (s.advance ? '本阶段前 ' + s.advance + ' 人晋级。' : ''),
    ].join('\n');
  }

  configure(input: GameAgentInput) {
    const { run } = this;
    const batchLimit = config.maxTestBatches;
    const seconds = run.previousAttempt ? Math.ceil(run.previousAttempt.remainingMs / 1000) : run.limitSeconds;
    const budget = '可用编程时间 ' + seconds + ' 秒，还可训练 ' + Math.max(0, batchLimit - this.usedBatches)
      + ' 批，每批 ' + config.matchesPerTest + ' 局。';
    input.skills = [];
    input.instructions = [...config.instructions, ...config[this.record.game], budget,
      ...(input.runtime === 'codex' ? ['按当前 allowed 给出 next 和 params，工具由比赛宿主执行。交卷确认后再返回 final。'] : [])].join('\n');
    input.defaultOptions.maxSteps = config.maxSteps;
    input.defaultOptions.modelSettings.maxOutputTokens = config.maxOutputTokens;
    input.runOptions = { timeLimitSeconds: run.limitSeconds, maxTestBatches: batchLimit, matchesPerTest: config.matchesPerTest,
      taskPrompt: [this.brief(), budget, this.previous
        ? '已保留本人上轮提交。先 read_bot 和 list_arena_games(offset=0)，从表现差的一局用 read_arena_replay 复盘。'
          + '本轮默认陪练为 ' + run.opponents.join('、') + '，可用 set_sparring 更换。先实测旧版，再针对观察改稿并用这些对手验证，最后提交。'
        : this.attempts.some(r => r.actions.some(a => a.type === AGENT_EVENT.candidate))
          ? '断线续赛。宿主已尝试恢复本阶段你自己的草稿，先查看测试反馈、read_bot 和 get_game_spec，修正后再战。'
          : '首阶段请独立设计，训练时其他席位由系统 Bot 控制。尽早提交有效版本，再从失败录像找改进点。',
      ].join('\n') };
    input.tools = structuredClone(input.tools);
    for (const tool of Object.values(input.tools)) tool.allowAfterTimeout = false;
    input.tools.get_game_spec.description = '读取本阶段规则、公开接口与最小示例。';
    input.tools.get_remaining_time.description = '返回剩余编程毫秒数，只有 test_bot 暂停计时。';
    input.tools.test_bot.description = '用当前草稿实战，每批换位，结果含名次、统计和每局 replayId。可重复测试，计时暂停直到录像写好。';
    input.tools.submit_bot.description = '提交当前已通过实测的草稿，summary 简述策略和依据。之后可再次修改与提交。';
    input.tools.finalize_bot.description = '提前交卷，锁定最近有效提交。不能再次修改。';
    const t = ARENA_TOOLS;
    input.tools[t.guide] = extraTool(t.guide, '读取本游戏的战术、接口易错点与复盘知识卡。', {});
    input.tools[t.repeat] = extraTool(t.repeat, '仅下一次 test_bot 对照本人本阶段的指定训练批次，复用地图、种子、对手及座位。重测也扣一批额度。batch=0 取消。更换陪练也会取消。', {
      batch: { type: 'integer', minimum: 0 },
    });
    input.tools[t.history] = extraTool(t.history, '获得上一阶段排名、可陪练版本、正式录像与自己的训练索引。offset 从 0 开始，最新在前。', { offset: { type: 'integer', minimum: 0 } });
    input.tools[t.opponents] = extraTool(t.opponents, '使用 available 中的历史版本填入敌方席位，如 ["S1-P2","S1-P3"]。空位由 system 陪练。仅限本届早先已上场版本。', {
      opponents: { type: 'array', items: { type: 'string' } },
    });
    input.tools[t.review] = extraTool(t.review, 'replayId 建议填战报中的短编号 ref（T1 为本人训练，G1 为往轮正式赛），也接受完整录像 ID。seat=0 跟踪本人，或按 versions 顺序从 1 指定座位。from=0 看至出局或终局，或从 1 起指定帧。count 为 1 至 12。', {
      replayId: { type: 'string' }, seat: { type: 'integer', minimum: 0 }, from: { type: 'integer', minimum: 0 },
      count: { type: 'integer', minimum: 1, maximum: MAX_WINDOW },
    });
    return input;
  }

  /** 训练同样轮转出生位；系统队友不占历史对手名额。录像全部写好才向模型返回。 */
  async benchmark(source: string, batch: number, signal: AbortSignal) {
    const { run, record, stage, size } = this;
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
      for (let i = 0; i < config.matchesPerTest; i++) {
        const sample = (batch - 1) * config.matchesPerTest + i;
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
        signal.throwIfAborted();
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
