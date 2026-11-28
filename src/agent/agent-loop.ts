/**
 * D15/D16：低层 Agent 循环。
 *
 * PI 源码对照：packages/agent/src/agent-loop.ts（agentLoop/runLoop）。
 * 全程使用 AgentMessage，只在 LLM 调用边界经 convertToLlm 转换。
 * D15 跑通无工具单轮；工具分发、多轮续跑与轮次护栏同文件就位，D16 补测试。
 */

import { EventStream } from "../ai/event-stream.ts";
import {
  toolResultMessage,
  type AssistantMessage,
  type Message,
  type ToolCall,
} from "../ai/types.ts";
import { convertToLlm } from "./convert.ts";
import type { AgentEvent } from "./events.ts";
import { executeToolCall } from "./tool-execution.ts";
import {
  applyAfterPatch,
  hookFailureMessage,
  shouldTerminateToolBatch,
  type AfterToolCallHook,
  type BeforeToolCallHook,
  type FinalizedToolCall,
} from "./tool-hooks.ts";
import type {
  AgentContext,
  AgentMessage,
  AgentTool,
  ToolExecutionMode,
} from "./types.ts";

/** 模型调用入口；FauxProvider.complete 与 OpenAICompatibleProvider.complete 均满足。 */
export type StreamFn = (
  messages: Message[],
  signal?: AbortSignal,
) => Promise<AssistantMessage>;

export interface AgentLoopConfig {
  tools?: AgentTool[];
  /** 工具调用轮次上限，防止死循环；默认 10。 */
  maxTurns?: number;
  /** 连续错误工具结果上限，达到后终止并报错；默认 3。 */
  maxToolErrors?: number;
  /** 全局工具执行模式；默认 parallel，任一批含顺序工具时自动降级。 */
  toolExecution?: ToolExecutionMode;
  /** D44：执行前钩子，可 block 或改写 args。 */
  beforeToolCall?: BeforeToolCallHook;
  /** D44：执行后钩子，可补丁 content/isError/terminate。 */
  afterToolCall?: AfterToolCallHook;
}

const DEFAULT_MAX_TURNS = 10;
const DEFAULT_MAX_TOOL_ERRORS = 3;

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
  const maxToolErrors = config.maxToolErrors ?? DEFAULT_MAX_TOOL_ERRORS;
  let consecutiveErrors = 0;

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

    const finalized = await executeBatch(
      toolCalls,
      tools,
      config,
      stream,
      signal,
    );
    const toolResults = finalized.map((entry) => entry.result);
    for (const result of toolResults) {
      messages.push(result);
      newMessages.push(result);
    }
    stream.push({ type: "turn_end", message: assistant, toolResults });

    // D44：整批一致 terminate 时不再发起下一轮模型请求，循环在本批后收尾
    const batchTerminates = shouldTerminateToolBatch(finalized);

    // 整批都是错误结果记一次连续错误；任一批里有成功结果则计数清零，
    // 给模型「看错误 → 自我修正」的机会
    if (toolResults.every((result) => result.isError)) {
      consecutiveErrors += 1;
    } else {
      consecutiveErrors = 0;
    }
    if (consecutiveErrors >= maxToolErrors) {
      throw new Error(
        `Agent loop exceeded consecutive tool error limit (${maxToolErrors})`,
      );
    }

    if (turn >= maxTurns) {
      throw new Error(`Agent loop exceeded max turns (${maxTurns})`);
    }
    if (batchTerminates) {
      break;
    }
    stream.push({ type: "turn_start" });
  }

  stream.push({ type: "agent_end", messages: newMessages });
}

/**
 * 执行一批工具调用。
 * - preflight（名称查找/schema 校验）保持顺序语义，实际 execute 可并发
 * - 全局 sequential，或批内任一工具声明 sequential，整批降级为顺序
 * - 并行时完成事件按完成顺序到达，但结果按源顺序回填，保证 transcript 确定
 */
async function executeBatch(
  calls: ToolCall[],
  tools: AgentTool[],
  config: AgentLoopConfig,
  stream: EventStream<AgentEvent, AgentMessage[]>,
  signal: AbortSignal | undefined,
): Promise<FinalizedToolCall[]> {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const configuredMode = config.toolExecution ?? "parallel";
  const requiresSequential =
    configuredMode === "sequential" ||
    calls.some((call) => byName.get(call.name)?.executionMode === "sequential");

  const runOne = async (call: ToolCall): Promise<FinalizedToolCall> => {
    signal?.throwIfAborted();
    let args = call.arguments;

    // before 钩子：block 直接生成 isError 结果，不触碰工具；args 改写对执行与事件可见
    if (config.beforeToolCall) {
      try {
        const outcome = await config.beforeToolCall(
          { toolCallId: call.id, toolName: call.name, args },
          signal,
        );
        if (outcome?.block) {
          const blocked = toolResultMessage(
            call.id,
            call.name,
            outcome.reason || "Tool execution was blocked",
            true,
          );
          stream.push({
            type: "tool_execution_start",
            toolCallId: call.id,
            toolName: call.name,
            args,
          });
          stream.push({ type: "tool_execution_end", toolCallId: call.id, result: blocked });
          return { result: blocked, terminate: false };
        }
        if (outcome?.args) {
          args = outcome.args;
        }
      } catch (error) {
        const failed = toolResultMessage(
          call.id,
          call.name,
          hookFailureMessage("beforeToolCall", error),
          true,
        );
        stream.push({
          type: "tool_execution_start",
          toolCallId: call.id,
          toolName: call.name,
          args,
        });
        stream.push({ type: "tool_execution_end", toolCallId: call.id, result: failed });
        return { result: failed, terminate: false };
      }
    }

    const effectiveCall: ToolCall = { ...call, arguments: args };
    stream.push({
      type: "tool_execution_start",
      toolCallId: call.id,
      toolName: call.name,
      args,
    });
    const executed = await executeToolCall(effectiveCall, tools, signal);

    // after 钩子：补丁合并；抛错归一化为 isError 结果回喂
    let result = executed;
    let terminate = false;
    if (config.afterToolCall) {
      try {
        const patch = await config.afterToolCall(
          { toolCallId: call.id, toolName: call.name, args, result: executed },
          signal,
        );
        if (patch) {
          result = applyAfterPatch(executed, patch);
          terminate = patch.terminate ?? false;
        }
      } catch (error) {
        result = toolResultMessage(
          call.id,
          call.name,
          hookFailureMessage("afterToolCall", error),
          true,
        );
        terminate = false;
      }
    }

    stream.push({
      type: "tool_execution_end",
      toolCallId: call.id,
      result,
    });
    return { result, terminate };
  };

  if (requiresSequential) {
    const results: FinalizedToolCall[] = [];
    for (const call of calls) {
      results.push(await runOne(call));
    }
    return results;
  }

  return Promise.all(calls.map((call) => runOne(call)));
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
