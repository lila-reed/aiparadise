import { drawFields, roundFields } from './tournament_fields.js';
import { PLAYBACK, EXECUTION_RULES } from './competition_execution.js';
import { z } from 'zod';
import { usesDraw } from '../../../resources/scripts/common/games/shared/tournament_draw.js';
import { hasRoundSettings, prepareSwissStages } from '../../../resources/scripts/common/games/shared/tournament_rounds.js';
import configuration from '../../../config/agents/ra2.json' with { type: 'json' };
import type { GameCatalog, GameDefinition } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_configuration.js';
import { MAX_MATCH_SEED, MAX_TOURNAMENT_PLAYERS } from '../../../resources/scripts/common/match_protocol.js';
import {
  RA2_COUNTRIES, RA2_GAME, RA2_MAX_SEATS, RA2_OPPONENTS, RA2_RANDOM_POSITION, RA2_TOOLS,
} from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { RA2_FORMATS, RA2_SERIES, ra2RosterError } from '../../../resources/scripts/common/games/ra2/ra2_tournament.js';
import { STAGE_SYSTEMS, stageCapacity } from '../../../resources/scripts/common/games/ra2/ra2_stages.js';
import { MAX_PLACEMENT_POINTS } from '../../../resources/scripts/common/games/ra2/ra2_melee.js';
import { PARTNER_LABELS, TIMEOUT_LABELS, RA2_LIMITS, DEFAULT_OPENING } from '../../../resources/scripts/common/games/ra2/ra2_rules.js';
import { ra2ModeError, ra2ModeName, ra2PoolMode } from '../../../resources/scripts/common/games/ra2/ra2_modes.js';

const keys = <T extends object>(value: T) => Object.keys(value) as (keyof T & string)[];
const SEED = z.int().min(0).max(MAX_MATCH_SEED);
const MAP = z.string().regex(/^[a-zA-Z0-9_:.-]{1,160}$/);
const MAP_POOL = z.array(MAP).min(1).max(RA2_LIMITS.maps).refine(value => new Set(value).size === value.length);
export const RA2_MODS = z.array(z.string().regex(/^[a-z0-9][a-z0-9_.-]*:[a-z0-9][a-z0-9_.-]*$/).max(96))
  .max(64).refine(value => new Set(value).size === value.length);
