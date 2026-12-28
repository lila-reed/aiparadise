import { MahjongScoreMode } from "./mahjong_constants.js";
import { nextIndicatorFace } from "./mahjong_tiles.js";

/** 四张岭上牌之后是五组表、里指示牌。 */
const MAX_REPLACEMENTS = 4;
const INDICATOR_PAIR_SIZE = 2;

/** 管理实体牌墙的摸牌边界、明暗指示牌和可供单机测试交换的位置。 */
export class MahjongWall {
  /** 保留发牌记录原序，任何交换只在本局副本中进行。 */
  constructor(tiles, rules) {
    this.tiles = [...tiles];
    this.head = 0;
    this.tail = tiles.length - 1;
    this.stop = tiles.length - rules.reserveTiles;
    this.fixedDeadWall = rules.scoreMode === MahjongScoreMode.Riichi;
    this.wildFromNext = rules.wildFromNext;
    this.indicator = rules.useWildTile && !rules.wildFromNext ? this.stop : null;
  }

  /** 先发庄家第十四张，再从活牌翻出赖子指示牌。 */
  revealWildIndicator() {
    if (this.wildFromNext) this.indicator = this.head++;
  }

  /** 已经亮明、不能再摸入手的实体牌。 */
  get indicatorTile() {
    return this.indicator === null ? null : this.tiles[this.indicator];
  }

  /** 万能牌与日麻加番的宝牌互相独立。 */
  get wildTile() {
    return this.wildFromNext ? nextIndicatorFace(this.indicatorTile, true) : this.indicatorTile;
  }

  /** 里宝牌只在确认立直和牌后由裁判取得，不进入合法动作和听口提示。 */
  indicators(hidden = false) {
    if (!this.fixedDeadWall) return [];
    const first = this.tiles.length - MAX_REPLACEMENTS - 1 - Number(hidden);
    const count = this.tiles.length - this.tail;
    return Array.from({ length: count }, (_, i) => this.tiles[first - i * INDICATOR_PAIR_SIZE]);
  }

  /** 剩余正常摸牌张数。 */
  get liveCount() {
    return Math.max(0, Math.min(this.stop, this.tail + 1) - this.head);
  }

  /** 补牌跨过指示牌。日麻只可从王牌取四次，每次从活牌末尾补入一张。 */
  get replacementIndex() {
    if (this.fixedDeadWall && (!this.liveCount || this.tail < this.tiles.length - MAX_REPLACEMENTS)) return -1;
    return this.tail === this.indicator ? this.tail - 1 : this.tail;
  }

  /** 从墙头或墙尾取一张，无可用牌时返回 null。 */
  draw(replacement) {
    if (!replacement) return this.liveCount > 0 ? this.tiles[this.head++] : null;
    const index = this.replacementIndex;
    if (index < this.head) return null;
    this.tail = index - 1;
    if (this.fixedDeadWall) this.stop--;
    return this.tiles[index];
  }

  /** 只列出仍可摸到的实体，测试交换不能改写指示牌和里宝牌。 */
  *remainingIndices() {
    const end = Math.min(this.stop, this.tail + 1);
    for (let i = this.head; i < end; i++) yield i;
    const start = this.fixedDeadWall ? Math.max(this.tiles.length - MAX_REPLACEMENTS, this.tail + 1 - this.liveCount)
      : Math.max(this.head, this.stop);
    for (let i = this.tail; i >= start; i--) {
      if (i !== this.indicator) yield i;
    }
  }
}
