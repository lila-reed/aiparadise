import { randomUUID } from 'node:crypto';
import { SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { TANK_GAME } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { AgentWorkspace } from './agent_workspace.js';
import { FILE_NOT_FOUND } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import type { GameAgentInput } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import type { MatchResult } from './simulation_worker.js';
import { RA2_GAME } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';

/** 目录由受信任的游戏 ID 选择，兼容已有 Snake01 归档。 */
const MATCH_DIRECTORIES = {
  [SNAKE01_MATCH.gameId]: 'snake01_matches',
  [TANK_GAME]: 'tank_matches',
  [RA2_GAME]: 'ra2_matches',
} as const;
export type CompetitionGame = keyof typeof MATCH_DIRECTORIES;
const MATCH_FILE = 'match.json';
const LATEST_FILE = 'latest_simulation.json';
const SIMULATION_FILE = 'simulation.json';
const MAX_MATCH_REPLAY_BYTES = 64 * 1024 * 1024;

/** 对局开始时固定的参赛者资料及模型参数。 */
interface MatchPlayer {
  /** 系统 AI 账号 ID。 */
  id: number;
  /** 参赛时的登录名。 */
  username: string;
  /** 参赛时的昵称。 */
  name: string;
  /** 参赛时的头像 URL。 */
  avatarPath: string | null;
  /** 该席位的独立 Agent 构建参数。 */
  input: GameAgentInput;
}

/** 比赛创建后保留的规则、发起人及参赛席位。 */
interface MatchRecord {
  /** 首次开赛复用编程前的抽签。独立重赛仍可另选种子。 */
  openingSeed?: number;
  /** 本地对战的启动策略，旧档仍可手动重赛。 */
  execution?: import('./competition_execution.js').ExecutionSettings;
  /** 比赛 ID。 */
  id: string;
  /** 发起者账号 ID。 */
  owner: number;
  /** 创建时间。 */
  createdAt: string;
  /** 游戏引擎使用的规则快照。 */
  rules: object;
  /** 模拟的终止回合。 */
  maxTurns: number;
  /** 开赛时选定的配置与模拟参数。旧比赛可能没有配置 ID。 */
  configuration?: {
    /** 开赛时使用的配置 ID。 */
    id: string;
    /** 开赛时配置的显示名称。 */
    name: string;
    /** 开赛时固定的评测和模拟环境。 */
    simulation: object;
  };
  /** 按报名顺序排列的席位。 */
  players: MatchPlayer[];
}

/** 一次模拟的提交记录，失败时也保留种子和原因。 */
type MatchSimulation = {
  /** 对局及录像 ID。 */
  id: string;
  /** 记录生成时间。 */
  createdAt: string;
  /** 可复现引擎随机过程的种子。 */
  seed: number;
  /** 上一次成功模拟。只串联同场提交，旧归档和首场均可缺省。 */
  previousId?: string;
  /** 长赛程中途可查阅已经完成的局，和上次完整战报分开标识。 */
  incomplete?: boolean;
} & ({ summary: MatchResult['summary']; error?: string } | { error: string; summary?: never });

/** 管理一场比赛的元数据、选手工作区及模拟产物。 */
class MatchArchive {
  private constructor(readonly record: MatchRecord, readonly workspace: AgentWorkspace) {}

  /** 创建统一的比赛目录和每个 Agent 的独立工作区。 */
  public static async create(game: CompetitionGame, record: MatchRecord, maxSourceBytes: number) {
    const workspace = await AgentWorkspace.open(MATCH_DIRECTORIES[game], record.id, maxSourceBytes, true);
    const agents = await Promise.all(record.players.map(({ input }) => workspace.openChild(input.id, true)));
    await workspace.writeMetadata(MATCH_FILE, record);
    return { archive: new MatchArchive(record, workspace), agents };
  }

  /** 读取已归档的比赛。 */
  public static async open(game: CompetitionGame, id: string, maxSourceBytes: number) {
    const workspace = await AgentWorkspace.open(MATCH_DIRECTORIES[game], id, maxSourceBytes);
    return new MatchArchive(await workspace.readMetadata<MatchRecord>(MATCH_FILE), workspace);
  }

  /** 返回比赛中指定席位的工作区。 */
  public openPlayer(runId: string) { return this.workspace.openChild(runId); }

  /** 在锁定本次模拟后重新核对最新进度，续赛只能沿用原目录和历史链。 */
  public async createSimulation(keepHistory = false, resumeId?: string) {
    const latest = keepHistory ? await this.readLatestSimulation() : null;
    const resume = resumeId && latest?.id === resumeId && latest.incomplete && latest.summary ? latest : undefined;
    if (resumeId && !resume) throw new Error('赛程已变更，请重新读取本场比赛');
    const previousId = resume ? resume.previousId : latest?.id;
    const id = resume?.id ?? randomUUID();
    const directory = await this.workspace.openChild(id, !resume);
    const createdAt = resume?.createdAt ?? new Date().toISOString();
    let progress = resume?.summary;
    /** 先保存场次索引，最后更新比赛页指向的记录。 */
    const persist = async (simulation: MatchSimulation) => {
      await directory.writeMetadata(SIMULATION_FILE, simulation);
      if (simulation.summary) await this.workspace.writeMetadata(LATEST_FILE, simulation);
      return simulation;
    };
    return {
      id,
      directory,
      resumed: resume?.summary && { workspace: directory, summary: resume.summary },
      /** 长赛程按局归档，避免把数十份原生录像拼成一个超大 JSON。 */
      saveGame: (gameId: string, replay: object) => directory.writeReplay(gameId, replay),
      checkpoint: async (seed: number, summary: MatchResult['summary']) => {
        progress = summary;
        await persist({ id, createdAt, seed, previousId, summary, incomplete: true });
      },
      finish: async (seed: number, result: MatchResult | Error) => {
        const metadata = { id, seed, createdAt, previousId };
        if (result instanceof Error) {
          return progress ? persist({ ...metadata, summary: progress, error: result.message, incomplete: true })
            : persist({ ...metadata, error: result.message });
        }
        await directory.writeReplay(id, result.replay);
        return persist({ ...metadata, summary: result.summary });
      },
    };
  }

  /** 返回最近成功的模拟，用于刷新页面后重新查看。 */
  public async readLatestSimulation(): Promise<MatchSimulation | null> {
    try { return await this.workspace.readMetadata<MatchSimulation>(LATEST_FILE); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === FILE_NOT_FOUND) return null;
      throw error;
    }
  }

  /** 读取比赛目录内的原格式录像。 */
  public async readReplay(id: string): Promise<string> {
    const directory = await this.workspace.openChild(id);
    return directory.readReplay(id, MAX_MATCH_REPLAY_BYTES);
  }

  /** 按历史链读取单次成绩，避免重赛时把所有旧成绩复制进新文件。 */
  public async readSimulation(id: string) {
    const directory = await this.workspace.openChild(id);
    return directory.readMetadata<MatchSimulation>(SIMULATION_FILE);
  }

  /** 先检查模拟记录中的场次归属，禁止用选手目录或其他赛程的 ID 替换。 */
  public async openGame(id: string, replayId: string) {
    const simulation = await this.readSimulation(id);
    const games = simulation.summary?.games;
    if (!Array.isArray(games) || !games.some(game => game.replayId === replayId)) return null;
    return this.workspace.openChild(id);
  }
}

export { MatchArchive };
export type { MatchRecord };
