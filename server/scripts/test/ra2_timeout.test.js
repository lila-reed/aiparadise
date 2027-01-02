import test from 'node:test';
import assert from 'node:assert/strict';
import { ra2RemainingValues, ra2DestructionTracker, ra2TimeoutPlacings } from '../features/agent_lab/ra2_timeout.mjs';
import { reviewRa2 } from '../features/agent_lab/ra2_replay.mjs';

const units = { tank: { cost: 900 }, base: { cost: 2000 }, scout: { cost: 200 }, free: { cost: 0 } };
const rows = [
  { id: 10, owner: 1, type: 'tank' }, { id: 20, owner: 2, type: 'base' },
  { id: 30, owner: 3, type: 'scout' }, { id: 40, owner: 0, type: 'base' },
];

test('存量价值使用编译价格并排除中立与未知实体', () => {
  assert.deepEqual(ra2RemainingValues([...rows, { owner: 1, type: 'free' }, { owner: 2, type: 'unknown' }],
    units, [1, 2, 3]), [900, 2000, 200]);
});

test('击毁价值仅计敌方，处理出生、控制变更和延迟命中', () => {
  const tracker = ra2DestructionTracker(rows, units, [1, 2, 3], [1, 1, 2]);
  tracker.event('unit:destroyed', { source: 10, owner: 2, unit: 'base' });
  tracker.event('unit:destroyed', { source: 10, owner: 3, unit: 'scout' });
  tracker.event('unit:spawned', { entity: 50, owner: 3 });
  tracker.event('control:acquired', { entity: 50, owner: 1 });
  tracker.event('unit:destroyed', { source: 50, owner: 3, unit: 'tank' });
  tracker.event('unit:destroyed', { source: 999, owner: 1, unit: 'base' });
  assert.deepEqual(tracker.values, [1100, 0, 0]);
});

test('队伍合计支持多人、并列和两队平局', () => {
  assert.deepEqual(ra2TimeoutPlacings([1, 1, 2, 3], [900, 200, 1100, 200]),
    { ranks: [1, 1, 1, 3], winnerTeam: null });
  assert.deepEqual(ra2TimeoutPlacings([1, 2], [200, 900]), { ranks: [2, 1], winnerTeam: 2 });
  assert.deepEqual(ra2TimeoutPlacings([1, 2], [0, 0]), { ranks: [1, 1], winnerTeam: null });
});

/** 构造只含已校验回放端口的替身，覆盖结算分支且无需启动联机服务。 */
function reviewFixture(timeoutRule, { end = 10, outcome = null, faults = {}, gameMode, recordedMode } = {}) {
  const roster = [1, 2].map((player, i) => ({
    player, seat: player, team: player, position: i, country: 'americans',
  }));
  const file = {
    kind: 'replay', seed: 7, end, tickRate: 15, bots: ['manual', 'manual'],
    launch: { map: { name: 'map', hash: 'hash' }, enabled: [],
      options: { teams: '1,2', sides: 'americans,americans', slots: '0,1', yr: '0',
        ...(recordedMode === undefined ? {} : { mode: recordedMode }) } },
  };
  const options = { map: 'map', seed: 7, maxTicks: 10, timeoutRule, gameMode,
    seats: roster.map(({ team, position, country }) => ({ team, position, country })) };
  const kit = {
    maps: new Map([['map', { name: 'map', hash: 'hash', players: 2 }]]),
    records: { readRecord: () => file, openRecord: () => ({ data: { input: { runs: [] } } }) },
    localMatch: (_packs, _id, _seed, _auto, { audit }) => {
      let tick = 0;
      return {
        rules: { units }, players: [1, 2], terrain: { terrain: {}, tiles: [], starts: [] },
        get nextTick() { return tick; }, get ended() { return tick === end; },
        overview: () => ({ query: () => ({ rows }) }),
        observe: () => ({ query: () => ({ rows: [], info: { outcome: tick >= end ? outcome : null, economy: {
          credits: 0, harvested: tick, passiveIncome: 0, killed: 1, built: 0,
        } } }) }),
        advance: count => {
          if (tick === 0) audit({ tick: 0, decisions: [], events: [{ type: 'unit:destroyed', data: { source: 10, owner: 2, unit: 'base' } }] });
          if (tick <= 10 && tick + count > 10) audit({ tick: 10, decisions: [], events: [
            { type: 'unit:destroyed', data: { source: 20, owner: 1, unit: 'tank' } },
          ] });
          tick = Math.min(end, tick + count);
        },
        results: () => [1, 2].map(() => ({ outcome, economy: { harvested: 0, passiveIncome: 0, killed: 1, built: 0 } })),
        close: () => {},
      };
    },
  };
  return reviewRa2(kit, { roster, recording: '', faults, world: {} }, options).summary;
}

test('超时选项只影响超时排名，保留击杀 scores 和旧版结算', () => {
  const remaining = reviewFixture('remaining');
  assert.deepEqual(remaining.timeoutScores, [900, 2000]);
  assert.deepEqual(remaining.ranks, [2, 1]);
  assert.equal(remaining.winnerTeam, 2);
  assert.deepEqual(remaining.scores, [1, 1]);
  const destroyed = reviewFixture('destroyed');
  assert.deepEqual(destroyed.timeoutScores, [2000, 0]);
  assert.equal(destroyed.winnerTeam, 1);
  assert.equal(reviewFixture('draw').winnerTeam, null);
  assert.equal(reviewFixture(undefined).timeoutScores, undefined);
  assert.equal(reviewFixture('remaining', { end: 5, outcome: { winner: 1, reason: 'elimination' } }).winnerTeam, 1);
  assert.equal(reviewFixture('remaining', { faults: { 0: 'failure' } }).reason, 'bot-error');
  const delayed = reviewFixture('destroyed', { end: 15, outcome: { winner: 2, reason: 'elimination' } });
  assert.deepEqual(delayed.timeoutScores, [2000, 0]);
  assert.equal(delayed.winnerTeam, 1);
  assert.equal(delayed.reason, 'time-limit');
  assert.equal(delayed.tick, 10);
  assert.equal(delayed.stats[0].income, 10);
  assert.equal(delayed.stats[0].losses, 0);
});

test('录像模式必须匹配，旧录像缺省按作战处理', () => {
  assert.equal(reviewFixture('draw', { gameMode: 'standard' }).gameMode, 'standard');
  assert.equal(reviewFixture('draw', { gameMode: 'duel', recordedMode: 'duel' }).gameMode, 'duel');
  assert.throws(() => reviewFixture('draw', { gameMode: 'duel' }), /录像与对战房间不匹配/);
  assert.throws(() => reviewFixture('draw', { recordedMode: 'duel' }), /录像与对战房间不匹配/);
});
