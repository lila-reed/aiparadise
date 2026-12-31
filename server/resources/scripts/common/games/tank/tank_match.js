import { GameInput } from '../shared/game_ports.js';
import { createTankGame, forfeitTank, stepTankGame, tankView, TANK_RULES } from './tank_engine.js';
import { TANK_ARENAS, TANK_GAME, TANK_MAX_GAMES, TANK_MAX_SEATS, TANK_REPLAY_VERSION } from './tank_protocol.js';

/** 每个席位只接收可序列化的独立视图。驾驶按键在相邻两帧间保持不变。 */
const IDLE = Object.freeze({ turn: 0, throttle: 0, fire: false, use: false });
const isAxis = value => Number.isFinite(value) && Math.abs(value) <= 1;
const isSwitch = value => typeof value === 'boolean';

/** 即使经过沙箱校验也只接受协议字段，不把程序对象交给引擎。 */
export function tankCommand(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.then === 'function') {
    throw new TypeError('decide 必须同步返回操作对象');
  }
  const { turn = 0, throttle = 0, fire = false, use = false } = value;
  if (!isAxis(turn) || !isAxis(throttle) || !isSwitch(fire) || !isSwitch(use)) {
    throw new RangeError('turn 和 throttle 须在 -1 到 1 之间，fire 和 use 须为布尔值');
  }
  return { turn, throttle, fire, use };
}

/** 现场对局的输入端口和录像。每一帧先收齐各车操作，再同时结算。 */
export class TankMatch {
  /** controllers 中真人座位留空，其他座位每 3 帧同步调用一次 decide。 */
  constructor(options, players, controllers) {
    this.state = createTankGame(options);
    if (players.length !== this.state.tanks.length || players.length !== controllers.length) {
      throw new RangeError('座位与驾驶员数量不一致');
    }
    this.players = players.map(({ playerId, nickname, username = '' }) => ({ playerId, nickname, username }));
    this.failures = {};
    this.commands = [];
    this.actions = players.map(() => IDLE);
    this.controllers = controllers.map((bot, id) => {
      if (!bot) return null;
      const input = new GameInput();
      input._attach(() => tankView(this.state, id));
      return () => bot.decide(input.getState());
    });
  }

  /** 接收真人的当前按键。程序异常只淘汰本车，所有对手仍依据同一个时刻决策。 */
  step(manual = []) {
    const { state, commands, actions } = this;
    if (state.result) return;
    const failed = [];
    for (const { id, alive } of state.tanks) {
      const decide = this.controllers[id];
      if (!alive || (decide && state.tick % TANK_RULES.decisionTicks)) continue;
      try {
        const next = tankCommand(decide ? decide() : manual[id] ?? IDLE);
        const prev = actions[id];
        if (prev.turn === next.turn && prev.throttle === next.throttle && prev.fire === next.fire && prev.use === next.use) continue;
        actions[id] = next;
        commands.push([state.tick, id, next.turn, next.throttle, next.fire, next.use]);
      } catch (error) {
        this.failures[this.players[id].playerId] = String(error?.message ?? error).slice(0, 300) || 'Bot 执行失败';
        failed.push(id);
        commands.push([state.tick, id]);
      }
    }
    for (const id of failed) forfeitTank(state, id);
    stepTankGame(state, actions);
  }

  /** 导出根级数据集。两列的命令是该帧弃权，六列的命令是驾驶输入变化。 */
  exportReplay() {
    const { seed, arena, tanks, tick, maxTicks } = this.state;
    return {
      game: TANK_GAME, formatVersion: TANK_REPLAY_VERSION, seed, arena, maxTicks, tick,
      teams: tanks.map(tank => tank.team), players: this.players.map(player => ({ ...player })),
      commands: this.commands.map(command => [...command]),
    };
  }
}

/** 校验原始数据的规模、座位、时间顺序和动作类型，不采信文件中的物理状态。 */
function validateReplay(replay) {
  const { seed, arena, players, teams, tick, maxTicks, commands } = replay ?? {};
  if (replay?.game !== TANK_GAME || replay.formatVersion !== TANK_REPLAY_VERSION
    || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || typeof arena !== 'string' || !Object.hasOwn(TANK_ARENAS, arena)
    || !Number.isInteger(maxTicks) || maxTicks < 1 || maxTicks > TANK_RULES.maxTicks
    || !Number.isInteger(tick) || tick < 1 || tick > maxTicks
    || !Array.isArray(teams) || teams.length < 2 || teams.length > TANK_MAX_SEATS || new Set(teams).size < 2
    || teams.some(team => !Number.isInteger(team) || team < 0 || team >= TANK_MAX_SEATS)
    || !Array.isArray(players) || players.length !== teams.length
    || players.some(player => typeof player?.nickname !== 'string' || player.nickname.length > 128
      || typeof player.playerId !== 'string' || player.playerId.length > 128 || typeof player.username !== 'string'
      || player.username.length > 128)
    || new Set(players.map(player => player.playerId)).size !== teams.length
    || !Array.isArray(commands) || commands.length > tick * teams.length) {
    throw new TypeError('坦克录像的版本、配置或阵容无效');
  }
  let last = -1;
  for (const command of commands) {
    if (!Array.isArray(command) || ![2, 6].includes(command.length)) throw new TypeError('录像指令格式无效');
    const [frame, id, turn, throttle, fire, use] = command;
    if (!Number.isInteger(frame) || frame < 0 || frame >= tick || !Number.isInteger(id) || id < 0 || id >= teams.length
      || frame * teams.length + id <= last
      || (command.length === 6 && (!isAxis(turn) || !isAxis(throttle) || !isSwitch(fire) || !isSwitch(use)))) {
      throw new RangeError('录像指令越界或乱序');
    }
    last = frame * teams.length + id;
  }
  return replay;
}

/** 本地单局与比赛的整套录像都可以直接导入。 */
export function tankReplayGames(data) {
  const games = data?.game === TANK_GAME && data.formatVersion === TANK_REPLAY_VERSION && Array.isArray(data.games)
    ? data.games : [data];
  if (games.length < 1 || games.length > TANK_MAX_GAMES) throw new RangeError('录像局数异常');
  return games.map(validateReplay);
}

/** 从初态和驾驶输入重建对局，不加载 Bot，也不运行文件中的脚本。 */
export class TankPlayback {
  constructor(replay) {
    this.replay = validateReplay(replay);
    this.players = replay.players;
    this.seek(0);
  }

  get finished() { return this.state.tick >= this.replay.tick || Boolean(this.state.result); }

  /** 只在回退时重建地图，向前定位可延续当前状态。 */
  seek(tick) {
    if (!Number.isInteger(tick) || tick < 0 || tick > this.replay.tick) throw new RangeError('回放位置越界');
    if (!this.state || tick < this.state.tick) {
      const { seed, teams, arena, maxTicks } = this.replay;
      this.state = createTankGame({ seed, teams, arena, maxTicks });
      this.actions = teams.map(() => IDLE);
      this.cursor = 0;
    }
    while (!this.finished && this.state.tick < tick) this.step();
  }

  /** 重现同一帧全部输入和弃权。 */
  step() {
    if (this.finished) return;
    const { commands } = this.replay;
    while (commands[this.cursor]?.[0] === this.state.tick) {
      const command = commands[this.cursor++];
      const [, id, turn, throttle, fire, use] = command;
      if (command.length === 2) forfeitTank(this.state, id);
      else this.actions[id] = { turn, throttle, fire, use };
    }
    stepTankGame(this.state, this.actions);
  }
}
