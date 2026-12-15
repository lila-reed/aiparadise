import { createRequire } from 'node:module';

/** npm git 的行级差异，位置为各版本自身的零基行号。 */
interface LineChange {
  /** 加号来自新版本，减号来自旧版本。 */
  action: '+' | '-';
  /** 在对应版本中的下标。 */
  position: number;
  /** 原始文本，包含行末换行符。 */
  element: string;
}

const { Difference } = createRequire(import.meta.url)('git') as {
  Difference: { LCS: { diff(before: string[], after: string[]): LineChange[][] } };
};
/** 保留逐行换行方式及文件末尾是否有换行。 */
const SOURCE_LINES = /[^\n]*\n|[^\n]+$/g;
/** 限制 npm git 在高度重复输入上的比较规模。 */
const MAX_LINE_PAIRS = 1_000_000;
/** 控制发给模型的差异文本体积。 */
const MAX_DIFF_CHARACTERS = 12_000;

/** 比较相同任务的两个提交。大范围重写时报告共同前缀和后缀之间的变更。 */
function compareSubmissionSources(before: string, after: string) {
  const oldLines = before.match(SOURCE_LINES) ?? [];
  const newLines = after.match(SOURCE_LINES) ?? [];
  let start = 0;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (start < Math.min(oldEnd, newEnd) && oldLines[start] === newLines[start]) start++;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const removed = oldLines.slice(start, oldEnd);
  const added = newLines.slice(start, newEnd);
  const exact = removed.length * added.length <= MAX_LINE_PAIRS;
  const edits = exact ? Difference.LCS.diff(removed, added).flat() : [
    ...removed.map((element, position): LineChange => ({ action: '-', position, element })),
    ...added.map((element, position): LineChange => ({ action: '+', position, element })),
  ];
  const changes = edits.map(({ action, position, element }) =>
    `${action}${start + position + 1} ${JSON.stringify(element)}`).join('\n');
  return { changes: changes.slice(0, MAX_DIFF_CHARACTERS), truncated: changes.length > MAX_DIFF_CHARACTERS, exact };
}

export { compareSubmissionSources };
