import type { IncomingMessage } from 'node:http';
import type { HTTPResponse } from '../../lilanode/server/scripts/contracts/http_response.js';
import auth from '../../config/auth.json';
import { PORTAL_ACCESS_ENDPOINT, RA2_PORTAL } from '../../resources/scripts/common/portal.js';
import type { PortalAccessGroup } from './portal_access.js';
import main from '../../config/main.json';
import { getAdminOperationManager } from './admin_operation_manager.js';
import { getLoginManager } from './login_manager.js';
import { getLogManager } from '../../lilanode/server/scripts/utility/log_manager.js';

/** 登录与账号管理接口共用的请求处理器。 */
type Action = (request: IncomingMessage) => HTTPResponse | Promise<HTTPResponse>;

/** 平台保留这些路径，业务插件不能覆盖鉴权、资料或管理员操作。 */
export const ACCOUNT_ROOTS = [
  auth.loginPath, auth.registerPath, auth.verifyPath, auth.logoutPath, auth.replayNicknamesPath,
  auth.profilePath, auth.avatarPath, auth.profilePasswordPath, auth.managerLoginPath, auth.managerUsersPath,
  auth.managerResetDatabasePath, auth.managerShutdownPath, RA2_PORTAL.endpoint, PORTAL_ACCESS_ENDPOINT,
];

/** 将账号路由绑定到已初始化的会话服务。 */
export function accountRoutes(shutdown: () => void, accessGroups: PortalAccessGroup[]) {
  const login = getLoginManager();
  const admin = getAdminOperationManager();
  const routes = new Map<string, Record<string, Action>>([
    [auth.loginPath, { [auth.requestMethod]: request => login.handleLoginRequest(request) }],
    [auth.registerPath, { [auth.requestMethod]: request => login.handleRegisterRequest(request) }],
    [auth.verifyPath, { [auth.requestMethod]: request => login.handleVerifyRequest(request) }],
    [auth.logoutPath, { [auth.requestMethod]: request => login.handleLogoutRequest(request) }],
    [auth.replayNicknamesPath, { [auth.requestMethod]: request => login.handleReplayNicknamesRequest(request) }],
    [auth.managerLoginPath, { [auth.requestMethod]: request => login.handleManagerLoginRequest(request) }],
    [auth.profilePath, {
      GET: request => login.handleGetProfileRequest(request),
      [auth.patchMethod]: request => login.handleUpdateProfileRequest(request),
      [auth.deleteMethod]: request => login.handleDeleteAccountRequest(request),
    }],
    [auth.avatarPath, { [auth.requestMethod]: request => login.handleAvatarUploadRequest(request) }],
    [auth.profilePasswordPath, { [auth.patchMethod]: request => login.handleChangePasswordRequest(request) }],
    [auth.managerShutdownPath, { [auth.requestMethod]: request => {
      const result = admin.handleServerShutdownRequest(request);
      if (result.statusCode === auth.successStatusCode) shutdown();
      return result;
    } }],
  ]);
  const actions = [auth.clearTokensAction, auth.viewUserProfileAction, auth.userAvatarAction, auth.userRoleAction, auth.resetPasswordAction];
  const userPattern = new RegExp('^' + auth.managerUsersPath + '/([0-9]+)(?:/(' + actions.join('|') + '))?$');

  /** 不匹配的路径保留给其他模块。 */
  return async function handleAccount(request: IncomingMessage, path: string): Promise<HTTPResponse | undefined> {
    const method = request.method ?? '';
    const methods = routes.get(path);
    if (methods) {
      if (!Object.hasOwn(methods, method)) {
        return { statusCode: main.methodNotAllowedStatusCode, headers: { Allow: Object.keys(methods).join(', ') }, body: main.methodNotAllowedError };
      }
      return methods[method](request);
    }
    try {
      if (path === PORTAL_ACCESS_ENDPOINT) {
        if (method !== 'GET' && method !== auth.patchMethod) {
          return { statusCode: main.methodNotAllowedStatusCode, headers: { Allow: 'GET, PATCH' }, body: main.methodNotAllowedError };
        }
        return await login.handlePortalAccess(request, accessGroups);
      }
      if (path === RA2_PORTAL.endpoint && (method === 'GET' || method === auth.patchMethod)) {
        return await login.handleExperienceUrl(request);
      }
      if (path === auth.managerUsersPath && method === 'GET') return login.handleListUsersRequest(request);
      if (path === auth.managerResetDatabasePath && method === auth.requestMethod) return admin.handleResetDatabaseRequest(request);
      const match = userPattern.exec(path);
      if (!match) return;
      const id = Number(match[1]);
      const action = match[2];
      if (!action && method === auth.deleteMethod) return login.handleDeleteUserRequest(request, id);
      if (action === auth.clearTokensAction && method === auth.requestMethod) return login.handleClearUserTokensRequest(request, id);
      if (action === auth.viewUserProfileAction && method === 'GET') return login.handleGetUserProfileRequest(request, id);
      if (action === auth.viewUserProfileAction && method === auth.patchMethod) return await login.handleUpdateUserProfileRequest(request, id);
      if (action === auth.userAvatarAction && method === auth.requestMethod) return await login.handleUploadUserAvatarRequest(request, id);
      if (action === auth.userRoleAction && method === auth.patchMethod) return await login.handleUpdateUserRoleRequest(request, id);
      if (action === auth.resetPasswordAction && method === auth.requestMethod) return login.handleResetUserPasswordRequest(request, id);
    } catch (error) {
      getLogManager().error('routes.ts', '处理管理员操作请求失败', { method, path, error });
      return login.createAdminOperationErrorResponse();
    }
  };
}
