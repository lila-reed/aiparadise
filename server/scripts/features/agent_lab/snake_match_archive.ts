import { randomUUID } from 'node:crypto';
import type { SnakeRules } from '../../../resources/scripts/common/games/snake01/snake_rules.js';
import { AgentWorkspace } from './agent_workspace.js';
import { FILE_NOT_FOUND } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import type { GameAgentInput } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import type { SnakeSimulation } from './snake_configuration.js';
import type { MatchResult } from './snake_simulation.js';

const MATCH_DIRECTORY = 'snake01_matches';
const MATCH_FILE = 'match.json';
const LATEST_FILE = 'latest_simulation.json';
const SIMULATION_FILE = 'simulation.json';
const MAX_MATCH_REPLAY_BYTES = 64 * 1024 * 1024;

/** 对局开始时固定的参赛者资料及模型参数。 */
interface SnakeMatchPlayer {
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
interface SnakeMatchRecord {
  /** 比赛 ID。 */
  id: string;
  /** 发起者账号 ID。 */
  owner: number;
  /** 创建时间。 */
  createdAt: string;
  /** 游戏引擎使用的规则快照。 */
  rules: SnakeRules;
  /** 模拟的终止回合。 */
  maxTurns: number;
  /** 开赛时选定的配置与模拟参数。旧比赛可能没有配置 ID。 */
  configuration?: {
    /** 开赛时使用的配置 ID。 */
    id: string;
    /** 开赛时配置的显示名称。 */
    name: string;
    /** 开赛时固定的评测和模拟环境。 */
    simulation: SnakeSimulation;
  };
  /** 按报名顺序排列的席位。 */
  players: SnakeMatchPlayer[];
}

/** 一次模拟的提交记录，失败时也保留种子和原因。 */
type SnakeMatchSimulation = {
  /** 对局及录像 ID。 */
  id: string;
  /** 记录生成时间。 */
  createdAt: string;
  /** 可复现引擎随机过程的种子。 */
  seed: number;
} & ({ summary: MatchResult['summary']; error?: never } | { error: string; summary?: never });

/** 管理一场比赛的元数据、选手工作区及模拟产物。 */
class SnakeMatchArchive {
  private constructor(readonly record: SnakeMatchRecord, private readonly workspace: AgentWorkspace) {}

  /** 创建统一的比赛目录和每个 Agent 的独立工作区。 */
  public static async create(record: SnakeMatchRecord, maxSourceBytes: number) {
    const workspace = await AgentWorkspace.open(MATCH_DIRECTORY, record.id, maxSourceBytes, true);
    const agents = await Promise.all(record.players.map(({ input }) => workspace.openChild(input.id, true)));
    await workspace.writeMetadata(MATCH_FILE, record);
    return { archive: new SnakeMatchArchive(record, workspace), agents };
  }

  /** 读取已归档的比赛。 */
  public static async open(id: string, maxSourceBytes: number) {
    const workspace = await AgentWorkspace.open(MATCH_DIRECTORY, id, maxSourceBytes);
    return new SnakeMatchArchive(await workspace.readMetadata<SnakeMatchRecord>(MATCH_FILE), workspace);
  }

  /** 返回比赛中指定席位的工作区。 */
  public openPlayer(runId: string) { return this.workspace.openChild(runId); }

  /** 创建单独的模拟子目录，失败和成功均可追溯。 */
  public async createSimulation() {
    const id = randomUUID();
    const directory = await this.workspace.openChild(id, true);
    return {
      id,
      finish: async (seed: number, result: MatchResult | Error) => {
        const metadata = { id, seed, createdAt: new Date().toISOString() };
        const simulation: SnakeMatchSimulation = result instanceof Error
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
  public async readLatestSimulation(): Promise<SnakeMatchSimulation | null> {
    try { return await this.workspace.readMetadata<SnakeMatchSimulation>(LATEST_FILE); }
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
}

export { SnakeMatchArchive };
export type { SnakeMatchRecord };
