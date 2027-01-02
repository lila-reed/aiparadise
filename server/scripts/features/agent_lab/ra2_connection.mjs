import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { ra2Intents, ra2View } from './ra2_orders.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { probeRa2, ra2WebOrigins, registerRa2, renewRa2Seat } from './ra2_admin.mjs';
import { createRa2Catalog, resolveRa2Mods, REQUIRED_MODS } from './ra2_mods.mjs';
import { ra2AllowsMode } from '../../../resources/scripts/common/games/ra2/ra2_modes.js';
import { decisionTimer } from './decision_time.mjs';

const MECHANICS = 'ww:mechanics';
const BASE_MODS = REQUIRED_MODS;
const HANDSHAKE_MS = 30_000;
const IDLE_MS = 60_000;
// 服务器保留原席位 90 秒，重签、握手和重试共享同一时限。
const RECONNECT_MS = 85_000;
const REJOIN_MS = 8000;
const RETRY_MS = 700;
const PROGRESS_INTERVAL = 300;
const STAT_INTERVAL = 150;
const PRIVATE_ROOM = { spectators: 'off', defeated: 'team', publicReplay: false };

/** 只加载管理员指定位置的联机客户端与规则包。可选包不存在时不影响其余游戏启动。 */
export function loadRa2Kit(root) {
  const load = createRequire(join(root, 'package.json'));
  const { serverContent } = load('@ra2remake/server');
  const { Connection, OnlineSeat } = load('@ra2remake/client');
  const { scanPackages } = load('@ra2remake/engine/apps/headless/packages.js');
  const packages = scanPackages(root);
  const content = serverContent({ root, packages });
  const { mods, maps } = createRa2Catalog(packages, content);
  return {
    Connection, OnlineSeat, clientEntry: load.resolve('@ra2remake/client'),
    scenario: load('@ra2remake/engine/apps/play.js').scenario,
    content, mods, maps, briefing: load('@ra2remake/engine/apps/briefing.js'),
    records: load('@ra2remake/engine/apps/records.js'), localMatch: load('@ra2remake/engine/apps/local-match.js').localMatch,
  };
}

const CLIENT_BUILD_ERROR = '红警联机客户端编译产物过时或接口不兼容，请在 ra2remake 执行 npm run build 并重启两端服务';

/** 开发目录要与实际载入的 dist 一致；隔离 npm 包不包含源码，不依赖文件时间。 */
export function checkRa2ClientBuild(entry) {
  const source = join(dirname(entry), '..', 'index.ts');
  if (!existsSync(source)) return;
  const stamp = join(dirname(entry), 'build-info.json');
  if (existsSync(stamp)) {
    const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
    let actual;
    try { actual = JSON.parse(readFileSync(stamp, 'utf8')); } catch { throw new Error(CLIENT_BUILD_ERROR); }
    if (actual?.source !== hash(source) || actual?.output !== hash(entry)) throw new Error(CLIENT_BUILD_ERROR);
  } else if (statSync(source).mtimeMs > statSync(entry).mtimeMs) {
    throw new Error(CLIENT_BUILD_ERROR);
  }
}

export function requireRa2BatchInput(seat) {
  if (typeof seat.match?.sendBatch !== 'function') throw new Error(CLIENT_BUILD_ERROR + '（缺少 sendBatch）');
}

/** 使用真实安装包构造一个本地席位验证接口，不建立房间、调用模型或发送网络指令。 */
export function verifyRa2BatchInput(kit) {
  checkRa2ClientBuild(kit.clientEntry);
  const maps = [...kit.maps.values()];
  const map = maps.find(m => m.players === 2 && m.mapMod === 'ra2' && m.modes.includes('standard'))
    ?? maps.find(m => m.players === 2 && m.modes.includes('standard'))
    ?? maps.find(m => m.modes.includes('standard')) ?? maps[0];
  if (!map) throw new Error('缺少可用于联机客户端校验的地图');
  const seats = [{ position: 0, country: 'americans', team: 1 }, { position: 1, country: 'russians', team: 2, bot: 'adaptive' }];
  const world = kit.content.prepare(ra2Room(map, seats, 42, { credits: 10000 }));
  const { compiled } = kit.scenario(world.packs, world.id, true);
  const seat = new kit.OnlineSeat({
    type: 'begin', room: { id: 'local-probe', seats }, player: 1, hash: compiled.lock.simulationHash,
    view: { info: { player: 1, economy: {} }, rows: [], nextTick: 0 },
    rate: 1, grant: { focus: 1, choices: [1], readOnly: false },
  }, world.packs, world.id, () => {}, () => true);
  try { requireRa2BatchInput(seat); }
  finally { seat.match.close(); }
}

