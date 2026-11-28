import { describe, expect, it } from "vitest";
import {
  BranchSummaryError,
  extractFileOperations,
  formatFileOperations,
  navigateWithSummary,
  summarizeBranch,
  withRetry,
  type BranchSummaryProvider,
  type RetryEvent,
} from "../src/context/index.ts";
import { InMemorySessionRepository } from "../src/session/memory-repository.ts";
import {
  JsonlSessionRepository,
  parseSessionFile,
  type SessionFileStore,
} from "../src/session/index.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
} from "../src/ai/types.ts";
import type { AgentMessage } from "../src/agent/types.ts";
import type { SessionRepository } from "../src/session/repository.ts";

function idFactory(): () => string {
  let counter = 0;
  return () => `e${(counter += 1)}`;
}

function toolAssistant(name: string, path: string): AgentMessage {
  const message = assistantTextMessage("");
  message.content.push(toolCallBlock(name, { path }));
  return message;
}

function fauxProvider(seen: AgentMessage[]): BranchSummaryProvider {
  return async (messages) => {
    seen.push(...messages);
    return "BRANCH-SUMMARY-TEXT";
  };
}

describe("file operation extraction (D70)", () => {
  it("collects read and modified paths with dedup and stable order", () => {
    const messages: AgentMessage[] = [
      toolAssistant("read", "/src/a.ts"),
      toolAssistant("write", "/src/b.ts"),
      toolAssistant("edit", "/src/b.ts"),
      toolAssistant("read", "/src/a.ts"),
      toolAssistant("bash", "ls -la"),
    ];
    const ops = extractFileOperations(messages);
    expect(ops.readFiles).toEqual(["/src/a.ts"]);
    expect(ops.modifiedFiles).toEqual(["/src/b.ts"]);
  });

  it("renders explicit (none) sections when no file ops exist", () => {
    const text = formatFileOperations({ readFiles: [], modifiedFiles: [] });
    expect(text).toContain("### Read\n- (none)");
    expect(text).toContain("### Modified\n- (none)");
  });
});

describe("withRetry backoff (D70)", () => {
  const noWait = async (): Promise<void> => {};

  it("passes through on first success without scheduling retries", async () => {
    const events: RetryEvent[] = [];
    const value = await withRetry(
      async () => "ok",
      { maxAttempts: 3, baseDelayMs: 100, sleep: noWait },
      (event) => events.push(event),
    );
    expect(value).toBe("ok");
    expect(events).toEqual([
      { type: "attempt_started", attempt: 1 },
      { type: "attempt_succeeded", attempt: 1 },
    ]);
  });

  it("retries transient errors with exponential backoff and reports the full sequence", async () => {
    const events: RetryEvent[] = [];
    const sleeps: number[] = [];
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw new BranchSummaryError("transient", "rate limited");
        }
        return "done";
      },
      { maxAttempts: 4, baseDelayMs: 100, sleep: async (ms) => { sleeps.push(ms); } },
      (event) => events.push(event),
    );
    expect(value).toBe("done");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
    expect(events).toEqual([
      { type: "attempt_started", attempt: 1 },
      { type: "retry_scheduled", attempt: 1, delayMs: 100 },
      { type: "attempt_started", attempt: 2 },
      { type: "retry_scheduled", attempt: 2, delayMs: 200 },
      { type: "attempt_started", attempt: 3 },
      { type: "attempt_succeeded", attempt: 3 },
    ]);
  });

  it("does not retry aborted or deterministic failures", async () => {
    const events: RetryEvent[] = [];
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new BranchSummaryError("aborted", "user cancelled");
        },
        { maxAttempts: 3, baseDelayMs: 100, sleep: noWait },
        (event) => events.push(event),
      ),
    ).rejects.toThrow(/user cancelled/);
    expect(calls).toBe(1);
    expect(events).toEqual([
      { type: "attempt_started", attempt: 1 },
      { type: "failed", attempts: 1 },
    ]);
  });

  it("surfaces failure after exhausting all attempts", async () => {
    const events: RetryEvent[] = [];
    await expect(
      withRetry(
        async () => {
          throw new BranchSummaryError("transient", "still failing");
        },
        { maxAttempts: 2, baseDelayMs: 50, sleep: noWait },
        (event) => events.push(event),
      ),
    ).rejects.toThrow(/still failing/);
    expect(events.at(-1)).toEqual({ type: "failed", attempts: 2 });
  });
});

