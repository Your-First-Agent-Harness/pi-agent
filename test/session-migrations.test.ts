import { describe, expect, it } from "vitest";
import {
  JsonlSessionRepository,
  MigrationRegistry,
  SessionError,
  migrateSessionFile,
  parseSessionFile,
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

const v1Header = '{"type":"session","version":1,"id":"legacy","timestamp":"t0","cwd":"/w"}';
const v2Header = '{"type":"session","version":2,"id":"legacy","timestamp":"t0","cwd":"/w"}';

/** v1 线性条目：没有 id/parentId，只靠文件顺序。 */
function v1Line(role: string, text: string): string {
  return JSON.stringify({
    type: "message",
    timestamp: "t1",
    message: { role, content: [{ type: "text", text }] },
  });
}

describe("session migrations (D63)", () => {
  it("migrates v1 linear sessions through v2 tree to v3", () => {
    const raw = `${v1Header}\n${v1Line("user", "a")}\n${v1Line("assistant", "b")}\n`;
    const result = migrateSessionFile(raw);

    expect(result.fromVersion).toBe(1);
    expect(result.applied).toEqual(["linear-to-tree", "rename-hook-message"]);
    const parsed = parseSessionFile(result.text);
    expect(parsed.header.version).toBe(3);
    expect(parsed.entries.map((entry) => entry.id)).toEqual(["mig-0001", "mig-0002"]);
    expect(parsed.entries[0]?.parentId).toBeNull();
    expect(parsed.entries[1]?.parentId).toBe("mig-0001");
  });

  it("renames hookMessage to custom in the v2 to v3 step", () => {
    const hookLine = JSON.stringify({
      type: "message",
      id: "e1",
      parentId: null,
      timestamp: "t1",
      message: { role: "hookMessage", kind: "note", text: "legacy hook" },
    });
    const result = migrateSessionFile(`${v2Header}\n${hookLine}\n`);
    expect(result.applied).toEqual(["rename-hook-message"]);
    const parsed = parseSessionFile(result.text);
    const entry = parsed.entries[0]!;
    expect(entry.type).toBe("message");
    if (entry.type === "message") {
      expect(entry.message.role).toBe("custom");
    }
  });

  it("is a no-op when the file is already at the target version", () => {
    const v3Header = '{"type":"session","version":3,"id":"s","timestamp":"t0","cwd":"/w"}';
    const line = JSON.stringify({
      type: "message",
      id: "e1",
      parentId: null,
      timestamp: "t1",
      message: userTextMessage("x"),
    });
    const result = migrateSessionFile(`${v3Header}\n${line}\n`);
    expect(result.applied).toEqual([]);
    expect(result.fromVersion).toBe(3);
  });

  it("blocks when a required migration step is missing from the registry", () => {
    const sparse = new MigrationRegistry(); // 一个步骤都不注册
    const raw = `${v1Header}\n${v1Line("user", "a")}\n`;
    expect(() => migrateSessionFile(raw, sparse)).toThrow(SessionError);
    expect(() => migrateSessionFile(raw, sparse)).toThrow(/no registered migration step/);
  });

  it("rejects downgrades and files without a versioned header", () => {
    const future = '{"type":"session","version":99,"id":"s","timestamp":"t0","cwd":"/w"}\n';
    expect(() => migrateSessionFile(future)).toThrow(/downgrade is not supported/);
    expect(() => migrateSessionFile('{"type":"session","id":"no-version"}\n')).toThrow(/versioned header/);
  });

  it("repository.migrate rewrites the store and reopens with full tree semantics", async () => {
    const store = new MemoryFileStore();
    store.content = `${v1Header}\n${v1Line("user", "linear only")}\n`;

    const { repo, migration } = await JsonlSessionRepository.migrate(store, {
      sessionId: "legacy",
      cwd: "/w",
    });
    expect(migration.applied).toHaveLength(2);
    expect(repo.length).toBe(1);
    expect(repo.messagesOnBranch()).toHaveLength(1);

    // 重开后的文件已经是 v3，二次迁移必须是 no-op
    const second = await JsonlSessionRepository.migrate(store, {
      sessionId: "legacy",
      cwd: "/w",
    });
    expect(second.migration.applied).toEqual([]);
  });
});
