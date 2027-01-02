/** 首页和静态页面服务共用的配置地址。 */
export const PORTAL_CONFIG_PATH = '/config/portal.json';

/** 管理员读取和修改首页普通用户权限的接口。 */
export const PORTAL_ACCESS_ENDPOINT = '/api/manager/portal';

/** 复刻版独立游戏入口，与 AI 比赛服务地址分开配置。 */
export const RA2_PORTAL = Object.freeze({
  key: 'ra2remake',
  endpoint: '/api/manager/ra2remake',
  defaultUrl: 'https://ra2remake.lila.zone',
  maxLength: 2048,
});

/** 入口和页面操作共用当前会话的管理员身份判断。 */
export function isAdministrator(user) {
  return user?.role === 'super_administrator';
}

/** 游客和普通用户共用入口权限，管理员独立配置。 */
export function canAccessEntry(entry, user) {
  return isAdministrator(user) ? entry.allowAdmin === true : entry.allowUser === true;
}

/** 管理功能和服务器清单共用的插件标识。 */
export const ADMIN_PLUGIN = Object.freeze({ aiUser: 'ai_user', models: 'model_admin' });
