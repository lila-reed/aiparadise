import { PORTAL_CONFIG_PATH } from '../../common/portal.js';
export { ADMIN_PLUGIN } from '../../common/portal.js';

/** 仅用于决定是否显示控件，接口权限由服务器独立校验。 */
export async function enabledPlugins() {
  const response = await fetch(PORTAL_CONFIG_PATH);
  if (!response.ok) throw new Error('读取可用管理功能失败，请刷新重试。');
  return new Set((await response.json()).enabledPlugins);
}
