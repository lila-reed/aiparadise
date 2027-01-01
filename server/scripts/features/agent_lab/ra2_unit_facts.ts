import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { RA2_COUNTRIES } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';

/** 仅索引经宿主审核的单位和建筑。别名由宿主维护，避免开放包浏览或任意键访问。 */
const NAMES: Record<string, string> = {
  e1: '美国大兵 GI', e2: '动员兵', shk: '磁爆步兵 磁暴步兵', engineer: '盟军工程师 工程师', sengineer: '苏军工程师 工程师',
  jumpjet: '火箭飞行兵 飞行兵', yuri: '尤里', ivan: '疯狂伊文', deso: '辐射工兵 辐射兵', dog: '苏军军犬 军犬',
  adog: '盟军警犬 军犬', cleg: '超时空军团兵', spy: '间谍', ccomand: '超时空突击队', ptroop: '心灵突击队',
  civan: '超时空伊文', yuripr: '尤里改', snipe: '狙击手', tany: '谭雅', flakt: '防空步兵', terror: '恐怖分子',
  amcv: '盟军基地车 基地车', smcv: '苏军基地车 基地车', harv: '武装采矿车 矿车', cmin: '超时空采矿车 矿车',
  gacnst: '盟军建造场 建造场 盟军基地', nacnst: '苏军建造场 建造场 苏军基地',
  apoc: '天启坦克 天启', htnk: '犀牛坦克 犀牛', mtnk: '灰熊坦克 灰熊', v3: 'V3火箭车', zep: '基洛夫空艇 基洛夫 飞艇',
  dron: '恐怖机器人 蜘蛛', htk: '防空履带车 履带车', tnkd: '坦克杀手', ttnk: '磁能坦克 磁暴坦克',
  sref: '光棱坦克 光棱 光凌坦克', mgtk: '幻影坦克 幻影', fv: '多功能步兵车 多功能车 IFV', dtruck: '自爆卡车',
  shad: '夜鹰直升机 夜鹰运输直升机', orca: '入侵者战机 入侵者', beag: '黑鹰战机 黑鹰',
  carrier: '航空母舰 航母', dest: '驱逐舰', sub: '台风级攻击潜艇 潜艇', aegis: '神盾巡洋舰 神盾',
  lcrf: '盟军两栖运输艇 运输艇', sapc: '苏军两栖运输艇 运输艇', dred: '无畏级战舰 无畏舰',
  sqd: '巨型乌贼 乌贼', dlph: '海豚', hyd: '海蝎',
  gapowr: '盟军发电厂 电厂', napowr: '磁能反应炉 苏军电厂 电厂', gaorep: '矿石精炼器 矿石精炼厂',
  garefn: '盟军矿石精炼厂 矿场', narefn: '苏军矿石精炼厂 矿场', gapile: '盟军兵营 兵营', nahand: '苏军兵营 兵营',
  gaweap: '盟军战车工厂 战车厂 车厂', naweap: '苏军战车工厂 战车厂 车厂', gadept: '盟军维修厂 维修厂', nadept: '苏军维修厂 维修厂',
  gaairc: '盟军空指部 空指部', amradr: '美国空指部 空指部', naradr: '苏军雷达站 雷达站',
  gatech: '盟军作战实验室 实验室', natech: '苏军作战实验室 实验室', gayard: '盟军造船厂 船坞', nayard: '苏军造船厂 船坞',
  gawall: '盟军围墙 围墙', nawall: '苏军围墙 围墙', gapill: '机枪碉堡 碉堡', nalasr: '哨戒炮',
  nasam: '爱国者飞弹 爱国者', naflak: '防空炮', tesla: '磁暴线圈 磁能线圈', atesla: '光棱塔 光凌塔', gtgcan: '巨炮',
  napsis: '心灵感应器', gaspysat: '间谍卫星 卫星', gagap: '裂缝产生器', nanrct: '核能发电厂 核电站', naclon: '复制中心',
  nairon: '铁幕装置 铁幕', gacsph: '超时空传送仪', gaweat: '天气控制器 闪电风暴', namisl: '核弹发射井 核弹',
  yengineer: '尤里工程师 尤里工程兵', ggi: '重装大兵', init: '尤里新兵 新兵', boris: '鲍里斯', brute: '狂兽人',
  virus: '病毒狙击手 病毒', ydog: '尤里军犬', yadog: '尤里警犬', yhvr: '尤里两栖运输艇', pcv: '尤里基地车',
  smin: '奴隶矿车', ytnk: '盖特坦克', bfrt: '战斗要塞', tele: '磁电坦克',
  caos: '神经突击车', bsub: '雷鸣攻击潜艇', schp: '武装直升机',
  mind: '精神控制车 心灵控制车', disk: '镭射幽浮 飞碟', robo: '遥控坦克',
  yacnst: '尤里建造场 尤里基地', yapowr: '生化反应炉 尤里电厂', yabrck: '尤里兵营', yaweap: '尤里战车工厂 尤里车厂',
  yayard: '尤里船坞', yadept: '尤里维修厂', yatech: '尤里作战实验室', yaggun: '盖特机炮', yapsyt: '心灵控制塔',
  yarefn: '奴隶矿场 矿场', naindp: '工业工厂', yagrnd: '部队回收厂', yagntc: '基因突变器', yappet: '心灵控制器',
};

