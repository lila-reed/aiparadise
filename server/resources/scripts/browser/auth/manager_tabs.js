/** 两个管理页面分别只在自己的选项卡内恢复书签。 */
export function bindTabs() {
  const tabs = document.querySelectorAll('.manager-tab');
  tabs.forEach((tab) => tab.addEventListener('click', () => {
    const hash = '#' + tab.dataset.panel;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    tabs.forEach((candidate) => candidate.classList.toggle('is-active', candidate === tab));
    document.querySelectorAll('.manager-main > .manager-panel').forEach((panel) => {
      panel.hidden = panel.id !== tab.dataset.panel;
    });
  }));
  const active = Array.from(tabs).find(tab => '#' + tab.dataset.panel === location.hash);
  (active ?? tabs[0]).click();
}
