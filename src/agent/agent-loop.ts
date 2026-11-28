/**
 * D15/D16：低层 Agent 循环。
 *
 * PI 源码对照：packages/agent/src/agent-loop.ts（agentLoop/runLoop）。
 * 全程使用 AgentMessage，只在 LLM 调用边界经 convertToLlm 转换。
 * D15 跑通无工具单轮；工具分发、多轮续跑与轮次护栏同文件就位，D16 补测试。
 */

import { EventStream } from "../ai/event-stream.ts";
import type {
  AssistantMessage,
  Message,
  ToolCall,
  ToolResultMessage,
} from "../ai/types.ts";
import { convertToLlm } from "./convert.ts";
import type { AgentEvent } from "./events.ts";
import { executeToolCall } from "./tool-execution.ts";
import type { AgentContext, AgentMessage, AgentTool } from "./types.ts";

/** 模型调用入口；FauxProvider.complete 与 OpenAICompatibleProvider.complete 均满足。 */
export type StreamFn = (
  messages: Message[],
  signal?: AbortSignal,
) => Promise<AssistantMessage>;

export interface AgentLoopConfig {
  tools?: AgentTool[];
  /** 工具调用轮次上限，防止死循环；默认 10。 */
  maxTurns?: number;
}

const DEFAULT_MAX_TURNS = 10;

export function agentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
  const stream = new EventStream<AgentEvent, AgentMessage[]>(
    (event) => event.type === "agent_end",
    (event) => (event.type === "agent_end" ? event.messages : []),
  );
  void runLoop(prompts, context, config, signal, streamFn, stream).catch(
    (error: unknown) => {
      stream.fail(error instanceof Error ? error : new Error(String(error)));
    },
  );
  return stream;
}

async function runLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
  stream: EventStream<AgentEvent, AgentMessage[]>,
): Promise<void> {
  const newMessages: AgentMessage[] = [...prompts];
  const messages: AgentMessage[] = [...context.messages, ...prompts];
  const tools = config.tools ?? [];
  const maxTurns = config.maxTurns ?? DEFAULT_MAX_TURNS;

  stream.push({ type: "agent_start" });
  stream.push({ type: "turn_start" });
  for (const prompt of prompts) {
    stream.push({ type: "message_start", message: prompt });
    stream.push({ type: "message_end", message: prompt });
  }

  let assistant: AssistantMessage | undefined;
  let turn = 0;

  while (turn < maxTurns) {
    signal?.throwIfAborted();
    turn += 1;

    const llmMessages = convertToLlm(messages);
    assistant = await streamFn(llmMessages, signal);
    messages.push(assistant);
    newMessages.push(assistant);

    stream.push({ type: "message_start", message: assistant });
    stream.push({ type: "message_end", message: assistant });

    const toolCalls = assistant.content.filter(
      (block): block is ToolCall => block.type === "toolCall",
    );
    if (toolCalls.length === 0) {
      stream.push({ type: "turn_end", message: assistant, toolResults: [] });
      break;
    }

    const toolResults: ToolResultMessage[] = [];
    for (const call of toolCalls) {
      signal?.throwIfAborted();
      stream.push({
        type: "tool_execution_start",
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments,
      });
      const result = await executeToolCall(call, tools, signal);
      stream.push({
        type: "tool_execution_end",
        toolCallId: call.id,
        result,
      });
      toolResults.push(result);
      messages.push(result);
      newMessages.push(result);
    }
    stream.push({ type: "turn_end", message: assistant, toolResults });

    if (turn >= maxTurns) {
      throw new Error(`Agent loop exceeded max turns (${maxTurns})`);
    }
    stream.push({ type: "turn_start" });
  }

  stream.push({ type: "agent_end", messages: newMessages });
}

/** 从现有上下文续跑；末位消息必须是 user 或 toolResult，不能是 assistant。 */
export function agentLoopContinue(
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
  if (context.messages.length === 0) {
    throw new Error("Cannot continue: no messages in context");
  }
  const last = context.messages[context.messages.length - 1];
  if (last?.role === "assistant") {
    throw new Error("Cannot continue from message role: assistant");
  }
  return agentLoop([], context, config, signal, streamFn);
}
