/**
 * D14：Agent 统一事件模型。
 *
 * PI 源码对照：packages/agent/src/types.ts 的 AgentEvent、agent/README.md 事件序列表。
 * 事件只描述「正在发生什么」，UI 订阅事件、不持有循环状态，
 * 因此同一套循环可以同时驱动 TUI、RPC、JSON 三种前端。
 */

import type {
  AssistantMessage,
  ToolCall,
  ToolResultMessage,
} from "../ai/types.ts";
import type { AgentMessage } from "./types.ts";

export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: AgentMessage[] }
  | { type: "turn_start" }
  | {
      type: "turn_end";
      message: AssistantMessage | undefined;
      toolResults: ToolResultMessage[];
    }
  | { type: "message_start"; message: AgentMessage }
  | { type: "message_update"; message: AgentMessage }
  | { type: "message_end"; message: AgentMessage }
  | {
      type: "tool_execution_start";
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | { type: "tool_execution_update"; toolCallId: string; partial: string }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      result: ToolResultMessage;
    };

export type AgentEventSink = (event: AgentEvent) => void | Promise<void>;

/** 测试与简单前端用的顺序收集器。 */
export class EventCollector {
  readonly events: AgentEvent[] = [];

  sink: AgentEventSink = (event) => {
    this.events.push(event);
  };

  types(): string[] {
    return this.events.map((event) => event.type);
  }

  toolCalls(): ToolCall[] {
    const calls: ToolCall[] = [];
    for (const event of this.events) {
      if (event.type === "tool_execution_start") {
        calls.push({
          type: "toolCall",
          id: event.toolCallId,
          name: event.toolName,
          arguments: event.args,
        });
      }
    }
    return calls;
  }
}
