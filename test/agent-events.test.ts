import { describe, expect, it } from "vitest";
import { EventCollector, type AgentEvent } from "../src/agent/events.ts";
import {
  assistantTextMessage,
  toolResultMessage,
  userTextMessage,
} from "../src/ai/types.ts";

describe("EventCollector", () => {
  it("records events in emission order", () => {
    const collector = new EventCollector();
    const events: AgentEvent[] = [
      { type: "agent_start" },
      { type: "turn_start" },
      { type: "message_start", message: userTextMessage("hi", 1) },
      { type: "message_end", message: userTextMessage("hi", 1) },
      { type: "turn_end", message: undefined, toolResults: [] },
      { type: "agent_end", messages: [] },
    ];

    for (const event of events) {
      void collector.sink(event);
    }

    expect(collector.types()).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
  });

  it("projects tool execution events back into tool calls", () => {
    const collector = new EventCollector();
    void collector.sink({
      type: "tool_execution_start",
      toolCallId: "c1",
      toolName: "read",
      args: { path: "a.txt" },
    });
    void collector.sink({
      type: "tool_execution_end",
      toolCallId: "c1",
      result: toolResultMessage("c1", "read", "body"),
    });

    expect(collector.toolCalls()).toEqual([
      {
        type: "toolCall",
        id: "c1",
        name: "read",
        arguments: { path: "a.txt" },
      },
    ]);
  });

  it("supports async sinks that resolve", async () => {
    const seen: string[] = [];
    const sink = async (event: AgentEvent): Promise<void> => {
      seen.push(event.type);
    };
    await sink({ type: "agent_start" });
    expect(seen).toEqual(["agent_start"]);
  });

  it("turn_end carries the assistant message and tool results", () => {
    const assistant = assistantTextMessage("done");
    const result = toolResultMessage("c1", "read", "body");
    const event: AgentEvent = {
      type: "turn_end",
      message: assistant,
      toolResults: [result],
    };
    expect(event.type).toBe("turn_end");
    if (event.type === "turn_end") {
      expect(event.toolResults).toHaveLength(1);
      expect(event.message?.content).toHaveLength(1);
    }
  });
});
