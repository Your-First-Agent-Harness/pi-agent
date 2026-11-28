import { describe, expect, it } from "vitest";
import {
  UsageAccumulator,
  calculateCost,
  emptyUsage,
  type Usage,
} from "../src/context/usage.ts";
import { JsonlSessionRepository, type SessionFileStore } from "../src/session/index.ts";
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

const turn1: Usage = { input: 100, output: 50, cacheRead: 20, cacheWrite: 10, reasoning: 20, totalTokens: 180 };
const turn2: Usage = { input: 200, output: 80, cacheRead: 0, cacheWrite: 0, reasoning: 30, totalTokens: 280 };

describe("usage accumulation and cost (D64)", () => {
  it("accumulates multi-turn usage by hand-verifiable sums", () => {
    const acc = new UsageAccumulator();
    acc.add("example/example-turbo", turn1);
    acc.add("example/example-turbo", turn2);

    const totals = acc.totals;
    expect(totals.input).toBe(300);
    expect(totals.output).toBe(130);
    expect(totals.cacheRead).toBe(20);
    expect(totals.cacheWrite).toBe(10);
    expect(totals.reasoning).toBe(50);
    expect(totals.totalTokens).toBe(460);
  });

  it("computes cost from the per-million-token price table", () => {
    const cost = calculateCost(
      { input: 1_000_000, output: 500_000, cacheRead: 100_000, cacheWrite: 200_000, totalTokens: 1_800_000 },
      { input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2.5, currency: "USD" },
    );
    expect(cost.input).toBeCloseTo(2);
    expect(cost.output).toBeCloseTo(4);
    expect(cost.cacheRead).toBeCloseTo(0.02);
    expect(cost.cacheWrite).toBeCloseTo(0.5);
    expect(cost.total).toBeCloseTo(6.52);
  });

  it("degrades unknown models to zero cost and records a warning", () => {
    const acc = new UsageAccumulator();
    acc.add("mystery/model-x", turn1);
    const settled = acc.settle();

    expect(settled.unknownModels).toEqual(["mystery/model-x"]);
    expect(settled.cost.total).toBe(0);
    // token 账照记，只是算不出钱
    expect(settled.usage.totalTokens).toBe(180);
  });

  it("mixes priced and unknown models without double counting", () => {
    const acc = new UsageAccumulator();
    acc.add("example/example-turbo", turn1);
    acc.add("mystery/model-x", turn2);

    const settled = acc.settle();
    expect(settled.models).toHaveLength(2);
    expect(settled.unknownModels).toEqual(["mystery/model-x"]);
    const expected = calculateCost(turn1, {
      input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2.5, currency: "USD",
    });
    expect(settled.cost.total).toBeCloseTo(expected.total);
  });

  it("round-trips usage through a JSONL session entry", async () => {
    const store = new MemoryFileStore();
    let n = 0;
    const repo = await JsonlSessionRepository.open(store, {
      sessionId: "u1",
      cwd: "/w",
      idFactory: () => `e${(n += 1)}`,
    });
    await repo.appendMessage(userTextMessage("question"));
    await repo.appendMessage(assistantTextMessage("answer"), turn1);

    const reopened = await JsonlSessionRepository.open(store, {
      sessionId: "u1",
      cwd: "/w",
      idFactory: () => `e${(n += 1)}`,
    });
    const withUsage = reopened.allEntries.filter((entry) => entry.type === "message");
    expect(withUsage[0]?.type === "message" && withUsage[0]?.usage).toBeUndefined();
    expect(withUsage[1]?.type === "message" && withUsage[1]?.usage).toEqual(turn1);
  });

  it("empty usage stays zeroed", () => {
    expect(emptyUsage()).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
    });
  });
});
