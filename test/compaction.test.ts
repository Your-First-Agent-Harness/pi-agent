import { describe, expect, it } from "vitest";
import {
  COMPACTION_SUMMARY_PREFIX,
  DEFAULT_COMPACTION_SETTINGS,
  compactSession,
  estimateContextTokens,
  estimateTokens,
  findCutPoint,
  maybeCompact,
  prepareCompaction,
  rebuildContext,
  shouldCompact,
  type CompactionSettings,
  type SummaryProvider,
} from "../src/context/index.ts";
import { InMemorySessionRepository } from "../src/session/memory-repository.ts";
import {
  JsonlSessionRepository,
  parseSessionFile,
  SessionError,
  type SessionFileStore,
  type SessionRepository,
} from "../src/session/index.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  toolResultMessage,
  userTextMessage,
} from "../src/ai/types.ts";
import type { AgentMessage } from "../src/agent/types.ts";

function idFactory(): () => string {
  let counter = 0;
  return () => `e${(counter += 1)}`;
}

/** 每条消息 100 字符 ≈ 25 token，方便用小预算触发压缩。 */
function bigUser(n: number): AgentMessage {
  return userTextMessage(`u${n}-${"x".repeat(97)}`);
}
function bigAssistant(n: number): AgentMessage {
  return assistantTextMessage(`a${n}-${"y".repeat(97)}`);
}

/** faux 摘要器：记录每次输入，产出可断言的确定性摘要，绝不触网。 */
function fauxSummarizer(calls: Array<{ roles: string[]; previous?: string }>): SummaryProvider {
  return async (messages, previousSummary) => {
    calls.push({
      roles: messages.map((message) => message.role),
      ...(previousSummary ? { previous: previousSummary } : {}),
    });
    return `faux-summary-${calls.length}`;
  };
}

describe("token estimation and threshold (D69)", () => {
  it("uses the 4-chars-per-token ceiling heuristic", () => {
    expect(estimateTokens(userTextMessage("abcd"))).toBe(1);
    expect(estimateTokens(userTextMessage("a".repeat(9)))).toBe(3);
    expect(estimateTokens(assistantTextMessage(""))).toBe(0);
  });

  it("counts tool-call arguments in assistant messages", () => {
    const message = assistantTextMessage("");
    message.content.push(toolCallBlock("read", { path: "/tmp/x" }));
    const tokens = estimateTokens(message);
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBe(Math.ceil(("read".length + JSON.stringify({ path: "/tmp/x" }).length) / 4));
  });

  it("sums estimates across a message list", () => {
    const tokens = estimateContextTokens([userTextMessage("abcd"), assistantTextMessage("abcd")]);
    expect(tokens).toBe(2);
  });

  it("gates on contextTokens > window - reserve, and honors enabled=false", () => {
    const settings: CompactionSettings = { enabled: true, reserveTokens: 100, keepRecentTokens: 50 };
    expect(shouldCompact(900, 1000, settings)).toBe(false);
    expect(shouldCompact(901, 1000, settings)).toBe(true);
    expect(shouldCompact(9000, 1000, { ...settings, enabled: false })).toBe(false);
  });
});

describe("cut point search (D69)", () => {
  it("cuts at a user-turn boundary after reverse accumulation crosses the budget", async () => {
    const repo = InMemorySessionRepository.create("cut", { idFactory: idFactory() });
    const entries: AgentMessage[] = [
      bigUser(1),
      bigAssistant(1),
      bigUser(2),
      bigAssistant(2),
      bigUser(3),
      bigAssistant(3),
    ];
    for (const message of entries) {
      await repo.appendMessage(message);
    }
    // 每条 ≈25 token：尾部累计到 u3/a3 时越过 30，切点必须是 user 消息
    const cut = findCutPoint(repo.branchEntries(), 30);
    expect(cut).toBeGreaterThan(0);
    const cutEntry = repo.branchEntries()[cut]!;
    expect(cutEntry.type === "message" && cutEntry.message.role).toBe("user");
  });

  it("never splits an assistant/toolResult pair", async () => {
    const repo = InMemorySessionRepository.create("pair", { idFactory: idFactory() });
    await repo.appendMessage(bigUser(1));
    const assistant = assistantTextMessage("");
    assistant.content.push(toolCallBlock("bash", { command: "ls" }));
    await repo.appendMessage(assistant);
    await repo.appendMessage(toolResultMessage("tool-1", "bash", "ok"));
    await repo.appendMessage(bigUser(2));
    await repo.appendMessage(bigAssistant(2));

    const cut = findCutPoint(repo.branchEntries(), 40);
    const preparation = prepareCompaction(repo.branchEntries(), {
      ...DEFAULT_COMPACTION_SETTINGS,
      keepRecentTokens: 40,
    });
    expect(cut).toBeGreaterThan(0);
    expect(preparation?.retainedMessages[0]?.role).toBe("user");
    expect(preparation?.retainedMessages.some((m) => m.role === "toolResult")).toBe(false);
  });

  it("returns -1 when everything fits the recent budget", async () => {
    const repo = InMemorySessionRepository.create("fit", { idFactory: idFactory() });
    await repo.appendMessage(userTextMessage("small"));
    expect(findCutPoint(repo.branchEntries(), 10_000)).toBe(-1);
  });
});

