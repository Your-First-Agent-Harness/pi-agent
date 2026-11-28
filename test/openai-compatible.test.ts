import { describe, expect, it } from "vitest";
import { ProviderError } from "../src/ai/errors.ts";
import type { Model } from "../src/ai/model.ts";
import {
  OpenAICompatibleProvider,
  mapFinishReason,
  parseCompletionResponse,
  toOpenAIMessages,
} from "../src/ai/openai-compatible.ts";
import {
  assistantTextMessage,
  textBlock,
  thinkingBlock,
  toolCallBlock,
  toolResultMessage,
  userTextMessage,
  type Message,
} from "../src/ai/types.ts";

const model: Model = {
  id: "gpt-test-mini",
  name: "GPT Test Mini",
  api: "openai-completions",
  provider: "openai",
  baseUrl: "https://api.example.com/v1/",
  reasoning: false,
  input: ["text"],
  cost: { input: 0.15, output: 0.6 },
  contextWindow: 128_000,
  maxTokens: 4_096,
};

interface FakeRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

interface CapturedCall {
  url: string;
  init: FakeRequestInit;
}

type FakeFetch = (url: string, init: FakeRequestInit) => Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function capturingFetch(response: Response): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fake: FakeFetch = async (url, init) => {
    calls.push({ url, init });
    return response;
  };
  return { fetchImpl: fake as typeof fetch, calls };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected promise to reject");
}

function completionResponse(
  finishReason: string | null,
  message: { content: string | null; tool_calls?: unknown },
): unknown {
  return { choices: [{ finish_reason: finishReason, message }] };
}

describe("toOpenAIMessages", () => {
  it("maps the three message roles including tool call history", () => {
    const messages: Message[] = [
      userTextMessage("hello", 1),
      (() => {
        const assistant = assistantTextMessage("let me read", "toolUse", 2);
        assistant.content.push(toolCallBlock("read", { path: "a.txt" }, "c1"));
        return assistant;
      })(),
      toolResultMessage("c1", "read", "file body", false, 3),
    ];

    const wire = toOpenAIMessages(messages);

    expect(wire).toEqual([
      { role: "user", content: "hello" },
      {
        role: "assistant",
        content: "let me read",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "read", arguments: JSON.stringify({ path: "a.txt" }) },
          },
        ],
      },
      { role: "tool", tool_call_id: "c1", content: "file body" },
    ]);
  });

  it("drops thinking blocks and uses null content for tool-only assistant messages", () => {
    const assistant = assistantTextMessage("", "toolUse");
    assistant.content.push(thinkingBlock("private reasoning"));
    assistant.content.push(toolCallBlock("bash", { command: "ls" }, "c2"));

    const wire = toOpenAIMessages([assistant]);
    expect(wire[0]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "c2",
          type: "function",
          function: { name: "bash", arguments: JSON.stringify({ command: "ls" }) },
        },
      ],
    });
  });

  it("downgrades image blocks to a single placeholder", () => {
    const user = userTextMessage("see this");
    user.content.push({ type: "image", data: "abcd", mimeType: "image/png" });
    user.content.push({ type: "image", data: "efgh", mimeType: "image/png" });

    const wire = toOpenAIMessages([user]);
    expect(wire[0]?.content).toBe(
      "see this\n(image omitted: non-streaming text provider)",
    );
  });
});

describe("mapFinishReason", () => {
  it.each([
    ["stop", "stop"],
    ["end_turn", "stop"],
    ["content_filter", "stop"],
    ["length", "length"],
    ["tool_calls", "toolUse"],
    ["function_call", "toolUse"],
    [null, "error"],
    ["something-new", "error"],
  ])("maps %j to %s", (input, expected) => {
    expect(mapFinishReason(input)).toBe(expected);
  });
});

