import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchRa2Knowledge } from '../features/agent_lab/ra2_knowledge.js';
import { ra2UnitFacts } from '../features/agent_lab/ra2_unit_facts.js';

test('组队复盘能从低参战迹象检索到位置和指令核对步骤', () => {
  for (const query of ['零击杀', '不出门', '位置采样']) {
    const [entry] = searchRa2Knowledge(query).entries;
    assert.equal(entry.id, 'team_contact');
    assert.match(entry.text, /positions.*sampleTick.*id.*commands/);
  }
});

test('拒单检索能区分出厂任务、武器适用性和已失效目标', () => {
  for (const query of ['EXIT_BLOCKED', '拒单', 'NO_WEAPON', 'INVALID_TARGET']) {
    const [entry] = searchRa2Knowledge(query).entries;
    assert.equal(entry.id, 'orders_rejected');
    assert.match(entry.text, /mission.*exit/);
    assert.match(entry.text, /sequence/);
  }
});

test('单位资料仅返回限定的数值和前置条件，拒绝不在基础版名录的内容', () => {
  const unit = { cost: 1750, hp: 800, armor: 'heavy', sight: 6, behavior: 'restricted' };
  const product = { tech: 7, power: 0, requires: ['naweap', 'natech'], countries: [], excluded: [], raw: 'restricted' };
  const facts = ra2UnitFacts({ definitions: {
    units: { apoc: unit, unknown: unit, e1: unit }, behaviors: { private: true },
    products: { apoc: product, unknown: product, e1: { ...product, requires: ['../private.js'] } },
  } });
  assert.deepEqual([...facts.keys()], ['apoc']);
  const result = facts.get('apoc')!;
  assert.match(result, /费用1750，耐久800/);
  assert.match(result, /naweap \+ natech/);
  assert.doesNotMatch(result, /restricted|private/);
  assert.equal(ra2UnitFacts({}).size, 0);
});

test('只读取普通主武器的公开射程和装甲倍率，跳过变形、特殊效果和未批准字段', () => {
  const unit = { hp: 400, cost: 900, armor: 'heavy', sight: 8, weapons: ['gun:test'] };
  const product = { tech: 2, power: 0, requires: ['naweap'], countries: [], excluded: [] };
  const weapon = {
    effect: 'damage', range: 147200, minimum: 25600, damage: 90, burst: 2, air: false, ground: true,
    verses: { none: 25, light: 75, heavy: 100, steel: 45, concrete: 60, private: 'hidden' }, script: 'hidden',
  };
  const read = (changes = {}) => ra2UnitFacts({ definitions: {
    units: { htnk: unit }, products: { htnk: product }, weapons: { 'gun:test': { ...weapon, ...changes } },
  } }).get('htnk')!;
  assert.match(read(), /射程1–5.75格，单发基础伤害90，连发2次/);
  assert.match(read(), /25%\/75%\/100%\/45%\/60%/);
  assert.doesNotMatch(read(), /hidden|private|gun:test/);
  assert.doesNotMatch(read({ effect: 'infest' }), /伤害/);
  assert.doesNotMatch(read({ range: '../private.js' }), /射程|private/);
  assert.match(read({ range: null }), /费用900/);
});

test('RA2 knowledge can be found by exact ID and aliases', () => {
  assert.equal(searchRa2Knowledge('country_france').entries[0]?.id, 'country_france');
  assert.equal(searchRa2Knowledge('黑鹰').entries[0]?.id, 'country_korea');
  assert.equal(searchRa2Knowledge('Rhino').entries[0]?.id, 'unit_rhino');
  assert.equal(searchRa2Knowledge('BEAG').entries[0]?.id, 'country_korea');
  assert.equal(searchRa2Knowledge('HTK').entries[0]?.id, 'unit_flak_track');
});

test('unit IDs are case-insensitive and expose curated simulation attributes', () => {
  const rhino = searchRa2Knowledge('HTNK').entries[0];
  const grizzly = searchRa2Knowledge('mTnK').entries[0];
  assert.equal(rhino?.id, 'unit_rhino');
  assert.match(rhino?.text ?? '', /费用900、耐久400、重甲/u);
  assert.match(rhino?.text ?? '', /naweap/u);
  assert.equal(grizzly?.id, 'unit_grizzly');
  assert.match(grizzly?.text ?? '', /费用700、耐久300、重甲/u);
});

test('Chinese phrase search returns relevant entries first', () => {
  const result = searchRa2Knowledge('光棱坦克 远程集火');
  assert.ok(result.entries.length > 0);
  assert.equal(result.entries[0]?.id, 'unit_prism_tank');
});

test('multi-keyword queries combine matches and respect result bounds', () => {
  const result = searchRa2Knowledge('苏联 防空 履带车', 3);
  assert.equal(result.entries.length, 3);
  assert.equal(result.entries[0]?.id, 'unit_flak_track');
  assert.equal(searchRa2Knowledge('犀牛坦克', 100).entries.length <= 12, true);
  assert.deepEqual(searchRa2Knowledge('   ').entries, []);
});

test('Double Trouble teamplay, map resources, replay, and YR scope are searchable', () => {
  const map = searchRa2Knowledge('doubletrouble').entries[0];
  const support = searchRa2Knowledge('2v2 队友 互援').entries[0];
  const replay = searchRa2Knowledge('2v2 录像 战损').entries[0];
  const yr = searchRa2Knowledge('YR 尤里阵营 原版差异').entries[0];
  assert.equal(map?.id, 'map_doubletrouble');
  assert.match(map?.text ?? '', /4座中立科技油井/u);
  assert.equal(support?.id, 'team_2v2_support');
  assert.match(support?.text ?? '', /v\.allies/);
  assert.match(support?.text ?? '', /没有通信或指挥接口/);
  assert.equal(replay?.id, 'team_2v2_replay');
  assert.equal(yr?.id, 'yr_scope_doubletrouble');
  assert.match(yr?.text ?? '', /只有比赛规则实际启用该阵营时/u);
});

test('knowledge results omit internal aliases and do not leak source references', () => {
  const result = searchRa2Knowledge('复盘');
  assert.ok(result.entries.some(entry => entry.id === 'replay_clues'));
  assert.equal(Object.hasOwn(result.entries[0]!, 'aliases'), false);
  result.entries[0]!.text = 'changed';
  assert.notEqual(searchRa2Knowledge('复盘').entries[0]?.text, 'changed');
});
