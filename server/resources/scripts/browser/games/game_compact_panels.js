/** 窄屏或中等宽度的触屏设备使用收纳面板。 */
const COMPACT_VIEW = "(max-width: 760px), (max-width: 960px) and (pointer: coarse)";

/**
 * 登录后显示游戏，并在窄屏展开指定的初始面板。
 * @param {string|null} initialPanelId 首次展开的面板 ID，传 null 时保持收起。
 * @param {boolean} [mergeControls] 在移动布局中把对局控制放入房间设置。
 * @returns {(() => void)|undefined} 全屏布局改变后用于同步侧边栏的函数。
 */
export function initializeGamePanels(initialPanelId = "game-controls", mergeControls = false) {
  const layout = document.querySelector(".game-layout");
  const controls = document.getElementById("game-controls");
  const settings = document.getElementById("game-settings");
  const reopen = document.createElement("button");
  reopen.className = "button game-controls-reopen";
  reopen.type = "button";
  reopen.textContent = "展开对局控制";
  reopen.setAttribute("aria-controls", controls.id);
  reopen.addEventListener("click", () => {
    layout.removeAttribute("data-controls-collapsed");
    controls.focus({ preventScroll: true });
  });
  controls.tabIndex = -1;
  controls.after(reopen);
  layout.parentElement.hidden = false;

  if (typeof HTMLElement.prototype.showPopover !== "function") return;

  const viewport = matchMedia(mergeControls ? "(max-width: 760px), (pointer: coarse)" : COMPACT_VIEW);
  const panels = [...layout.querySelectorAll(".game-panel-nav button")].map((trigger) => {
    const panel = document.getElementById(trigger.getAttribute("popovertarget"));
    const close = document.createElement("button");
    close.type = "button";
    close.className = "button game-panel-close";
    close.textContent = "收起";
    close.setAttribute("aria-label", `收起${trigger.textContent}`);
    close.setAttribute("popovertarget", panel.id);
    close.setAttribute("popovertargetaction", "hide");
    close.autofocus = true;
    panel.prepend(close);
    return panel;
  });

  /** 窗口或设备方向变化时恢复适合当前宽度的布局。 */
  function updateLayout() {
    layout.parentElement.toggleAttribute("data-compact-game", viewport.matches);
    const overlay = viewport.matches || layout.parentElement.hasAttribute("data-landscape");
    const embedded = mergeControls && viewport.matches;
    for (const panel of panels) {
      if (overlay && !(embedded && panel === controls)) panel.setAttribute("popover", "auto");
      else panel.removeAttribute("popover");
    }
    if (embedded && controls.parentElement !== settings) settings.append(controls);
    else if (!embedded && controls.parentElement === settings) reopen.before(controls);
  }

  settings.addEventListener("invalid", () => {
    if (settings.hasAttribute("popover") && !settings.matches(":popover-open")) {
      settings.showPopover();
    }
  }, true);
  viewport.addEventListener("change", updateLayout);
  updateLayout();
  if (viewport.matches && initialPanelId) {
    layout.querySelector(`.game-panel-nav [popovertarget="${initialPanelId}"]`).click();
  }
  return updateLayout;
}

/** 开局成功后收起对局控制，保留用于回放等操作的重新展开入口。 */
export function collapseGameControls() {
  const controls = document.getElementById("game-controls");
  const layout = controls.closest(".game-layout");
  const panel = controls.closest("[popover]");
  const focused = controls.contains(document.activeElement);
  if (panel?.matches(":popover-open")) panel.hidePopover();
  layout.setAttribute("data-controls-collapsed", "");
  if (!panel && focused) layout.querySelector(".game-controls-reopen").focus({ preventScroll: true });
}
