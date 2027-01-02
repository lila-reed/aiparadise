import { redPairing, stageBrief, WORK_PACING } from './competition_briefing.js';
import { z } from 'zod';
import config from '../../../config/agents/ra2.json' with { type: 'json' };
import { RA2_TOOLS } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { stageCapacity } from '../../../resources/scripts/common/games/ra2/ra2_stages.js';
import { RA2_FORMATS } from '../../../resources/scripts/common/games/ra2/ra2_tournament.js';
import type { GameAgentInput } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import type { AgentWorkspace } from './agent_workspace.js';
import type { MatchRecord } from './match_archive.js';
import type { CompetitionClock } from './competition_clock.js';
import type { CompetitionBot } from './simulation_worker.js';
import { ra2CompetitionPrompt, type Ra2Coding, type Ra2Rules, type Ra2Simulation } from './ra2_configuration.js';
import { ra2Benchmark, readRa2Review, type PlayedGame, type Ra2Service, type Ra2MatchSaved } from './ra2_simulation.js';

export const SERIES_TOOLS = { history: 'list_ra2_games', training: 'set_ra2_training' } as const;
const PAGE_SIZE = 12;
const ADAPTIVE = 'adaptive';

/** 一次编程的独立工作区。after 是整个赛程已落盘的正式局数，零代表首次编程。 */
export interface Ra2Revision {
  id: string;
  player: number;
  stageIndex: number;
  after: number;
  stageGames: number;
  /** 按轮改稿时，本阶段已完成的轮数。旧档按局计数。 */
  stageRounds?: number;
  status: 'queued' | 'coding' | 'finished' | 'failed';
  hash?: string;
  inherited?: string;
  model?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  remainingMs?: number;
  pausedMs?: number;
  timedOut?: boolean;
  finalized?: boolean;
  trainingUsed?: number;
  knowledgeUsed?: number;
  reviewsUsed?: number;
}

function reportTool(handler: string, description: string, properties: object) {
  return {
    handler, description, allowAfterTimeout: false,
    inputSchema: { type: 'object' as const, properties, required: Object.keys(properties), additionalProperties: false },
    outputSchema: { type: 'object' as const, properties: { report: { type: 'string' } }, required: ['report'] },
  };
}

/** 只在编程开始前冻结的正式战报中寻找陪练，不能读取别人的测试稿或未上场的版本。 */
export interface Ra2ProgramHistory {
  seed: number;
  games: PlayedGame[];
  directory: AgentWorkspace;
  /** 仅在宿主进程用于构造隔离席位。 */
  bot: (version: string) => Promise<CompetitionBot>;
  standings: { player: number; rank: number; points: number }[];
}

/** 普通红警赛的开局和中场共用工具协议及硬时钟。 */
export class Ra2Program {
  clock?: CompetitionClock;
  readonly previous?: string;
  private readonly eligible = new Set<string>();
  private readonly allowed = new Set<string>();
  private opponents: string[] = [];
  private trainingMap?: string;
  private readonly rivalCount: number;
  private readonly pool;

  constructor(readonly record: MatchRecord, readonly rules: Ra2Rules, readonly run: Ra2Revision,
    readonly workspace: AgentWorkspace, readonly budget: Ra2Coding, private readonly settings: Ra2Simulation,
    private readonly service: Ra2Service, readonly checkpoint: () => Promise<void>, previous?: string,
    private readonly historyData?: Ra2ProgramHistory) {
    this.previous = previous;
    const stage = rules.stages?.[run.stageIndex];
    this.pool = stage ?? rules;
    const count = rules.stages?.slice(0, run.stageIndex).reduce((n, s) => s.advance || n, rules.slots.length) ?? rules.slots.length;
    const size = stage?.teamSize ?? RA2_FORMATS[rules.format].teamSize;
    const capacity = stage ? stageCapacity(stage, count) : ['melee', 'pairs'].includes(rules.format) ? count : size * 2;
    this.rivalCount = capacity - size;
    for (const game of historyData?.games ?? []) {
      this.allowed.add(game.replayId);
      if (budget.opponents) game.versions?.forEach((version, i) => {
        if (game.players[i] !== run.player) this.eligible.add(version);
      });
    }
  }

  async initialSource() { return this.previous; }

