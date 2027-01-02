const LOOPBACK = '127.0.0.1';
const DEFAULT_PORT = 3022;
const REQUEST_TIMEOUT_MS = 5000;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

function config() {
  const portText = process.env.RA2_ADMIN_PORT?.trim();
  const port = portText ? Number(portText) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('RA2 管理端口配置无效');
  return { port, key: process.env.RA2_ADMIN_KEY?.trim() };
}

function withTimeout(signal) {
  const timerSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timerSignal]) : timerSignal;
}

async function readJson(response) {
  try { return await response.json(); } catch { throw new Error('RA2 管理服务响应无效'); }
}

async function post(path, body, signal) {
  const { port, key } = config();
  if (!key) throw new Error('RA2 管理密钥未配置');
  let response;
  try {
    response = await fetch(`http://${LOOPBACK}:${port}/${path}`, {
      method: 'POST', signal: withTimeout(signal), redirect: 'error',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('RA2 管理服务不可用');
  }
  const result = await readJson(response);
  if (!response.ok) {
    const code = typeof result?.code === 'string' && ERROR_CODE.test(result.code) ? result.code : `HTTP_${response.status}`;
    throw new Error(`RA2 管理请求失败 (${code})`);
  }
  return result;
}

/** 以战斗服务端口探测能力。未配置密钥时保留旧服路径，已配置时任何探测失败都中止。 */
export async function probeRa2(battlePort, signal) {
  if (!process.env.RA2_ADMIN_KEY?.trim()) return { available: false, extensions: undefined };
  if (!Number.isInteger(battlePort) || battlePort < 1 || battlePort > 65535) throw new Error('RA2 服务端口配置无效');
  let response;
  try {
    response = await fetch(`http://${LOOPBACK}:${battlePort}/health`, {
      signal: withTimeout(signal), redirect: 'error',
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('RA2 能力探测失败');
  }
  if (!response.ok) throw new Error('RA2 能力探测失败');
  const health = await readJson(response);
  if (!health || typeof health !== 'object') throw new Error('RA2 能力探测响应无效');
  return { available: true, extensions: health.extensions };
}

export function registerRa2(registration, signal) { return post('register', registration, signal); }

/** 为原席号签发新的短时重连票据。 */
export function renewRa2Seat(gameId, roomId, seat, signal) {
  return post('seat', { gameId, roomId, seat }, signal);
}

function validOrigin(value) {
  try { const url = new URL(value); return url.origin === value && ['http:', 'https:'].includes(url.protocol); }
  catch { return false; }
}

/** 父页与游戏页面分别部署。禁止密钥、路径、通配来源和 HTTPS 页中的不安全子页。 */
export function ra2WebOrigins() {
  const webOrigin = process.env.RA2_WEB_ORIGIN?.trim();
  const parentOrigin = process.env.RA2_PARENT_ORIGIN?.trim();
  if (!webOrigin || !parentOrigin || webOrigin === parentOrigin || !validOrigin(webOrigin) || !validOrigin(parentOrigin)) return;
  if (parentOrigin.startsWith('https:') && !webOrigin.startsWith('https:')) return;
  return { webOrigin, parentOrigin };
}

export function canSpectate(extensions) {
  return Boolean(extensions?.version === 1 && extensions.identities && extensions.spectator === '/embed/spectator'
    && process.env.RA2_ADMIN_KEY?.trim() && ra2WebOrigins());
}

function trustedLive(live) {
  if (!live || typeof live !== 'object' || typeof live.gameId !== 'string' || !live.gameId
    || typeof live.roomId !== 'string' || !live.roomId || !Array.isArray(live.players)
    || live.players.some(player => !Number.isInteger(player) || player < 1)
    || new Set(live.players).size !== live.players.length) throw new Error('RA2 观战上下文无效');
  const origins = ra2WebOrigins();
  if (!origins) throw new Error('RA2 观战来源配置无效');
  const { webOrigin, parentOrigin } = origins;
  if (live.webOrigin !== webOrigin || live.parentOrigin !== parentOrigin) throw new Error('RA2 观战来源不匹配');
  return { parentOrigin };
}

/** 仅返回经过结构校验的邀请字段，不透传管理端的其它响应内容。 */
export async function inviteRa2(live, signal) {
  const { parentOrigin } = trustedLive(live);
  const requestedChoices = [0, ...live.players];
  const result = await post('invite', {
    gameId: live.gameId, roomId: live.roomId, parentOrigin,
    requestedFocus: 0, choices: requestedChoices,
  }, signal);
  if (result?.gameId !== live.gameId || result?.roomId !== live.roomId || typeof result.ticket !== 'string'
    || !result.ticket || !Number.isInteger(result.expiresInSeconds) || result.expiresInSeconds < 1 || result.expiresInSeconds > 120
    || result.grant?.readOnly !== true || result.grant.focus !== 0
    || !Array.isArray(result.grant.choices) || result.grant.choices.length !== requestedChoices.length
    || result.grant.choices.some((player, index) => player !== requestedChoices[index])) throw new Error('RA2 观战邀请响应无效');
  return {
    gameId: result.gameId, roomId: result.roomId, ticket: result.ticket,
    expiresInSeconds: result.expiresInSeconds,
    grant: { readOnly: true, focus: result.grant.focus, choices: [...result.grant.choices] },
  };
}
