import { HOME_PAGE_PATH } from './session.js';

/** 兼容保存的旧链接，在首页打开共用账户弹窗。 */
const target = new URL(HOME_PAGE_PATH, location.origin);
target.searchParams.set('auth', 'register');
if (new URLSearchParams(location.search).get('expired') === '1') target.searchParams.set('expired', '1');
location.replace(target);
