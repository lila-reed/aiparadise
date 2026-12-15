import { bindPageShare } from "../../page_share.js";
import { initializeGameDeviceStatus } from "../game_device_status.js";

const COMPACT_LAYOUT = "(max-width: 850px)";
const TOUCH_DEVICE = "(pointer: coarse)";

/** 将同一套控制移入横屏左侧栏，触屏设备开启原生全屏并尝试锁定横屏。 */
export function initializeMahjongLayout() {
  const page = document.getElementById("mahjong-page");
  const toggle = document.getElementById("mj-landscape");
  const label = document.getElementById("mj-landscape-label");
  const share = document.getElementById("mj-share");
  const shareStatus = document.getElementById("mj-share-status");
  const controls = document.getElementById("mj-controls");
  const normalDock = document.getElementById("mj-control-dock");
  const leftDock = document.getElementById("mj-left-controls");
  const drawers = ["mj-settings", "mj-info"].map(id => document.getElementById(id));
  const compact = matchMedia(COMPACT_LAYOUT);
  const touch = matchMedia(TOUCH_DEVICE);
  const showDeviceClock = initializeGameDeviceStatus("mj");
  bindPageShare(share, shareStatus);
  let requestingFullscreen = false;
  let ownsFullscreen = false;
  let scrollPosition = 0;

  /** 响应容器变化，把两块侧栏在网格和浏览器弹层之间切换。 */
  function updatePanels() {
    const landscape = page.hasAttribute("data-landscape");
    for (const drawer of drawers) {
      if (landscape || compact.matches) {
        if (!drawer.hasAttribute("popover")) drawer.setAttribute("popover", "auto");
      } else {
        if (drawer.matches(":popover-open")) drawer.hidePopover();
        drawer.removeAttribute("popover");
      }
    }
    if (landscape && controls.parentElement !== leftDock) leftDock.append(controls);
    else if (!landscape && controls.parentElement !== normalDock) normalDock.append(controls);
  }

  /** 保留进入横屏前的滚动位置，退出时恢复。 */
  function setLandscape(enabled, showSettings = false) {
    if (enabled) scrollPosition = scrollY;
    for (const drawer of drawers) if (drawer.matches(":popover-open")) drawer.hidePopover();
    page.toggleAttribute("data-landscape", enabled);
    toggle.setAttribute("aria-pressed", String(enabled));
    label.textContent = enabled ? "退出横屏" : "横屏模式";
    updatePanels();
    showDeviceClock(enabled);
    if (showSettings) drawers[0].showPopover();
    if (!enabled) window.scrollTo(0, scrollPosition);
  }

  /** 在用户手势有效时申请移动端全屏，并恢复浏览器进入全屏时关闭的侧栏。 */
  async function enterFullscreen(drawer) {
    const mobile = touch.matches || (compact.matches && navigator.maxTouchPoints > 0);
    if (!mobile || requestingFullscreen || document.fullscreenElement || document.webkitFullscreenElement
      || !page.hasAttribute("data-landscape")) return;
    const request = page.requestFullscreen ?? page.webkitRequestFullscreen;
    if (!request) return;
    requestingFullscreen = true;
    try {
      await request.call(page);
      ownsFullscreen = document.fullscreenElement === page || document.webkitFullscreenElement === page;
      if (!ownsFullscreen) return;
      if (!page.hasAttribute("data-landscape")) {
        leaveFullscreen();
        return;
      }
      if (drawer?.hasAttribute("popover") && !page.querySelector(":popover-open, dialog[open]")) drawer.showPopover();
      await screen.orientation?.lock?.("landscape");
    } catch {
      // 浏览器拒绝原生全屏或锁向时，视口铺满及旋转样式仍然可用。
    } finally {
      requestingFullscreen = false;
    }
  }

  /** 释放由本页面持有的原生全屏。 */
  function leaveFullscreen() {
    ownsFullscreen = false;
    screen.orientation?.unlock?.();
    if (document.fullscreenElement === page) void document.exitFullscreen().catch(() => {});
    if (document.webkitFullscreenElement === page) document.webkitExitFullscreen?.();
  }

  /** 退出横屏，恢复普通模式的滚动位置及焦点。 */
  function leaveLandscape() {
    setLandscape(false);
    leaveFullscreen();
    toggle.focus({ preventScroll: true });
  }

  toggle.addEventListener("click", () => {
    if (page.hasAttribute("data-landscape")) leaveLandscape();
    else {
      setLandscape(true);
      void enterFullscreen();
    }
  });
  page.addEventListener("click", event => {
    const target = event.target;
    if (!event.isTrusted || event.defaultPrevented || !(target instanceof Element) || toggle.contains(target)
      || share.contains(target) || target.closest("a, dialog")) return;
    const drawer = target.closest("[popovertargetaction]") ? null : target.closest(":popover-open");
    void enterFullscreen(drawer);
  });
  /** 通过系统手势退出全屏时同步切换按钮和布局。 */
  function syncFullscreen() {
    if (ownsFullscreen && document.fullscreenElement !== page && document.webkitFullscreenElement !== page) leaveLandscape();
  }
  document.addEventListener("fullscreenchange", syncFullscreen);
  document.addEventListener("webkitfullscreenchange", syncFullscreen);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !page.hasAttribute("data-landscape")
      || page.querySelector(":popover-open, dialog[open]")) return;
    event.preventDefault();
    leaveLandscape();
  });
  compact.addEventListener("change", updatePanels);
  setLandscape(true, true);
  if (navigator.userActivation?.isActive) void enterFullscreen(drawers[0]);
}
