import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import {
  InMemorySessionRepository,
  JsonlSessionRepository,
  SessionError,
  type SessionFileStore,
  type SessionRepository,
} from "../src/session/index.ts";
import { SqliteSessionRepository } from "../src/session/sqlite/index.ts";
import { assistantTextMessage, userTextMessage } from "../src/ai/types.ts";

class MemoryFileStore implements SessionFileStore {
  content: string | null = null;
  async read(): Promise<string | null> {
    return this.content;
  }
  async write(content: string): Promise<void> {
    this.content = content;
  }
  async append(line: string): Promise<void> {
    this.content = (this.content ?? "") + line;
  }
}

function idFactory(): () => string {
  let counter = 0;
  return () => `e${(counter += 1)}`;
}

const clock = (): Date => new Date("2027-01-17T00:00:00Z");

/**
 * D57 契约测试：内存与 JSONL 两个实现必须表现一致。
 * 新增存储后端（D62 的 SQLite）时进这张表即可获得同样的行为保证。
 */
const factories: Array<[string, () => Promise<SessionRepository>]> = [
  [
    "InMemorySessionRepository",
    async () => InMemorySessionRepository.create("contract", { idFactory: idFactory(), clock }),
  ],
  [
    "JsonlSessionRepository",
    async () =>
      JsonlSessionRepository.open(new MemoryFileStore(), {
        sessionId: "contract",
        cwd: "/workspace",
        idFactory: idFactory(),
        clock,
      }),
  ],
  [
    "SqliteSessionRepository",
    async () =>
      SqliteSessionRepository.open(new DatabaseSync(":memory:"), {
        sessionId: "contract",
        cwd: "/workspace",
        idFactory: idFactory(),
        clock,
      }),
  ],
];

describe.each(factories)("SessionRepository contract: %s", (_name, makeRepo) => {
  it("chains linear messages by parentId and tracks implicit leaf", async () => {
    const repo = await makeRepo();
    const m1 = await repo.appendMessage(userTextMessage("a"));
    const m2 = await repo.appendMessage(assistantTextMessage("b"));

    expect(m1.parentId).toBeNull();
    expect(m2.parentId).toBe(m1.id);
    expect(repo.getCurrentLeaf()).toBe(m2.id);
    expect(repo.length).toBe(2);
    expect(repo.messagesOnBranch().map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("forks and navigates branches without touching shared ancestors", async () => {
    const repo = await makeRepo();
    const m1 = await repo.appendMessage(userTextMessage("m1"));
    const m2 = await repo.appendMessage(userTextMessage("m2"));
    const m3 = await repo.appendMessage(assistantTextMessage("m3"));

    await repo.forkFrom(m2.id);
    const m4 = await repo.appendMessage(userTextMessage("m4"));
    expect(m4.parentId).toBe(m2.id);
    expect(repo.entriesOnBranch().map((entry) => entry.id)).toEqual([m1.id, m2.id, m4.id]);

    await repo.setLeaf(m3.id);
    expect(repo.entriesOnBranch().map((entry) => entry.id)).toEqual([m1.id, m2.id, m3.id]);
    expect(repo.getCurrentLeaf()).toBe(m3.id);
  });

  it("rejects unknown leaf targets", async () => {
    const repo = await makeRepo();
    await repo.appendMessage(userTextMessage("x"));
    await expect(repo.setLeaf("ghost")).rejects.toThrow(SessionError);
    await expect(repo.setLeaf("ghost")).rejects.toThrow(/unknown leaf target/);
  });

  it("D69: persists compaction markers on the branch without polluting message views", async () => {
    const repo = await makeRepo();
    const m1 = await repo.appendMessage(userTextMessage("a"));
    await repo.appendMessage(assistantTextMessage("b"));
    const compaction = await repo.appendCompaction({
      summary: "checkpoint",
      firstKeptEntryId: m1.id,
      tokensBefore: 42,
    });
    expect(compaction.type).toBe("compaction");
    expect(compaction.firstKeptEntryId).toBe(m1.id);
    expect(compaction.tokensBefore).toBe(42);

    const branchKinds = repo.branchEntries().map((entry) => entry.type);
    expect(branchKinds).toContain("compaction");
    // 消息视图与分支回溯保持只含消息，compaction 是独立标记
    expect(repo.messagesOnBranch()).toHaveLength(2);
    expect(repo.entriesOnBranch().every((entry) => entry.type === "message")).toBe(true);

    await expect(
      repo.appendCompaction({ summary: "x", firstKeptEntryId: "ghost", tokensBefore: 1 }),
    ).rejects.toThrow(SessionError);
  });

  it("D70: persists branch summary markers with cumulative file lists", async () => {
    const repo = await makeRepo();
    const m1 = await repo.appendMessage(userTextMessage("a"));
    await repo.forkFrom(m1.id);
    const tip = await repo.appendMessage(userTextMessage("branch work"));
    const marker = await repo.appendBranchSummary({
      summary: "explored alternative",
      fromId: tip.id,
      readFiles: ["/src/a.ts"],
      modifiedFiles: ["/src/b.ts"],
    });
    expect(marker.type).toBe("branch_summary");
    expect(marker.fromId).toBe(tip.id);
    expect(marker.readFiles).toEqual(["/src/a.ts"]);

    const persisted = repo.branchEntries().find((entry) => entry.type === "branch_summary");
    expect(persisted?.type === "branch_summary" && persisted.modifiedFiles).toEqual(["/src/b.ts"]);
    // 防御拷贝：外部改数组不影响仓库内状态
    marker.modifiedFiles.push("/tampered");
    const again = repo.getEntry(marker.id);
    expect(again?.type === "branch_summary" && again.modifiedFiles).toEqual(["/src/b.ts"]);

    await expect(
      repo.appendBranchSummary({
        summary: "x",
        fromId: "ghost",
        readFiles: [],
        modifiedFiles: [],
      }),
    ).rejects.toThrow(SessionError);
  });

  it("returns defensive copies", async () => {
    const repo = await makeRepo();
    const entry = await repo.appendMessage(userTextMessage("locked"));
    entry.id = "tampered";
    const snapshot = repo.entriesOnBranch();
    snapshot.pop();
    expect(repo.getEntry("e1")?.id).toBe("e1");
    expect(repo.entriesOnBranch()).toHaveLength(1);
  });
});