/** 只提取公开属性和有限协议值。原始定义、行为、武器实现和文件路径不会进入检索结果。 */
const CODE = z.string().regex(/^[a-z0-9_-]{1,40}$/);
const UNIT = z.object({ hp: z.int(), cost: z.int(), sight: z.int(), armor: CODE });
// 基础版公开距离单位。将武器射程换算为与 Bot 坐标相同的逻辑格。
const UNITS_PER_CELL = 25600;
const ARMAMENT = z.object({ weapons: z.array(z.string().regex(/^gun:[a-z0-9_-]{1,48}$/)).max(8) });
const WEAPON = z.object({
  effect: z.enum(['damage', 'prism']), range: z.int().positive(), minimum: z.int().nonnegative(),
  damage: z.int().positive(), burst: z.int().positive(), air: z.boolean(), ground: z.boolean(),
  verses: z.object({ none: z.int(), light: z.int(), heavy: z.int(), steel: z.int(), concrete: z.int() }),
});
const PRODUCT = z.object({
  tech: z.int(), power: z.int(), requires: z.array(CODE).max(16), countries: z.array(CODE).max(9), excluded: z.array(CODE).max(9),
  faction: z.enum(['allies', 'soviet', 'yuri']).optional(),
});
const DEFINITIONS = z.object({ definitions: z.object({
  units: z.record(z.string(), z.unknown()), products: z.record(z.string(), z.unknown()),
  weapons: z.record(z.string(), z.unknown()).optional(),
}) });
const EXPANSION = z.object({ patches: z.array(z.object({
  op: z.enum(['add', 'replace', 'remove']), path: z.array(z.string().regex(/^[a-zA-Z0-9:_-]{1,64}$/)).min(2).max(8), value: z.unknown().optional(),
})).max(5000) });

/** 将尤里复仇补丁限制在审核过的单位、生产资料和武器数据内。 */
function mergeYrDefinitions(input: unknown, expansion: unknown) {
  const base = DEFINITIONS.safeParse(input), yr = EXPANSION.safeParse(expansion);
  if (!base.success || !yr.success) return input;
  const definitions = structuredClone(base.data.definitions);
  const allowedWeapon = (id: string) => /^gun:[a-z0-9_-]{1,48}$/.test(id);
  for (const patch of yr.data.patches) {
    const [kind, id, ...tail] = patch.path;
    if (tail.some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) continue;
    if (!['units', 'products', 'weapons'].includes(kind)
      || (kind === 'weapons' ? !allowedWeapon(id) : !Object.hasOwn(NAMES, id))) continue;
    if (kind === 'weapons' && !definitions.weapons) definitions.weapons = {};
    const table = definitions[kind as 'units' | 'products' | 'weapons'] as Record<string, unknown> | undefined;
    if (!table) continue;
    if (!tail.length) {
      if (patch.op === 'remove') delete table[id];
      else table[id] = patch.value;
      continue;
    }
    let parent: Record<string, unknown> = table;
    for (const part of patch.path.slice(1, -1)) {
      const child = Object.hasOwn(parent, part) ? parent[part] : undefined;
      if (!child || typeof child !== 'object' || Array.isArray(child)) { parent = {}; break; }
      parent = child as Record<string, unknown>;
    }
    if (!Object.keys(parent).length && parent !== table) continue;
    const key = patch.path.at(-1)!;
    if (patch.op === 'remove') delete parent[key];
    else if (patch.op === 'add' || patch.op === 'replace') parent[key] = patch.value;
  }
  return { definitions };
}

