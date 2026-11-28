/**
 * D26：外部反馈归档。
 *
 * 对照 personal-agent 的 archive-feedback：把收件箱里的 issue/建议按状态分组，
 * 渲染成可提交的 Markdown；纯函数部分全部可测，文件 I/O 留在脚本里。
 */

export type FeedbackStatus = "new" | "triaged" | "accepted" | "rejected";

export interface FeedbackEntry {
  id: string;
  title: string;
  source: string;
  status: FeedbackStatus;
  receivedAt: string;
  note?: string;
}

const STATUS_ORDER: readonly FeedbackStatus[] = [
  "new",
  "triaged",
  "accepted",
  "rejected",
];

export function groupByStatus(
  entries: FeedbackEntry[],
): Map<FeedbackStatus, FeedbackEntry[]> {
  const groups = new Map<FeedbackStatus, FeedbackEntry[]>(
    STATUS_ORDER.map((status) => [status, []]),
  );
  for (const entry of entries) {
    groups.get(entry.status)?.push(entry);
  }
  return groups;
}

export function renderFeedbackMarkdown(
  entries: FeedbackEntry[],
  archivedAt: string,
): string {
  const groups = groupByStatus(entries);
  const lines: string[] = [
    `# 反馈归档（${archivedAt}）`,
    "",
    `共 ${entries.length} 条反馈。`,
    "",
  ];

  for (const status of STATUS_ORDER) {
    const bucket = groups.get(status) ?? [];
    lines.push(`## ${status}（${bucket.length}）`);
    if (bucket.length === 0) {
      lines.push("", "_无_", "");
      continue;
    }
    lines.push("");
    for (const entry of bucket) {
      lines.push(
        `- [${entry.id}] ${entry.title}（来源：${entry.source}，${entry.receivedAt}）${
          entry.note ? ` — ${entry.note}` : ""
        }`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}
