import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoundMapPicker } from '../../resources/scripts/common/games/shared/tournament_maps.js';

test('同一轮或系列赛锁定地图，手选计划按从 1 开始的编号读取', () => {
  const pick = createRoundMapPicker({ maps: ['a', 'b', 'c'], mapPlan: ['b', '', 'a'] }, 42);
  assert.equal(pick(1, 0), 'b');
  assert.equal(pick(1, 1), 'b');
  const second = pick(2, 2);
  assert.ok(['a', 'b', 'c'].includes(second));
  assert.equal(pick(2, 3), second);
  assert.equal(pick(3, 4), 'a');
  assert.equal(pick(3, 5), 'a');
});

test('平衡模式将手选及锁定系列赛的每一局计入使用次数', () => {
  const pick = createRoundMapPicker({ maps: ['a', 'b', 'c'], mapPlan: ['a'], balancedMaps: true }, 123);
  assert.equal(pick(1, 0), 'a');
  assert.equal(pick(1, 1), 'a');
  assert.equal(pick(1, 2), 'a');
  const second = pick(2, 3);
  const third = pick(3, 4);
  assert.deepEqual(new Set([second, third]), new Set(['b', 'c']));
  assert.ok(['b', 'c'].includes(pick(4, 5)));
});

test('平衡模式按种子打散并可复现，单局轮换使用各地图', () => {
  const stage = { maps: ['a', 'b', 'c'], balancedMaps: true };
  const sequence = seed => {
    const pick = createRoundMapPicker(stage, seed);
    return Array.from({ length: 12 }, (_, index) => pick(index + 1, index));
  };
  assert.deepEqual(sequence(42), sequence(42));
  assert.ok(Array.from({ length: 20 }, (_, seed) => sequence(seed).join(',')).some(value => value !== sequence(42).join(',')));
  const maps = sequence(42);
  for (let i = 0; i < maps.length; i += 3) assert.equal(new Set(maps.slice(i, i + 3)).size, 3);
});

test('随机模式按种子复现且空计划和缺省计划一致', () => {
  const sequence = stage => {
    const pick = createRoundMapPicker(stage, 1234);
    return Array.from({ length: 30 }, (_, index) => pick(index + 1, index));
  };
  const stage = { maps: ['a', 'b', 'c'] };
  assert.deepEqual(sequence(stage), sequence({ ...stage, mapPlan: [] }));
  assert.ok(sequence(stage).every(map => stage.maps.includes(map)));
});
