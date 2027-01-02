/** 预设棋盘仅替换宽高，豆子、生命等沿用该阶段的规则。 */
const SIZES = Object.freeze({ compact: [12, 12], wide: [32, 16], large: [32, 32] });
export const SNAKE_BOARDS = Object.freeze({
  board: '自定义棋盘', compact: '紧凑 · 12×12', wide: '横向 · 32×16', large: '宽阔 · 32×32',
});

export function snakeBoardRules(rules, map) {
  if (map === 'board') return rules;
  if (!Object.hasOwn(SIZES, map)) throw new Error('未知棋盘');
  const [width, height] = SIZES[map];
  return { ...rules, width, height };
}
