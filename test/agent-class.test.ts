import { describe, expect, it, vi } from "vitest";
import { Agent } from "../src/agent/agent.ts";
import type { AgentEvent } from "../src/agent/events.ts";
import type { AgentTool } from "../src/agent/types.ts";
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

describe("Agent facade (D37)", () => {
  it("runs a prompt and accumulates messages in state", async () => {
    const provider = createFauxProvider([assistantTextMessage("hi back")]);
    const agent = new Agent({
      systemPrompt: "s",
      streamFn: (messages, signal) => provider.complete(messages, { signal }),
    });

    const added = await agent.prompt([userTextMessage("hello")]);
    expect(added).toHaveLength(2);
    expect(agent.state.messages).toHaveLength(2);
    expect(agent.state.isStreaming).toBe(false);
    await expect(agent.waitForIdle()).resolves.toBeUndefined();
  });

  it("fans events to subscribers in registration order and supports unsubscribe", async () => {
    const provider = createFauxProvider([assistantTextMessage("ok")]);
    const agent = new Agent({
      systemPrompt: "s",
      streamFn: (messages, signal) => provider.complete(messages, { signal }),
    });
    const order: string[] = [];
    const first = vi.fn(async (event: AgentEvent) => {
      order.push(`first:${event.type}`);
    });
    const second = vi.fn(async () => {
      order.push("second");
    });
    const unsubscribe = agent.subscribe(first);
    agent.subscribe(second);

    await agent.prompt([userTextMessage("go")]);
    expect(first).toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
    expect(order[0]).toContain("first:agent_start");
    expect(order[1]).toBe("second");

    unsubscribe();
    order.length = 0;
    await agent.continueRun().catch(() => {});
    expect(order.filter((entry) => entry.startsWith("first"))).toHaveLength(0);
  });

  it("aborts a running prompt", async () => {
    // 工具执行期间调用 agent.abort()，下一轮 turn 边界必须以 AbortError 停止
    const agent = new Agent({
      systemPrompt: "s",
      tools: [
        {
          name: "self-abort",
          description: "",
          async execute() {
            agent.abort();
            return "ok";
          },
        } satisfies AgentTool,
      ],
      streamFn: (messages, signal) =>
        createFauxProvider([
          toolResponse("self-abort", "c1"),
          assistantTextMessage("no"),
        ]).complete(messages, { signal }),
    });

    await expect(
      agent.prompt([userTextMessage("go")]),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(agent.state.isStreaming).toBe(false);
  });

  it("exposes configured tool names", () => {
    const agent = new Agent({
      systemPrompt: "s",
      tools: [
        { name: "read", description: "", async execute() { return ""; } },
        { name: "write", description: "", async execute() { return ""; } },
      ],
      streamFn: async () => assistantTextMessage("x"),
    });
    expect(agent.state.toolNames).toEqual(["read", "write"]);
  });
});
