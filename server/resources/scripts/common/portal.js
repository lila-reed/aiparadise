/** 首页和静态页面服务共用的配置地址。 */
export const PORTAL_CONFIG_PATH = '/config/portal.json';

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
