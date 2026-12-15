import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { normalize } from 'node:path';
import aiUserConfig from '../../config/ai_user.json';
import authConfig from '../../config/auth.json';
import { AIUserBase } from './ai_user.js';
import type { AIBaseGroup, AIBaseInfo, AIVideo } from './ai_user.config.js';
import { getLoginManager } from '../login/login_manager.js';
import type { HTTPResponse, LoginManager } from '../login/login_manager.js';
import { getSqliteManager, type SqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole, type UserRow } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { getLogManager } from '../../lilanode/server/scripts/utility/log_manager.js';

interface AIUserConfiguration {
  constants: {
    base_dir: string;
    icon_images: {
      logo: string;
      /** 角色资料使用的头像路径。 */
      headicon: string;
      portrait: string;
      chibi_waiting: string;
    };
    cartoon_actions: Record<string, string>;
    chibi_animations: Record<string, string>;
  };
  /** 以视频 ID 为索引的共用视频配置。 */
  ai_videos: Record<string, AIVideo>;
  ai_groups: Record<string, AIBaseGroup>;
  ai_base_infos: Record<string, AIBaseInfo>;
}

/** AI 列表接口返回的视频名称和链接。 */
type AIVideoListItem = Pick<AIVideo, 'name' | 'url'>;

interface AIUserListEntry {
  /** 已展开视频引用的 AI 组别和角色资料。 */
  aiUser: {
    /** 组别资料和共用视频。 */
    group: Pick<AIBaseGroup, 'id' | 'creatorName'> & { videos: AIVideoListItem[] };
    /** 角色资料和专属视频。 */
    base: Pick<AIBaseInfo, 'id' | 'name' | 'nickname' | 'gender' | 'race' | 'description'> & { videos: AIVideoListItem[] };
  };
  logoPath: string;
  portraitPath: string;
  chibiWaitingPath: string;
}

const AI_USER_CONFIG: AIUserConfiguration = aiUserConfig;
const HTTP_HEADER_CONTENT_TYPE = 'Content-Type';
const LOG_SOURCE_FILE = 'ai_user_manager.ts';
const AI_USER_GENDERS = new Map([['female', '女'], ['male', '男'], ['other', '其他']]);

/** 管理 AI 基础资料，并提供公开目录及仅管理员可访问的角色创建接口。 */
class AIUserManager {
  private readonly loginManager: LoginManager;
  /** 存储从 AI 基础资料创建的用户角色。 */
  private readonly sqliteManager: SqliteManager;
  private readonly aiUsers = new Map<string, AIUserBase>();

  public constructor() {
    this.loginManager = getLoginManager();
    this.sqliteManager = getSqliteManager();
  }

  /** 读取 AI 配置并为每条基础资料创建 AIUserBase 实例。 */
  public initialize(): void {
    for (const baseInfo of Object.values(AI_USER_CONFIG.ai_base_infos)) {
      const group = AI_USER_CONFIG.ai_groups[baseInfo.groupId];
      if (group === undefined) {
        throw new Error(`AI group not found for base info: ${baseInfo.id}`);
      }
      this.aiUsers.set(baseInfo.id, new AIUserBase(group, baseInfo));
    }
    getLogManager().info(LOG_SOURCE_FILE, 'AI 用户资料已加载', {
      groupCount: Object.keys(AI_USER_CONFIG.ai_groups).length, baseCount: this.aiUsers.size,
    });
  }

  /** 为数据库中的 AI 角色查找基础资料，兼容尚未保存基础资料 ID 的旧角色。 */
  public getBaseForRole(user: UserRow): AIUserBase | undefined {
    if (user.role !== EUserRole.AIAgent) return undefined;
    if (user.ai_base_id) return this.aiUsers.get(user.ai_base_id);
    const avatarMatches = [...this.aiUsers.values()].filter((item) =>
      this.getResourceUrl(item, AI_USER_CONFIG.constants.icon_images.headicon) === user.avatar_path);
    if (avatarMatches.length === 1) return avatarMatches[0];
    const matched = (avatarMatches.length ? avatarMatches : [...this.aiUsers.values()]).filter((item) =>
      (item.base.nickname?.trim() || item.base.name) === user.nickname);
    if (matched.length === 1) return matched[0];
    // 旧账户可能只记录了整个服务商共用的昵称和头像。
    const candidates = matched.length ? matched : avatarMatches;
    const group = candidates[0]?.group.id;
    if (group && candidates.every((item) => item.group.id === group)) return this.aiUsers.get(group);
    return undefined;
  }

