import { describe, expect, it } from "vitest";
import { Agent } from "../src/agent/agent.ts";
import type { AgentEvent } from "../src/agent/events.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

function toolResponse(name: string, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, {}, id));
  return message;
}

describe("Agent lifecycle contract (D38)", () => {
  it("subscribers observe the full documented event sequence for a tool run", async () => {
    const provider = createFauxProvider([
      toolResponse("echo", "c1"),
      assistantTextMessage("done"),
    ]);
    const agent = new Agent({
      systemPrompt: "s",
      tools: [{ name: "echo", description: "", async execute() { return "ok"; } }],
      streamFn: (messages, signal) => provider.complete(messages, { signal }),
    });

    const seen: string[] = [];
    agent.subscribe((event: AgentEvent) => {
      seen.push(event.type);
    });
    await agent.prompt([userTextMessage("go")]);

    expect(seen).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_end",
      "tool_execution_start",
      "tool_execution_end",
      "turn_end",
      "turn_start",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
  });

  it("a slow subscriber forms a barrier: later events wait for it", async () => {
    const provider = createFauxProvider([assistantTextMessage("ok")]);
    const agent = new Agent({
      systemPrompt: "s",
      streamFn: (messages, signal) => provider.complete(messages, { signal }),
    });
    const order: string[] = [];
    agent.subscribe(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push("slow-done");
    });
    agent.subscribe(() => {
      order.push("fast-done");
    });

    await agent.prompt([userTextMessage("x")]);
    // 每个事件上慢订阅者都先于快订阅者完成（注册顺序 barrier）
    expect(order[0]).toBe("slow-done");
    expect(order[1]).toBe("fast-done");
  });
});