  /** 在重试或后端切换后继续应用同一份工具范围。 */
  configure(input: GameAgentInput, restoredDraft = false) {
    const { budget, run } = this;
    const { training, matchesPerTest, knowledge, reviews, minutes } = budget;
    const detail = ra2CompetitionPrompt(this.rules, this.record.players.length, run.player, this.settings.maxTicks, true, run.stageIndex);
    const seed = this.historyData?.seed ?? this.record.openingSeed;
    const count = this.rules.stages?.slice(0, run.stageIndex).reduce((n, s) => s.advance || n, this.record.players.length) ?? this.record.players.length;
    const description = [
      '你是独立编写红警 Bot 的参赛者。先用 get_remaining_time 查询剩余毫秒，再用 get_game_spec 查看接口。仅使用所列工具，不得查找游戏、内置 Bot 或对手源码。',
      config.instructions[1], config.instructions[2], WORK_PACING,
      '本次限时 ' + minutes + ' 分钟。get_remaining_time 返回剩余毫秒，训练排队、对局到录像落盘期间停表。超时强制停止，采用最后一次有效提交。',
      knowledge ? '可用 search_ra2_knowledge ' + knowledge + ' 次。遇到具体阵营、地图或科技问题时检索，资料相同无需重查。' : '本轮不开放知识检索。',
      reviews ? '可用 read_ra2_replay ' + reviews + ' 次。先看 overview 对比收入、产能和战损，再定位关键帧。连续最多读三次，改稿或训练后再复盘。' : '本轮不开放录像读取。',
      training ? '最多训练 ' + training + ' 批，每批 ' + matchesPerTest + ' 局。用 test_bot 测试当前稿，合法运行且每局完成生产才可 submit_bot。通过先交保底稿，再改进。' +
        '你是 1 号，队友与未指定的对手使用强力 Bot。可用 set_ra2_training 选择地图和陪练。'
        : '本轮不开放训练。保存后直接 submit_bot 提交，提交时只检查沙箱加载和接口。',
      this.previous ? '先用 read_bot 查看本人上次交卷，已作为保底提交。调用 list_ra2_games 查看正式成绩、录像和实际上场版本。' +
        (training && this.eligible.size ? '可用其中的版本号作为黑盒陪练，优先针对弱点调整。' : '本轮没有可选的历史陪练。')
        : restoredDraft ? '开局已恢复本人的草稿。先用 read_bot 查看，沿用已有的训练结果和提交要求。'
          : '开局没有本人上一版，先 save_bot 保存初稿，随后按本轮要求提交。',
      '按当局实际席号和阵营决策。混战关注积分、存活顺序和各队实力。按剩余价值判定时考虑保护高价单位，按摧毁价值判定时比较战果与代价。' +
        '用 finalize_bot 提前交卷，中文简述取舍，不编造战绩。',
      input.runtime === 'codex' ? '工具由宿主执行，按 allowed 选择 next 并填写 params。get_remaining_time 返回真实剩余毫秒。' : '',
    ].filter(Boolean).join('\n');
    input.instructions = description;
    input.runOptions = {
      timeLimitSeconds: minutes * 60, maxTestBatches: training, matchesPerTest: training ? matchesPerTest : 0,
      taskPrompt: ['第 ' + (run.stageIndex + 1) + ' 阶段，' + (run.after
        ? (run.stageRounds !== undefined ? '本阶段已完成 ' + run.stageRounds + ' 轮，' : '') + '正式赛已完成 ' + run.after + ' 局，请复盘改稿。'
        : '开局编程。'),
        detail, stageBrief(this.pool, count, run.stageIndex === (this.rules.stages?.length ?? 1) - 1),
        ...(seed === undefined ? [] : [redPairing(this.rules, this.record.players, run.player, seed, this.historyData?.games ?? [])]),
        ...(training ? ['训练地图可选 ' + this.pool.maps.slice(0, 12).join('、') + '，留空自动轮换。'] : [])].join('\n'),
    };
    input.defaultOptions.maxSteps = Math.max(config.maxSteps, 8 + training * 5 + knowledge + reviews);
    input.tools = structuredClone(input.tools);
    const tools = input.tools;
    for (const tool of Object.values(tools)) tool.allowAfterTimeout = false;
    tools.get_remaining_time.description = '查询本次实际剩余毫秒 remainingMs，开始、改稿和提交前按需调用。';
    if (knowledge) tools[RA2_TOOLS.knowledge].description += ' 按具体问题检索，资料相同无需重查。';
    tools.read_bot.description += ' 开局没有候选时先调用 save_bot；已有保底稿时可读取本人草稿。';
    tools.submit_bot.description = training ? '提交当前通过训练的稿件，仍可改进。' : '直接提交当前稿件，无需训练。';
    tools.finalize_bot.description = '锁定最后的有效提交并提前交卷。';
    if (!knowledge) delete tools[RA2_TOOLS.knowledge];
    if (!reviews) delete tools[RA2_TOOLS.review];
    else if (this.historyData) tools[RA2_TOOLS.review].description += ' 也支持 list_ra2_games 给出的正式录像，自己的局内席号看 ownSeat，0 表示本人未参赛。';
    if (this.historyData) tools[SERIES_TOOLS.history] = reportTool(SERIES_TOOLS.history,
      '倒序查看已完赛的正式战报、实际参赛版本、积分和录像。offset 从 0 起，按 nextOffset 翻页。', { offset: { type: 'integer', minimum: 0 } });
    if (!training) delete tools.test_bot;
    else {
      tools.test_bot.description = '按当前训练设置运行 ' + matchesPerTest + ' 局并归档。排队及训练期间暂停计时。';
      tools[SERIES_TOOLS.training] = reportTool(SERIES_TOOLS.training,
        '设置下批训练。map 填本阶段地图编号或空串自动轮换。opponents 按敌方席位填版本号或 adaptive，未填由强力 Bot 补足。' +
        (this.eligible.size ? '可选 list_ra2_games 中对手已上场版本。' : '当前仅允许 adaptive。'),
        { map: { type: 'string' }, opponents: { type: 'array', items: { type: 'string' }, maxItems: this.rivalCount } });
    }
    return input;
  }

