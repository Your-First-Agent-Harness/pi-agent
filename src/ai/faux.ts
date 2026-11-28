/**
 * D5：Faux Provider —— 不触网的脚本化模型，用于离线测试整个 Agent 链路。
 *
 * PI 源码对照：packages/ai/src/providers/faux.ts
 * PI 的 faux 还能流式吐出 token 事件、伪造 usage；教学版 D5 只做 complete()，
 * 流式能力在 D8（SSE）和 D9（工具调用 partial JSON）补齐。
 */

import type { AssistantMessage, Message } from "./types.ts";

export interface CompleteOptions {
  signal?: AbortSignal;
}

/** 模型层最小接口；D6 会扩展 stream() 与模型元数据。 */
export interface Provider {
  readonly name: string;
  complete(messages: Message[], options?: CompleteOptions): Promise<AssistantMessage>;
}

export type FauxScriptedResponse = AssistantMessage | ((messages: Message[]) => AssistantMessage);

export interface FauxProviderOptions {
  name?: string;
  responses: FauxScriptedResponse[];
}

export class FauxProvider implements Provider {
  readonly name: string;

  private readonly responses: FauxScriptedResponse[];

  private cursor = 0;

  /** 每次 complete 收到的入参消息快照，供测试断言调用时序与上下文内容。 */
  readonly calls: Message[][] = [];

  constructor(options: FauxProviderOptions) {
    if (options.responses.length === 0) {
      throw new Error("FauxProvider requires at least one scripted response");
    }
    this.name = options.name ?? "faux";
    this.responses = [...options.responses];
  }

  async complete(messages: Message[], options?: CompleteOptions): Promise<AssistantMessage> {
    options?.signal?.throwIfAborted();

    // 深拷贝入参，测试后续修改原始数组不会污染记录
    this.calls.push(structuredClone(messages));

    const scripted = this.responses[this.cursor];
    if (scripted === undefined) {
      throw new Error(`FauxProvider: script exhausted after ${this.cursor} response(s)`);
    }
    this.cursor += 1;

    const response = typeof scripted === "function" ? scripted(messages) : scripted;
    return structuredClone(response);
  }
}

export function createFauxProvider(
  responses: FauxScriptedResponse[],
  name?: string,
): FauxProvider {
  return new FauxProvider({ responses, name });
}