const PLACEMENT_POINTS = z.array(z.int().min(0).max(MAX_PLACEMENT_POINTS)).min(3).max(RA2_MAX_SEATS);
/** 每个编程窗口按人独立计时、计次，零次表示不授予相应工具。 */
const CODING = z.strictObject({
  minutes: z.int().min(1).max(RA2_LIMITS.minutes),
  training: z.int().min(0).max(RA2_LIMITS.training),
  matchesPerTest: z.int().min(1).max(RA2_LIMITS.batch).default(DEFAULT_OPENING.matchesPerTest),
  opponents: z.boolean().default(true),
  knowledge: z.int().min(0).max(RA2_LIMITS.reads).default(DEFAULT_OPENING.knowledge),
  reviews: z.int().min(0).max(RA2_LIMITS.reads).default(DEFAULT_OPENING.reviews),
});
export type Ra2Coding = z.infer<typeof CODING>;
export const RA2_TIME = {
  maxTicks: z.int().min(15).max(RA2_LIMITS.ticks).optional(),
  timeoutRule: z.enum(keys(TIMEOUT_LABELS)).optional(),
};
const PHASE = {
  ...roundFields(MAP),
  ...RA2_TIME, gameMode: MAP.optional(), opening: CODING.optional(),
  intermission: CODING.extend({ every: z.int().min(1).max(RA2_LIMITS.games) }).optional(),
};
const STAGE = z.strictObject({
  ...PHASE, ...drawFields(RA2_MAX_SEATS),
  name: z.string().trim().min(1).max(32).regex(/^[^\p{C}]+$/u),
  system: z.enum(keys(STAGE_SYSTEMS)),
  teamSize: z.literal([1, 2, 3, 4]), melee: z.boolean().optional(),
  placementPoints: PLACEMENT_POINTS.optional(),
  rounds: z.int().min(1).max(RA2_LIMITS.games).default(1), groups: z.int().min(1).max(6).default(1),
  advance: z.int().min(0).max(MAX_TOURNAMENT_PLAYERS).default(0), maps: MAP_POOL, mods: RA2_MODS.default([]),
}).transform(stage => ({ ...stage, melee: stage.melee ?? stage.system === 'ranking' }));
const SLOT = z.strictObject({
  country: z.enum(keys(RA2_COUNTRIES)), position: z.int().min(RA2_RANDOM_POSITION).lt(RA2_MAX_SEATS),
});
export const RA2_SLOT = { country: '?', position: RA2_RANDOM_POSITION } as const;
export const RA2_REVIEW_SECTIONS = ['overview', 'events', 'commands', 'positions'] as const;
export const RA2_REVIEW_KIND_LIMIT = 64;
export const RA2_RULE_SCHEMA = z.strictObject({
  ...EXECUTION_RULES,
  ...PHASE,
  format: z.enum(keys(RA2_FORMATS)), series: z.enum(keys(RA2_SERIES)), rounds: z.int().min(1).max(5),
  maps: MAP_POOL, mods: RA2_MODS.optional(), stages: z.array(STAGE).min(1).max(12).optional(),
  placementPoints: PLACEMENT_POINTS.optional(),
  slots: z.array(SLOT).max(MAX_TOURNAMENT_PLAYERS).default([]),
}).refine(r => (r.series === 'stages') === Boolean(r.stages), '请选择完整的多阶段赛程');
export const RA2_REMATCH_SCHEMA = z.strictObject({
  start: z.literal(true).optional(), playback: PLAYBACK.optional(),
  rules: RA2_RULE_SCHEMA.optional(), seed: SEED.optional(), resumeId: z.uuid().optional(),
}).refine(body => body.start ? !body.resumeId && !body.rules && body.seed === undefined : !body.playback || Boolean(body.resumeId),
  '手动开赛只能选择播放方式').refine(body => !body.resumeId || (body.rules === undefined && body.seed === undefined), '续赛不能修改规则或种子');
export const RA2_MODE_SCHEMA = z.enum(keys(RA2_OPPONENTS));
export type Ra2Rules = z.infer<typeof RA2_RULE_SCHEMA>;

/** 服务端预算。报名参数和 Agent 工具都不能提供路径、端口、指令上限或游戏包。 */
export const RA2_SIMULATION_SCHEMA = z.strictObject({
  credits: z.int().positive().max(1000000), maxTicks: z.int().positive(), practiceTicks: z.int().positive(),
  decisionTicks: z.int().min(15), turnTimeoutMs: z.int().positive(), loadTimeoutMs: z.int().positive(),
  workerTimeoutMs: z.int().positive(), workerHeapLimitMb: z.int().positive(), workerYoungGenerationLimitMb: z.int().positive(),
  sandboxMemoryLimitBytes: z.int().positive(), sandboxStackLimitBytes: z.int().positive(),
  benchmarkSeeds: z.array(SEED).min(1), practiceMaps: z.array(MAP).min(1),
});
export type Ra2Simulation = z.infer<typeof RA2_SIMULATION_SCHEMA>;

