import { describe, expect, it } from "vitest";
import type {
  AssistantMessageEvent,
  AssistantMessageEventStream,
} from "../src/ai/assistant-stream.ts";
import { ProviderError } from "../src/ai/errors.ts";
import type { Model } from "../src/ai/model.ts";
import { OpenAICompatibleProvider } from "../src/ai/openai-compatible.ts";
import type { AssistantMessage } from "../src/ai/types.ts";
import { userTextMessage } from "../src/ai/types.ts";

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

interface FakeRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

type FakeFetch = (url: string, init: FakeRequestInit) => Promise<Response>;

const SSE_DOCUMENT = [
  'data: {"choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}',
  "",
  'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":null}]}',
  "",
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
  "",
  "data: [DONE]",
  "",
].join("\n");

function sseResponse(body: string, cutSize: number): Response {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < body.length; i += cutSize) {
    chunks.push(encoder.encode(body.slice(i, i + cutSize)));
  }
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(readable, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

async function collect(
  stream: AssistantMessageEventStream,
): Promise<{ events: AssistantMessageEvent[]; message: AssistantMessage }> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return { events, message: await stream.result() };
}

describe("OpenAICompatibleProvider.stream", () => {
  it.each([1, 2, 3, 7, 100])(
    "reassembles text deltas across arbitrary chunking (cut=%s)",
    async (cutSize) => {
      const fake: FakeFetch = async () => sseResponse(SSE_DOCUMENT, cutSize);
      const provider = new OpenAICompatibleProvider({
        model,
        apiKey: "sk-test",
        fetchImpl: fake as typeof fetch,
      });

      const { events, message } = await collect(
        provider.stream([userTextMessage("hi")]),
      );

      expect(events.filter((event) => event.type === "text_delta")).toEqual([
        { type: "text_delta", delta: "Hel" },
        { type: "text_delta", delta: "lo" },
      ]);
      expect(message.content).toEqual([{ type: "text", text: "Hello" }]);
      expect(message.stopReason).toBe("stop");
    },
  );

  it("requests stream:true with the same auth and message mapping as complete", async () => {
    let captured: FakeRequestInit | undefined;
    const fake: FakeFetch = async (_url, init) => {
      captured = init;
      return sseResponse(SSE_DOCUMENT, 16);
    };
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl: fake as typeof fetch,
    });

    await collect(provider.stream([userTextMessage("ping")]));

    expect(captured?.headers?.authorization).toBe("Bearer sk-test");
    expect(JSON.parse(captured?.body ?? "")).toMatchObject({
      model: "gpt-test-mini",
      stream: true,
      messages: [{ role: "user", content: "ping" }],
    });
  });

  it("fails the stream with ProviderError on non-2xx responses", async () => {
    const fake: FakeFetch = async () =>
      new Response("upstream failure", { status: 500 });
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl: fake as typeof fetch,
    });

    const stream = provider.stream([]);
    await expect(stream.result()).rejects.toMatchObject({
      name: "ProviderError",
      httpStatus: 500,
    });
  });

  it("fails the stream when an SSE payload is not valid JSON", async () => {
    const fake: FakeFetch = async () =>
      sseResponse("data: not-json\n\n", 4);
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl: fake as typeof fetch,
    });

    await expect(collect(provider.stream([]))).rejects.toThrow(ProviderError);
  });

  it("propagates external abort as the original AbortError", async () => {
    const controller = new AbortController();
    const fake: FakeFetch = (_url, init) => {
      const reason: unknown = init.signal?.reason;
      return Promise.reject(reason instanceof Error ? reason : new Error("aborted"));
    };
    const provider = new OpenAICompatibleProvider({
      model,
      apiKey: "sk-test",
      fetchImpl: fake as typeof fetch,
    });
    controller.abort();

    const stream = provider.stream([], { signal: controller.signal });
    await expect(stream.result()).rejects.toMatchObject({ name: "AbortError" });
  });
});
