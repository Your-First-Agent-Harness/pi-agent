import { describe, expect, it } from "vitest";
import {
  JsonlSessionRepository,
  SessionError,
  parseSessionFile,
  type SessionFileStore,
} from "../src/session/index.ts";
import { assistantTextMessage, userTextMessage } from "../src/ai/types.ts";

/** 内存文件存储：模拟文件系统，仓库解析逻辑零真实 I/O 可测。 */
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

function deterministicIds(): () => string {
  let counter = 0;
  return () => `entry-${(counter += 1).toString().padStart(3, "0")}`;
}

function fixedClock(): () => Date {
  let counter = 0;
  return () => new Date(Date.UTC(2027, 0, 15, 10, counter++));
}

async function openRepo(store: MemoryFileStore, sessionId = "s1"): Promise<JsonlSessionRepository> {
  return JsonlSessionRepository.open(store, {
    sessionId,
    cwd: "/workspace",
    idFactory: deterministicIds(),
    clock: fixedClock(),
  });
}

describe("JSONL session repository (D55)", () => {
  it("writes a validated header first and chains entries by parentId", async () => {
    const store = new MemoryFileStore();
    const repo = await openRepo(store);

    const first = await repo.appendMessage(userTextMessage("hello"));
    const second = await repo.appendMessage(assistantTextMessage("hi"));

    expect(first.parentId).toBeNull();
    expect(second.parentId).toBe(first.id);
    expect(store.content?.split("\n")[0]).toContain('"type":"session"');
    expect(store.content?.split("\n")[0]).toContain('"version":1');
    expect(repo.length).toBe(2);
  });

  it("rebuilds identical state after close and reopen", async () => {
    const store = new MemoryFileStore();
    const repo = await openRepo(store);
    await repo.appendMessage(userTextMessage("persist me"));
    await repo.appendMessage(assistantTextMessage("rebuilt"));

    // 用新的 id 工厂重开：既有 id 不变，新追加的条目接着尾部链
    let counter = 100;
    const reopened = await JsonlSessionRepository.open(store, {
      sessionId: "s1",
      cwd: "/workspace",
      idFactory: () => `entry-${(counter += 1)}`,
      clock: fixedClock(),
    });

    expect(reopened.length).toBe(2);
    expect(reopened.allEntries.map((entry) => entry.id)).toEqual(["entry-001", "entry-002"]);
    const messages = reopened.allEntries
      .filter((entry): entry is Extract<typeof entry, { type: "message" }> => entry.type === "message")
      .map((entry) => entry.message);
    expect(messages[0]?.role).toBe("user");
    expect(messages[1]?.role).toBe("assistant");

    const third = await reopened.appendMessage(userTextMessage("after reopen"));
    expect(third.parentId).toBe("entry-002");
    expect(third.id).toBe("entry-101");
  });

  it("rejects malformed headers with precise reasons", () => {
    const cases: Array<[string, string]> = [
      ['{"type":"other","version":1,"id":"s","timestamp":"t","cwd":"/w"}', "session header"],
      ['{"type":"session","version":99,"id":"s","timestamp":"t","cwd":"/w"}', "unsupported session version"],
      ['{"type":"session","version":1,"id":"","timestamp":"t","cwd":"/w"}', "missing id"],
      ['{"type":"session","version":1,"id":"s","timestamp":"t","cwd":""}', "missing cwd"],
    ];
    for (const [text, expected] of cases) {
      try {
        parseSessionFile(text);
        throw new Error("should not reach");
      } catch (error) {
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe("invalid_session");
        expect((error as SessionError).line).toBe(1);
        expect((error as SessionError).message).toContain(expected);
      }
    }
  });

  it("reports the exact line of a corrupted or blank entry", () => {
    const header = '{"type":"session","version":1,"id":"s","timestamp":"t","cwd":"/w"}';
    const good = '{"type":"message","id":"e1","parentId":null,"timestamp":"t","message":{"role":"user"}}';

    const corrupted = `${header}\n${good}\n{not json`;
    try {
      parseSessionFile(corrupted);
      throw new Error("should not reach");
    } catch (error) {
      expect((error as SessionError).line).toBe(3);
      expect((error as SessionError).message).toContain("malformed JSON");
    }

    const blank = `${header}\n${good}\n\n`;
    expect(() => parseSessionFile(blank)).toThrow(/line 3/);
  });

  it("rejects reopen when the requested session id does not match the file", async () => {
    const store = new MemoryFileStore();
    await openRepo(store, "original");
    await expect(openRepo(store, "intruder")).rejects.toThrow(/session id mismatch/);
  });

  it("returns defensive copies so callers cannot mutate stored entries", async () => {
    const store = new MemoryFileStore();
    const repo = await openRepo(store);
    const entry = await repo.appendMessage(userTextMessage("locked"));

    entry.id = "tampered";
    const snapshot = repo.allEntries;
    snapshot.push(repo.allEntries[0]!);
    expect(repo.getEntry("entry-001")?.id).toBe("entry-001");
    expect(repo.length).toBe(1);
  });
});
