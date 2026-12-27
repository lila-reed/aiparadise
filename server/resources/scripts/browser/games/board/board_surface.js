import { pieceName, squareName } from "../../../common/games/board/board_notation.js";
import { forbiddenReason } from "../../../common/games/board/gomoku.js";
import { seatForPiece } from "../../../common/games/board/halma.js";
import { boardSides, getBoardVariant } from "../../../common/games/board/board_rules.js";
import { layout, boardArt } from "./board_art.js";
import { piece } from "./board_pieces.js";

const ARROWS = { ArrowUp: [0,-1], ArrowDown: [0,1], ArrowRight: [1,0], ArrowLeft: [-1,0] };
const CROSS = '<path d="M-18-10v-8h8m20 0h8v8m0 20v8h-8m-20 0h-8v-8" stroke-width="2.8" fill="none"/>';
const RING = '<circle r="22.5" fill="none" stroke-width="3.1"/>';
const placed = (center, drawing) => `<g transform="translate(${center})">${drawing}</g>`;
const path = (grid, cells, style) => `<polyline points="${cells.map(i => grid.centers[i].join(",")).join(" ")}"
  ${style} fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;

/** 纯几何方向键导航，适用于交叉点、长方形军棋格及有间隔的星盘。 */
function neighbor(grid, i, [dx, dy]) {
  const [x, y] = grid.centers[i];
  let best = Infinity;
  let next = i;
  for (const j of grid.indices) {
    const [u, v] = grid.centers[j];
    const forward = (u - x) * dx + (v - y) * dy;
    const off = Math.abs((u - x) * dy - (v - y) * dx);
    if (forward > .1 && off < forward && forward + off < best) {
      best = forward + off;
      next = j;
    }
  }
  return next;
}

/** 与音效、设置、联机无关的棋盘。所有命中只提取裁判提供的候选动作。 */
export class BoardSurface {
  #svg;
  #grid;
  #state;
  #legal = [];
  #from = null;
  #hint = null;
  #focus = null;
  #onMove;
  #onSelect;
  #notify;
  #drag;
  #ignoreClick = false;
  #identity;
  #cells = new Map();

  constructor(svg, onMove, onSelect, notify) {
    this.#notify = notify;
    this.#svg = svg;
    this.#onMove = onMove;
    this.#onSelect = onSelect;
    svg.addEventListener("click", event => {
      if (this.#ignoreClick || this.#drag?.active) return;
      const i = this.#index(event.target);
      if (i !== null) this.#click(i);
    });
    svg.addEventListener("keydown", event => this.#key(event));
    svg.addEventListener("contextmenu", event => { event.preventDefault(); this.clear(); });
    svg.addEventListener("pointerdown", event => this.#beginDrag(event));
    svg.addEventListener("pointermove", event => this.#moveDrag(event));
    svg.addEventListener("pointerup", event => this.#endDrag(event));
    svg.addEventListener("pointercancel", () => this.#cancelDrag());
  }

  /** 更新视角和权限。非局面变化（如在线人数刷新）不会打断选子。 */
  show(state, rotated, canMove, identity) {
    const id = state.variant;
    const rebuild = this.#grid?.id !== id || this.#grid.rotated !== rotated || this.#grid.camps.length !== state.playerIds.length;
    const changed = rebuild || this.#identity !== identity;
    this.#identity = identity;
    this.#state = state;
    this.#legal = canMove ? state.self?.legalActions ?? [] : [];
    if (changed || !canMove) {
      this.#from = this.#hint = null;
      this.#cancelDrag();
    }
    if (rebuild) {
      const focused = this.#svg.contains(document.activeElement);
      this.#build(layout(id, rotated, state.position.camps));
      if (focused) this.#focusCell(this.#focus, true);
    }
    this.#draw(changed);
  }

  /** 提示只画出建议，不代替玩家提交棋步。 */
  suggest(move) {
    this.#hint = move;
    this.#from = move.from < 0 ? null : move.from;
    this.#draw(false);
  }

  /** 清除此刻的选子和提示。 */
  clear() {
    this.#from = this.#hint = null;
    this.#cancelDrag();
    this.#draw(false);
    this.#onSelect(null);
  }

  #build(grid) {
    this.#grid = grid;
    const { w, h, id, indices, centers } = grid;
    const svg = this.#svg;
    const name = getBoardVariant(id).name;
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.setAttribute("aria-label", name + "棋盘，使用方向键选格，回车走棋，Esc 取消");
    svg.parentElement.style.setProperty("--ratio", String(w / h));
    svg.parentElement.dataset.game = id;
    svg.parentElement.parentElement.style.setProperty("--mobile-ratio", String(w / h));
    this.#focus = indices[Math.floor(indices.length / 2)];
    const hit = id === "halma" ? '<circle r="24.7"/>' : id === "junqi"
      ? '<rect x="-40" y="-24" width="80" height="48"/>' : '<rect x="-25" y="-25" width="50" height="50"/>';
    const targets = indices.map(i => `<g data-index="${i}" transform="translate(${centers[i]})" class="board-cell" role="button"
      tabindex="${i === this.#focus ? 0 : -1}">${hit}<g class="aim">${CROSS}</g></g>`).join("");
    svg.innerHTML = `<g class="board-art">${boardArt(grid)}</g><g class="board-state"></g><g class="board-targets">${targets}</g><g class="board-drag"></g>`;
    this.#cells.clear();
    for (const cell of svg.querySelectorAll(".board-cell")) this.#cells.set(Number(cell.dataset.index), cell);
  }

  #draw(animate) {
    const grid = this.#grid;
    const { id, indices, centers } = grid;
    const { position, lastMove, check } = this.#state;
    const { board } = position;
    const sides = boardSides(id, this.#state.playerIds.length);
    const hint = this.#hint;
    const select = this.#from;
    const starts = new Set(this.#legal.map(m => m.from));
    const destinations = new Set(this.#legal.filter(m => m.from === (select ?? -1)).map(m => m.to));
    const behind = [];
    const pieces = [];
    const above = [];
    if (lastMove?.path?.length > 2) behind.push(path(grid, lastMove.path, 'stroke="#005c4f" stroke-width="5" stroke-dasharray="8 6"'));
    for (const i of indices) {
      const value = board[i];
      const center = centers[i];
      const last = lastMove?.to === i;
      const was = lastMove?.from === i;
      const active = i === select;
      const destination = destinations.has(i);
      const cell = this.#cells.get(i);
      const name = pieceName(id, value);
      const label = (value && name !== "暗棋" ? sides[id === "halma" ? seatForPiece(value) : Number(value < 0)] : "") + name;
      const banned = id === "gomoku" && position.forbidden && !position.turn && !value && this.#legal.length && !destination;
      if (banned) above.push(placed(center, '<path d="M-7-7L7 7M-7 7L7-7" stroke="#b12e19" stroke-width="4" stroke-linecap="round"/>'));
      cell.setAttribute("aria-label", squareName(id, i) + " " + (banned ? "黑方禁手" : label || "空位") + (active ? " 已选中" : destination ? " 可落子" : ""));
      cell.setAttribute("aria-disabled", String(!(starts.has(i) || destination)));
      cell.classList.toggle("interactive", starts.has(i) || destination);
      if (last || was || active) {
        if (id === "chess") behind.push(placed(center, `<rect x="-25" y="-25" width="50" height="50" fill="${active ? "#ffc23c" : "#ffeb55"}" opacity=".62"/>`));
        else if (was) behind.push(placed(center, '<circle r="13" fill="#fff4d4" stroke="#935032" opacity=".82"/><circle r="5" fill="#bf4c32"/>'));
      }
      if (value) {
        const flip = id === "reversi" && position.flipped?.includes(i);
        const motion = animate && (last || flip) ? flip ? "flip-in" : "put-in" : "";
        pieces.push(placed(center, `<g data-piece="${i}" class="stone ${motion}">${piece(id, value, sides.length)}</g>`));
      }
      if (active) above.push(placed(center, '<g stroke="#fffdda" stroke-width="4"><circle r="23.2" fill="none"/></g><circle r="23.2" stroke="#087160" stroke-width="2.5" fill="none"/>'));
      if (last && !active) {
        const mark = id === "gomoku" || id === "reversi" ? '<circle r="5" fill="#e44d30" stroke="#ffebbd" stroke-width="1.3"/>'
          : id === "junqi" ? '<rect x="-34" y="-21" width="68" height="43" fill="none" stroke="#b44722" stroke-width="2.4" rx="5"/>'
          : '<g stroke="#f79929" stroke-dasharray="10 5">' + RING + '</g>';
        above.push(placed(center, mark));
      }
      if (check && (id === "chess" ? 6 : 1) * (position.turn ? -1 : 1) === value) {
        above.push(placed(center, '<g stroke="#e53e28">' + RING + '</g>'));
      }
      if (destination && (select !== null || id === "reversi")) {
        const mark = value
          ? '<g stroke="#ffdb8f">' + RING + '</g><circle r="22.5" stroke="#c23620" stroke-width="2.4" stroke-dasharray="7 3" fill="none"/>'
          : id === "reversi" ? '<circle r="8" stroke="#fcf5ce" stroke-opacity=".65" stroke-width="1.4" fill="#e4ffe1" fill-opacity=".28"/>'
          : '<circle r="8" fill="#084e49" fill-opacity=".85" stroke="#f8ffe3" stroke-width="1.6"/>';
        above.push(placed(center, mark));
      }
    }
    if (hint) {
      if (hint.from >= 0) above.push(path(grid, hint.path ?? [hint.from, hint.to], 'stroke="#ffab13" stroke-width="5" stroke-dasharray="5 6"'));
      above.push(placed(centers[hint.to], '<circle r="17.6" stroke="#fff6ce" stroke-width="7" fill="#fff194" fill-opacity=".42"/><circle class="hint-ring" r="17" stroke="#d45e12" fill="none" stroke-width="4"/>'));
    }
    for (const warning of position.warnings ?? []) {
      const color = warning.length === 4 ? "#df361a" : "#e6990b";
      above.push(path(grid, warning.line, `data-warning="${warning.length}" stroke="${color}" stroke-width="5" stroke-dasharray="8 7"`));
    }
    if (position.line?.length) above.push(path(grid, position.line, 'stroke="#f57e32" stroke-width="5.5"'));
    this.#svg.querySelector(".board-state").innerHTML = behind.join("") + pieces.join("") + above.join("");
  }

  #index(element) {
    const cell = element?.closest("[data-index]");
    return cell && this.#svg.contains(cell) ? Number(cell.dataset.index) : null;
  }

  #focusCell(i, keyboard = false) {
    this.#cells.get(this.#focus)?.setAttribute("tabindex", "-1");
    this.#focus = i;
    const cell = this.#cells.get(i);
    cell.setAttribute("tabindex", "0");
    if (keyboard) cell.focus({ preventScroll: true });
  }

  #click(i) {
    this.#focusCell(i);
    if (!this.#legal.length) return;
    const moves = this.#legal.filter(m => m.from === (this.#from ?? -1) && m.to === i);
    if (moves.length) {
      this.#from = this.#hint = null;
      this.#onMove(moves);
      return;
    }
    const { position, variant } = this.#state;
    if (variant === "gomoku" && !position.board[i] && !position.turn && position.forbidden) {
      this.#notify("黑方禁手 · " + forbiddenReason(position.board, i) + "，请换一个落点。");
      return;
    }
    this.#hint = null;
    this.#from = i !== this.#from && this.#legal.some(m => m.from === i) ? i : null;
    this.#draw(false);
    this.#onSelect(this.#from);
  }

  #key(event) {
    const i = this.#index(event.target);
    if (i === null) return;
    if (event.key in ARROWS) this.#focusCell(neighbor(this.#grid, i, ARROWS[event.key]), true);
    else if (event.key === "Enter" || event.key === " ") this.#click(i);
    else if (event.key === "Escape") this.clear();
    else return;
    event.preventDefault();
  }

  #beginDrag(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const i = this.#index(event.target);
    if (i === null || !this.#legal.some(m => m.from === i)) return;
    this.#drag = { i, x: event.clientX, y: event.clientY, pointer: event.pointerId, active: false };
    event.target.setPointerCapture(event.pointerId);
  }

  #moveDrag(event) {
    const drag = this.#drag;
    if (!drag || event.pointerId !== drag.pointer) return;
    const layer = this.#svg.querySelector(".board-drag");
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.active = true;
      this.#from = drag.i;
      this.#hint = null;
      this.#draw(false);
      this.#svg.querySelector(`[data-piece="${drag.i}"]`).style.opacity = ".24";
      layer.innerHTML = piece(this.#grid.id, this.#state.position.board[drag.i], this.#state.playerIds.length);
    }
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(this.#svg.getScreenCTM().inverse());
    layer.setAttribute("transform", `translate(${point.x} ${point.y})`);
  }

  #endDrag(event) {
    const drag = this.#drag;
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!drag.active) { this.#drag = null; return; }
    const to = this.#index(document.elementFromPoint(event.clientX, event.clientY));
    const moves = this.#legal.filter(m => m.from === drag.i && m.to === to);
    this.#cancelDrag();
    this.#from = null;
    this.#draw(false);
    if (moves.length) this.#onMove(moves);
    // 释放捕获后浏览器会在起点补发 click，不能把它当作下一手的选子。
    this.#ignoreClick = true;
    setTimeout(() => { this.#ignoreClick = false; }, 0);
  }

  #cancelDrag() {
    if (this.#drag?.active) {
      this.#svg.querySelector(".board-drag").replaceChildren();
      const origin = this.#svg.querySelector(`[data-piece="${this.#drag.i}"]`);
      if (origin) origin.style.opacity = "";
    }
    this.#drag = null;
  }
}
