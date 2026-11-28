import { describe, expect, it } from "vitest";
import {
  JsonlSessionRepository,
  SessionError,
  recoverSessionText,
  type SessionFileStore,
} from "../src/session/index.ts";
import { userTextMessage } from "../src/ai/types.ts";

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

function header(): string {
  return JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "t0", cwd: "/w" });
}
function messageLine(id: string, parentId: string | null): string {
  return JSON.stringify({
    type: "message",
    id,
    parentId,
    timestamp: "t1",
    message: userTextMessage(id),
  });
}
function leafLine(id: string, targetId: string | null): string {
  return JSON.stringify({ type: "leaf", id, parentId: null, timestamp: "t2", targetId });
}

describe("crash injection recovery (D59)", () => {
  it("leaves a healthy file untouched and reports no recovery", () => {
    const text = `${header()}\n${messageLine("e1", null)}\n`;
    const result = recoverSessionText(text);
    expect(result.recovered).toBe(false);
    expect(result.droppedLines).toBe(0);
    expect(result.text).toBe(text);
  });

  it("drops a single truncated tail line left by SIGKILL mid-append", () => {
    const good = `${header()}\n${messageLine("e1", null)}\n${leafLine("e2", "e1")}\n`;
    const crashed = `${good}${JSON.stringify({ type: "message", id: "e3", parentId: "e2" }).slice(0, 30)}`;

    const result = recoverSessionText(crashed);
    expect(result.recovered).toBe(true);
    expect(result.droppedLines).toBe(1);
    expect(result.droppedContent).toContain('"id":"e3"');

    const reparsed = recoverSessionText(result.text);
    expect(reparsed.recovered).toBe(false);
  });

  it("refuses to drop a corrupted line that is not the tail", () => {
    const corrupted = `${header()}\n{broken-middle}\n${messageLine("e2", "e1")}\n`;
    expect(() => recoverSessionText(corrupted)).toThrow(SessionError);
    try {
      recoverSessionText(corrupted);
    } catch (error) {
      expect((error as SessionError).line).toBe(2);
      expect((error as SessionError).message).toContain("corruption");
    }
  });

  it("cannot recover a broken header", () => {
    expect(() => recoverSessionText('{"type":"oops"}\n')).toThrow(/session header/);
    expect(() => recoverSessionText("")).toThrow(/empty/);
  });

  it("repository.recover rebuilds state from the repaired file and accepts new writes", async () => {
    const store = new MemoryFileStore();
    const repo = await JsonlSessionRepository.open(store, {
      sessionId: "s1",
      cwd: "/w",
      idFactory: (() => {
        let n = 0;
        return () => `e${(n += 1)}`;
      })(),
    });
    const committed = await repo.appendMessage(userTextMessage("committed"));

    // 模拟 SIGKILL：写入最后一行时被截断（无换行、JSON 不完整）
    const crashedText = `${store.content ?? ""}{"type":"message","id":"ghost","par`;
    store.content = crashedText;

    const { repo: repaired, recovery } = await JsonlSessionRepository.recover(store, {
      sessionId: "s1",
      cwd: "/w",
    });
    expect(recovery.recovered).toBe(true);
    expect(repaired.length).toBe(1);
    expect(repaired.getCurrentLeaf()).toBe(committed.id);

    const next = await repaired.appendMessage(userTextMessage("after recovery"));
    expect(next.parentId).toBe(committed.id);
    // 恢复后再次崩溃：仍是单行尾部可恢复，分支消息一条不丢
    store.content = `${store.content ?? ""}{"type":"leaf","id":"x"`;
    const second = await JsonlSessionRepository.recover(store, { sessionId: "s1", cwd: "/w" });
    expect(second.recovery.droppedLines).toBe(1);
    expect(second.repo.messagesOnBranch()).toHaveLength(2);
  });
});
