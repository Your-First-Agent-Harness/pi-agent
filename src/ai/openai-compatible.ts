/**
 * D7：OpenAI 兼容 Provider（非流式）。
 *
 * PI 源码对照：
 * - packages/ai/src/providers/deepseek.ts（Provider 工厂样板）
 * - packages/ai/src/api/openai-completions.ts（PI 用官方 openai SDK，本项目零依赖手写 fetch）
 * - packages/ai/src/api/transform-messages.ts（消息形态转换）
 *
 * 教学边界：只实现 chat/completions 的非流式 complete()；SSE 流式是 D8，
 * partial JSON 工具调用是 D9，usage/成本核算是 D64。
 */

import {
  type AssistantMessageEvent,
  AssistantMessageEventStream,
} from "./assistant-stream.ts";
import { ProviderError, excerptBody } from "./errors.ts";
import { EventStream } from "./event-stream.ts";
import type { CompleteOptions, Provider } from "./faux.ts";
import type { Model } from "./model.ts";
import { parseStreamingJson } from "./partial-json.ts";
import { SseParser, isDoneSentinel } from "./sse.ts";
import {
  type AssistantMessage,
  type Message,
  type StopReason,
  type ToolCall,
  isAssistantMessage,
  isToolResultMessage,
  isUserMessage,
  textBlock,
  toolCallBlock,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Wire types：OpenAI chat/completions 的最小请求/响应形状
// ---------------------------------------------------------------------------

interface WireToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface WireMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: WireToolCall[];
  tool_call_id?: string;
}

interface WireCompletionResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      tool_calls?: WireToolCall[];
    };
  }>;
}

interface WireStreamToolCall {
  index: number;
  id?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface WireStreamChunk {
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      tool_calls?: WireStreamToolCall[];
    };
  }>;
}

interface PendingToolCall {
  id: string | undefined;
  name: string | undefined;
  argsText: string;
}

/** 在 complete() 之上支持 SSE 流式的 Provider 形态（D9 补工具调用增量）。 */
export interface StreamingProvider extends Provider {
  stream(
    messages: Message[],
    options?: CompleteOptions,
  ): EventStream<AssistantMessageEvent, AssistantMessage>;
}

interface PreparedRequest {
  url: string;
  init: RequestInit;
  signal: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const IMAGE_OMITTED = "(image omitted: non-streaming text provider)";

// ---------------------------------------------------------------------------
// 纯函数：消息映射（导出以便单测逐函数断言）
// ---------------------------------------------------------------------------

/**
 * 教学版消息 → OpenAI wire 消息。
 * - thinking 块在非流式阶段丢弃（D71 处理 thinking 连续性与签名）
 * - 图片块降级为占位文本（PI transform-messages.ts 同款策略）
 * - assistant 的 toolCall 映射为 tool_calls，参数序列化为 JSON 字符串
 */
export function toOpenAIMessages(messages: Message[]): WireMessage[] {
  return messages.map((message): WireMessage => {
    if (isUserMessage(message)) {
      const parts: string[] = [];
      let imageOmitted = false;
      for (const block of message.content) {
        if (block.type === "text") {
          parts.push(block.text);
        } else if (!imageOmitted) {
          parts.push(IMAGE_OMITTED);
          imageOmitted = true;
        }
      }
      return { role: "user", content: parts.join("\n") };
    }

    if (isToolResultMessage(message)) {
      const text = message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      return {
        role: "tool",
        tool_call_id: message.toolCallId,
        content: text,
      };
    }

    if (isAssistantMessage(message)) {
      const text = message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
      const toolCalls: WireToolCall[] = message.content
        .filter((block): block is ToolCall => block.type === "toolCall")
        .map((block) => ({
          id: block.id,
          type: "function" as const,
          function: {
            name: block.name,
            arguments: JSON.stringify(block.arguments),
          },
        }));
      const wire: WireMessage = {
        role: "assistant",
        content: text || null,
      };
      if (toolCalls.length > 0) {
        wire.tool_calls = toolCalls;
      }
      return wire;
    }
    // 三种角色已穷尽；联合类型新增角色时 TS 会在这行报不可达/缺分支，驱动显式处理
    throw new ProviderError("Unsupported message role for OpenAI mapping");
  });
}

/** OpenAI finish_reason → 教学版 StopReason；未知值保守映射为 error。 */
export function mapFinishReason(reason: string | null | undefined): StopReason {
  switch (reason) {
    case "stop":
    case "end_turn":
    case "content_filter":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "toolUse";
    default:
      return "error";
  }
}

/**
 * 解析 chat/completions 响应为教学版 AssistantMessage。
 * 响应结构异常或工具参数不是合法 JSON 时抛 ProviderError，不返回半成品消息。
 */
export function parseCompletionResponse(raw: unknown, timestamp: number): AssistantMessage {
  const response = raw as WireCompletionResponse | null;
  const choice = response?.choices?.[0];
  if (!choice || !choice.message) {
    throw new ProviderError("Malformed completion response: missing choices[0].message");
  }

  const content: AssistantMessage["content"] = [];
  if (typeof choice.message.content === "string" && choice.message.content.length > 0) {
    content.push(textBlock(choice.message.content));
  }

  for (const wireCall of choice.message.tool_calls ?? []) {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(wireCall.function.arguments) as Record<string, unknown>;
    } catch (error) {
      throw new ProviderError(
        `Provider returned tool call "${wireCall.function.name}" with invalid JSON arguments`,
        { cause: error },
      );
    }
    content.push(toolCallBlock(wireCall.function.name, args, wireCall.id));
  }

