import { ADMIN_PLUGIN } from '../../resources/scripts/common/portal.js';
import type { Plugin } from '../platform/plugin_host.js';
import auth from '../../config/auth.json';
import main from '../../config/main.json';

/** AI 角色目录独立于登录和模型连接。 */
export const AI_USERS: Plugin = {
  id: ADMIN_PLUGIN.aiUser,
  http: {
    root: auth.managerAIUsersPath,
    create() {
      const users: typeof import('./ai_user_manager.js') = require('./ai_user_manager.ts');
      users.initializeAIUserManager();
      const manager = users.getAIUserManager();
      const actionPath = /^\/([A-Za-z0-9_-]+)\/([^/]+)$/;
      return {
        /** 各项操作仍由管理器验证管理员权限。 */
        handle(request, url) {
          if (url.pathname === auth.managerAIUsersPath && request.method === 'GET') return manager.handleListAIUsersRequest(request);
          const match = actionPath.exec(url.pathname.slice(auth.managerAIUsersPath.length));
          if (match) {
            const [, id, action] = match;
            if (action === auth.managerAIUserCreateRoleAction) {
              if (request.method === auth.requestMethod) return manager.handleCreateAIUserRoleRequest(request, id);
              return {
                statusCode: main.methodNotAllowedStatusCode,
                headers: { Allow: auth.requestMethod, 'Content-Type': auth.jsonContentType },
                body: JSON.stringify({ error: main.methodNotAllowedError }),
              };
            }
            if (request.method === 'GET' && (action === auth.managerAIUserCartoonActionsAction || action === auth.managerAIUserChibiAnimationsAction)) {
              const resource = action === auth.managerAIUserCartoonActionsAction ? 'cartoon-actions' : 'chibi-animations';
              return manager.handleGetAIUserResourcesRequest(request, id, resource);
            }
          }
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            return { statusCode: main.methodNotAllowedStatusCode, headers: { Allow: main.allowReadMethods }, body: main.methodNotAllowedError };
          }
          return { statusCode: main.notFoundStatusCode, headers: {}, body: main.notFoundError };
        },
      };
    },
  },
};