/** 未指定的全体席位统一随机；指定时必须与报名顺序逐一对应。 */
export function ra2RulesFor(raw: unknown, count: number, fresh = false): Ra2Rules {
  const rules = RA2_RULE_SCHEMA.parse(raw);
  // 仅新报名及显式改规则的重赛升级。续赛和历史战报须复现原来的逐局抽图。
  const draw = fresh || usesDraw(rules) || rules.stages?.some(usesDraw);
  const useRounds = fresh || hasRoundSettings(rules) || rules.stages?.some(hasRoundSettings);
  if (useRounds && rules.series === 'cup') {
    const { format, series, slots, stages, placementPoints, trainingConcurrency, playback, ...phase } = rules;
    rules.series = 'stages';
    rules.stages = [STAGE.parse({ ...phase, name: '单败淘汰赛', system: 'single',
      teamSize: RA2_FORMATS[format].teamSize, melee: ['pairs', 'melee'].includes(format) })];
  }
  if (draw && !rules.stages && rules.series === 'league') rules.drawRules = true;
  if (useRounds && !rules.stages && rules.series === 'league') rules.roundRules = true;
  if (rules.stages) {
    if (fresh) prepareSwissStages(rules.stages, count);
    rules.maps = rules.stages[0].maps;
    rules.mods = rules.stages[0].mods;
    // 顶层玩法是各阶段的默认值，预检、训练和正式开房必须选择同一种玩法。
    for (const stage of rules.stages) {
      if (draw) stage.drawRules = true;
      if (fresh && !stage.melee && ['single', 'double'].includes(stage.system)) stage.fixedBracket = true;
      if (useRounds) stage.roundRules = true;
      if (rules.gameMode) stage.gameMode ??= rules.gameMode;
      if (rules.intermission) stage.intermission ??= { ...rules.intermission };
    }
  }
  if (!rules.slots.length) rules.slots = Array.from({ length: count }, () => ({ ...RA2_SLOT }));
  return rules;
}

/** 联赛允许多组队伍使用同一张小图，每一对报名者都有机会相遇。 */
export function ra2EntryError(raw: unknown, count?: number) {
  if (count === undefined) return null;
  const rules = ra2RulesFor(raw, count);
  const issue = ra2RosterError(rules, count);
  if (issue) return issue;
  if (rules.slots.length !== count) return '国家和出生位配置必须与报名人数相同';
  const fixed = rules.slots.map(s => s.position).filter(p => p !== RA2_RANDOM_POSITION);
  return new Set(fixed).size === fixed.length ? null : '指定的出生位重复，请选择不同位置或随机';
}

/** 由双方联机握手取得的地图信息。不把 MOD 路径、摘要或本地安装详情返回浏览器。 */
export interface Ra2Map { id: string; sourcePack?: string; title: string; players: number; requiredMods?: string[]; modes?: string[] }
export interface Ra2Mod { id: string; version: string; requires?: string[] }

/** 所有候选地图都必须能容纳该赛程的最大一局与指定出生位。 */
export function ra2MapError(rules: Ra2Rules, maps: Ra2Map[], mods: Ra2Mod[] = []) {
  let count = rules.slots.length;
  for (const stage of rules.stages ?? [undefined]) {
    const selected = stage ? stage.mods : rules.mods ?? [];
    const needed = stage ? stageCapacity(stage, count)
      : rules.format === 'melee' || rules.format === 'pairs' ? count : RA2_FORMATS[rules.format].maxPlayers;
    for (const id of selected) {
      if (!mods.some(m => m.id === id)) return '对战服务没有可用的 MOD ' + id;
    }
    if (rules.slots.some(s => s.country === 'yuricountry') && !selected.includes('ww:yr')) return '指定尤里国家需要在每个阶段启用 ww:yr';
    for (const id of stage?.maps ?? rules.maps) {
      const map = maps.find(m => m.id === id);
      if (!map) return '对战服务没有可用的地图 ' + id;
      if (map.players < needed) return map.title + ' 最多支持 ' + map.players + ' 个席位';
      if (rules.slots.some(s => s.position >= map.players)) return map.title + ' 没有指定的出生位';
      const missing = map.requiredMods?.filter(m => !selected.includes(m));
      if (missing?.length) return map.title + ' 需要启用 ' + missing.join('、');
    }
    const issue = ra2ModeError(stage ? { maps: stage.maps, gameMode: stage.gameMode ?? rules.gameMode } : rules, maps);
    if (issue) return issue;
    if (stage?.advance) count = stage.advance;
  }
  return null;
}

/** 新报名时冻结隐式特殊玩法。老存档用原始字段恢复，不能在续赛时改变签表。 */
export function resolveRa2Modes(rules: Ra2Rules, maps: Ra2Map[]) {
  for (const pool of rules.stages ?? [rules]) {
    const mode = ra2PoolMode({ maps: pool.maps, gameMode: pool.gameMode ?? rules.gameMode }, maps);
    if (!pool.gameMode && mode && mode !== 'standard') pool.gameMode = mode;
  }
}

