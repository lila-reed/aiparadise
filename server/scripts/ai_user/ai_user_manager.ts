import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import aiUserConfig from '../../config/ai_user.json';
import authConfig from '../../config/auth.json';
import { AIUserBase, type AIBaseGroup, type AIBaseInfo, type AIVideo } from './ai_user.js';
import { getLoginManager } from '../login/login_manager.js';
import type { HTTPResponse } from '../login/login_manager.js';
import { getSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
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
const { base_dir: IMAGE_ROOT, icon_images: ICONS } = AI_USER_CONFIG.constants;
const HTTP_HEADER_CONTENT_TYPE = 'Content-Type';
const LOG_SOURCE_FILE = 'ai_user_manager.ts';
const AI_USER_GENDERS = new Map([['female', '女'], ['male', '男'], ['other', '其他']]);

/** 管理 AI 基础资料，并提供公开目录及仅管理员可访问的角色创建接口。 */
export class AIUserManager {
  private readonly loginManager = getLoginManager();
  /** 存储从 AI 基础资料创建的用户角色。 */
  private readonly sqliteManager = getSqliteManager();
  private readonly aiUsers = new Map<string, AIUserBase>();

  /** 读取 AI 配置并为每条基础资料创建 AIUserBase 实例。 */
  constructor() {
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
        logoPath: aiUser.resourceUrl(IMAGE_ROOT, ICONS.logo),
        portraitPath: aiUser.resourceUrl(IMAGE_ROOT, ICONS.portrait),
        chibiWaitingPath: aiUser.resourceUrl(IMAGE_ROOT, ICONS.chibi_waiting),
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
        avatarPath: aiUser.resourceUrl(IMAGE_ROOT, ICONS.headicon),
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
      path: aiUser.resourceUrl(IMAGE_ROOT, relativePath),
    }));
    getLogManager().info(LOG_SOURCE_FILE, '已读取 AI 用户资源', {
      aiBaseId: aiUserId, resourceType, resourceCount: resources.length,
    });
    return this.createResponse(authConfig.successStatusCode, { resources });
  }

  private createResponse(statusCode: number, payload: object): HTTPResponse {
    return {
      statusCode,
      headers: { [HTTP_HEADER_CONTENT_TYPE]: authConfig.jsonContentType },
      body: JSON.stringify(payload),
    };
  }
}
