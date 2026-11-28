/**
 * D13：Agent 层消息类型。
 *
 * PI 源码对照：packages/agent/src/types.ts 的 AgentMessage 联合与声明合并扩展点。
 * LLM 只认识 user/assistant/toolResult 三种角色（ai/types.ts 的 Message）；
 * Agent 运行时还需要承载 UI-only 消息（通知、系统事件等），用 CustomMessage 表达，
 * 在调用模型前由 convertToLlm 过滤掉。
 */

import type { Message } from "../ai/types.ts";
import type { ToolSchema } from "./tool-schema.ts";

/** UI/应用专属消息，永不发送给 LLM；kind 标识具体业务类型。 */
export interface CustomMessage {
  role: "custom";
  kind: string;
  text: string;
  timestamp: number;
}

export type AgentMessage = Message | CustomMessage;

export interface AgentContext {
  systemPrompt: string;
  messages: AgentMessage[];
}

export function isCustomMessage(message: AgentMessage): message is CustomMessage {
  return message.role === "custom";
}

export type ToolExecutionMode = "parallel" | "sequential";

/** Agent 工具契约；parameters 缺省时不做 schema 校验（仅名称查找）。 */
export interface AgentTool {
  name: string;
  description: string;
  parameters?: ToolSchema;
  /** 单个工具声明顺序执行时，整批工具调用降级为顺序（PI 同款规则）。 */
  executionMode?: ToolExecutionMode;
  execute(args: Record<string, unknown>): Promise<string>;
}
