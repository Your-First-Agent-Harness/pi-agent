import { describe, expect, it } from "vitest";
import {
  JsonlSessionRepository,
  SessionError,
  type SessionFileStore,
} from "../src/session/index.ts";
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

function ids(): () => string {
  let counter = 0;
  return () => `e${(counter += 1)}`;
}

async function openRepo(): Promise<{ store: MemoryFileStore; repo: JsonlSessionRepository }> {
  const store = new MemoryFileStore();
  const repo = await JsonlSessionRepository.open(store, {
    sessionId: "s1",
    cwd: "/workspace",
    idFactory: ids(),
    clock: () => new Date("2027-01-16T00:00:00Z"),
  });
  return { store, repo };
}

describe("session tree, leaf and branching (D56)", () => {
  it("tracks the current leaf implicitly in a linear session", async () => {
    const { repo } = await openRepo();
    const m1 = await repo.appendMessage(userTextMessage("a"));
    const m2 = await repo.appendMessage(userTextMessage("b"));

    expect(repo.getCurrentLeaf()).toBe(m2.id);
    expect(repo.entriesOnBranch().map((entry) => entry.id)).toEqual([m1.id, m2.id]);
    expect(repo.messagesOnBranch().map((message) => message.role)).toEqual(["user", "user"]);
  });

  it("forks inside one file: branch entries parent onto the chosen leaf", async () => {
    const { repo } = await openRepo();
    const m1 = await repo.appendMessage(userTextMessage("m1"));
    const m2 = await repo.appendMessage(userTextMessage("m2"));
    const m3 = await repo.appendMessage(assistantTextMessage("m3"));

    // 从 m2 分叉：m3 留在原分支，新消息挂在 m2 下
    const leaf = await repo.forkFrom(m2.id);
    expect(leaf.type).toBe("leaf");
    expect(leaf.targetId).toBe(m2.id);
    expect(repo.getCurrentLeaf()).toBe(m2.id);

    const m4 = await repo.appendMessage(userTextMessage("m4 on branch"));
    expect(m4.parentId).toBe(m2.id);

    const branchIds = repo.entriesOnBranch().map((entry) => entry.id);
    expect(branchIds).toEqual([m1.id, m2.id, m4.id]);
    expect(branchIds).not.toContain(m3.id);

    // 切回原分支
    await repo.setLeaf(m3.id);
    expect(repo.entriesOnBranch().map((entry) => entry.id)).toEqual([m1.id, m2.id, m3.id]);
  });

  it("persists leaf entries so reopen rebuilds the active branch", async () => {
    const { store, repo } = await openRepo();
    const m1 = await repo.appendMessage(userTextMessage("m1"));
    const m2 = await repo.appendMessage(userTextMessage("m2"));
    await repo.appendMessage(userTextMessage("m3"));
    await repo.forkFrom(m2.id);
    const m4 = await repo.appendMessage(userTextMessage("m4"));
    expect(m4.parentId).toBe(m2.id);

    // 全新仓库实例从同一文件重建，游标来自最后一条 leaf 条目而非内存
    let counter = 100;
    const reopened = await JsonlSessionRepository.open(store, {
      sessionId: "s1",
      cwd: "/workspace",
      idFactory: () => `e${(counter += 1)}`,
      clock: () => new Date("2027-01-16T00:00:00Z"),
    });
    expect(reopened.getCurrentLeaf()).toBe(m4.id);
    expect(reopened.entriesOnBranch().map((entry) => entry.id)).toEqual([m1.id, m2.id, m4.id]);

    const m5 = await reopened.appendMessage(userTextMessage("m5 after reopen"));
    expect(m5.parentId).toBe(m4.id);
  });

  it("rejects unknown leaf targets and reports dangling parent chains", async () => {
    const { repo } = await openRepo();
    await repo.appendMessage(userTextMessage("only"));
    await expect(repo.setLeaf("ghost")).rejects.toThrow(/unknown leaf target/);

    // 手工构造悬空 parent 的损坏文件
    const broken = new MemoryFileStore();
    broken.content = JSON.stringify({ type: "session", version: 3, id: "x", timestamp: "t", cwd: "/w" }) + "\n"
      + JSON.stringify({ type: "message", id: "a", parentId: "missing", timestamp: "t", message: userTextMessage("x") }) + "\n";
    const dangling = await JsonlSessionRepository.open(broken, {
      sessionId: "x",
      cwd: "/w",
      idFactory: ids(),
    });
    expect(() => dangling.entriesOnBranch("a")).toThrow(SessionError);
    expect(() => dangling.entriesOnBranch("a")).toThrow(/dangling parent/);
  });

  it("detects parent cycles as corruption rather than looping forever", async () => {
    const store = new MemoryFileStore();
    const header = JSON.stringify({ type: "session", version: 3, id: "x", timestamp: "t", cwd: "/w" });
    const a = JSON.stringify({ type: "message", id: "a", parentId: "b", timestamp: "t", message: userTextMessage("a") });
    const b = JSON.stringify({ type: "message", id: "b", parentId: "a", timestamp: "t", message: userTextMessage("b") });
    store.content = `${header}\n${a}\n${b}\n`;
    const repo = await JsonlSessionRepository.open(store, {
      sessionId: "x",
      cwd: "/w",
      idFactory: ids(),
    });
    expect(() => repo.entriesOnBranch("a")).toThrow(/parent cycle/);
  });
});