describe("branch summarization on navigation (D70)", () => {
  async function branchedRepo(): Promise<{ repo: SessionRepository; trunkTip: string; branchTip: string }> {
    const repo = InMemorySessionRepository.create("branch-d70", { idFactory: idFactory() });
    await repo.appendMessage(userTextMessage("trunk-1"));
    const trunkTip = await repo.appendMessage(userTextMessage("trunk-2"));

    await repo.forkFrom(trunkTip.id);
    await repo.appendMessage(toolAssistant("read", "/src/readme.md"));
    await repo.appendMessage(toolAssistant("write", "/src/feature.ts"));
    const branchTip = await repo.appendMessage(userTextMessage("branch-A-only-message"));
    return { repo, trunkTip: trunkTip.id, branchTip: branchTip.id };
  }

  it("summarizes only diverging messages and records key file changes", async () => {
    const { repo, trunkTip } = await branchedRepo();
    const seen: AgentMessage[] = [];
    const result = await navigateWithSummary(
      repo,
      trunkTip,
      fauxProvider(seen),
      { maxAttempts: 2, baseDelayMs: 10, sleep: async () => {} },
    );

    expect(result.summary).toBeDefined();
    expect(result.leaf.targetId).toBe(trunkTip);
    // provider 只见分支独有内容，共享祖先不进摘要输入
    const fed = JSON.stringify(seen);
    expect(fed).toContain("branch-A-only-message");
    expect(fed).not.toContain("trunk-1");
    // 结构化文件清单确定性追加，不依赖模型自觉
    expect(result.summary?.summary).toContain("BRANCH-SUMMARY-TEXT");
    expect(result.summary?.readFiles).toEqual(["/src/readme.md"]);
    expect(result.summary?.modifiedFiles).toEqual(["/src/feature.ts"]);
    expect(result.summary?.fromId).toBeTruthy();
  });

  it("does not generate a summary when staying on the same leaf", async () => {
    const { repo, branchTip } = await branchedRepo();
    const seen: AgentMessage[] = [];
    const result = await navigateWithSummary(repo, branchTip, fauxProvider(seen));
    expect(result.summary).toBeUndefined();
    expect(seen).toHaveLength(0);
    expect(result.leaf.targetId).toBe(branchTip);
  });

  it("returns undefined for branches with no summarizable messages", async () => {
    const repo = InMemorySessionRepository.create("empty-branch", { idFactory: idFactory() });
    const m1 = await repo.appendMessage(userTextMessage("only message"));
    await repo.forkFrom(m1.id);
    // 分叉后没有新消息，直接切回同一目标
    const run = await summarizeBranch(repo, m1.id, m1.id, fauxProvider([]));
    expect(run).toBeUndefined();
  });

  it("persists branch summaries through JSONL reopen", async () => {
    const store: SessionFileStore = new (class implements SessionFileStore {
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
    })();
    const repo = await JsonlSessionRepository.open(store, {
      sessionId: "persist-d70",
      cwd: "/w",
      idFactory: idFactory(),
    });
    const m1 = await repo.appendMessage(userTextMessage("m1"));
    await repo.forkFrom(m1.id);
    await repo.appendMessage(toolAssistant("edit", "/src/x.ts"));
    await repo.appendBranchSummary({
      summary: "durable branch summary\n## File operations",
      fromId: repo.getCurrentLeaf()!,
      readFiles: [],
      modifiedFiles: ["/src/x.ts"],
    });

    const reopened = await JsonlSessionRepository.open(store, {
      sessionId: "persist-d70",
      cwd: "/w",
      idFactory: idFactory(),
    });
    const marker = reopened.allEntries.find((entry) => entry.type === "branch_summary");
    expect(marker?.type === "branch_summary" && marker.modifiedFiles).toEqual(["/src/x.ts"]);
  });

  it("parser rejects branch_summary entries with malformed file lists", () => {
    const header = JSON.stringify({
      type: "session",
      version: 3,
      id: "p",
      timestamp: "2027-01-25T00:00:00.000Z",
      cwd: "/w",
    });
    const bad = JSON.stringify({
      type: "branch_summary",
      id: "b1",
      parentId: null,
      timestamp: "2027-01-25T00:01:00.000Z",
      summary: "s",
      fromId: "e1",
      readFiles: "not-an-array",
      modifiedFiles: [],
    });
    expect(() => parseSessionFile(`${header}\n${bad}\n`)).toThrow(/line 2/);
  });
});