/** 仅向环回地址发起连接。客户端提交实际安装的摘要，服务器返回可共同使用的部分。 */
function connect(kit, port, user, receive, fail, seatTicket, onDisconnect) {
  const connection = new kit.Connection(packet => {
    try {
      if (packet.type === 'disconnect') {
        if (onDisconnect) { onDisconnect(packet); return; }
        throw new Error('联机连接中断 ' + packet.reason);
      }
      if (packet.type === 'error') throw new Error('对战服务拒绝操作 ' + packet.code);
      receive(packet);
    } catch (error) { fail(error); }
  });
  connection.connect('ws://127.0.0.1:' + port + '/battle', user, {
    mods: kit.content.mods, maps: [...kit.maps.values()].map(m => m.hash), ...(seatTicket ? { seatTicket } : {}),
  });
  return connection;
}

function compatible(hello, required, localMods) {
  return required.every(id => {
    const local = localMods.get(id);
    const remote = hello.mods.find(mod => mod.id === id);
    return remote && local && local.version === remote.version;
  });
}

/** 地图下拉框只列出双方均可校验的地图和 MOD，不能根据 /health 中的总数猜测。 */
export async function discoverRa2(kit, port) {
  verifyRa2BatchInput(kit);
  const { promise, resolve, reject } = Promise.withResolvers();
  const timer = setTimeout(() => reject(new Error('对战服务握手超时')), 7000);
  const client = connect(kit, port, 'ap_' + randomUUID().slice(0, 20), message => {
    if (message.type !== 'welcome') return;
    // 提前排除间接依赖缺失或版本不同的包，避免完成编程后才在开房时发现。
    const supports = (ids, map = {}) => {
      try { return compatible(message, resolveRa2Mods(kit, ids, map), kit.mods); }
      catch { return false; }
    };
    const hashes = new Set(message.maps);
    const maps = [...kit.maps.values()].filter(m => hashes.has(m.hash) && supports([], m) && m.modes.length)
      .map(({ id, title, players, sourcePack, requiredMods, modes }) => ({ id, title, players, sourcePack, modes, ...(requiredMods.length ? { requiredMods } : {}) }));
    if (!maps.length) throw new Error('未找到兼容的地图，请检查客户端与对战服务的 MOD 版本');
    const opponents = message.bots.filter(b => b.owner === 'lab:bots').map(b => b.id);
    if (!opponents.includes('adaptive')) throw new Error('对战服务未启用强力 Bot');
    const ext = message.extensions;
    const extensions = ext?.version === 1 ? {
      version: 1, identities: ext.identities === true,
      ...(ext.spectator === '/embed/spectator' && { spectator: ext.spectator }),
      ...(typeof ext.provider === 'string' && { provider: ext.provider }),
    } : undefined;
    const available = [...kit.mods.values()].filter(mod => supports([mod.id]))
      .map(({ id, version }) => ({ id, version }));
    resolve({ maps, mods: available, opponents, extensions });
  }, reject);
  try { return await promise; }
  finally { clearTimeout(timer); client.close(); }
}

/** 联机服务负责解析随机国家和出生位。队号全部为正数，单挑和混战各自为队。 */
export function ra2Room(map, seats, seed, settings, mods = [], gameMode, playback) {
  const selectedMods = [...new Set([...BASE_MODS, ...mods, ...(map.requiredMods ?? [])])];
  const mode = gameMode ?? (ra2AllowsMode(map, 'standard') ? 'standard' : map.modes?.[0]);
  if (!mode || !ra2AllowsMode(map, mode)) throw new Error('地图不支持所选游戏模式');
  return {
    name: 'AI Paradise · ' + randomUUID().slice(0, 8), map: map.hash,
    enabled: [...new Set([...selectedMods, map.sourcePack])], policies: PRIVATE_ROOM,
    seed, colors: [], slots: seats.map(s => s.bot ?? 'open'), seat: seats.findIndex(s => !s.bot) + 1,
    settings: { [MECHANICS]: {
      mode, sides: seats.map(s => s.country).join(','), slots: seats.map(s => s.position).join(','),
      teams: seats.map(s => s.team).join(','), yr: selectedMods.includes('ww:yr') ? '1' : '0', credits: String(settings.credits), initialSpeed: playback === 'live' ? '1' : '5',
      yardStart: '1', fog: '1', short: '1', super: '1',
    } },
  };
}

