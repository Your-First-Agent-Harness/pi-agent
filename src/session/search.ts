/**
 * D58：会话搜索（零依赖扫描，无独立索引）。
 *
 * PI 源码对照：packages/agent/src/harness/session/search.ts 的 ScanningSessionSearch。
 * 教学版把扫描做成纯函数：调用方传入「当前分支路径」的条目（entriesOnBranch），
 * 因此跨分支条目天然不可见；传 allEntries 则是全文件扫描，语义由调用方选择。
 */

import type { AgentMessage } from "../agent/types.ts";
import type { SessionTreeEntry } from "./types.ts";

export interface SearchFilter {
  /** 大小写不敏感子串；空白串视为未提供。 */
  text?: string;
  entryType?: SessionTreeEntry["type"];
  since?: Date;
  until?: Date;
}

export interface SearchOptions extends SearchFilter {
  limit?: number;
  offset?: number;
}

export interface SearchHit {
  entryId: string;
  timestamp: string;
  /** 命中位置在条目可搜索文本中的下标，未提供 text 时为 -1。 */
  matchIndex: number;
  snippet: string;
}

const SNIPPET_RADIUS = 60;

export function searchEntries(
  entries: SessionTreeEntry[],
  options: SearchOptions,
): SearchHit[] {
  const text = options.text?.trim().toLowerCase();
  const hasTimeFilter = options.since !== undefined || options.until !== undefined;
  if (!text && options.entryType === undefined && !hasTimeFilter) {
    return [];
  }

  const hits: SearchHit[] = [];
  for (const entry of entries) {
    if (options.entryType !== undefined && entry.type !== options.entryType) {
      continue;
    }
    const time = Date.parse(entry.timestamp);
    if (options.since !== undefined && time < options.since.getTime()) {
      continue;
    }
    if (options.until !== undefined && time > options.until.getTime()) {
      continue;
    }

    const searchable = entry.type === "message" ? messageText(entry.message) : "";
    const haystack = searchable.toLowerCase();
    const matchIndex = text ? haystack.indexOf(text) : -1;
    if (text && matchIndex === -1) {
      continue;
    }

    hits.push({
      entryId: entry.id,
      timestamp: entry.timestamp,
      matchIndex,
      snippet: buildSnippet(searchable, matchIndex, text?.length),
    });
  }

  const offset = options.offset ?? 0;
  const page = options.limit === undefined ? hits.slice(offset) : hits.slice(offset, offset + options.limit);
  return page;
}

function messageText(message: AgentMessage): string {
  if (message.role === "custom") {
    return message.text;
  }
  return message.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")
    .trim();
}

function buildSnippet(text: string, matchIndex: number, termLength?: number): string {
  if (matchIndex < 0 || termLength === undefined) {
    return text.length <= SNIPPET_RADIUS * 2 ? text : `${text.slice(0, SNIPPET_RADIUS * 2)}…`;
  }
  const start = Math.max(0, matchIndex - SNIPPET_RADIUS);
  const end = Math.min(text.length, matchIndex + termLength + SNIPPET_RADIUS);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}
