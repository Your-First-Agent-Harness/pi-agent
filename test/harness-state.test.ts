import { describe, expect, it } from "vitest";
import { HarnessState, type HarnessConfig } from "../src/harness/index.ts";
import { userTextMessage, assistantTextMessage } from "../src/ai/types.ts";

const baseConfig: HarnessConfig = {
  modelRef: "faux/faux-1",
  systemPrompt: "base prompt",
  activeToolNames: ["read"],
  maxTurns: 10,
  maxToolErrors: 3,
};

function fakeClock(): { clock: () => number; tick: (ms: number) => void } {
  let now = 1000;
  return {
    clock: () => now,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

describe("HarnessState four state categories (D41)", () => {
  it("config getter always returns the latest values with defensive copies", () => {
    const state = new HarnessState({ sessionId: "s1", config: baseConfig });

    const first = state.config;
    first.systemPrompt = "tampered";
    first.activeToolNames.push("bash");

    const second = state.config;
    expect(second.systemPrompt).toBe("base prompt");
    expect(second.activeToolNames).toEqual(["read"]);

    state.updateConfig({ systemPrompt: "new prompt" });
    expect(state.config.systemPrompt).toBe("new prompt");
    expect(state.config.modelRef).toBe("faux/faux-1");
  });

  it("turn snapshot is frozen at creation and immune to later config/session changes", () => {
    const { clock, tick } = fakeClock();
    const state = new HarnessState({ sessionId: "s1", config: baseConfig, clock });
    state.appendMessages([userTextMessage("hello")]);
    tick(50);

    const snapshot = state.createTurnState();
    expect(snapshot.startedAt).toBe(1050);
    expect(snapshot.sessionId).toBe("s1");
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.activeToolNames).toEqual(["read"]);

    // 快照发出后：活配置变化、transcript 追加，都不能回溯影响在途轮次
    state.updateConfig({ systemPrompt: "changed", activeToolNames: ["read", "bash"] });
    state.appendMessages([assistantTextMessage("later")]);
    tick(100);

    expect(snapshot.systemPrompt).toBe("base prompt");
    expect(snapshot.activeToolNames).toEqual(["read"]);
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.startedAt).toBe(1050);

    // 新快照反映最新状态
    const next = state.createTurnState();
    expect(next.systemPrompt).toBe("changed");
    expect(next.activeToolNames).toEqual(["read", "bash"]);
    expect(next.messages).toHaveLength(2);
    expect(next.startedAt).toBe(1150);
  });

  it("session getter exposes an append-only transcript copy", () => {
    const state = new HarnessState({ sessionId: "s1", config: baseConfig });
    state.appendMessages([userTextMessage("a"), assistantTextMessage("b")]);

    const session = state.session;
    expect(session.id).toBe("s1");
    expect(session.messages).toHaveLength(2);
    session.messages.push(assistantTextMessage("tampered"));
    expect(state.session.messages).toHaveLength(2);
  });

  it("tracks pending writes through their lifecycle and rejects double resolution", () => {
    const { clock, tick } = fakeClock();
    const state = new HarnessState({ sessionId: "s1", config: baseConfig, clock });

    const queued = state.enqueuePendingWrite("math.js", "edit");
    expect(queued.status).toBe("pending");
    expect(queued.enqueuedAt).toBe(1000);
    tick(10);
    state.enqueuePendingWrite("notes.txt", "write");

    state.markPendingWrite("math.js", "done");
    state.markPendingWrite("notes.txt", "failed", "disk full");

    const writes = state.pendingWrites;
    expect(writes).toEqual([
      { path: "math.js", kind: "edit", status: "done", enqueuedAt: 1000 },
      { path: "notes.txt", kind: "write", status: "failed", enqueuedAt: 1010, error: "disk full" },
    ]);

    // 台账是防御拷贝
    writes[0]!.status = "pending";
    expect(state.pendingWrites[0]!.status).toBe("done");

    expect(() => state.markPendingWrite("math.js", "done")).toThrow(/no pending write/);
    expect(() => state.markPendingWrite("missing.js", "done")).toThrow(/no pending write/);
  });
});
