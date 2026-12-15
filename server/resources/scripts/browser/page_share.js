import { copyText } from './clipboard.js';

const TOUCH_POINTER_QUERY = '(pointer: coarse)';
const SHARE_NOTICE_DURATION_MS = 3000;
/** 页面邀请链接中携带的房间号码。 */
export const ROOM_QUERY_PARAMETER = 'room';

/** 已由服务端确认的当前房间号码。 */
let sharedRoomId = null;

/** 更新本页所有分享按钮使用的房间号码。 */
export function setPageShareRoom(roomId) {
  sharedRoomId = roomId;
}

/** 为页面分享按钮绑定原生分享、复制与操作反馈。 */
export function bindPageShare(button, status) {
  let noticeTimer;

  button.addEventListener('click', async () => {
    window.clearTimeout(noticeTimer);
    status.textContent = '';
    const shareUrl = new URL(window.location.pathname, window.location.origin);
    if (sharedRoomId) shareUrl.searchParams.set(ROOM_QUERY_PARAMETER, sharedRoomId);
    const url = shareUrl.href;

    if (typeof navigator.share === 'function' && window.matchMedia(TOUCH_POINTER_QUERY).matches) {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }

    try {
      await copyText(url);
      status.textContent = '链接已复制';
      noticeTimer = window.setTimeout(() => { status.textContent = ''; }, SHARE_NOTICE_DURATION_MS);
    } catch {
      window.prompt('请手动复制页面链接', url);
    }
  });
}
