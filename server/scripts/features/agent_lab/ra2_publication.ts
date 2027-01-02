import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { RA2_FORMATS, RA2_SERIES } from '../../../resources/scripts/common/games/ra2/ra2_tournament.js';
import { hashSource, isArtifactId } from './agent_workspace.js';
import type { MatchArchive } from './match_archive.js';
import type { Ra2Revision } from './ra2_program.js';
import { ra2RulesFor } from './ra2_configuration.js';
import { cupSource, versionId } from './ra2_cup_field.js';
import type { Ra2CupMatch } from './ra2_cup_match.js';
import { ra2PackageRoot, type Ra2Service } from './ra2_simulation.js';
import { ra2WebOrigins } from './ra2_admin.mjs';

const PACKAGE = '@ra2remake/aiparadise-connector';
const OWNER = 'ap:connector';
const PUBLIC_ROOT = fileURLToPath(new URL('../../../resources/', import.meta.url));
const STAGES = { L1: '第一轮', L2: '第二轮', G1: 'G1', G2: 'G2', G3: 'G3', F: '决赛' };
const LABEL_LIMIT = 96;
export const PUBLICATION = z.strictObject({ runId: z.string().refine(isArtifactId), publish: z.boolean() });

interface Submission {
  key: string;
  author: { username: string; nickname: string };
  label: string;
  source: string;
}
interface Catalog {
  publish(input: Submission): Promise<unknown>;
  revoke(key: string): Promise<boolean>;
  list(): Promise<{ key: string; bot: { label: string; version: string } }[]>;
}
interface Version extends Omit<Submission, 'source'> {
  runId: string;
  hash: string;
  read: () => Promise<string>;
}

/** 仅探测管理员安装的本机 npm 包。缺少可选包不影响任何比赛、录像或实验台初始化。 */
export async function ra2Connector(): Promise<{ message: string; catalog?: Catalog }> {
  let path: string | undefined;
  for (const load of [createRequire(join(ra2PackageRoot(), 'package.json')), createRequire(import.meta.url)]) {
    try { path = load.resolve(PACKAGE); break; } catch { /* 继续探测隔离安装 */ }
  }
  if (!path) return { message: '未安装比赛 Bot 扩展包 ' + PACKAGE };
  const directory = process.env.AIPARADISE_BOT_DIR;
  if (!directory || !isAbsolute(directory)) return { message: '请为两端配置同一个私有 AIPARADISE_BOT_DIR 绝对路径' };
  const rel = relative(PUBLIC_ROOT, directory);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) return { message: '比赛 Bot 目录不能放在网站静态资源中' };
  try {
    const connector = await import(pathToFileURL(path).href);
    if (connector.MOD_ID !== OWNER) throw new Error();
    const catalog: Catalog = connector.createCatalog(directory);
    if (![catalog.list, catalog.publish, catalog.revoke].every(method => typeof method === 'function')) throw new Error();
    return { catalog, message: '比赛 Bot 扩展已安装' };
  } catch { return { message: '比赛 Bot 扩展加载失败，请检查安装版本' }; }
}

/** npm 包是否可供发布、对战服是否加载提供者、身份及观战能力各自独立。 */
export async function ra2ServiceStatus(service: Ra2Service, signal: AbortSignal) {
  const [status, connector] = await Promise.all([service.availability(signal), ra2Connector()]);
  const extensions = status.extensions?.version === 1 ? status.extensions : undefined;
  const identities = Boolean(extensions?.identities && process.env.RA2_ADMIN_KEY?.trim());
  return {
    ...status, identities,
    spectator: Boolean(identities && extensions?.spectator === '/embed/spectator' && ra2WebOrigins()),
    connector: {
      available: Boolean(connector.catalog),
      online: Boolean(connector.catalog && extensions?.provider === OWNER),
      message: connector.message,
    },
  };
}

type Entrant = { username: string; name: string };
const nickname = (player: Entrant) => player.name.trim() || player.username;

