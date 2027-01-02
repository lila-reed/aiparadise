import { arenaMetrics } from './competition_metrics.js';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { ArenaGame } from './arena_field.js';
import type { ArenaMatch } from './arena_match.js';

const compress = promisify(gzip);
const ASSETS = new URL('../../../resources/', import.meta.url);
// HTTPResponse 一次性返回正文。逐局压缩并设总上限，避免大赛事占满服务器内存。
const MAX_PACKED_BYTES = 96 * 1024 * 1024;
const assets = new Map<ArenaGame, Promise<Awaited<ReturnType<typeof buildViewer>>>>();

/** 入口固定为本站的只读回放界面，永不向构建器传递选手的源码或比赛输入。 */
async function buildViewer(game: ArenaGame) {
  const { build } = await import('esbuild');
  const text = (name: string) => readFile(new URL(name, ASSETS), 'utf8');
  const [template, theme, layout, profiles, metricsCss, output] = await Promise.all([
    text('html/agent_arena.html'), text('css/' + game + '.css'), text('css/agent_arena.css'), text('css/player_card.css'), text('css/competition_metrics.css'),
    build({
      entryPoints: [fileURLToPath(new URL('scripts/browser/arena/page.js', ASSETS))],
      bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', minify: true,
      legalComments: 'none', logLevel: 'silent',
    }),
  ]);
  const images: Record<string, string> = {};
  if (game === 'snake01') {
    const root = new URL('image/snake01/', ASSETS);
    for (const name of await readdir(root)) {
      if (!/^(?:floor|wall|bean|snake_body|snake_head)\d+\.png$/.test(name)) continue;
      images[name] = 'data:image/png;base64,' + (await readFile(new URL(name, root))).toString('base64');
    }
  }
  return {
    // 防止外部脚本、样式、图标随离线文件请求网络。
    template: template.replace(/<link\b[^>]*>|<script\b[^>]*>\s*<\/script>/gi, ''),
    script: output.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'),
    css: theme + '\n' + layout + '\n' + profiles + '\n' + metricsCss, images,
  };
}

/** 打包服务器已验证归属的成品、提交与原生录像。未保存的草稿、密钥和原始模型记录都不入包。 */
export async function arenaArchive(match: ArenaMatch, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const report = match.snapshot(false);
  if (report.status !== 'finished') throw new RangeError('请在整届完赛后下载复盘');
  const game = report.game;
  if (!assets.has(game)) {
    assets.set(game, buildViewer(game).catch(error => { assets.delete(game); throw error; }));
  }
  const { template, css, images, script } = (await assets.get(game))!;
  let size = Buffer.byteLength(JSON.stringify(report));
  const pack = async (text: string) => {
    signal.throwIfAborted();
    const value = (await compress(text, { level: 4 })).toString('base64');
    size += value.length;
    if (size > MAX_PACKED_BYTES) throw new RangeError('本届数据过大，请在线复盘或逐局下载');
    return value;
  };
  const replays: Record<string, string> = {};
  const sources: Record<string, string> = {};
  for (const clip of [...report.games, ...report.exhibitions, ...report.runs.flatMap(r => r.tests)]) {
    const body = await match.replay(clip.replayId);
    if (!body) throw new Error('缺少比赛录像');
    replays[clip.replayId] = await pack(body);
  }
  for (const run of report.runs) {
    if (run.status !== 'finished' || !run.hash) continue;
    const hashes = new Set([run.hash, ...run.actions.filter(a => a.type === 'submission').map(a => a.hash)]);
    for (const hash of hashes) {
      if (!hash || sources[hash]) continue;
      const bot = await match.source(run.id, hash);
      if (!bot) throw new Error('缺少已提交的 Bot');
      sources[hash] = await pack(bot.source);
    }
  }
  signal.throwIfAborted();
  const nonce = randomBytes(18).toString('base64');
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'";
  const metrics = await arenaMetrics(match);
  const data = JSON.stringify({ report, replays, sources, images, metrics }, (key, value) => key === 'histogram' ? undefined : value).replaceAll('<', '\\u003c');
  // 用回调插入 JSON，避免昵称、提示摘要中的 $& 等字符被 String.replace 展开。
  return template.replace('<head>', () => '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">')
    .replace('</head>', () => '<style>' + css + '</style></head>')
    .replace('</body>', () => '<script id="arena-copy" type="application/json">' + data + '</script>'
      + '<script nonce="' + nonce + '">' + script + '</script></body>');
}
