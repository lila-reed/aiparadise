import { randomUUID } from 'node:crypto';
import { SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { TANK_GAME } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { AgentWorkspace } from './agent_workspace.js';
import { FILE_NOT_FOUND } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import type { GameAgentInput } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import type { MatchResult } from './simulation_worker.js';

/** 目录由受信任的游戏 ID 选择，兼容已有 Snake01 归档。 */
const MATCH_DIRECTORIES = {
  [SNAKE01_MATCH.gameId]: 'snake01_matches',
  [TANK_GAME]: 'tank_matches',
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
} & ({ summary: MatchResult['summary']; error?: never } | { error: string; summary?: never });

/** 管理一场比赛的元数据、选手工作区及模拟产物。 */
class MatchArchive {
  private constructor(readonly record: MatchRecord, private readonly workspace: AgentWorkspace) {}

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

  /** 创建单独的模拟子目录，失败和成功均可追溯。 */
  public async createSimulation(keepHistory = false) {
    const previousId = keepHistory ? (await this.readLatestSimulation())?.id : undefined;
    const id = randomUUID();
    const directory = await this.workspace.openChild(id, true);
    return {
      id,
      finish: async (seed: number, result: MatchResult | Error) => {
        const metadata = { id, seed, createdAt: new Date().toISOString(), previousId };
        const simulation: MatchSimulation = result instanceof Error
          ? { ...metadata, error: result.message }
          : { ...metadata, summary: result.summary };
        if (!(result instanceof Error)) await directory.writeReplay(id, result.replay);
        await directory.writeMetadata(SIMULATION_FILE, simulation);
        if (simulation.summary) await this.workspace.writeMetadata(LATEST_FILE, simulation);
        return simulation;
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
}

export { MatchArchive };
export type { MatchRecord };
