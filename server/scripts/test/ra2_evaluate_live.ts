import { randomUUID, randomInt } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import configuration from '../../config/agents/ra2.json' with { type: 'json' };
import runtime from '../../lilanode/server/config/agents/runtime.json' with { type: 'json' };
import { RA2_REPLAY_EXTENSION } from '../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { MAX_MATCH_SEED } from '../../resources/scripts/common/match_protocol.js';
import { hashSource } from '../features/agent_lab/agent_workspace.js';
import { RA2_SIMULATION_SCHEMA } from '../features/agent_lab/ra2_configuration.js';
import { RA2_SERVICE } from '../features/agent_lab/ra2_simulation.js';

const DEFAULT_MAPS = ['xmp11t2', 'xmp14t2', 'xtn01t2', 'xtn04t2', 'xmp31s2'];
const COUNTRIES = ['russians', 'americans'] as const;
const SEED_STEP = 113;
const DIRECTORY = fileURLToPath(new URL('../../../.bin/ra2_evaluations/', import.meta.url));

/** 仅在手动运行时连接本机服务，不启动本站或模型，不从数据库读取账号。 */
async function evaluate() {
  const { values } = parseArgs({ options: {
    bot: { type: 'string' }, maps: { type: 'string' }, seed: { type: 'string' }, parallel: { type: 'string', default: '1' },
  } });
  if (!values.bot) throw new Error('请提供 --bot 指向要验证的 Bot 文件');
  const path = resolve(values.bot);
  const file = await stat(path);
  if (!file.isFile() || !file.size || file.size > runtime.maxSourceBytes) throw new Error('Bot 文件大小无效');
  const source = await readFile(path, 'utf8');
  const settings = RA2_SIMULATION_SCHEMA.parse(configuration.simulation);
  const maps = values.maps?.split(',').map(id => id.trim()) ?? DEFAULT_MAPS;
  const seed = values.seed === undefined ? randomInt(MAX_MATCH_SEED + 1) : Number(values.seed);
  const parallel = Number(values.parallel);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > MAX_MATCH_SEED) throw new Error('种子必须是 uint32 整数');
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 4) throw new Error('并发局数必须为 1 到 4');
  if (maps.some(id => !id) || new Set(maps).size !== maps.length) throw new Error('地图 ID 不可留空或重复');
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  process.once('SIGINT', abort);
  try {
    const info = await RA2_SERVICE.availability(signal);
    if (!info.available) throw new Error(info.message);
    for (const id of maps) {
      if (!info.maps.some(m => m.id === id && m.players >= 2)) throw new Error('没有兼容地图 ' + id);
    }
    const plan = maps.flatMap((map, index) => COUNTRIES.map((country, position) => ({
      id: index * 2 + position + 1, map, seed: (seed + index * SEED_STEP) >>> 0, position, country,
    })));
    const out = join(DIRECTORY, randomUUID());
    await mkdir(out, { recursive: true });
    const manifest = { hash: hashSource(source), opponent: 'adaptive', maxTicks: settings.maxTicks, seed, plan };
    const save = (name: string, data: object) => writeFile(join(out, name), JSON.stringify(data, null, 2), { flag: 'wx' });
    await save('plan.json', manifest);
    console.log('评测目录', out);
    const pending = plan.slice();
    const results: { id: number; winnerTeam: number | null; reason: string; tick: number }[] = [];
    /** 每个种子成对使用，双方互换阵营和出生位。平局和程序故障都计入总局数。 */
    async function runPairMember() {
      for (let row; (row = pending.shift());) {
        signal.throwIfAborted();
        const { id, country, position, map, seed } = row;
        const seats = [
          { country, position, team: 1, source },
          { country: COUNTRIES[1 - position], position: 1 - position, team: 2, bot: 'adaptive' as const },
        ];
        const { summary, replay } = await RA2_SERVICE.play(settings, seats, map, seed, settings.maxTicks, signal);
        if (summary.roster.some((slot, i) => slot.team !== seats[i].team || slot.country !== seats[i].country || slot.position !== seats[i].position)) {
          throw new Error('服务端席位与测试计划不符');
        }
        const { recording, ...report } = replay;
        await writeFile(join(out, id + RA2_REPLAY_EXTENSION), recording, { flag: 'wx' });
        await save(id + '.json', report);
        const { winnerTeam, reason, tick } = summary;
        results.push({ id, winnerTeam, reason, tick });
        console.log('完成', id, map, country, tick, reason, winnerTeam === 1 ? '胜' : winnerTeam === 2 ? '负' : '平');
      }
    }
    const tasks = Array.from({ length: parallel }, runPairMember);
    try { await Promise.all(tasks); }
    catch (error) {
      controller.abort();
      await Promise.allSettled(tasks);
      throw error;
    }
    const count = (winner: number | null) => results.filter(item => item.winnerTeam === winner).length;
    const wins = count(1), losses = count(2), draws = count(null);
    await save('results.json', { ...manifest, wins, draws, losses, results: results.sort((a, b) => a.id - b.id) });
    console.log(wins + ' 胜 ' + draws + ' 平 ' + losses + ' 负，胜率 ' + (100 * wins / plan.length).toFixed(1) + '%');
  } finally { process.off('SIGINT', abort); }
}

void evaluate().catch(error => { console.error((error as Error).message); process.exitCode = 1; });
