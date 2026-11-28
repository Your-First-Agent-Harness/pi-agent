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

import { ProviderError, excerptBody } from "./errors.ts";
import type { CompleteOptions, Provider } from "./faux.ts";
import type { Model } from "./model.ts";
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

export class OpenAICompatibleProvider implements Provider {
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
    const externalSignal = options?.signal;
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    const url = `${this.model.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const body = JSON.stringify({
      model: this.model.id,
      messages: toOpenAIMessages(messages),
      stream: false,
    });

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body,
        signal,
      });
    } catch (error) {
      // 取消/超时：直接抛出信号携带的原始原因，调用方按 AbortError/TimeoutError 识别
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Request aborted");
      }
      throw new ProviderError(
        `Network error calling provider "${this.name}" at ${url}`,
        { cause: error },
      );
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new ProviderError(
        `Provider "${this.name}" returned HTTP ${response.status}`,
        { httpStatus: response.status, bodyExcerpt: excerptBody(bodyText) },
      );
    }

    const raw: unknown = await response.json();
    return parseCompletionResponse(raw, Date.now());
  }
}
