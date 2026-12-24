import { openAuthDialog } from '../auth/auth_dialog.js';
import { renderUserBar } from '../auth/user-bar.js';
import { ROOM_QUERY_PARAMETER, setPageShareRoom } from '../page_share.js';
import { ROOM_CONNECTION_CLOSE } from '../../common/games/room_connection_protocol.js';

/** 管理游戏页面的邀请、断线恢复、分享号码与浏览器标题。 */
export class GameRoomInvite {
  /** 邀请或断线后应进入的房间号码。 */
  #roomId = new URL(location.href).searchParams.get(ROOM_QUERY_PARAMETER);
  /** 当前服务端已经确认的房间号码。 */
  #activeRoomId = null;
  /** 已发起主动离开，断线后也无需自动回房。 */
  #leaveRequested = false;
  /** 等待服务端确认是否加入。 */
  #joining = false;
  /** 等待可关闭的登录框返回。 */
  #authPending = false;
  /** 房间外的页面标题。 */
  #pageTitle = document.title;
  /** 向当前游戏的房间服务发送加入请求。 */
  #join;

  /** @param {(roomId: string, spectator: boolean) => void} join 提交邀请加入请求。 */
  constructor(join) {
    this.#join = join;
  }

  /** 收到大厅会话状态后，尝试入房或等待登录。 */
  receiveLobby(authenticated) {
    if (!this.#roomId || this.#joining) return;
    if (!authenticated) {
      this.#promptForLogin('登录后即可进入房间。');
      return;
    }
    this.#joining = true;
    try {
      this.#join(this.#roomId, history.state?.watchedRoom === this.#roomId);
    } catch (error) {
      this.receiveError(error instanceof Error ? error.message : String(error));
    }
  }

  /** 仅在邀请失败时弹出提示。其他操作的错误由游戏页面处理。 */
  receiveError(message) {
    if (!this.#joining) return false;
    this.leaveRoom();
    window.alert(message);
    return true;
  }

  /** 入房后为所有分享按钮提供房间号码，并将房主昵称加到标题。 */
  enterRoom(roomId, hostName, spectator = false) {
    this.#roomId = null;
    this.#joining = false;
    if (this.#activeRoomId !== roomId) this.#leaveRequested = false;
    this.#activeRoomId = roomId;
    if (!this.#leaveRequested) this.#updateAddress(roomId, spectator);
    setPageShareRoom(roomId);
    document.title = `${hostName}的房间 · ${this.#pageTitle}`;
  }

  /** 服务端确认离房或解散房间后停止自动返回。 */
  leaveRoom() {
    this.#roomId = null;
    this.#leaveRequested = false;
    this.#updateAddress(null);
    this.#resetRoomView();
  }

  /** 发送主动离开的请求时，即使回执丢失也不应自动入房。 */
  requestLeave() {
    this.#leaveRequested = true;
    this.#updateAddress(null);
  }

  /** 暂存断线前的房间，等待新的连接和已验证的登录。 */
  disconnect(code) {
    const hadRoom = this.#activeRoomId !== null || this.#roomId !== null;
    if (code === ROOM_CONNECTION_CLOSE.Replaced) {
      this.leaveRoom();
      return '房间已在同一登录会话的其他页面打开。';
    }
    if (this.#leaveRequested) this.leaveRoom();
    else {
      this.#roomId = this.#activeRoomId ?? this.#roomId;
      this.#resetRoomView();
    }
    if (code === ROOM_CONNECTION_CLOSE.SessionExpired) {
      renderUserBar(null);
      this.#promptForLogin('登录已失效，请重新登录。');
      return '登录已失效，请重新登录。';
    }
    return hadRoom && this.#roomId ? '联机连接已断开，正在重新连接房间…' : null;
  }

  /** 断开时清除标题和分享状态，直到服务端重新确认房间。 */
  #resetRoomView() {
    this.#activeRoomId = null;
    this.#joining = false;
    setPageShareRoom(null);
    document.title = this.#pageTitle;
  }

  /** 保留当前房间地址以支持刷新后恢复；离开后清除房间号码。 */
  #updateAddress(roomId, spectator = false) {
    const url = new URL(location.href);
    // 浏览器刷新和重连恢复观战身份，分享地址仍只携带房间号。
    const watchedRoom = spectator ? roomId : undefined;
    if (url.searchParams.get(ROOM_QUERY_PARAMETER) === roomId && history.state?.watchedRoom === watchedRoom) return;
    if (roomId === null) url.searchParams.delete(ROOM_QUERY_PARAMETER);
    else url.searchParams.set(ROOM_QUERY_PARAMETER, roomId);
    const state = { ...history.state };
    if (spectator) state.watchedRoom = roomId;
    else delete state.watchedRoom;
    history.replaceState(state, '', url);
  }

  /** 同一次邀请或失效会话只打开一个现有登录框。 */
  #promptForLogin(message) {
    if (this.#authPending) return;
    this.#authPending = true;
    void openAuthDialog({ message }).then(user => {
      this.#authPending = false;
      if (!user) this.leaveRoom();
    });
  }
}