/** 同一投稿在不同比赛或不同轮次上场也可单独撤回。展示名始终取参赛时的身份快照。 */
function version(record: { id: string; owner: number; createdAt: string }, title: string,
  players: Entrant[], player: Entrant, runId: string, hash: string, read: Version['read']): Version {
  const author = { username: player.username, nickname: nickname(player) };
  const key = hashSource(JSON.stringify([record.owner, record.id, runId, author.username, hash]));
  const date = new Date(record.createdAt).toISOString().slice(0, 10);
  const suffix = ' · ' + title + ' · ' + date + ' #' + record.id.slice(0, 8);
  const duplicate = players.some(other => other.username !== author.username && nickname(other) === author.nickname);
  const tag = duplicate ? '（' + author.username + '）' : '';
  const disambiguator = tag.length + suffix.length < LABEL_LIMIT - 1 ? tag : '（选手 ' + (players.indexOf(player) + 1) + '）';
  const label = author.nickname.slice(0, LABEL_LIMIT - suffix.length - disambiguator.length).toWellFormed() + disambiguator + suffix;
  return { runId, hash, key, author, label, read };
}

/** 常规赛只接受本场已完成的交卷，重赛仍使用同一份快照。 */
export function matchVersions(archive: MatchArchive, submitted: (runId: string) => string | undefined, revisions: Ra2Revision[] = []) {
  const { record } = archive;
  const rules = ra2RulesFor(record.rules, record.players.length);
  const title = rules.stages ? rules.stages.length + ' 阶段赛' : RA2_FORMATS[rules.format].name + RA2_SERIES[rules.series];
  const opening = record.players.flatMap(player => {
    const id = player.input.id, hash = submitted(id);
    if (!hash) return [];
    return [version(record, title, record.players, player, id, hash, async () => (await archive.openPlayer(id)).readFinal(hash))];
  });
  return opening.concat(revisions.flatMap(run => {
    const player = record.players[run.player], hash = submitted(run.id);
    if (!player || !hash || run.hash !== hash || run.status !== 'finished') return [];
    return [version(record, title + ' 第' + run.after + '局后', record.players, player, run.id, hash,
      async () => (await archive.openPlayer(run.id)).readFinal(hash))];
  }));
}

/** 只列已上场的杯赛版本，过滤练习、失败尝试、未出场的稿件与内置 Bot。 */
export function cupVersions(cup: Ra2CupMatch) {
  const { record } = cup;
  return record.runs.flatMap(run => {
    const player = record.entrants[run.team];
    if (!player || run.status !== 'finished' || !run.hash || !record.games.some(g =>
      g.stage === run.stage && g.versions[g.teams.indexOf(run.team)] === versionId(run))) return [];
    return [version(record, '组队杯赛 ' + STAGES[run.stage], record.entrants, player, run.id, run.hash, () => cupSource(cup.root, run))];
  });
}

/** 读写均只暴露本场显示信息，浏览器无法提供任意源码、发布主键、作者或控制器 ID。 */
export async function publications(versions: Version[], action?: z.infer<typeof PUBLICATION>) {
  const { catalog, message } = await ra2Connector();
  if (!catalog) return { available: false, message, items: [] };
  const items = new Map((await catalog.list()).map(item => [item.key, item.bot]));
  if (action) {
    const selected = versions.find(v => v.runId === action.runId);
    if (!selected) return { available: true, error: '找不到这份正式交卷', items: [] };
    const { key, hash, label, author, read } = selected;
    if (action.publish) {
      const source = await read();
      if (hashSource(source) !== hash) throw new Error('交卷校验失败');
      const previous = items.get(key);
      if (previous && (previous.version !== hash || previous.label !== label)) throw new Error('发布版本冲突');
      if (!previous) await catalog.publish({ key, author, label, source });
      items.set(key, { label, version: hash });
    } else {
      await catalog.revoke(key);
      items.delete(key);
    }
  }
  return { available: true, message, items: versions.map(({ key, label, runId, hash }) => ({
    runId, label, published: items.get(key)?.version === hash,
  })) };
}
