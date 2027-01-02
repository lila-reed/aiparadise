import type { HTTPResponse } from '../../lilanode/server/scripts/contracts/http_response.js';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import { MAX_REPLAY_PLAYERS } from '../../resources/scripts/common/match_protocol.js';
import { EUserRole, UserRow, LoginSessionRow } from '../../lilanode/server/scripts/sqlite/user.data.js'
import { getSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import type { SqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { getLogManager } from '../../lilanode/server/scripts/utility/log_manager.js';
import { getUploadManager } from '../utility/upload_manager.js';
import { isValidGameProfiles, readGameProfiles, saveAIProfile } from './game_profiles.js';
import authConfig from '../../config/auth.json';
import { experienceUrl, saveExperienceUrl, validExperienceUrl } from '../utility/ra2_portal.js';
import { savePortalOverrides, type PortalAccessGroup } from './portal_access.js';

/** 登录请求 JSON 的数据结构。 */
interface LoginRequestBody {
  /** 管理员按入口标识提交的普通用户权限变更。 */
  overrides?: unknown;
  /** 管理员设置的游戏体验地址。 */
  url?: unknown;
  username?: unknown;
  /** 登录、注册或删除账户时提交的密码。 */
  password?: unknown;
  /** 修改密码时提交的当前密码。 */
  currentPassword?: unknown;
  /** 要设置的新密码。 */
  newPassword?: unknown;
  /** 注册或修改密码时的确认值。 */
  confirmPassword?: unknown;
  /** 管理员选择的用户类型。 */
  role?: unknown;
  usernames?: unknown;
  nickname?: unknown;
  gender?: unknown;
  bio?: unknown;
  gameProfiles?: unknown;
}

/** 用户可编辑的文本资料。 */
interface UserProfileFields {
  /** 显示昵称。 */
  nickname: string;
  /** 资料页显示的性别。 */
  gender: string;
  /** 资料页显示的个性签名。 */
  bio: string;
}

/** 用于登录 Cookie 的验证结果。 */
interface LoginValidationResult {
  valid: boolean;
  userId?: number;
  username?: string;
  role?: EUserRole;
  nickname?: string;
  gender?: string;
  bio?: string;
  avatarPath?: string | null;
}

const REQUIRE = createRequire(import.meta.url);
const MD5 = REQUIRE('md5') as (password: string) => string;
const DEFAULT_PASSWORD_HASH = MD5(authConfig.defaultPassword);

const SESSION_COOKIE_HEADER = 'Set-Cookie';
const CONTENT_TYPE_HEADER = 'Content-Type';
const AUTHORIZATION_HEADER = 'authorization';
const BEARER_TOKEN_PREFIX = 'Bearer ';
const CLEAR_SESSION_COOKIE_HEADERS = {
  [CONTENT_TYPE_HEADER]: authConfig.jsonContentType,
  [SESSION_COOKIE_HEADER]: `${authConfig.tokenCookieName}=; ${authConfig.cookieAttributes}; Max-Age=0`,
};
const REPLAY_PROFILE_HEADERS = { [CONTENT_TYPE_HEADER]: authConfig.jsonContentType, 'Cache-Control': 'no-store' };
const LOG_SOURCE_FILE = 'login_manager.ts';

/** 处理登录 HTTP 请求并通过注入的数据库访问登录数据。 */
class LoginManager {
  private readonly sqliteManager: SqliteManager;
  private readonly uploadManager: ReturnType<typeof getUploadManager>;

  /** 接收由服务器创建的 SQLite 访问实例。 */
  public constructor() {
    this.sqliteManager = getSqliteManager();
    this.uploadManager = getUploadManager();
  }

  /** 初始化登录会话表和配置中的初始管理员。 */
  public initialize(): void {
    this.sqliteManager.initializeLoginSessions();
    this.ensureConfiguredSuperAdministrators();
    getLogManager().info(LOG_SOURCE_FILE, '登录管理器已就绪');
  }

  /** 创建配置中缺失的超级管理员账户；已有账户的角色和密码保持原样。 */
  public ensureConfiguredSuperAdministrators(): void {
    for (const administrator of authConfig.superAdministrators) {
      const username = typeof administrator?.username === 'string' ? administrator.username.trim() : '';
      if (!username) throw new Error('auth.json 中的超级管理员用户名不能为空');
      if (this.sqliteManager.findUser(username) !== undefined) continue;
      if (!this.isValidPassword(administrator.password)) {
        throw new Error('auth.json 中的新超级管理员需要有效的非空密码');
      }
      this.sqliteManager.createUserWithPassword(
        username,
        EUserRole.SuperAdministrator,
        MD5(administrator.password),
      );
    }
  }

  /** 使用用户名和密码验证现有用户，并创建登录会话。 */
  public handleLoginRequest(request: IncomingMessage): Promise<HTTPResponse> {
    return this.signIn(request, false);
  }

  /** 使用现有超级管理员凭据登录管理界面。 */
  public handleManagerLoginRequest(request: IncomingMessage): Promise<HTTPResponse> {
    return this.signIn(request, true);
  }

  /** 校验登录凭据，清理过期会话并签发新的 Cookie。 */
  private async signIn(request: IncomingMessage, managerLogin: boolean): Promise<HTTPResponse> {
    let body: LoginRequestBody;
    try {
      body = await this.readRequestBody(request);
    } catch (error) {
      getLogManager().warn(LOG_SOURCE_FILE, '登录请求体无效或读取失败', { managerLogin });
      const message = error instanceof Error ? error.message : authConfig.invalidRequestBodyError;
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: message });
    }
    if (typeof body.username !== 'string' || !body.username.trim()) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidUsernameError });
    }
    if (!this.isValidPassword(body.password)) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidPasswordError });
    }

    try {
      const user = this.sqliteManager.findUser(body.username.trim());
      if (managerLogin && user?.role !== EUserRole.SuperAdministrator) {
        return this.createResponse(authConfig.forbiddenStatusCode, { error: authConfig.permissionDeniedError });
      }
      if (user === undefined) {
        return this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.userNotFoundError });
      }
      if (user.role === EUserRole.AIAgent) {
        return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidAIUserNameError });
      }
      if (user.role === EUserRole.Bot) {
        return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidBotUserNameError });
      }
      if (!this.verifyPassword(user.id, user.role, body.password)) {
        return this.createResponse(authConfig.forbiddenStatusCode, { error: authConfig.incorrectPasswordError });
      }

      const currentTime = Date.now();
      let expiredSessionCount = 0;
      for (const session of this.sqliteManager.findUserLoginSessions(user.id)) {
        if (this.isSessionExpired(session.last_access_at ?? session.created_at, currentTime)) {
          this.sqliteManager.deleteLoginSession(session.id);
          expiredSessionCount += 1;
        }
      }
      const sessionId = randomUUID();
      this.sqliteManager.createLoginSession(sessionId, user.id);
      const headers = {
        [CONTENT_TYPE_HEADER]: authConfig.jsonContentType,
        [SESSION_COOKIE_HEADER]: this.createSessionCookie(sessionId),
      };
      getLogManager().info(LOG_SOURCE_FILE, '用户登录成功', { userId: user.id, role: user.role, managerLogin, expiredSessionCount });
      const payload = { userId: user.id, username: user.username };
      return this.createResponse(authConfig.successStatusCode, managerLogin ? { ...payload, role: user.role } : payload, headers);
    } catch (error) {
      getLogManager().error(LOG_SOURCE_FILE, '创建登录会话失败', { error, managerLogin });
      return this.createResponse(authConfig.serverErrorStatusCode, { error: authConfig.loginFailedError });
    }
  }

  /** 验证请求是否由超级管理员身份的有效 Token 发起。 */
  public authorizeAdminRequest(request: IncomingMessage): HTTPResponse | undefined {
    const expiredResponse = this.filterRequest(request);
    if (expiredResponse !== undefined) {
      getLogManager().warn(LOG_SOURCE_FILE, '管理员权限校验失败，会话无效或已过期');
      return expiredResponse;
    }
    const sessionId = this.getSessionId(request);
    const session = sessionId === undefined ? undefined : this.sqliteManager.findLoginSession(sessionId);
    if (session?.role !== EUserRole.SuperAdministrator) {
      getLogManager().warn(LOG_SOURCE_FILE, '管理员权限校验失败', { userId: session?.user_id, role: session?.role });
      return this.createResponse(authConfig.forbiddenStatusCode, { error: authConfig.permissionDeniedError });
    }
    getLogManager().info(LOG_SOURCE_FILE, '管理员权限校验通过', { adminUserId: session.user_id });
    return undefined;
  }

  /** 获取当前 Token 对应的用户资料。 */
  public handleGetProfileRequest(request: IncomingMessage): HTTPResponse {
    const sessionId = this.getSessionId(request);
    const expiredResponse = this.filterRequest(request);
    if (expiredResponse !== undefined) return expiredResponse;
    if (sessionId === undefined) return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    const session = this.sqliteManager.findLoginSession(sessionId);
    const user = session === undefined ? undefined : this.sqliteManager.findUserById(session.user_id);
    return user === undefined
      ? this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError })
      : this.createResponse(authConfig.successStatusCode, { user });
  }

  /** 注册普通用户，不创建登录会话。 */
  public async handleRegisterRequest(request: IncomingMessage): Promise<HTTPResponse> {
    let body: LoginRequestBody;
    try { body = await this.readRequestBody(request); }
    catch { return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRequestBodyError }); }
    if (typeof body.username !== 'string' || !body.username.trim()) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidUsernameError });
    }
    if (!this.isValidPassword(body.password)) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidPasswordError });
    }
    if (body.confirmPassword !== body.password) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.passwordMismatchError });
    }
    try {
      const user = this.sqliteManager.createUserWithPassword(body.username.trim(), EUserRole.OrdinaryUser, MD5(body.password));
      if (user === undefined) return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.duplicateUsernameError });
      return this.createResponse(authConfig.successStatusCode, { userId: user.id, username: user.username });
    } catch (error) {
      getLogManager().error(LOG_SOURCE_FILE, '注册用户失败', { error });
      return this.createResponse(authConfig.serverErrorStatusCode, { error: authConfig.registerFailedError });
    }
  }

  /** 修改当前用户密码并保留发起请求的会话。 */
  public async handleChangePasswordRequest(request: IncomingMessage): Promise<HTTPResponse> {
    const initialSession = this.getAuthenticatedUser(request);
    if (!initialSession) return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    let body: LoginRequestBody;
    try { body = await this.readRequestBody(request); }
    catch { return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRequestBodyError }); }
    if (!this.isValidPassword(body.currentPassword) || !this.isValidPassword(body.newPassword)) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidPasswordError });
    }
    if (body.confirmPassword !== body.newPassword) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.passwordMismatchError });
    }
    const currentSession = this.getAuthenticatedUser(request);
    if (!currentSession || currentSession.user_id !== initialSession.user_id) {
      return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    }
    if (!this.verifyPassword(currentSession.user_id, currentSession.role, body.currentPassword)) {
      return this.createResponse(authConfig.forbiddenStatusCode, { error: authConfig.invalidCurrentPasswordError });
    }
    if (!this.sqliteManager.updateUserPassword(currentSession.user_id, MD5(body.newPassword), currentSession.id)) {
      return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    }
    return this.createResponse(authConfig.successStatusCode, { success: true });
  }

  /** 删除当前用户并清除当前浏览器的会话 Cookie。 */
  public async handleDeleteAccountRequest(request: IncomingMessage): Promise<HTTPResponse> {
    const initialSession = this.getAuthenticatedUser(request);
    if (!initialSession) return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    let body: LoginRequestBody;
    try { body = await this.readRequestBody(request); }
    catch { return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRequestBodyError }); }
    if (!this.isValidPassword(body.password)) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidPasswordError });
    }
    const currentSession = this.getAuthenticatedUser(request);
    if (!currentSession || currentSession.user_id !== initialSession.user_id) {
      return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    }
    if (!this.verifyPassword(currentSession.user_id, currentSession.role, body.password)) {
      return this.createResponse(authConfig.forbiddenStatusCode, { error: authConfig.invalidCurrentPasswordError });
    }
    this.sqliteManager.deleteUser(currentSession.user_id);
    if (currentSession.avatar_path !== null) await this.discardAvatar(currentSession.avatar_path);
    return this.createResponse(authConfig.successStatusCode, { success: true }, CLEAR_SESSION_COOKIE_HEADERS);
  }

  /** 超级管理员更新任意目标用户角色。 */
  public async handleUpdateUserRoleRequest(request: IncomingMessage, userId: number): Promise<HTTPResponse> {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse) return deniedResponse;
    let body: LoginRequestBody;
    try { body = await this.readRequestBody(request); }
    catch { return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRoleError }); }
    const role = Object.values(EUserRole).find((value) => value === body.role);
    if (role === undefined) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRoleError });
    }
    const currentDeniedResponse = this.authorizeAdminRequest(request);
    if (currentDeniedResponse) return currentDeniedResponse;
    if (!this.sqliteManager.updateUserRole(userId, role)) {
      return this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.userNotFoundError });
    }
    return this.createResponse(authConfig.successStatusCode, { success: true });
  }

  /** 超级管理员将目标用户密码重置为配置默认值，并撤销其会话。 */
  public handleResetUserPasswordRequest(request: IncomingMessage, userId: number): HTTPResponse {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse) return deniedResponse;
    if (!this.sqliteManager.updateUserPassword(userId, DEFAULT_PASSWORD_HASH)) {
      return this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.userNotFoundError });
    }
    return this.createResponse(authConfig.successStatusCode, { success: true });
  }

  /** 只查询回放所需的 AI 用户及当前登录用户昵称。 */
  public async handleReplayNicknamesRequest(request: IncomingMessage): Promise<HTTPResponse> {
    const viewer = this.getAuthenticatedUser(request);
    if (!viewer) return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });

    let usernames: unknown;
    try { usernames = (await this.readRequestBody(request))?.usernames; }
    catch { return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRequestBodyError }); }
    if (!Array.isArray(usernames) || usernames.length > MAX_REPLAY_PLAYERS
      || usernames.some((username) => typeof username !== 'string' || !username.trim())) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRequestBodyError });
    }

    const players = [];
    for (const username of new Set(usernames)) {
      const user = this.sqliteManager.findUser(username);
      if (user && (user.id === viewer.user_id || user.role === EUserRole.AIAgent)) {
        players.push({ username: user.username, nickname: user.nickname });
      }
    }
    return this.createResponse(authConfig.successStatusCode, { players }, REPLAY_PROFILE_HEADERS);
  }

  /** 超级管理员按用户编号查看其他用户资料。 */
  public handleGetUserProfileRequest(request: IncomingMessage, userId: number): HTTPResponse {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;
    const user = this.sqliteManager.findUserById(userId);
    return user === undefined
      ? this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.userNotFoundError })
      : this.createResponse(authConfig.successStatusCode, {
        user: user.role === EUserRole.AIAgent ? { ...user, gameProfiles: readGameProfiles(userId) } : user,
      });
  }

  /** 允许超级管理员更新 AI Agent 的文本资料。 */
  public async handleUpdateUserProfileRequest(request: IncomingMessage, userId: number): Promise<HTTPResponse> {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;

    let body: LoginRequestBody;
    try {
      body = await this.readRequestBody(request);
    } catch {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidProfileError });
    }
    const gameProfiles = body?.gameProfiles;
    if (!this.isValidProfile(body) || (gameProfiles !== undefined && !isValidGameProfiles(gameProfiles))) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidProfileError });
    }

    const currentDeniedResponse = this.authorizeAdminRequest(request);
    if (currentDeniedResponse !== undefined) return currentDeniedResponse;
    const user = this.getEditableAIUser(userId);
    if ('statusCode' in user) return user;
    const { nickname, gender, bio } = body;
    // 旧版表单仅包含两项互动玩法，合并时保留已有的推理人格。
    const completeProfiles = gameProfiles === undefined ? undefined : { ...readGameProfiles(userId), ...gameProfiles };
    saveAIProfile(userId, completeProfiles, () => {
      this.sqliteManager.updateUserProfile(userId, nickname, gender, bio);
    });
    getLogManager().info(LOG_SOURCE_FILE, '管理员已更新 AI 用户资料', { userId });
    return this.createAdminOperationResponse({ user: { ...user, nickname, gender, bio, gameProfiles: completeProfiles ?? readGameProfiles(userId) } });
  }

  /** 允许超级管理员替换 AI Agent 的头像，并清理被替换的上传文件。 */
  public async handleUploadUserAvatarRequest(request: IncomingMessage, userId: number): Promise<HTTPResponse> {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;
    const user = this.getEditableAIUser(userId);
    if ('statusCode' in user) return user;

    let avatarPath: string;
    try {
      const uploadedAvatar = await this.uploadManager.saveAvatar(request, user.username);
      avatarPath = uploadedAvatar.relativePath;
    } catch {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.uploadFailedError });
    }

    let saved = false;
    try {
      const currentDeniedResponse = this.authorizeAdminRequest(request);
      if (currentDeniedResponse !== undefined) return currentDeniedResponse;
      // 上传期间可能发生头像更换或用户删除。更新前重新读取当前记录。
      const currentUser = this.getEditableAIUser(userId);
      if ('statusCode' in currentUser) return currentUser;
      if (currentUser.username !== user.username) {
        return this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.userNotFoundError });
      }

      this.sqliteManager.updateUserAvatar(userId, avatarPath);
      saved = true;
      getLogManager().info(LOG_SOURCE_FILE, '管理员已更新 AI 用户头像', { userId });
      if (currentUser.avatar_path !== null) await this.discardAvatar(currentUser.avatar_path);
      return this.createAdminOperationResponse({ user: { ...currentUser, avatar_path: avatarPath } });
    } finally {
      if (!saved) await this.discardAvatar(avatarPath);
    }
  }

  /** 读取允许通过管理界面编辑的 AI Agent 用户。 */
  private getEditableAIUser(userId: number): UserRow | HTTPResponse {
    const user = this.sqliteManager.findUserById(userId);
    if (user === undefined) {
      return this.createResponse(authConfig.notFoundStatusCode, { error: authConfig.userNotFoundError });
    }
    if (user.role !== EUserRole.AIAgent) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidAIUserProfileError });
    }
    return user;
  }

  /** 校验更新请求中的文本资料。 */
  private isValidProfile(body: LoginRequestBody): body is UserProfileFields {
    return body !== null && typeof body.nickname === 'string' && typeof body.gender === 'string' &&
      typeof body.bio === 'string' && authConfig.allowedGenders.includes(body.gender);
  }

  /** 清理不用的上传头像，记录文件系统错误。 */
  private async discardAvatar(avatarPath: string): Promise<void> {
    try {
      await this.uploadManager.deleteAvatar(avatarPath);
    } catch (error) {
      getLogManager().warn(LOG_SOURCE_FILE, 'Failed to remove unused avatar file', { avatarPath, error });
    }
  }

  /** 修改当前用户的昵称、性别和个性签名。 */
  public async handleUpdateProfileRequest(request: IncomingMessage): Promise<HTTPResponse> {
    const session = this.getAuthenticatedUser(request);
    if (session === undefined) return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    let body: LoginRequestBody;
    try {
      body = await this.readRequestBody(request);
    } catch {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidProfileError });
    }
    if (!this.isValidProfile(body)) {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidProfileError });
    }
    const currentSession = this.getAuthenticatedUser(request);
    if (currentSession?.user_id !== session.user_id) {
      return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    }
    try {
      this.sqliteManager.updateUserProfile(session.user_id, body.nickname, body.gender, body.bio);
      getLogManager().info(LOG_SOURCE_FILE, '用户资料已更新', { userId: session.user_id });
      return this.handleGetProfileRequest(request);
    } catch (error) {
      getLogManager().error(LOG_SOURCE_FILE, '更新或读取用户资料失败', { userId: session.user_id, error });
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidProfileError });
    }
  }

  /** 上传并更新当前用户头像，随后删除旧头像文件。 */
  public async handleAvatarUploadRequest(request: IncomingMessage): Promise<HTTPResponse> {
    const session = this.getAuthenticatedUser(request);
    if (session === undefined) return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    let avatarPath: string;
    try {
      avatarPath = (await this.uploadManager.saveAvatar(request, session.username)).relativePath;
    } catch {
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.uploadFailedError });
    }
    let saved = false;
    try {
      const currentSession = this.getAuthenticatedUser(request);
      if (currentSession?.user_id !== session.user_id) {
        return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
      }
      this.sqliteManager.updateUserAvatar(session.user_id, avatarPath);
      saved = true;
      getLogManager().info(LOG_SOURCE_FILE, '用户头像已更新', { userId: session.user_id });
      if (currentSession.avatar_path !== null) await this.discardAvatar(currentSession.avatar_path);
      return this.handleGetProfileRequest(request);
    } catch (error) {
      getLogManager().error(LOG_SOURCE_FILE, '保存头像后的用户资料处理失败', { userId: session.user_id, error });
      return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.uploadFailedError });
    } finally {
      if (!saved) await this.discardAvatar(avatarPath);
    }
  }

  /** 返回全部用户；仅限超级管理员 Token 调用。 */
  public handleListUsersRequest(request: IncomingMessage): HTTPResponse {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;
    return this.createResponse(authConfig.successStatusCode, { users: this.sqliteManager.listUsers() });
  }

  /** 删除指定用户及其所有 Token；仅限超级管理员 Token 调用。 */
  public handleDeleteUserRequest(request: IncomingMessage, userId: number): HTTPResponse {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;
    this.sqliteManager.deleteUser(userId);
    return this.createResponse(authConfig.successStatusCode, { success: true });
  }

  /** 清除指定用户的所有 Token；仅限超级管理员 Token 调用。 */
  public handleClearUserTokensRequest(request: IncomingMessage, userId: number): HTTPResponse {
    const deniedResponse = this.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;
    this.sqliteManager.clearUserSessions(userId);
    return this.createResponse(authConfig.successStatusCode, { success: true });
  }

  /** 仅管理员可以读取配置来源或批量调整首页入口。 */
  public async handlePortalAccess(request: IncomingMessage, groups: PortalAccessGroup[]): Promise<HTTPResponse> {
    const denied = this.authorizeAdminRequest(request);
    if (denied) return denied;
    if (request.method === authConfig.patchMethod) {
      let overrides: unknown;
      try { overrides = (await this.readRequestBody(request)).overrides; }
      catch { return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRequestBodyError }); }
      if (!savePortalOverrides(groups, overrides)) {
        return this.createResponse(authConfig.invalidRequestStatusCode, { error: '入口或权限设置无效，请刷新后重试。' });
      }
    }
    return this.createResponse(authConfig.successStatusCode, { groups }, {
      [CONTENT_TYPE_HEADER]: authConfig.jsonContentType, 'Cache-Control': 'no-store',
    });
  }

  /** 获取或更新首页公开展示的红警复刻版地址。 */
  public async handleExperienceUrl(request: IncomingMessage): Promise<HTTPResponse> {
    const denied = this.authorizeAdminRequest(request);
    if (denied) return denied;
    if (request.method === authConfig.patchMethod) {
      let url: unknown;
      try { url = (await this.readRequestBody(request)).url; }
      catch { return this.createResponse(authConfig.invalidRequestStatusCode, { error: authConfig.invalidRequestBodyError }); }
      if (!validExperienceUrl(url)) {
        return this.createResponse(authConfig.invalidRequestStatusCode, { error: '请输入完整的 HTTP 或 HTTPS 地址，不能包含账号或密码。' });
      }
      saveExperienceUrl(url);
    }
    return this.createAdminOperationResponse({ url: experienceUrl() });
  }

  /** 为管理员操作构造 JSON 成功响应。 */
  public createAdminOperationResponse(payload: object): HTTPResponse {
    return this.createResponse(authConfig.successStatusCode, payload);
  }

  /** 为管理员操作构造失败响应。 */
  public createAdminOperationErrorResponse(): HTTPResponse {
    return this.createResponse(authConfig.serverErrorStatusCode, { error: authConfig.adminOperationError });
  }

  /** 使用请求中的 HttpOnly Cookie 验证登录状态。 */
  public handleVerifyRequest(request: IncomingMessage): HTTPResponse {
    const expiredResponse = this.filterRequest(request);
    if (expiredResponse !== undefined) {
      return expiredResponse;
    }
    const sessionId = this.getSessionId(request);
    const session = sessionId === undefined
      ? undefined
      : this.sqliteManager.findLoginSession(sessionId);
    const validationResult: LoginValidationResult = session === undefined
      ? { valid: false }
      : { valid: true, userId: session.user_id, username: session.username, role: session.role, nickname: session.nickname, gender: session.gender, bio: session.bio, avatarPath: session.avatar_path };
    return this.createResponse(authConfig.successStatusCode, validationResult);
  }

  /** 读取有效登录会话，并刷新此用户的访问时间。 */
  public getAuthenticatedUser(request: IncomingMessage): LoginSessionRow | undefined {
    const sessionId = this.getSessionId(request);
    if (sessionId === undefined || this.filterRequest(request) !== undefined) return undefined;
    return this.sqliteManager.findLoginSession(sessionId);
  }

  /** 删除请求中的登录临时 ID，并清除浏览器 Cookie。 */
  public handleLogoutRequest(request: IncomingMessage): HTTPResponse {
    const sessionId = this.getSessionId(request);
    const session = sessionId === undefined ? undefined : this.sqliteManager.findLoginSession(sessionId);
    if (sessionId !== undefined) {
      this.sqliteManager.deleteLoginSession(sessionId);
    }
    getLogManager().info(LOG_SOURCE_FILE, '已处理退出登录', { userId: session?.user_id, sessionFound: session !== undefined });
    return this.createResponse(authConfig.successStatusCode, { success: true }, CLEAR_SESSION_COOKIE_HEADERS);
  }

  /** 读取有大小限制的 JSON 对象请求体。 */
  private async readRequestBody(request: IncomingMessage): Promise<LoginRequestBody> {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.length;
      if (totalBytes > authConfig.maxLoginRequestBytes) {
        throw new Error(authConfig.requestTooLargeError);
      }
      chunks.push(buffer);
    }

    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new Error(authConfig.invalidJsonError);
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error(authConfig.invalidRequestBodyError);
    }
    return body;
  }

  /** 密码保留原始内容参与散列，但拒绝空串和纯空白值。 */
  private isValidPassword(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0 && value.isWellFormed();
  }

  /** 校验密码；旧的空密码账户首次使用默认密码时初始化其摘要。 */
  private verifyPassword(userId: number, role: EUserRole, password: string): boolean {
    const passwordHash = MD5(password);
    let storedPasswordHash = this.sqliteManager.findUserPasswordHash(userId);
    if (storedPasswordHash === null || storedPasswordHash === '') {
      if (role !== EUserRole.OrdinaryUser && role !== EUserRole.SuperAdministrator) return false;
      if (passwordHash !== DEFAULT_PASSWORD_HASH) return false;
      this.sqliteManager.initializeUserPassword(userId, DEFAULT_PASSWORD_HASH);
      storedPasswordHash = this.sqliteManager.findUserPasswordHash(userId);
    }
    if (!storedPasswordHash) return false;
    const expected = Buffer.from(storedPasswordHash, 'hex');
    const actual = Buffer.from(passwordHash, 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private getSessionId(request: IncomingMessage): string | undefined {
    const cookieHeader = request.headers.cookie;
    const cookiePrefix = `${authConfig.tokenCookieName}=`;
    const sessionCookie = (cookieHeader || '').split(';').map((cookie) => cookie.trim())
      .find((cookie) => cookie.startsWith(cookiePrefix));
    if (sessionCookie !== undefined) {
      try {
        return decodeURIComponent(sessionCookie.slice(cookiePrefix.length));
      } catch {
        return undefined;
      }
    }
    const authorizationHeader = request.headers[AUTHORIZATION_HEADER];
    if (authorizationHeader?.startsWith(BEARER_TOKEN_PREFIX)) {
      return authorizationHeader.slice(BEARER_TOKEN_PREFIX.length).trim() || undefined;
    }
    return undefined;
  }

  /** 检查请求携带的 Token，记录访问时间并报告过期状态。 */
  public filterRequest(request: IncomingMessage): HTTPResponse | undefined {
    const sessionId = this.getSessionId(request);
    if (sessionId === undefined) return undefined;
    const session = this.sqliteManager.findLoginSession(sessionId);
    if (session === undefined || this.isSessionExpired(session.last_access_at ?? session.created_at)) {
      this.sqliteManager.deleteLoginSession(sessionId);
      if (session !== undefined) getLogManager().info(LOG_SOURCE_FILE, '已清理过期登录会话', { userId: session.user_id });
      return this.createResponse(authConfig.expiredStatusCode, { error: authConfig.expiredError });
    }
    this.sqliteManager.updateLoginSessionAccess(sessionId);
    return undefined;
  }

  /** 根据 Token 校验并返回对应用户身份，同时刷新该 Token 的访问时间。 */
  public verifyUserIdentity(token: string): EUserRole | undefined {
    const session = this.sqliteManager.findLoginSession(token);
    if (session === undefined || this.isSessionExpired(session.last_access_at ?? session.created_at)) {
      this.sqliteManager.deleteLoginSession(token);
      return undefined;
    }
    this.sqliteManager.updateLoginSessionAccess(token);
    return session.role;
  }

  private isSessionExpired(lastAccessValue: string | null, currentTime: number = Date.now()): boolean {
    const lastAccessTime = lastAccessValue === null
      ? Number.NaN
      : new Date(`${lastAccessValue.replace(' ', 'T')}Z`).getTime();
    if (!Number.isFinite(lastAccessTime)) return false;
    return currentTime - lastAccessTime > authConfig.tokenExpirationSeconds * 1000;
  }

  private createSessionCookie(sessionId: string): string {
    return `${authConfig.tokenCookieName}=${encodeURIComponent(sessionId)}; ${authConfig.cookieAttributes}`;
  }

  private createResponse(
    statusCode: number,
    payload: object,
    headers: Record<string, string> = { [CONTENT_TYPE_HEADER]: authConfig.jsonContentType },
  ): HTTPResponse {
    return {
      statusCode,
      headers,
      body: JSON.stringify(payload),
    };
  }
}

let loginManager: LoginManager | undefined;

/** 初始化唯一登录管理器及登录会话表。 */
function initializeLoginManager(): void {
  if (loginManager !== undefined) throw new Error('LoginManager has already been initialized');
  const manager = new LoginManager();
  manager.initialize();
  loginManager = manager;
}

/** 获取已初始化的唯一登录管理器。 */
function getLoginManager(): LoginManager {
  if (loginManager === undefined) throw new Error('LoginManager has not been initialized');
  return loginManager;
}

export { initializeLoginManager, getLoginManager };
export type { LoginManager, HTTPResponse, LoginValidationResult };