/** 每个自编 Bot 独占一个真人客户端。系统 Bot 只在外部房间运行，源码不离开宿主沙箱。 */
export async function playRa2(kit, port, options, controllers, signal, onProgress, onLive, onStats) {
  const { seats, map: mapId, seed, settings, maxTicks } = options;
  const map = kit.maps.get(mapId);
  if (!map || map.players < seats.length) throw new Error('对局地图不可用或容量不足');
  const enabledMods = resolveRa2Mods(kit, options.mods ?? [], map);
  const setup = ra2Room(map, seats, seed, settings, enabledMods, options.gameMode, options.playback);
  const world = kit.content.prepare(setup);
  const { promise, resolve, reject } = Promise.withResolvers();
  const prefix = 'ap_' + randomUUID().slice(0, 18) + '_';
  const humans = seats.flatMap((s, i) => s.bot ? [] : [i]);
  // 只测本地沙箱调用，连接、视野构建和指令转换均不计入。
  const timers = seats.map((_, i) => humans.includes(i) ? decisionTimer() : null);
  const host = humans[0];
  let roomId, registeredGameId;
  const seatTickets = new Map();
  const identitiesPresent = humans.length > 0 && humans.every(index => {
    const identity = seats[index].identity;
    return identity && typeof identity.username === 'string' && typeof identity.nickname === 'string';
  });
  const management = await probeRa2(port, signal);
  const identityExtension = management.extensions?.version === 1 && management.extensions?.identities === true;
  const spectatorExtension = identityExtension && management.extensions?.spectator === '/embed/spectator';
  const origins = options.formal && options.playback !== 'simulate' && spectatorExtension ? ra2WebOrigins() : undefined;
  const invited = Boolean(origins);
  const expectedEntries = [];
  if (identityExtension && identitiesPresent) {
    const gameId = 'ap-' + randomUUID();
    expectedEntries.push(...humans.map(index => ({
      seat: index + 1, entryId: 'seat-' + (index + 1), connectionUser: prefix + index,
      identity: {
        username: seats[index].identity.username,
        nickname: seats[index].identity.nickname.trim() || seats[index].identity.username,
      },
    })));
    const registration = await registerRa2({
      gameId,
      invited,
      entries: expectedEntries,
    }, signal);
    if (registration?.gameId !== gameId || typeof registration.roomId !== 'string' || !Array.isArray(registration.tickets)) {
      throw new Error('RA2 登记服务响应无效');
    }
    roomId = registration.roomId;
    for (const index of humans) {
      const ticket = registration.tickets.find(item => item.seat === index + 1)?.seatTicket;
      if (typeof ticket !== 'string' || !ticket) throw new Error('RA2 登记缺少参赛票');
      seatTickets.set(index, ticket);
    }
    registeredGameId = gameId;
  }
  const clients = [], faults = {};
  let nextProgress = PROGRESS_INTERVAL;
  let joined = 0, roomSeen = false, roster, actualCompetition, liveSent = false, started = false, prepared = false, confirmed = false, leaving = false;
  const lifetime = new AbortController();
  const begun = new Map(), reconnecting = new Set(), nextDecision = new Map();
  const nextStats = new Map();
  let receivedRecording = false;
  let stall = setTimeout(() => reject(new Error('对战房间启动超时')), HANDSHAKE_MS);
  const stop = () => reject(new Error('对局已取消'));
  signal.addEventListener('abort', stop, { once: true });
  function requestEnd(index) {
    if (leaving) return;
    leaving = true;
    clients[index].send({ type: 'leave' });
  }

  /** 准备、确认仅由房主连接协调，避免多个陈旧版本同时开局。 */
  function lobby(room) {
    if (roomId && room.id !== roomId) throw new Error('对战房间发生变更');
    if (!roomSeen) {
      roomSeen = true;
      if (!roomId) roomId = room.id;
      for (const i of humans) if (i !== host) clients[i].send({ type: 'join', room: roomId, seat: i + 1 });
    }
    if (room.phase === 'lobby' && humans.every(i => room.seats[i]?.connected)) {
      if (humans.some(i => room.seats[i].user !== prefix + i)) throw new Error('对战席位被占用');
      if (!prepared) {
        prepared = true;
        for (const i of humans) clients[i].send({ type: 'prepare', ready: true, revision: room.revision });
      } else if (!started && humans.every(i => room.seats[i].ready)) {
        started = true;
        clients[host].send({ type: 'start' });
      }
    } else if (room.phase === 'confirming' && !confirmed) {
      confirmed = true;
      for (const i of humans) clients[i].send({ type: 'confirm', accept: true, revision: room.revision });
    }
  }

  /** 决策和所有返回值转换均限时。失效程序停止下令，正式赛按故障判罚。 */
  function begin(i, message) {
    const client = clients[i];
    if (message.room.id !== roomId || message.grant.readOnly) throw new Error('联机席位校验失败');
    if (registeredGameId) {
      if (message.room.gameId !== registeredGameId) throw new Error('登记比赛 ID 不匹配');
      const registeredSeat = message.room.seats.find(seat => seat.seat === i + 1);
      const expected = expectedEntries.find(entry => entry.seat === i + 1);
      if (!registeredSeat || registeredSeat.player !== message.player || registeredSeat.entryId !== expected?.entryId
        || registeredSeat.identity?.username !== expected?.identity.username
        || registeredSeat.identity?.nickname !== expected?.identity.nickname) throw new Error('登记席位身份不匹配');
      for (const entry of expectedEntries) {
        const actual = message.room.seats.find(seat => seat.seat === entry.seat);
        if (!actual || actual.entryId !== entry.entryId || actual.identity?.username !== entry.identity.username
          || actual.identity?.nickname !== entry.identity.nickname) throw new Error('登记席位映射不匹配');
      }
      actualCompetition = {
        gameId: message.room.gameId, roomId: message.room.id,
        seats: message.room.seats.map(seat => ({
          seat: seat.seat, player: seat.player, country: seat.country, position: seat.position, team: seat.team,
          ...(seat.entryId ? { entryId: seat.entryId } : {}),
          ...(seat.identity ? { identity: { username: seat.identity.username, nickname: seat.identity.nickname } } : {}),
        })),
      };
    } else if (message.player !== i + 1) throw new Error('联机席位校验失败');
    begun.set(i, { player: message.player });
    const seat = client.bind(message, world.packs, world.id);
    requireRa2BatchInput(seat);
    // 只计本席从开局起收到的生产通知。断线重连会缺失中间事件，保留经济面板合计，分项待赛后校准。
    const production = options.formal && onStats && seat.output.port.query().nextTick === 0
      ? { structures: 0, units: 0 } : undefined;
    if (production) seat.output.port.subscribe(['events'], notice => {
      if (notice.kind !== 'events' || seat.grant.readOnly) return;
      for (const event of notice.events) {
        if (event.type !== 'battle:notice' || event.owner !== message.player) continue;
        if (event.kind === 'production:placed') production.structures++;
        if (event.kind === 'production:delivered') production.units++;
      }
    });
    const resolved = message.room.seats;
    roster ??= resolved.map((seat, index) => ({
      seat: seat.seat ?? index + 1, player: seat.player ?? index + 1,
      country: seat.country, position: seat.position, team: seat.team,
    }));
    let next = nextDecision.get(i) ?? 0;
    clearTimeout(stall);
    stall = setTimeout(() => reject(new Error('联机对局长时间未收到新帧')), IDLE_MS);
    seat.onFrame = () => {
      try {
        stall.refresh();
        if (leaving || (seat.grant.readOnly && !onProgress)) return;
        const view = seat.output.port.query();
        if (options.formal && !seat.grant.readOnly && humans.includes(i) && view.info.economy
          && view.nextTick >= (nextStats.get(i) ?? 0)) {
          const economy = view.info.economy;
          onStats?.({
            player: view.info.player, tick: view.nextTick, kills: economy.killed, total: economy.built,
            income: economy.harvested + economy.passiveIncome, credits: economy.credits, ...production,
          });
          nextStats.set(i, view.nextTick + STAT_INTERVAL);
        }
        if (!liveSent && invited && registeredGameId && i === host) {
          liveSent = true;
          onLive?.({
            gameId: registeredGameId, roomId,
            players: [...new Set(roster.map(item => item.player).filter(player => Number.isInteger(player) && player > 0))],
            ...origins,
          });
        }
        // 即使只剩内置队友仍在战斗，观战客户端也只上报帧号，绝不把观战视野交给 Bot。
        if (onProgress && view.nextTick >= nextProgress) {
          onProgress(view.nextTick);
          nextProgress = view.nextTick + PROGRESS_INTERVAL;
        }
        if (seat.grant.readOnly || view.info.outcome || view.info.economy?.eliminated) return;
        if (view.nextTick >= maxTicks) return requestEnd(i);
        if (view.nextTick < next || faults[i]) return;
        const state = ra2View(view, seat.match.terrain, resolved, next === 0);
        next = view.nextTick + settings.decisionTicks;
        nextDecision.set(i, next);
        let commands;
        try {
          const plan = timers[i].measure(() => controllers[i].decide(state));
          commands = ra2Intents(plan, state, view, seat.match.terrain, kit.briefing);
        } catch (error) {
          faults[i] = String(error?.message ?? 'Bot 运行错误').slice(0, 200);
          if (seats.length === 2 || (humans.length === seats.length && humans.every(index => faults[index]))) requestEnd(i);
          return;
        }
        if (commands.length) seat.match.sendBatch(message.player, commands);
      } catch (error) { reject(error); }
    };
    client.ready(seat);
  }

  function receivePacket(i, message, reconnectWaiter) {
    switch (message.type) {
      case 'welcome':
        if (!compatible(message, [...enabledMods, map.sourcePack], kit.mods) || !message.maps.includes(map.hash)) {
          throw new Error('双方的 MOD 或地图版本不一致');
        }
        if (registeredGameId && (message.extensions?.version !== 1 || message.extensions?.identities !== true)) {
          throw new Error('重连服务身份能力不匹配');
        }
        if (registeredGameId && message.extensions?.spectator !== management.extensions?.spectator) {
          throw new Error('RA2 观战能力在连接期间发生变化');
        }
        if (management.available && message.extensions?.version === 1 && message.extensions?.identities && identitiesPresent && !registeredGameId) {
          throw new Error('RA2 身份扩展可用但登记未成功');
        }
        if (reconnectWaiter) clients[i].send({ type: 'join', room: roomId, seat: begun.get(i).player });
        else if (++joined === humans.length) clients[host].send({ type: 'create', room: setup });
        break;
      case 'room': if (i === host && !reconnectWaiter) lobby(message.room); break;
      case 'begin':
        begin(i, message);
        reconnectWaiter?.resolve();
        break;
      case 'recording':
        if (!roster || receivedRecording) break;
        receivedRecording = true;
        if (registeredGameId && (!actualCompetition || !message.data?.length)) throw new Error('登记录像缺少竞赛清单');
        resolve({ recording: message.data, roster, faults, decisions: roster.map(seat => timers[seat.seat - 1]?.summary() ?? null), world, enabled: setup.enabled,
          gameMode: setup.settings[MECHANICS].mode, competition: registeredGameId ? actualCompetition : undefined });
        break;
      case 'left': reject(new Error('房间关闭，未收到录像 ' + message.reason)); break;
    }
  }

  /** 掉线只重建连接，原 QuickJS 实例和下次决策帧不变。新连接启用后再次掉线仍可重签。 */
  async function reconnectSeat(i) {
    if (!registeredGameId || !begun.has(i) || reconnecting.has(i) || receivedRecording || lifetime.signal.aborted || signal.aborted) return;
    reconnecting.add(i);
    clearTimeout(stall);
    const window = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(RECONNECT_MS)]);
    try {
      while (!window.aborted) {
        try {
          const renewed = await renewRa2Seat(registeredGameId, roomId, i + 1, window);
          window.throwIfAborted();
          if (typeof renewed?.seatTicket !== 'string' || !renewed.seatTicket) throw new Error('重连授权响应无效');
          const ready = Promise.withResolvers();
          const attempt = AbortSignal.any([window, AbortSignal.timeout(REJOIN_MS)]);
          const cancel = () => ready.reject(new Error('重连握手已中止'));
          let connected = false;
          const client = connect(kit, port, prefix + i, message => {
            receivePacket(i, message, connected ? undefined : ready);
            if (message.type === 'begin') connected = true;
          }, error => connected ? reject(error) : ready.reject(error), renewed.seatTicket, () => {
            if (connected) void reconnectSeat(i);
            else ready.reject(new Error('重连期间连接中断'));
          });
          clients[i] = client;
          attempt.addEventListener('abort', cancel, { once: true });
          try { await ready.promise; }
          finally {
            attempt.removeEventListener('abort', cancel);
            if (!connected) client.close();
          }
          return;
        } catch {
          if (!window.aborted) await delay(RETRY_MS, undefined, { signal: window }).catch(() => {});
        }
      }
      if (!lifetime.signal.aborted && !signal.aborted && !receivedRecording) reject(new Error('参赛席位重连超时'));
    } finally { reconnecting.delete(i); }
  }

  try {
    signal.throwIfAborted();
    for (const i of humans) {
      clients[i] = connect(kit, port, prefix + i, message => receivePacket(i, message), reject, seatTickets.get(i), () => {
        if (begun.has(i) && registeredGameId) void reconnectSeat(i);
        else reject(new Error('联机连接中断'));
      });
    }
    return await promise;
  } finally {
    lifetime.abort();
    clearTimeout(stall);
    signal.removeEventListener('abort', stop);
    for (const i of humans) {
      if (clients[i]?.connected) clients[i].send({ type: 'leave' });
      clients[i]?.close();
    }
  }
}
