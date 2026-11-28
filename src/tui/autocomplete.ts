/**
 * D81：路径自动补全。
 *
 * PI 源码对照：packages/tui/src/autocomplete.ts、fuzzy.ts。
 * 两级匹配：精确前缀优先（补全场景的主路径），其次保序子序列模糊匹配；
 * 打分只依赖字符串本身，纯函数、零 I/O，文件系统候选由调用方注入。
 */

export interface Completion {
  value: string;
  score: number;
  /** 命中方式，UI 可据此分组展示。 */
  match: "prefix" | "fuzzy" | "exact";
}

/**
 * 子序列匹配打分：查询字符按顺序出现在候选中即命中。
 * 连续命中、靠前命中加分；返回 null 表示不匹配。
 */
export function fuzzyScore(candidate: string, query: string): number | null {
  if (query.length === 0) {
    return null;
  }
  const haystack = candidate.toLowerCase();
  const needle = query.toLowerCase();
  let score = 0;
  let queryIndex = 0;
  let consecutive = 0;

  for (let i = 0; i < haystack.length && queryIndex < needle.length; i += 1) {
    if (haystack[i] === needle[queryIndex]) {
      queryIndex += 1;
      consecutive += 1;
      // 越靠前、越连续，分越高
      score += 100 - i + consecutive * 10;
    } else {
      consecutive = 0;
    }
  }
  return queryIndex === needle.length ? score : null;
}

/** 对候选列表补全，按 exact > prefix > fuzzy 与分数降序排序。 */
export function completePath(candidates: string[], query: string): Completion[] {
  if (query.length === 0) {
    return [];
  }
  const results: Completion[] = [];
  for (const candidate of candidates) {
    if (candidate === query) {
      results.push({ value: candidate, score: Number.MAX_SAFE_INTEGER, match: "exact" });
      continue;
    }
    if (candidate.toLowerCase().startsWith(query.toLowerCase())) {
      // 前缀匹配：剩余部分越短分越高
      results.push({
        value: candidate,
        score: 1_000_000 - candidate.length,
        match: "prefix",
      });
      continue;
    }
    const score = fuzzyScore(candidate, query);
    if (score !== null) {
      results.push({ value: candidate, score, match: "fuzzy" });
    }
  }
  return results.sort((a, b) => b.score - a.score || a.value.localeCompare(b.value));
}

/**
 * 补全会话：维护候选与当前高亮，Tab/Shift-Tab 语义由调用方映射成
 * next/previous；无候选时所有操作安全无操作。
 */
export class CompletionModel {
  private items: Completion[] = [];
  private selectedIndex = 0;

  update(candidates: string[], query: string): Completion[] {
    this.items = completePath(candidates, query);
    this.selectedIndex = 0;
    return this.items;
  }

  get selected(): Completion | undefined {
    return this.items[this.selectedIndex];
  }

  get options(): Completion[] {
    return [...this.items];
  }

  next(): Completion | undefined {
    if (this.items.length === 0) {
      return undefined;
    }
    this.selectedIndex = (this.selectedIndex + 1) % this.items.length;
    return this.selected;
  }

  previous(): Completion | undefined {
    if (this.items.length === 0) {
      return undefined;
    }
    this.selectedIndex = (this.selectedIndex - 1 + this.items.length) % this.items.length;
    return this.selected;
  }

  clear(): void {
    this.items = [];
    this.selectedIndex = 0;
  }
}
