/**
 * D15/D16：工具执行接缝。
 *
 * 循环只认识 AgentTool 抽象，工具失败统一转成 isError 的 ToolResultMessage
 * 回喂模型（PI 同款语义：工具抛错，而不是返回错误文本）。
 * schema 校验在 D21 加入，本模块先做名称查找与错误归一化。
 */

import {
  type ToolCall,
  type ToolResultMessage,
  toolResultMessage,
} from "../ai/types.ts";
import type { AgentTool } from "./types.ts";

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