  return {
    role: "assistant",
    content,
    stopReason: mapFinishReason(choice.finish_reason),
    timestamp,
  };
}

// ---------------------------------------------------------------------------
// Provider 实现
// ---------------------------------------------------------------------------

export interface OpenAICompatibleProviderOptions {
  model: Model;
  apiKey: string;
  /** 默认 60s；外部 AbortSignal 与超时信号取并集。 */
  timeoutMs?: number;
  /** 测试注入点；生产路径使用全局 fetch。 */
  fetchImpl?: typeof fetch;
}

export class OpenAICompatibleProvider implements StreamingProvider {
  readonly name: string;

  private readonly model: Model;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleProviderOptions) {
    if (!options.apiKey) {
      throw new ProviderError(
        `Missing API key for provider "${options.model.provider}"`,
      );
    }
    this.model = options.model;
    this.name = options.model.provider;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(messages: Message[], options?: CompleteOptions): Promise<AssistantMessage> {
    const prepared = this.prepareRequest(messages, false, options);

    let response: Response;
    try {
      response = await this.fetchImpl(prepared.url, prepared.init);
    } catch (error) {
      throw this.wrapFetchError(error, prepared.signal, prepared.url);
    }

    if (!response.ok) {
      throw await this.toHttpError(response);
    }

    const raw: unknown = await response.json();
    return parseCompletionResponse(raw, Date.now());
  }

  /**
   * SSE 流式接口：立即返回事件流，后台读取响应体并逐块推送 text_delta，
   * 终态推送 done；任何错误经 fail() 传播，result() 会 reject。
   */
  stream(
    messages: Message[],
    options?: CompleteOptions,
  ): EventStream<AssistantMessageEvent, AssistantMessage> {
    const stream = new AssistantMessageEventStream();
    void this.runStream(messages, options, stream).catch((error: unknown) => {
      stream.fail(error instanceof Error ? error : new Error(String(error)));
    });
    return stream;
  }

  private async runStream(
    messages: Message[],
    options: CompleteOptions | undefined,
    stream: AssistantMessageEventStream,
  ): Promise<void> {
    const prepared = this.prepareRequest(messages, true, options);

    let response: Response;
    try {
      response = await this.fetchImpl(prepared.url, prepared.init);
    } catch (error) {
      throw this.wrapFetchError(error, prepared.signal, prepared.url);
    }

    if (!response.ok) {
      throw await this.toHttpError(response);
    }
    if (!response.body) {
      throw new ProviderError("Streaming response has no readable body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    let text = "";
    let finishReason: string | null = null;
    // index 标识同批并行工具调用，Map 保持到达顺序即最终落盘顺序
    const pendingToolCalls = new Map<number, PendingToolCall>();

    const handleData = (data: string): void => {
      if (isDoneSentinel(data)) {
        return;
      }
      const parsed = this.parseStreamChunk(data);
      const choice = parsed.choices?.[0];
      const delta = choice?.delta?.content;
      if (typeof delta === "string" && delta.length > 0) {
        text += delta;
        stream.push({ type: "text_delta", delta });
      }

      for (const wireCall of choice?.delta?.tool_calls ?? []) {
        const existing = pendingToolCalls.get(wireCall.index) ?? {
          id: undefined,
          name: undefined,
          argsText: "",
        };
        if (wireCall.id !== undefined) {
          existing.id = wireCall.id;
        }
        if (wireCall.function?.name !== undefined) {
          existing.name = wireCall.function.name;
        }
        if (wireCall.function?.arguments !== undefined) {
          existing.argsText += wireCall.function.arguments;
        }
        pendingToolCalls.set(wireCall.index, existing);

        // 流中尽力解析，部分结构也允许；终态再做严格校验
        stream.push({
          type: "tool_call_delta",
          index: wireCall.index,
          ...(existing.id !== undefined ? { id: existing.id } : {}),
          ...(existing.name !== undefined ? { name: existing.name } : {}),
          arguments: parseStreamingJson<Record<string, unknown>>(existing.argsText),
        });
      }

      if (typeof choice?.finish_reason === "string") {
        finishReason = choice.finish_reason;
      }
    };

    const consume = (chunk: string): void => {
      for (const event of parser.push(chunk)) {
        handleData(event.data);
      }
    };

    try {
      while (true) {
        const read: { done: boolean; value: Uint8Array | undefined } =
          await reader.read();
        if (read.done || read.value === undefined) {
          break;
        }
        consume(decoder.decode(read.value, { stream: true }));
      }
      consume(decoder.decode());
      for (const event of parser.flush()) {
        handleData(event.data);
      }
    } finally {
      reader.releaseLock();
    }

    const content: AssistantMessage["content"] = text.length > 0 ? [textBlock(text)] : [];
    for (const [index, pending] of [...pendingToolCalls.entries()].sort((a, b) => a[0] - b[0])) {
      if (!pending.id || !pending.name) {
        throw new ProviderError(
          `Streamed tool call #${index} is missing id or name at end of stream`,
        );
      }
      // 终态严格校验：不接受半截参数，Agent Loop 只处理结构完整的消息
      let args: Record<string, unknown>;
      try {
        args = pending.argsText.trim() === ""
          ? {}
          : (JSON.parse(pending.argsText) as Record<string, unknown>);
      } catch (error) {
        throw new ProviderError(
          `Tool call "${pending.name}" ended with invalid JSON arguments`,
          { cause: error },
        );
      }
      content.push(toolCallBlock(pending.name, args, pending.id));
    }

    stream.push({
      type: "done",
      message: {
        role: "assistant",
        content,
        stopReason: mapFinishReason(finishReason),
        timestamp: Date.now(),
      },
    });
  }

  private parseStreamChunk(data: string): WireStreamChunk {
    try {
      return JSON.parse(data) as WireStreamChunk;
    } catch (error) {
      throw new ProviderError("Malformed SSE chunk: invalid JSON payload", { cause: error });
    }
  }

  private prepareRequest(
    messages: Message[],
    stream: boolean,
    options: CompleteOptions | undefined,
  ): PreparedRequest {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;
    const url = `${this.model.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const init: RequestInit = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model.id,
        messages: toOpenAIMessages(messages),
        stream,
      }),
      signal,
    };
    return { url, init, signal };
  }

  private wrapFetchError(error: unknown, signal: AbortSignal, url: string): Error {
    if (signal.aborted) {
      return signal.reason instanceof Error ? signal.reason : new Error("Request aborted");
    }
    return new ProviderError(
      `Network error calling provider "${this.name}" at ${url}`,
      { cause: error },
    );
  }

  private async toHttpError(response: Response): Promise<ProviderError> {
    const bodyText = await response.text().catch(() => "");
    return new ProviderError(
      `Provider "${this.name}" returned HTTP ${response.status}`,
      { httpStatus: response.status, bodyExcerpt: excerptBody(bodyText) },
    );
  }
}
