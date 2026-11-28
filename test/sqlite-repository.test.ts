import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteSessionRepository } from "../src/session/sqlite/index.ts";
import { SessionError } from "../src/session/index.ts";
import { userTextMessage } from "../src/ai/types.ts";

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-agent-sqlite-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("SqliteSessionRepository (D62)", () => {
  it("persists to a file and rebuilds tree state on reopen", async () => {
    const path = join(dir, "session.db");
    const idFactory = (() => {
      let n = 0;
      return () => `e${(n += 1)}`;
    })();

    const db1 = new DatabaseSync(path);
    const repo1 = SqliteSessionRepository.open(db1, {
      sessionId: "sqlite-1",
      cwd: "/workspace",
      idFactory,
    });
    const m1 = await repo1.appendMessage(userTextMessage("first"));
    await repo1.appendMessage(userTextMessage("second"));
    await repo1.forkFrom(m1.id);
    await repo1.appendMessage(userTextMessage("branch"));
    db1.close();

    const db2 = new DatabaseSync(path);
    const repo2 = SqliteSessionRepository.open(db2, {
      sessionId: "sqlite-1",
      cwd: "/workspace",
      idFactory,
    });
    expect(repo2.length).toBe(5); // 3 message + 2 leaf
    expect(repo2.getCurrentLeaf()).toBe("e4"); // 最后一条 leaf 指向分叉分支的新消息
    const branch = repo2.messagesOnBranch().map((message) =>
      message.role === "custom"
        ? message.text
        : message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
    );
    expect(branch).toEqual(["first", "branch"]);
    db2.close();
  });

  it("rejects reopening with a mismatched session id", () => {
    const db = new DatabaseSync(":memory:");
    SqliteSessionRepository.open(db, { sessionId: "original", cwd: "/w" });
    expect(() =>
      SqliteSessionRepository.open(db, { sessionId: "intruder", cwd: "/w" }),
    ).toThrow(SessionError);
    db.close();
  });

  it("survives the shared contract behaviors on a fresh database", async () => {
    const db = new DatabaseSync(":memory:");
    const repo = SqliteSessionRepository.open(db, {
      sessionId: "contract-sqlite",
      cwd: "/w",
      idFactory: (() => {
        let n = 0;
        return () => `e${(n += 1)}`;
      })(),
    });
    const m1 = await repo.appendMessage(userTextMessage("a"));
    const m2 = await repo.appendMessage(userTextMessage("b"));
    expect(m2.parentId).toBe(m1.id);
    await expect(repo.setLeaf("ghost")).rejects.toThrow(/unknown leaf target/);
    db.close();
  });
});
