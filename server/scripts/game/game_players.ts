import { getSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';

/** 开局时为每个座位摘取的社交资料，不向模型提供用户编号、账号或其他 AI 的人格。 */
export interface PlayerProfile {
  /** 本局玩家标识。 */
  playerId: string;
  /** 显示昵称。 */
  nickname: string;
  /** 个人资料性别。 */
  gender: string;
  /** 站点角色。 */
  role: string;
  /** 个性签名。 */
  bio: string;
}

/** 本次请求使用的基础资料与当前玩法的人格。 */
export interface GameIdentity {
  /** AI 用户昵称。 */
  name: string;
  /** 个性签名。 */
  bio: string;
  /** 该玩法的人格和决策习惯。 */
  persona: string;
}

/** 仅读取同局玩家可公开的资料，名称留空时用座位号代替。 */
export function playerProfile(playerId: string, index: number, id?: number): PlayerProfile {
  const user = id ? getSqliteManager().findUserById(id) : undefined;
  return {
    playerId, nickname: user?.nickname || `${index + 1} 号${id ? '玩家' : ' Bot'}`,
    gender: user?.gender ?? '', role: user?.role ?? 'bot', bio: user?.bio ?? '',
  };
}
