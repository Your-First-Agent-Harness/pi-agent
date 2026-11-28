/**
 * D15/D16/D21：工具执行接缝。
 *
 * 循环只认识 AgentTool 抽象：
 * - D21 起，带 parameters 的工具先做 schema 校验，非法参数不进 execute
 * - 工具失败统一转成 isError 的 ToolResultMessage 回喂模型（PI 同款语义：
 *   工具抛错，而不是返回错误文本）
 */

import {
  type ToolCall,
  type ToolResultMessage,
  toolResultMessage,
} from "../ai/types.ts";
import type { AgentTool } from "./types.ts";
import { validateToolArguments } from "./tool-schema.ts";

export async function executeToolCall(
  call: ToolCall,
  tools: AgentTool[],
  signal: AbortSignal | undefined,
): Promise<ToolResultMessage> {
  const tool = tools.find((entry) => entry.name === call.name);
  if (!tool) {
    return toolResultMessage(
      call.id,
      call.name,
      `Unknown tool: ${call.name}`,
      true,
    );
  }

  if (tool.parameters) {
    const validation = validateToolArguments(tool.parameters, call.arguments);
    if (!validation.ok) {
      return toolResultMessage(
        call.id,
        call.name,
        `Invalid arguments for tool ${call.name}: ${validation.errors.join("; ")}`,
        true,
      );
    }
  }

  try {
    signal?.throwIfAborted();
    const output = await tool.execute(call.arguments);
    return toolResultMessage(call.id, call.name, output, false);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return toolResultMessage(
      call.id,
      call.name,
      `Tool ${call.name} failed: ${message}`,
      true,
    );
  }
}
