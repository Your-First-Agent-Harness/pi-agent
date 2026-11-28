/**
 * D13：AgentMessage[] → LLM Message[] 的边界转换。
 *
 * PI 源码对照：packages/agent/README.md 的 Message Flow 章节
 * （transformContext → convertToLlm → LLM）。
 */

import type { Message } from "../ai/types.ts";
import type { AgentMessage } from "./types.ts";
import { isCustomMessage } from "./types.ts";

/**
 * 过滤 UI-only 消息，保留三种 LLM 角色。
 * 输出是新数组，调用方可以安全修改，不影响原始上下文。
 */
export function convertToLlm(messages: AgentMessage[]): Message[] {
  return messages.filter((message): message is Message => !isCustomMessage(message));
}