describe("parseCompletionResponse", () => {
  it("parses a plain text completion", () => {
    const parsed = parseCompletionResponse(
      completionResponse("stop", { content: "hello back" }),
      42,
    );

    expect(parsed).toEqual({
      role: "assistant",
      content: [textBlock("hello back")],
      stopReason: "stop",
      timestamp: 42,
    });
  });

  it("parses tool calls with JSON arguments and omits empty text", () => {
    const parsed = parseCompletionResponse(
      completionResponse("tool_calls", {
        content: null,
        tool_calls: [
          {
            id: "tc-1",
            type: "function",
            function: { name: "read", arguments: '{"path":"notes.md"}' },
          },
        ],
      }),
      7,
    );

    expect(parsed.stopReason).toBe("toolUse");
    expect(parsed.content).toHaveLength(1);
    expect(parsed.content[0]).toMatchObject({
      type: "toolCall",
      id: "tc-1",
      name: "read",
      arguments: { path: "notes.md" },
    });
  });

  it("throws ProviderError on malformed responses and bad tool JSON", () => {
    expect(() => parseCompletionResponse({}, 1)).toThrow(ProviderError);
    expect(() =>
      parseCompletionResponse(
        completionResponse("tool_calls", {
          content: null,
          tool_calls: [
            { id: "x", type: "function", function: { name: "read", arguments: "{broken" } },
          ],
        }),
        1,
      ),
    ).toThrow(ProviderError);
  });
});

describe("OpenAICompatibleProvider", () => {
  it("rejects construction without an API key", () => {
    expect(() => new OpenAICompatibleProvider({ model, apiKey: "" })).toThrow(ProviderError);
  });

  it("posts to chat/completions with bearer auth and the documented request body", async () => {
    const response = jsonResponse(completionResponse("stop", { content: "pong" }));
    const { fetchImpl, calls } = capturingFetch(response);
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl,
    });

    const result = await provider.complete([userTextMessage("ping")]);
    const call = calls[0];

    expect(call?.url).toBe("https://api.example.com/v1/chat/completions");
    const init = call?.init;
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      "content-type": "application/json",
      authorization: "Bearer sk-test",
    });
    expect(typeof init?.body).toBe("string");
    expect(JSON.parse(init?.body ?? "")).toMatchObject({
      model: "gpt-test-mini",
      stream: false,
      messages: [{ role: "user", content: "ping" }],
    });
    expect(result.content).toEqual([textBlock("pong")]);
  });

  it("normalizes non-2xx responses into ProviderError with status and excerpt", async () => {
    const response = new Response(JSON.stringify({ error: { message: "bad key" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
    const { fetchImpl } = capturingFetch(response);
    const provider = new OpenAICompatibleProvider({ model, apiKey: "sk-bad", fetchImpl });

    const error = await rejectionOf(provider.complete([]));
    expect(error).toBeInstanceOf(ProviderError);
    const providerError = error as ProviderError;
    expect(providerError.httpStatus).toBe(401);
    expect(providerError.bodyExcerpt ?? "").toContain("bad key");
  });

  it("wraps network failures instead of leaking raw fetch errors", async () => {
    const fake: FakeFetch = async () => {
      throw new TypeError("fetch failed");
    };
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl: fake as typeof fetch,
    });

    const error = await rejectionOf(provider.complete([]));
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as Error).message).toContain("Network error");
    expect((error as ProviderError).cause).toBeInstanceOf(TypeError);
  });

  it("rethrows the abort reason when the external signal is already aborted", async () => {
    const controller = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const fake: FakeFetch = (_url, init) => {
      observedSignal = init.signal;
      const reason: unknown = init.signal?.reason;
      return Promise.reject(reason instanceof Error ? reason : new Error("aborted"));
    };
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl: fake as typeof fetch,
    });
    controller.abort();

    await expect(provider.complete([], { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(observedSignal?.aborted).toBe(true);
  });

  it("aborts the fetch when the timeout signal fires and rethrows TimeoutError", async () => {
    let observedSignal: AbortSignal | undefined;
    const fake: FakeFetch = (_url, init) => {
      observedSignal = init.signal;
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const reason: unknown = init.signal?.reason;
          reject(reason instanceof Error ? reason : new Error("aborted"));
        });
      });
    };
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      timeoutMs: 20,
      fetchImpl: fake as typeof fetch,
    });

    await expect(provider.complete([])).rejects.toMatchObject({ name: "TimeoutError" });
    expect(observedSignal?.aborted).toBe(true);
  });
});
