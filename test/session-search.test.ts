import { describe, expect, it } from "vitest";
import {
  InMemorySessionRepository,
  searchEntries,
  type SessionRepository,
} from "../src/session/index.ts";
import { assistantTextMessage, userTextMessage } from "../src/ai/types.ts";

function ids(): () => string {
  let counter = 0;
  return () => `e${(counter += 1)}`;
}

function clockAt(hour: number): () => Date {
  return () => new Date(Date.UTC(2027, 0, 18, hour));
}

async function branchedRepo(): Promise<SessionRepository> {
  let hour = 9;
  const repo = InMemorySessionRepository.create("s1", {
    idFactory: ids(),
    clock: () => new Date(Date.UTC(2027, 0, 18, hour++)),
  });
  await repo.appendMessage(userTextMessage("部署流程文档：先跑测试再发布"));
  const m2 = await repo.appendMessage(assistantTextMessage("收到，部署关键词是 deploy"));
  await repo.appendMessage(userTextMessage("原分支第三条：回滚方案"));
  await repo.forkFrom(m2.id);
  await repo.appendMessage(userTextMessage("新分支：deploy 脚本改成蓝绿部署"));
  return repo;
}

describe("session search (D58)", () => {
  it("matches case-insensitive substrings on the current branch only", async () => {
    const repo = await branchedRepo();

    // 当前分支停在 fork 后的新消息，原分支第三条不可见
    const hits = repo.search({ text: "deploy" });
    expect(hits.map((hit) => hit.entryId)).toEqual(["e2", "e5"]);
    expect(hits[0]!.matchIndex).toBeGreaterThanOrEqual(0);
    expect(hits[0]!.snippet).toContain("deploy");

    expect(repo.search({ text: "回滚" })).toHaveLength(0);
  });

  it("can scan the whole file when given allEntries explicitly", async () => {
    const repo = await branchedRepo();
    const all = searchEntries((repo as InMemorySessionRepository).allEntries, {
      text: "回滚",
    });
    expect(all).toHaveLength(1);
    expect(all[0]!.entryId).toBe("e3");
  });

  it("filters by entry type and time window", async () => {
    const repo = InMemorySessionRepository.create("s2", {
      idFactory: ids(),
      clock: () => clockAt(10)(),
    });
    const alpha = await repo.appendMessage(userTextMessage("alpha"));
    await repo.setLeaf(alpha.id);

    // leaf 条目不在分支内容链上，类型过滤走全文件扫描入口
    const leafHits = searchEntries(repo.allEntries, { entryType: "leaf" });
    expect(leafHits).toHaveLength(1);
    expect(leafHits[0]!.entryId).toBe("e2");
    expect(repo.search({ entryType: "message" })).toHaveLength(1);

    const before = repo.search({ until: new Date(Date.UTC(2027, 0, 18, 9, 59)) });
    expect(before).toHaveLength(0);
    const after = repo.search({ since: new Date(Date.UTC(2027, 0, 18, 9)) });
    expect(after.length).toBeGreaterThan(0);
  });

  it("paginates with offset and limit in stable branch order", async () => {
    const repo = await branchedRepo();
    const page1 = repo.search({ text: "部署", limit: 1 });
    const page2 = repo.search({ text: "部署", limit: 1, offset: 1 });
    expect(page1).toHaveLength(1);
    expect(page2).toHaveLength(1);
    expect(page1[0]!.entryId).not.toBe(page2[0]!.entryId);
    expect(repo.search({ text: "部署", offset: 99 })).toHaveLength(0);
  });

  it("returns nothing for blank queries without other filters", () => {
    const entries = [
      {
        type: "message" as const,
        id: "x",
        parentId: null,
        timestamp: new Date().toISOString(),
        message: userTextMessage("anything"),
      },
    ];
    expect(searchEntries(entries, { text: "   " })).toEqual([]);
    expect(searchEntries(entries, {})).toEqual([]);
  });

  it("builds snippets centered on the match with ellipsis guards", async () => {
    const repo = InMemorySessionRepository.create("s3", { idFactory: ids() });
    await repo.appendMessage(userTextMessage(`${"x".repeat(80)} TARGET ${"y".repeat(80)}`));
    const [hit] = repo.search({ text: "target" });
    expect(hit?.snippet.startsWith("…")).toBe(true);
    expect(hit?.snippet.endsWith("…")).toBe(true);
    expect(hit?.snippet).toContain("TARGET");
  });
});