  /** 次数由宿主校验，不依赖模型自觉或工具列表的展示。 */
  canUse(handler: string) {
    if (handler === RA2_TOOLS.review) return (this.run.reviewsUsed ?? 0) < this.budget.reviews;
    if (handler === RA2_TOOLS.knowledge) return (this.run.knowledgeUsed ?? 0) < this.budget.knowledge;
    if (handler === SERIES_TOOLS.training) return (this.run.trainingUsed ?? 0) < this.budget.training;
    return true;
  }

  consume(handler: string) {
    if (!this.canUse(handler)) throw new Error('本轮该工具次数已用完');
    if (handler === RA2_TOOLS.review) this.run.reviewsUsed = (this.run.reviewsUsed ?? 0) + 1;
    if (handler === RA2_TOOLS.knowledge) this.run.knowledgeUsed = (this.run.knowledgeUsed ?? 0) + 1;
  }

  history(input: unknown) {
    const { offset } = z.strictObject({ offset: z.int().nonnegative().default(0) }).parse(input);
    const { games, standings } = this.historyData!;
    const page = games.slice().reverse().slice(offset, offset + PAGE_SIZE);
    return { report: JSON.stringify({
      seat: this.run.player + 1, standings: standings.map(({ player, rank, points }) => ({ seat: player + 1, rank, points })),
      games: page.map(g => ({
        index: g.index + 1, stage: g.stage, round: g.round, map: g.map, ownSeat: g.players.indexOf(this.run.player) + 1,
        seats: g.players.map(p => p + 1), teams: g.teams, ranks: g.ranks, winnerTeam: g.winnerTeam, tick: g.tick, replayId: g.replayId,
        opponents: g.versions?.filter(v => this.eligible.has(v)), gameMode: g.gameMode, timeoutRule: g.timeoutRule, timeoutScores: g.timeoutScores,
      })), nextOffset: offset + PAGE_SIZE < games.length ? offset + PAGE_SIZE : null,
    }) };
  }

  setTraining(input: unknown) {
    if (!this.canUse(SERIES_TOOLS.training)) throw new Error('本轮已无训练额度');
    const { opponents, map } = z.strictObject({
      opponents: z.array(z.string().max(32)).max(this.rivalCount), map: z.string().max(160),
    }).parse(input);
    if (map && !this.pool.maps.includes(map)) throw new Error('请使用本阶段地图编号或空串');
    if (opponents.some(v => v !== ADAPTIVE && !this.eligible.has(v))) throw new Error('请选择强力 Bot 或已获准上场的对手版本');
    this.opponents = opponents;
    this.trainingMap = map || undefined;
    return { report: JSON.stringify({ opponents, map }) };
  }

  review(own: Set<string>, input: unknown) {
    const replayId = (input as { replayId: string }).replayId;
    const game = this.historyData?.games.find(g => g.replayId === replayId);
    if (!game) return readRa2Review(this.workspace, own, input);
    return readRa2Review(this.historyData!.directory, this.allowed, input, game.players.indexOf(this.run.player) + 1);
  }

  async benchmark(source: string, batch: number, signal: AbortSignal, onMatchSaved?: Ra2MatchSaved) {
    if (batch !== (this.run.trainingUsed ?? 0) + 1 || batch > this.budget.training) throw new Error('本轮已无训练额度');
    this.run.trainingUsed = batch;
    const rivals = await Promise.all(this.opponents.map(v => v === ADAPTIVE ? null : this.historyData!.bot(v)));
    const player = this.record.players[this.run.player];
    return ra2Benchmark(this.service, this.settings, source, this.budget.matchesPerTest, signal, this.workspace,
      { ...this.rules, stageIndex: this.run.stageIndex, slot: this.rules.slots[this.run.player], trainingMap: this.trainingMap, rivals,
        allowReview: this.canUse(RA2_TOOLS.review) },
      { username: player.username, nickname: player.name }, batch, onMatchSaved);
  }
}
