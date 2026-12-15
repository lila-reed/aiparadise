/** 首页和静态页面服务共用的配置地址。 */
export const PORTAL_CONFIG_PATH = '/config/portal.json';

/** 游客和普通用户共用入口权限，管理员独立配置。 */
export function canAccessEntry(entry, user) {
  return user?.role === 'super_administrator' ? entry.allowAdmin === true : entry.allowUser === true;
}

/** 管理台内嵌面板和服务器清单共用的功能标识。 */
export const ADMIN_PLUGIN = Object.freeze({ aiUser: 'ai_user', models: 'model_admin' });
