/**
 * D34：精确编辑与 unified diff。
 *
 * PI 源码对照：packages/agent/src/harness/tools/edit.ts、edit-diff.ts。
 * oldString 必须在文件中唯一匹配：0 次报 not found，多次报 ambiguous 并给行号，
 * 只有恰好 1 次才执行替换。
 */

export interface MatchResult {
  index: number;
  line: number;
}

export function findUniqueMatch(content: string, oldString: string): MatchResult {
  if (oldString.length === 0) {
    throw new Error("oldString must not be empty");
  }
  const matches: number[] = [];
  let from = 0;
  while (true) {
    const index = content.indexOf(oldString, from);
    if (index === -1) {
      break;
    }
    matches.push(index);
    from = index + 1;
  }

  if (matches.length === 0) {
    throw new Error("oldString not found in file");
  }
  if (matches.length > 1) {
    const lines = matches.map((index) => content.slice(0, index).split("\n").length);
    throw new Error(`oldString is ambiguous, matched ${matches.length} times at lines ${lines.join(", ")}`);
  }

  const index = matches[0] as number;
  return { index, line: content.slice(0, index).split("\n").length };
}

export function replaceOnce(content: string, oldString: string, newString: string): string {
  const { index } = findUniqueMatch(content, oldString);
  return content.slice(0, index) + newString + content.slice(index + oldString.length);
}

/** 教学版 unified diff：单 hunk，带 1 起始行号。 */
export function createUnifiedDiff(
  path: string,
  before: string,
  after: string,
): string {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  const hunkStart = firstDifferentLine(beforeLines, afterLines);
  const beforeEnd = lastDifferentLine(beforeLines, afterLines);
  const afterEnd = lastDifferentLine(afterLines, beforeLines);

  const oldSlice = beforeLines.slice(hunkStart, beforeEnd + 1);
  const newSlice = afterLines.slice(hunkStart, afterEnd + 1);

  const lines = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${hunkStart + 1},${oldSlice.length} +${hunkStart + 1},${newSlice.length} @@`,
    ...oldSlice.map((line) => `-${line}`),
    ...newSlice.map((line) => `+${line}`),
  ];
  return lines.join("\n");
}

function firstDifferentLine(a: string[], b: string[]): number {
  const max = Math.min(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    if (a[i] !== b[i]) {
      return i;
    }
  }
  return Math.max(0, max - 1);
}

function lastDifferentLine(a: string[], b: string[]): number {
  const minLength = Math.min(a.length, b.length);
  for (let i = 0; i < minLength; i += 1) {
    const ai = a.length - 1 - i;
    const bi = b.length - 1 - i;
    if (a[ai] !== b[bi]) {
      return ai;
    }
  }
  return a.length - 1;
}