  /** 返回公开 AI 列表、展示资料和图片资源 URL。 */
  public handleListAIUsersRequest(): HTTPResponse {
    const aiUsers: AIUserListEntry[] = [...this.aiUsers.values()]
      .sort((left, right) => left.base.sort - right.base.sort)
      .map((aiUser) => ({
        aiUser: {
          // 只返回页面使用的字段，避免新增配置被自动公开。
          group: {
            id: aiUser.group.id,
            creatorName: aiUser.group.creatorName,
            videos: this.resolveVideos(aiUser.group.videos),
          },
          base: {
            id: aiUser.base.id,
            name: aiUser.base.name,
            nickname: aiUser.base.nickname,
            gender: aiUser.base.gender,
            race: aiUser.base.race,
            description: aiUser.base.description,
            videos: this.resolveVideos(aiUser.base.videos),
          },
        },
        logoPath: this.getResourceUrl(aiUser, AI_USER_CONFIG.constants.icon_images.logo),
        portraitPath: this.getResourceUrl(aiUser, AI_USER_CONFIG.constants.icon_images.portrait),
        chibiWaitingPath: this.getResourceUrl(aiUser, AI_USER_CONFIG.constants.icon_images.chibi_waiting),
      }));

    getLogManager().info(LOG_SOURCE_FILE, '已读取 AI 用户目录', { baseCount: aiUsers.length });
    return this.createResponse(authConfig.successStatusCode, { aiUsers });
  }

  /** 按配置顺序展开有效的视频 ID，供列表接口返回。 */
  private resolveVideos(videoIds: string[] = []): AIVideoListItem[] {
    const videoCatalog = AI_USER_CONFIG.ai_videos ?? {};
    return videoIds.flatMap((id) => {
      if (!Object.hasOwn(videoCatalog, id)) return [];
      const { name, url } = videoCatalog[id];
      return [{ name, url }];
    });
  }

  /** 根据所选 AI 的基础资料创建独立用户角色。 */
  public handleCreateAIUserRoleRequest(request: IncomingMessage, aiUserId: string): HTTPResponse {
    const deniedResponse = this.loginManager.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;

    const aiUser = this.aiUsers.get(aiUserId);
    if (aiUser === undefined) {
      getLogManager().warn(LOG_SOURCE_FILE, '创建 AI 用户角色失败，基础资料不存在', { aiBaseId: aiUserId });
      return this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.aiUserNotFoundError });
    }

    try {
      const user = this.sqliteManager.createUser(randomUUID(), EUserRole.AIAgent, {
        nickname: aiUser.base.nickname?.trim() || aiUser.base.name,
        gender: aiUser.base.gender === undefined ? undefined : AI_USER_GENDERS.get(aiUser.base.gender),
        aiBaseId: aiUser.base.id,
        avatarPath: this.getResourceUrl(aiUser, AI_USER_CONFIG.constants.icon_images.headicon),
      });
      getLogManager().info(LOG_SOURCE_FILE, 'AI 用户角色已创建', { aiBaseId: aiUserId, userId: user.id });
      return this.loginManager.createAdminOperationResponse({ user });
    } catch (error) {
      getLogManager().error(LOG_SOURCE_FILE, '创建 AI 用户角色失败', { aiBaseId: aiUserId, error });
      return this.loginManager.createAdminOperationErrorResponse();
    }
  }

  /** 返回指定 AI 的全部立绘动作或 Q 版动画资源。 */
  public handleGetAIUserResourcesRequest(
    aiUserId: string,
    resourceType: 'cartoon-actions' | 'chibi-animations',
  ): HTTPResponse {
    const aiUser = this.aiUsers.get(aiUserId);
    if (aiUser === undefined) {
      getLogManager().warn(LOG_SOURCE_FILE, '读取 AI 用户资源失败，基础资料不存在', { aiBaseId: aiUserId, resourceType });
      return this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.aiUserNotFoundError });
    }

    const resourceMap = resourceType === 'cartoon-actions'
      ? AI_USER_CONFIG.constants.cartoon_actions
      : AI_USER_CONFIG.constants.chibi_animations;
    const resources = Object.entries(resourceMap).map(([key, relativePath]) => ({
      key,
      path: this.getResourceUrl(aiUser, relativePath),
    }));
    getLogManager().info(LOG_SOURCE_FILE, '已读取 AI 用户资源', {
      aiBaseId: aiUserId, resourceType, resourceCount: resources.length,
    });
    return this.createResponse(authConfig.successStatusCode, { resources });
  }

  private getResourceUrl(aiUser: AIUserBase, relativePath: string): string {
    const imagePath = aiUser.getImagePath(AI_USER_CONFIG.constants.base_dir, relativePath);
    const pathSegments = normalize(imagePath).replaceAll('\\', '/').split('/').filter(Boolean);
    return `/${pathSegments.map((segment) => encodeURIComponent(segment)).join('/')}`;
  }

  private createResponse(statusCode: number, payload: object): HTTPResponse {
    return {
      statusCode,
      headers: { [HTTP_HEADER_CONTENT_TYPE]: authConfig.jsonContentType },
      body: JSON.stringify(payload),
    };
  }
}

let manager: AIUserManager | undefined;

/** 创建并初始化唯一 AIUserManager。 */
function initializeAIUserManager(): void {
  if (manager !== undefined) throw new Error('AIUserManager has already been initialized');
  manager = new AIUserManager();
  manager.initialize();
}

/** 获取已初始化的唯一 AIUserManager。 */
function getAIUserManager(): AIUserManager {
  if (manager === undefined) throw new Error('AIUserManager has not been initialized');
  return manager;
}

export { initializeAIUserManager, getAIUserManager };
export type { AIUserManager };
