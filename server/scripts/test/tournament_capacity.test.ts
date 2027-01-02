import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_REPLAY_PLAYERS, MAX_TOURNAMENT_PLAYERS } from '../../resources/scripts/common/match_protocol.js';
import { RA2_MAX_SEATS } from '../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { TANK_MAX_SEATS } from '../../resources/scripts/common/games/tank/tank_protocol.js';
import { ra2Limits } from '../../resources/scripts/common/games/ra2/ra2_tournament.js';
import { ARENA_LIMITS } from '../../resources/scripts/common/games/shared/arena.js';
import { ARENA_ENTRY } from '../features/agent_lab/arena_field.js';
import { RA2_RULE_SCHEMA, RA2_SLOT, ra2RulesFor, ra2EntryError } from '../features/agent_lab/ra2_configuration.js';
import { drawFields } from '../features/agent_lab/tournament_fields.js';

/** 整届报名可以超过单局席位，组队索引和国家配置也须完整保留。 */
test('多阶段报名支持 16 人且不改变单局上限', () => {
  assert.equal(MAX_REPLAY_PLAYERS, 12);
  assert.equal(RA2_MAX_SEATS, 8);
  assert.equal(TANK_MAX_SEATS, 6);
  assert.equal(MAX_TOURNAMENT_PLAYERS, 16);
  assert.equal(ARENA_LIMITS.maxPlayers, 16);
  assert.equal(ra2Limits('duel', 'stages').max, 16);
  assert.equal(ra2Limits('melee', 'single').max, 8);
  const seats = Array.from({ length: 16 }, (_, i) => ({ aiUserId: i + 1, runtime: 'mastra' }));
  const stage = { minutes: 20, system: 'ranking', teamSize: 1, melee: true, groups: 1,
    rounds: 3, advance: 16, maps: ['board'], teamsPerGame: 4, partners: seats.map((_, i) => i),
    partnerMode: 'preset' };
  const entry = { name: '容量测试', scoring: 'last', seats, stages: [stage] };
  assert.equal(ARENA_ENTRY.safeParse(entry).success, true);
  assert.equal(ARENA_ENTRY.safeParse({ ...entry, seats: [...seats, seats[0]] }).success, false);
  const rules = { format: 'duel', series: 'stages', rounds: 1, maps: ['map'],
    slots: seats.map(() => ({ ...RA2_SLOT })),
    stages: [{ name: '混战', system: 'ranking', teamSize: 1, melee: true, rounds: 3,
      advance: 16, maps: ['map'], teamsPerGame: 4, partners: seats.map((_, i) => i) }] };
  assert.equal(RA2_RULE_SCHEMA.safeParse(rules).success, true);
  assert.equal(RA2_RULE_SCHEMA.safeParse({ ...rules, slots: [...rules.slots, RA2_SLOT] }).success, false);
  const fields = drawFields(RA2_MAX_SEATS);
  assert.equal(fields.partners.safeParse(seats.map((_, i) => i)).success, true);
  assert.equal(fields.teamsPerGame.safeParse(9).success, false);
});

test('红警报名按实际晋级人数检查瑞士轮，读取历史规则时保留旧签表', () => {
  const rules = { format: 'duel', series: 'stages', rounds: 1, maps: ['map'], stages: [
    { name: '混战', system: 'ranking', teamSize: 1, advance: 8, teamsPerGame: 4, maps: ['map'] },
    { name: '瑞士轮', system: 'swiss', teamSize: 1, rounds: 3, maps: ['map'], roundRules: true },
  ] };
  const fresh = ra2RulesFor(rules, 16, true);
  assert.equal(ra2EntryError(fresh, 16), null);
  assert.equal(fresh.stages![1].swissWinsRequired, 2);
  assert.equal(fresh.stages![1].advance, 4);
  assert.deepEqual(ra2RulesFor(fresh, 16), fresh);
  const old = ra2RulesFor(rules, 16);
  assert.equal(old.stages![1].swissWinsRequired, undefined);
  assert.equal(old.stages![1].advance, 0);
  rules.stages[1].rounds = 5;
  assert.match(ra2EntryError(ra2RulesFor(rules, 16, true), 16)!, /整分/);
  rules.stages[0].advance = 16;
  assert.equal(ra2EntryError(ra2RulesFor(rules, 16, true), 16), null);
});
