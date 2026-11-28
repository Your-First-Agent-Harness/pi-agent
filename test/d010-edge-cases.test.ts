import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractAssistantResult,
  type AssistantMessageEvent,
} from "../src/ai/assistant-stream.ts";
import { EventStream } from "../src/ai/event-stream.ts";
import { OpenAICompatibleProvider } from "../src/ai/openai-compatible.ts";
import {
  completePartialJson,
  parseStreamingJson,
  repairJson,
} from "../src/ai/partial-json.ts";
import { SseParser } from "../src/ai/sse.ts";
import { Logger } from "../src/core/logger.ts";
import type { Model } from "../src/ai/model.ts";
import { assistantTextMessage } from "../src/ai/types.ts";

const model: Model = {
  id: "gpt-test-mini",
  name: "GPT Test Mini",
  api: "openai-completions",
  provider: "openai",
  baseUrl: "https://api.example.com/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0.15, output: 0.6 },
  contextWindow: 128_000,
  maxTokens: 4_096,
};

describe("D10 edge cases: partial-json", () => {
  it("repairJson preserves valid unicode escapes", () => {
    const repaired = repairJson('{"a":"\\u0041\\n"}');
    expect(JSON.parse(repaired)).toEqual({ a: "A\n" });
  });

  it("completePartialJson completes false literal fragments", () => {
    expect(completePartialJson("fal")).toBe("false");
    expect(JSON.parse(completePartialJson("fals"))).toBe(false);
  });

  it("parseStreamingJson recovers arrays with trailing comma", () => {
    expect(parseStreamingJson('{"tags":["a","b",')).toEqual({
      tags: ["a", "b"],
    });
  });
});

describe("D10 edge cases: SSE", () => {
  it("flush dispatches multi-line buffered data without a trailing blank line", () => {
    const parser = new SseParser();
    expect(parser.push("data: one\ndata: two")).toEqual([]);
    expect(parser.flush()).toEqual([{ data: "one\ntwo" }]);
  });

  it("ignores retry and other extension fields", () => {
    const parser = new SseParser();
    const events = parser
      .push("retry: 10000\nid: 9\ndata: payload\n\n")
      .concat(parser.flush());
    expect(events).toEqual([{ data: "payload", id: "9" }]);
  });
});

describe("D10 edge cases: EventStream failure while waiting", () => {
  it("throws the failure error through the iterator when no event was queued", async () => {
    const stream = new EventStream<string, string>(
      (event) => event === "done",
      (event) => event,
    );
    const failure = new Error("late failure");

    const consumer = (async () => {
      const collected: string[] = [];
      for await (const event of stream) {
        collected.push(event);
      }
      return collected;
    })();
    // 让消费者先进入等待，再失败：覆盖 waiter 唤醒后的错误分支
    await Promise.resolve();
    stream.fail(failure);

    await expect(consumer).rejects.toThrow("late failure");
    await expect(stream.result()).rejects.toThrow("late failure");
  });

  it("extractAssistantResult rejects non-done terminal events", () => {
    const delta: AssistantMessageEvent = { type: "text_delta", delta: "x" };
    expect(() => extractAssistantResult(delta)).toThrow(/terminal event must be done/);
    const message = assistantTextMessage("ok");
    expect(
      extractAssistantResult({ type: "done", message }),
    ).toBe(message);
  });
});

describe("D10 edge cases: Logger default sink", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes JSON lines to stderr with the real clock when not injected", () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const logger = new Logger();
    logger.info("default sink");

    expect(writeSpy).toHaveBeenCalledTimes(1);
    const line = String(writeSpy.mock.calls[0]?.[0]);
    expect(JSON.parse(line.trimEnd())).toMatchObject({
      level: "info",
      msg: "default sink",
    });
  });
});

describe("D10 edge cases: streaming provider", () => {
  it("fails when a 200 response has no readable body", async () => {
    const fake: typeof fetch = async () => new Response(null, { status: 200 });
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl: fake,
    });

    await expect(provider.stream([]).result()).rejects.toThrow(/no readable body/);
  });
});
