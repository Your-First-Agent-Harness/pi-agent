/**
 * D44：工具调用钩子 before/afterToolCall。
 *
 * PI 源码对照：packages/agent/src/agent-loop.ts 的 prepareToolCall 阻断逻辑
 * （634-654 行）、finalizeExecutedToolCall 的补丁合并（714-745 行）、
 * shouldTerminateToolBatch（583 行）；packages/agent/docs/hooks.md。
 *
 * 三种能力：
 * - before：block + reason 阻止执行（转 isError 工具结果回喂），或改写 args
 * - after：补丁 content/isError/terminate；后一个补丁看到前一个的结果
 * - terminate 是控制面信号：整批每个工具都要求终止时，循环才提前停下
 *
 * 钩子抛错不炸循环：归一化成 isError 工具结果，模型仍然看得到、可以自我修正。
 */

import {
  toolResultMessage,
  type ToolResultMessage,
} from "../ai/types.ts";

export interface BeforeToolCallInput {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface BeforeToolCallOutcome {
  /** true 时不执行工具，直接生成带 reason 的 isError 结果。 */
  block?: boolean;
  reason?: string;
  /** 参数改写；后续执行与 after 钩子看到的都是改写后的值。 */
  args?: Record<string, unknown>;
}

export interface AfterToolCallInput {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: ToolResultMessage;
}

export interface AfterToolCallPatch {
  content?: string;
  isError?: boolean;
  terminate?: boolean;
}

export type BeforeToolCallHook = (
  input: BeforeToolCallInput,
  signal?: AbortSignal,
) => Promise<BeforeToolCallOutcome | void> | BeforeToolCallOutcome | void;

export type AfterToolCallHook = (
  input: AfterToolCallInput,
  signal?: AbortSignal,
) => Promise<AfterToolCallPatch | void> | AfterToolCallPatch | void;

/** 循环内部使用的最终形态：transcript 消息 + 控制面 terminate 信号。 */
export interface FinalizedToolCall {
  result: ToolResultMessage;
  terminate: boolean;
}

/** 整批一致要求终止才生效；单个工具的 terminate 不足以提前停止。 */
export function shouldTerminateToolBatch(calls: FinalizedToolCall[]): boolean {
  return calls.length > 0 && calls.every((call) => call.terminate);
}

/** 合并 after 补丁：未提供的字段保持原值，content 重写文本块。 */
export function applyAfterPatch(
  result: ToolResultMessage,
  patch: AfterToolCallPatch,
): ToolResultMessage {
  if (
    patch.content === undefined &&
    patch.isError === undefined &&
    patch.terminate === undefined
  ) {
    return result;
  }
  const text =
    patch.content ??
    result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  return toolResultMessage(
    result.toolCallId,
    result.toolName,
    text,
    patch.isError ?? result.isError,
  );
}

/** 钩子抛错归一化：统一错误文本前缀，配合 toolResultMessage 回喂。 */
export function hookFailureMessage(phase: "beforeToolCall" | "afterToolCall", error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `${phase} hook failed: ${detail}`;
}
