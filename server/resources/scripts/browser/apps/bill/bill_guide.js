import { guideImages } from './bill_config.js';

const DRAG_THRESHOLD_PX = 40;

/** 六个入口共用一个模态框，原生横向滚动负责触屏、触控板和吸附翻页。 */
export function createBillGuide() {
  const dialog = document.getElementById('guide-dialog');
  const title = document.getElementById('guide-title');
  const track = document.getElementById('guide-pages');
  const counter = document.getElementById('guide-count');
  const previous = document.getElementById('guide-prev');
  const next = document.getElementById('guide-next');
  const close = document.getElementById('close-guide');
  let current = 0;

  /** 滑动和按钮翻页共用页码，边界处停用相应按钮。 */
  function update(index) {
    const count = track.childElementCount;
    current = Math.max(0, Math.min(index, count - 1));
    counter.textContent = `${current + 1} / ${count}`;
    // 到达首尾页时把焦点移到可用的翻页按钮，保持键盘可操作。
    const focused = document.activeElement;
    previous.disabled = current === 0;
    next.disabled = current === count - 1;
    if (focused === next && next.disabled) previous.focus({ preventScroll: true });
    if (focused === previous && previous.disabled) next.focus({ preventScroll: true });
  }

  /** 每页宽度由当前视口决定，避免缩放或旋转屏幕后偏移。 */
  function turn(offset) {
    const index = current + offset;
    if (index < 0 || index >= track.childElementCount) return;
    track.scrollTo({ left: index * track.clientWidth });
  }

  // 触屏仍由浏览器原生滚动。鼠标按住时跟随指针，释放后最多移动一页。
  let drag = null;
  track.onpointerdown = event => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    track.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX };
    track.classList.add('dragging');
  };
  track.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    track.scrollLeft = current * track.clientWidth + drag.x - event.clientX;
  };
  /** 中断拖动时恢复当前页，防止滚动吸附一直处于关闭状态。 */
  function finishDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const distance = event.type === 'pointerup' ? drag.x - event.clientX : 0;
    drag = null;
    track.classList.remove('dragging');
    turn(Math.abs(distance) >= DRAG_THRESHOLD_PX ? Math.sign(distance) : 0);
  }
  track.onpointerup = track.onpointercancel = track.onlostpointercapture = finishDrag;
  track.onscroll = () => {
    if (drag) return;
    if (!dialog.open || !track.clientWidth) return;
    const index = Math.round(track.scrollLeft / track.clientWidth);
    if (index !== current) update(index);
  };
  previous.onclick = () => turn(-1);
  next.onclick = () => turn(1);
  dialog.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    turn(event.key === 'ArrowLeft' ? -1 : 1);
  };
  close.onclick = () => dialog.close();
  dialog.onclose = () => {
    if (!dialog.open) track.replaceChildren();
  };

  /** 打开时才创建所选来源的图片，重新打开始终从第一页开始。 */
  return function openGuide(source) {
    title.textContent = '如何获取' + source.title;
    const pages = guideImages(source).map((url, index) => {
      const image = new Image();
      image.alt = `${source.title}获取指引，第 ${index + 1} 步`;
      image.draggable = false;
      image.loading = index ? 'lazy' : 'eager';
      image.src = url;
      return image;
    });
    track.replaceChildren(...pages);
    update(0);
    dialog.showModal();
    track.scrollTo({ left: 0, behavior: 'instant' });
  };
}
