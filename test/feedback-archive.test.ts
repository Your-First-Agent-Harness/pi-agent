import { describe, expect, it } from "vitest";
import {
  type FeedbackEntry,
  groupByStatus,
  renderFeedbackMarkdown,
} from "../src/feedback/archive.ts";

const entries: FeedbackEntry[] = [
  {
    id: "FB-1",
    title: "希望支持 MCP",
    source: "github",
    status: "accepted",
    receivedAt: "2026-11-28",
  },
  {
    id: "FB-2",
    title: "安装报错",
    source: "wechat",
    status: "new",
    receivedAt: "2026-11-29",
    note: "Node 版本过低",
  },
  {
    id: "FB-3",
    title: "增加语音输入",
    source: "douyin",
    status: "rejected",
    receivedAt: "2026-11-29",
  },
];

describe("groupByStatus", () => {
  it("keeps all four buckets in fixed order even when empty", () => {
    const groups = groupByStatus(entries);
    expect([...groups.keys()]).toEqual([
      "new",
      "triaged",
      "accepted",
      "rejected",
    ]);
    expect(groups.get("new")).toHaveLength(1);
    expect(groups.get("triaged")).toEqual([]);
    expect(groups.get("accepted")?.[0]?.id).toBe("FB-1");
  });
});

describe("renderFeedbackMarkdown", () => {
  it("renders a deterministic archive document with counts", () => {
    const markdown = renderFeedbackMarkdown(entries, "2026-11-30");
    expect(markdown).toContain("# 反馈归档（2026-11-30）");
    expect(markdown).toContain("共 3 条反馈");
    expect(markdown).toContain("## new（1）");
    expect(markdown).toContain("## triaged（0）");
    expect(markdown).toContain("[FB-2] 安装报错");
    expect(markdown).toContain("Node 版本过低");
  });

  it("handles an empty inbox", () => {
    const markdown = renderFeedbackMarkdown([], "2026-11-30");
    expect(markdown).toContain("共 0 条反馈");
    expect(markdown.match(/_无_/g)).toHaveLength(4);
  });
});