/** 每席只获得公开的本场规则，不附带其他选手的输入、对话或代码。 */
export function ra2CompetitionPrompt(raw: object, count: number, index: number, ticks: number, customBudget: boolean | string = false, currentStage = 0) {
  const rules = ra2RulesFor(raw, count);
  const { format, series, rounds, maps, slots, stages, mods, placementPoints } = rules;
  const detail = (pool: Pick<Ra2Rules, 'gameMode' | 'maxTicks' | 'timeoutRule'>) =>
    ra2ModeName(pool.gameMode ?? 'standard') + '，每局最多 ' + (pool.maxTicks ?? rules.maxTicks ?? ticks) +
    ' 帧，' + TIMEOUT_LABELS[pool.timeoutRule ?? rules.timeoutRule ?? 'draw'];
  const { country, position } = slots[index];
  const group = RA2_FORMATS[format];
  const pool = (ids: string[]) => ids.join('、');
  const extra = stages ? stages.flatMap(stage => stage.mods) : mods ?? [];
  const modInfo = extra.length ? '按实际可用的 v.available、价格和队列决策。MOD 可能改变基础版单位和科技。' +
    (extra.includes('ww:yr') ? '尤里复仇中还可能出现 yuricountry，尤里阵营可从 yapowr、yabrck、yarefn、yaweap 等可用项目开始。' : '') : '';
  const isMelee = stages ? stages.some(s => s.melee) : ['melee', 'pairs'].includes(format);
  const scoring = (points?: number[]) => points
    ? '各名次依次得 ' + points.join('/') + ' 分，并列取所占名次最低分' : '每领先一队得 1 分';
  const seat = '你是第 ' + (index + 1) + ' 席，' + RA2_COUNTRIES[country] + '，' +
    (position < 0 ? '随机出生位' : '出生位 ' + (position + 1)) + '。';
  let entrants = count;
  const overview = stages ? [
    '按以下阶段比赛。' + seat + '在下一次改稿前沿用最后一次有效交卷。',
    ...stages.map((s, i) => {
      const teams = stageCapacity(s, entrants) / s.teamSize;
      const elimination = s.system === 'single' || s.system === 'double';
      const mode = !s.melee ? '两队对战' : '最多 ' + teams + ' 队混战，' +
        (elimination ? '同组前半数晋级，奇数向上取整' : scoring(s.placementPoints));
      entrants = s.advance || entrants;
      return '阶段 ' + (i + 1) + '，' + STAGE_SYSTEMS[s.system] + (elimination ? '' : ' ' + s.rounds + ' 轮') +
        (s.gamesPerRound ? '，每轮 ' + s.gamesPerRound + ' 场' : '') +
        (s.roundRules && elimination ? '，每场 BO' + (s.bestOf ?? 5) : '') +
        (s.upperDivisor ? '，按上阶段排名前 1/' + s.upperDivisor + ' 进胜者组，其余进败者组' : '') +
        (s.opponentDivisor ? '，首轮前 1/' + s.opponentDivisor + ' 从后 1/' + s.opponentDivisor + ' 抽对手' : '') +
        (s.swissSeed ? '，按前阶段名次前半从 1-0 开始、后半从 0-1 开始' : '') +
        (s.swissWinsRequired ? '，同战绩组内交手，' + s.swissWinsRequired + ' 胜晋级、' + s.swissWinsRequired + ' 负淘汰，半数晋级，负场少者在前、同负场并列' : '') +
        (s.roundRules && s.system === 'swiss' ? '，按系列胜负分组，晋级或淘汰组默认 BO3，其余 BO1' +
          Object.entries(s.swissBestOf ?? {}).map(([key, n]) => '，' + key + ' 组 BO' + n).join('') : '') +
        (s.roundRules ? '，同一' + (elimination ? '场' : '轮') + '共用地图' : '') +
        '，每队 ' + s.teamSize + ' 人，' + mode + (s.advance ? '，晋级 ' + s.advance + ' 人' : '') +
        '，' + detail(s) + (s.partnerMode ? '，' + PARTNER_LABELS[s.partnerMode] : '') +
        '，地图 ' + (i === currentStage || s.maps.length <= 12 ? pool(s.maps) : s.maps.length + ' 张') + '，MOD ' + (s.mods.join('、') || '原版');
    }),
  ] : [
    '本场为红色警戒 2 ' + group.name + ' · ' + RA2_SERIES[series] + '。报名 ' + count + ' 席，' +
      (series === 'cup' ? '逐轮淘汰至决赛' : rounds + ' 轮') + '，' + detail(rules) + '。',
    '每队 ' + group.teamSize + ' 席。' + seat + '地图池 ' + pool(maps) + '。',
    ...(isMelee ? [series === 'cup' ? '混战前半数晋级，奇数向上取整。' : scoring(placementPoints)] : []),
    '附加 MOD ' + (mods?.join('、') || '无'),
  ];
  if (customBudget === true) return [...overview, modInfo, '按每局 v.team 和 v.starts 识别队友，避免误攻。'].join('\n');
  return [...overview, modInfo,
    '实际参战和队伍编号以每局 v.player、v.team、v.starts 为准。',
    isMelee ? '正常混战按整队最后一员的出局顺序排名，同队共享积分或按阶段规则分别记入个人。同分比胜场、击杀。敌人可来自多队，按当前局面选择目标，避免误攻搭档。' +
      '混战阶段的 test_bot 按该阶段最大阵容训练，你是 1 号，其余各席含搭档均为强力 Bot。对照报告含队伍、名次和得分。非混战阶段训练仍是单挑。'
      : '测试是对强力 Bot 的独立单挑。',
    '首次通过后提交保底，再选一局用 read_ra2_replay 复盘并迭代。训练打平或战败仍能通过运行测试，需凭战绩和战场表现选择提交。保留最后两步给提交和确认交卷。',
  ].join('\n');
}

