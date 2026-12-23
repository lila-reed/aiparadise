/** 优先选择全桌还没说过的线索，用完后优先复用最早说过的。 */
export function undercoverClue(clues: readonly string[], history: readonly { text: string | null }[]) {
  if (!clues.length) return '我还没想好怎么形容，先听听大家的。';
  const said = history.map(item => item.text);
  return clues.reduce((best, clue) => said.lastIndexOf(clue) < said.lastIndexOf(best) ? clue : best);
}