describe("compactSession end-to-end (D69)", () => {
  async function seededRepo(id: string): Promise<SessionRepository> {
    const repo = InMemorySessionRepository.create(id, { idFactory: idFactory() });
    for (let round = 1; round <= 4; round += 1) {
      await repo.appendMessage(bigUser(round));
      await repo.appendMessage(bigAssistant(round));
    }
    return repo;
  }

  const settings: CompactionSettings = { enabled: true, reserveTokens: 100, keepRecentTokens: 30 };

  it("rebuilds context to summary plus retained tail only", async () => {
    const repo = await seededRepo("e2e-1");
    const calls: Array<{ roles: string[]; previous?: string }> = [];
    const run = await compactSession(repo, settings, fauxSummarizer(calls));
    expect(run).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.previous).toBeUndefined();

    const rebuilt = rebuildContext(repo.branchEntries());
    expect(rebuilt[0]?.role).toBe("user");
    const summaryText = rebuilt[0] && rebuilt[0].role === "user" ? rebuilt[0].content[0] : undefined;
    expect(summaryText && summaryText.type === "text" && summaryText.text.startsWith(COMPACTION_SUMMARY_PREFIX)).toBe(true);
    // 被压缩的第一轮原话在重建上下文里不可见
    const allText = JSON.stringify(rebuilt);
    expect(allText).not.toContain("u1-");
    // 保留段消息原样存在
    expect(allText).toContain("u4-");
    // 原始历史没有被删除：仓库条目仍完整
    expect(repo.messagesOnBranch()).toHaveLength(8);
  });

  it("repeated compaction chains through the previous summary", async () => {
    const repo = await seededRepo("e2e-2");
    const calls: Array<{ roles: string[]; previous?: string }> = [];
    const summarizer = fauxSummarizer(calls);

    await compactSession(repo, settings, summarizer);
    await repo.appendMessage(bigUser(5));
    await repo.appendMessage(bigAssistant(5));
    const second = await compactSession(repo, settings, summarizer);
    expect(second).toBeDefined();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.previous).toBe("faux-summary-1");

    const rebuilt = rebuildContext(repo.branchEntries());
    // 只有一条摘要消息，且保留段从第二次压缩的切点开始
    const summaryCount = rebuilt.filter(
      (message) =>
        message.role === "user" &&
        message.content.some((block) => block.type === "text" && block.text.startsWith(COMPACTION_SUMMARY_PREFIX)),
    ).length;
    expect(summaryCount).toBe(1);
    expect(rebuilt[rebuilt.length - 1]).toMatchObject({ role: "assistant" });
  });

  it("returns undefined when history is too small to compact", async () => {
    const repo = InMemorySessionRepository.create("tiny", { idFactory: idFactory() });
    await repo.appendMessage(userTextMessage("hi"));
    const run = await compactSession(
      repo,
      { ...settings, keepRecentTokens: 10_000 },
      fauxSummarizer([]),
    );
    expect(run).toBeUndefined();
  });

  it("maybeCompact stays idle under the threshold and runs above it", async () => {
    const repo = await seededRepo("e2e-3");
    const calls: Array<{ roles: string[] }> = [];
    // 窗口极大：不触发
    const idle = await maybeCompact(repo, 1_000_000, settings, fauxSummarizer(calls));
    expect(idle).toBeUndefined();
    expect(calls).toHaveLength(0);
    // 窗口紧张：触发
    const run = await maybeCompact(repo, 200, settings, fauxSummarizer(calls));
    expect(run).toBeDefined();
    expect(calls.length).toBeGreaterThan(0);
  });

  it("rejects compaction entries pointing at unknown entries", async () => {
    const repo = InMemorySessionRepository.create("bad-ref", { idFactory: idFactory() });
    await repo.appendMessage(userTextMessage("x"));
    await expect(
      repo.appendCompaction({ summary: "s", firstKeptEntryId: "ghost", tokensBefore: 1 }),
    ).rejects.toThrow(SessionError);
  });
});

describe("compaction persistence (D69)", () => {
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

  it("round-trips compaction entries through JSONL reopen", async () => {
    const store = new MemoryFileStore();
    const repo = await JsonlSessionRepository.open(store, {
      sessionId: "persist",
      cwd: "/w",
      idFactory: idFactory(),
    });
    const first = await repo.appendMessage(bigUser(1));
    await repo.appendMessage(bigAssistant(1));
    await repo.appendMessage(bigUser(2));
    await repo.appendMessage(bigAssistant(2));
    await repo.appendCompaction({
      summary: "durable-summary",
      firstKeptEntryId: first.id,
      tokensBefore: 99,
    });

    const reopened = await JsonlSessionRepository.open(store, {
      sessionId: "persist",
      cwd: "/w",
      idFactory: idFactory(),
    });
    const marker = reopened.branchEntries().find((entry) => entry.type === "compaction");
    expect(marker?.type === "compaction" && marker.summary).toBe("durable-summary");
    const rebuilt = rebuildContext(reopened.branchEntries());
    expect(rebuilt[0] && rebuilt[0].role === "user" && JSON.stringify(rebuilt[0].content)).toContain(
      "durable-summary",
    );
  });

  it("parser rejects malformed compaction entries with a line number", () => {
    const header = JSON.stringify({
      type: "session",
      version: 3,
      id: "p",
      timestamp: "2027-01-24T00:00:00.000Z",
      cwd: "/w",
    });
    const bad = JSON.stringify({
      type: "compaction",
      id: "c1",
      parentId: null,
      timestamp: "2027-01-24T00:01:00.000Z",
      firstKeptEntryId: "e1",
      tokensBefore: 10,
    });
    expect(() => parseSessionFile(`${header}\n${bad}\n`)).toThrow(/line 2/);
  });
});