/** 仅为本站注册检索与本任务录像工具，沿用公共运行时的倒计时和工具校验。 */
export function registerRa2Agent(catalog: GameCatalog) {
  if (catalog.games.has(RA2_GAME)) return;
  const game: GameDefinition = structuredClone(configuration);
  const readTool = (handler: string, description: string, properties: object, required: string[]) => ({
    handler, description, allowAfterTimeout: false,
    inputSchema: { type: 'object' as const, properties, required, additionalProperties: false },
    outputSchema: { type: 'object' as const, properties: { report: { type: 'string' } }, required: ['report'] },
  });
  catalog.tools[RA2_TOOLS.knowledge] = readTool(RA2_TOOLS.knowledge, '搜索基础版国家、兵种、数值、科技树、克制和常用战术，支持中文与单位 ID。', {
    query: { type: 'string', minLength: 1, maxLength: 120 },
  }, ['query']);
  catalog.tools[RA2_TOOLS.review] = readTool(RA2_TOOLS.review,
    '读取本任务 test_bot 返回的 replayId。overview 看经济和存量，events 看生产、战损、拒单等，commands 看各席输入。positions 看不早于 fromTick 的首个采样帧内单位坐标和生命值。按 player 筛选（0 全部、1 自己、2 至 8 看实际席号，同队为搭档）。kind 填 * 表示全部，events 和 commands 支持 availableKinds 列出的类型，如 unit:destroyed、order:attack。fromTick、offset 从 0 起，用 nextOffset 翻页。', {
      replayId: { type: 'string' }, section: { type: 'string', enum: RA2_REVIEW_SECTIONS },
      player: { type: 'integer', minimum: 0, maximum: RA2_MAX_SEATS }, kind: { type: 'string', maxLength: RA2_REVIEW_KIND_LIMIT },
      fromTick: { type: 'integer', minimum: 0 }, offset: { type: 'integer', minimum: 0 },
    }, ['replayId', 'section']);
  if (!game.tools.every(id => Object.hasOwn(catalog.tools, id))) throw new Error('红警编程赛工具未注册');
  if (![game.maxSteps, game.maxOutputTokens, game.maxTestBatches, game.matchesPerTest, game.timeLimitSeconds]
    .every(n => Number.isSafeInteger(n) && n > 0) || game.matchesPerTest > 4) throw new Error('红警编程赛预算无效');
  catalog.games.set(RA2_GAME, new Map([[game.id, game]]));
}
