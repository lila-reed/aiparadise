// 由独立游戏 Web 提供。只接受指定 AP 父窗口交给当前播放器的单份原生录像。
import { boot, frame, stopSpectator } from '/dist/apps/battle/launcher.js';
import { available, readProfile } from '/dist/apps/battle/profile.js';
import { Media } from '/dist/apps/battle/media.js';
import { colors } from '/dist/apps/battle/textures.js';
import { readRecord, resolveRecord } from '@ra2remake/engine/apps/local-match.js';

const origin = document.querySelector('meta[name="spectator-parent"]').content;
const instance = crypto.getRandomValues(new Uint32Array(4)).join('-');
const send = (type, data = {}) => parent.postMessage({ type, instance, ...data }, origin);
let used = false, disposed = false, timer;
function dispose() {
  disposed = true;
  clearInterval(timer);
  stopSpectator();
}

async function play(bytes) {
  const file = readRecord(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (file.kind !== 'replay') throw new Error();
  const shell = await boot();
  const maps = await (await fetch('/battle/maps')).json();
  const catalog = available(shell.data, readProfile(shell.data).profile);
  const { plan, entry, params } = resolveRecord(file, maps, catalog);
  const media = new Media(shell.data, plan);
  params.set('mods', media.ids.join(','));
  const palette = file.launch.colors.length ? file.launch.colors : colors.slice(0, file.bots.length + 1);
  if (disposed) return;
  const { game } = await shell.launch({ plan, entry, params, catalog, media, colors: [...palette],
    seed: file.seed, auto: file.auto }, undefined, file);
  if (disposed || !game.match.replay) return dispose();
  game.paused = false;
  requestAnimationFrame(frame);
  const progress = () => send('replay-state', { tick: game.time, end: file.end, paused: game.paused,
    failed: !document.getElementById('playbackError').hidden, ended: game.match.ended });
  progress();
  timer = setInterval(progress, 500);
}

window.addEventListener('message', event => {
  if (disposed || event.origin !== origin || event.source !== parent || parent === window || event.data?.instance !== instance) return;
  if (event.data.type === 'replay-dispose') return dispose();
  if (used || event.data.type !== 'replay-open' || !(event.data.bytes instanceof ArrayBuffer)) return;
  used = true;
  play(event.data.bytes).catch(() => { if (!disposed) send('replay-failed'); dispose(); });
});
window.addEventListener('pagehide', dispose, { once: true });
if (parent !== window) send('replay-ready');
