import test from 'node:test';
import assert from 'node:assert/strict';
import { ra2AllowsMode, ra2MapModes, ra2ModeError, ra2ModeName, ra2PoolMode } from '../../resources/scripts/common/games/ra2/ra2_modes.js';
import { ra2Room } from '../features/agent_lab/ra2_connection.mjs';

test('地图标签映射至实际模式并保留多个选项', () => {
  const modes = ra2MapModes({ modes: ['standard', 'navalwar'], modeTags: ['teamgame'] });
  assert.deepEqual(modes, ['standard', 'navalwar', 'meatgrind', 'crates', 'unholy']);
  assert.deepEqual(ra2MapModes({ modes: ['megawealth'] }), ['megawealth']);
  assert.deepEqual(ra2MapModes({ oil: 2 }), ['megawealth']);
  assert.deepEqual(ra2MapModes({ modes: ['standard'], lobby: { fixedMode: 'standard' } }), ['standard']);
  assert.equal(ra2ModeName('megawealth'), '巨富');
});

test('阶段只能使用所有地图共同支持的模式，旧清单默认作战', () => {
  const maps = [{ id: 'a', modes: ['standard', 'crates'] }, { id: 'b', modes: ['crates'] }, { id: 'old' }];
  assert.equal(ra2PoolMode({ maps: ['a'] }, maps), 'standard');
  assert.equal(ra2PoolMode({ maps: ['a', 'b'] }, maps), 'crates');
  assert.equal(ra2ModeError({ maps: ['a', 'b'], gameMode: 'crates' }, maps), null);
  assert.ok(ra2ModeError({ maps: ['a', 'b'], gameMode: 'standard' }, maps));
  assert.ok(ra2ModeError({ maps: ['a', 'b', 'old'] }, maps));
  assert.ok(ra2AllowsMode(maps[2], 'standard'));
});

test('开房传递并校验单一模式', () => {
  const map = { hash: 'hash', sourcePack: 'ww:official-maps', modes: ['standard', 'crates'] };
  const seats = [{ country: 'americans', position: 0, team: 1 }, { country: 'russians', position: 1, team: 2 }];
  assert.equal(ra2Room(map, seats, 1, { credits: 10000 }, [], 'crates').settings['ww:mechanics'].mode, 'crates');
  assert.equal(ra2Room(map, seats, 1, { credits: 10000 }).settings['ww:mechanics'].mode, 'standard');
  for (const [mode, speed] of [['live', '1'], ['simulate', '5']]) {
    assert.equal(ra2Room(map, seats, 1, { credits: 10000 }, [], 'standard', mode).settings['ww:mechanics'].initialSpeed, speed);
  }
  assert.throws(() => ra2Room(map, seats, 1, { credits: 10000 }, [], 'megawealth'));
});
