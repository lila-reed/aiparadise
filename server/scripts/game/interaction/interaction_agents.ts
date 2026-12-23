import { randomUUID } from 'node:crypto';
import { runAgentTask } from '../../../lilanode/server/scripts/agent_tools/common/tasks.js';
import type { AgentManager, RegisteredModelProfile } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole, type UserRow } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import { readGameProfiles, type GameRuntime } from '../../login/game_profiles.js';
import { INTERACTION_MODE } from '../../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import type { InteractionMode } from './interaction_match.js';
import { buildInteractionPrompt, parseInteractionDecision, type InteractionView, type PlayerProfile } from './interaction_prompt.js';

/** 对房间开放的 AI 账号信息，无模型路由、密钥和人格。 */
function publicPlayer(user: UserRow) {
  return { id: user.id, name: user.nickname || user.username, avatarPath: user.avatar_path };
}

/** 按座位绑定账号，使用已登记的模型连接生成一次游戏操作。 */
export class InteractionAgents {
  constructor(private readonly manager: Pick<AgentManager, 'candidates' | 'createRuntime'>) {}

  /** 自动选择遵守账号的模型顺序，同一条记录兼容两个 SDK 时优先 Mastra。 */
  private connections(aiUserId: number, preferred: GameRuntime): RegisteredModelProfile[] {
    const runtimes = preferred === 'auto' ? ['mastra', 'codex'] as const : [preferred];
    const options = runtimes.map(runtime => this.manager.candidates(aiUserId, runtime)
      .map(({ provider, model, keyId }) => ({ aiUserId, runtime, provider, model, keyId })));
    if (options.length === 1) return options[0];
    return getSqliteManager().models.listRoutes(aiUserId).flatMap(route => {
      for (const candidates of options) {
        const matches = candidates.filter(item => item.provider === route.provider && item.model === route.model);
        if (matches.length) return matches;
      }
      return [];
    });
  }

  /** 仅向登录用户提供能参与每种玩法的角色选项。 */
  list() {
    return getSqliteManager().listUsers().filter(user => user.role === EUserRole.AIAgent).map(user => {
      const profiles = readGameProfiles(user.id);
      // 列表只需判断兼容性，不必为每种玩法重新展开并合并所有密钥。
      const mastra = this.manager.candidates(user.id, 'mastra').length > 0;
      const codex = this.manager.candidates(user.id, 'codex').length > 0;
      const available = { mastra, codex, auto: mastra || codex };
      const modes = Object.values(INTERACTION_MODE).filter(mode => available[profiles[mode].runtime]);
      return { ...publicPlayer(user), modes };
    });
  }

  /** 建房、换座和开局均从数据库重新校验，不能用普通账号或无兼容模型的角色入座。 */
  requirePlayer(id: number, mode: InteractionMode) {
    const user = getSqliteManager().findUserById(id);
    if (user?.role !== EUserRole.AIAgent || !this.connections(id, readGameProfiles(id)[mode].runtime).length) {
      throw new Error('AI 用户已失效或没有适用于此玩法的模型连接，请刷新列表后重新选择。');
    }
    return publicPlayer(user);
  }

  /** 每次只给模型当前座位的视图，独立会话不保存跨座位、跨局的私有信息。 */
  async decide(id: number, mode: InteractionMode, view: InteractionView, signal: AbortSignal, profiles: readonly PlayerProfile[] = []) {
    signal.throwIfAborted();
    if (!view.self?.request) throw new Error('当前没有需要响应的游戏操作。');
    const user = getSqliteManager().findUserById(id);
    if (user?.role !== EUserRole.AIAgent) throw new Error('AI 用户已失效。');
    const { runtime, persona } = readGameProfiles(id)[mode];
    const name = user.nickname || user.username;
    const { instructions, prompt } = buildInteractionPrompt(view, { name, bio: user.bio, persona }, profiles);
    for (const profile of this.connections(id, runtime)) {
      signal.throwIfAborted();
      try {
        // 由运行时在使用前复核路由和密钥。生成失败时依次尝试下一把密钥或下一个模型。
        const agent = await this.manager.createRuntime(profile).createSession({
          id: randomUUID(), name, instructions, maxSteps: 1,
        });
        signal.throwIfAborted();
        const text = await runAgentTask(agent, prompt, { abortSignal: signal });
        signal.throwIfAborted();
        return parseInteractionDecision(view, text);
      } catch {
        // 模型输出、上游错误和连接信息不得进入房间消息或回放。
        signal.throwIfAborted();
      }
    }
    throw new Error('AI 用户本次未返回有效操作。');
  }
}