/** 只解释初始主武器的面板数值，特殊效果、载员、变形和副武器另行判断。 */
function primaryWeapon(unit: unknown, weapons?: Record<string, unknown>) {
  const loadout = ARMAMENT.safeParse(unit);
  const key = loadout.success && loadout.data.weapons[0];
  if (!key || key === 'gun:mindcontrol') return '';
  const parsed = WEAPON.safeParse(weapons?.[key]);
  if (!parsed.success) return '';
  const { range, minimum, damage, burst, air, ground, verses } = parsed.data;
  const targets = air && ground ? '空地' : air ? '空中' : '地面';
  const distance = (minimum ? minimum / UNITS_PER_CELL + '–' : '') + range / UNITS_PER_CELL;
  const effects = [verses.none, verses.light, verses.heavy, verses.steel, verses.concrete].map(n => n + '%');
  return '初始主武器目标' + targets + '，射程' + distance + '格，单发基础伤害' + damage +
    (burst > 1 ? '，连发' + burst + '次' : '') + '，对无甲/轻甲/重甲/钢铁/混凝土的伤害倍率 ' + effects.join('/');
}

/** 单位资料严格按白名单投影，包版本缺少的字段直接略过。 */
export function ra2UnitFacts(input: unknown, expansion?: unknown) {
  if (expansion !== undefined) input = mergeYrDefinitions(input, expansion);
  const decoded = DEFINITIONS.safeParse(input);
  const facts = new Map<string, string>();
  if (!decoded.success) return facts;
  const { units, products, weapons } = decoded.data.definitions;
  for (const id of Object.keys(NAMES)) {
    const unit = UNIT.safeParse(units[id]);
    const product = PRODUCT.safeParse(products[id]);
    if (!unit.success || !product.success) continue;
    const { hp, cost, sight, armor } = unit.data;
    const { tech, power, requires, countries, excluded, faction } = product.data;
    const countriesText = (ids: string[]) => ids.map(key => RA2_COUNTRIES[key as keyof typeof RA2_COUNTRIES]).filter(Boolean).join('、');
    const line = [
      '费用' + cost, '耐久' + hp, '装甲' + armor, '视野' + sight,
      faction && '阵营' + ({ allies: '盟军', soviet: '苏联', yuri: '尤里' }[faction]),
      tech < 0 ? '不能直接生产' : '科技' + tech, power && '电力' + power,
      requires.length && '前置 ' + requires.join(' + '), countries.length && '限定 ' + countriesText(countries),
      excluded.length && '排除 ' + countriesText(excluded), primaryWeapon(units[id], weapons),
    ].filter(Boolean).join('，');
    facts.set(id, line + '。实际可造性以 available 为准。');
  }
  return facts;
}

/** 服务进程启动后按需缓存投影，兼容未安装可选包的离线实验环境。 */
let installation: { root: string; includeYr: boolean; facts: Promise<Map<string, string>> } | undefined;

async function readFacts(root: string, includeYr: boolean) {
  const basePath = join(root, 'node_modules', '@ra2remake', 'ra2', 'simulation.json');
  const base = JSON.parse(await readFile(basePath, 'utf8'));
  if (!includeYr) return ra2UnitFacts(base);
  try {
    const yrPath = join(root, 'node_modules', '@ra2remake', 'yr', 'simulation.json');
    const expansion = JSON.parse(await readFile(yrPath, 'utf8'));
    return ra2UnitFacts(base, expansion);
  } catch { return ra2UnitFacts(base); }
}

export async function lookupRa2Units(root: string, query: string, includeYr = false) {
  const text = query.normalize('NFKC').toLowerCase();
  const tokens = new Set(text.match(/[a-z0-9_]+/g) ?? []);
  const matches = Object.entries(NAMES).map(([id, names]) => {
    const words = names.toLowerCase().split(' ');
    const score = tokens.has(id) ? 100 : Math.max(...words.map(word => {
      const hit = /^[a-z]+$/.test(word) ? tokens.has(word) : text.includes(word);
      return hit ? word.length : 0;
    }));
    return { id, title: names.split(' ')[0], score };
  }).filter(row => row.score).sort((a, b) => b.score - a.score);
  if (!matches.length) return [];
  if (installation?.root !== root || installation.includeYr !== includeYr) {
    const facts = readFacts(root, includeYr).catch(() => new Map<string, string>());
    installation = { root, includeYr, facts };
  }
  const facts = await installation.facts;
  return matches.filter(row => facts.has(row.id)).slice(0, 8).map(({ id, title }) => ({ id, title, text: facts.get(id)! }));
}
