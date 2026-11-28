import { describe, expect, it } from "vitest";
import { agentLoop } from "../src/agent/agent-loop.ts";
import { EventCollector } from "../src/agent/events.ts";
import type { AgentContext, AgentTool } from "../src/agent/types.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
  type ToolCall,
} from "../src/ai/types.ts";

const context: AgentContext = { systemPrompt: "s", messages: [] };

function batchResponse(calls: Array<[string, string]>): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  for (const [name, id] of calls) {
    message.content.push(toolCallBlock(name, {}, id));
  }
  return message;
}

const streamOf = (provider: ReturnType<typeof createFauxProvider>) =>
  (messages: Parameters<typeof provider.complete>[0], signal?: AbortSignal) =>
    provider.complete(messages, { signal });

function timedTool(name: string, delayMs: number, mode?: AgentTool["executionMode"]): AgentTool {
  return {
    name,
    description: name,
    ...(mode ? { executionMode: mode } : {}),
    async execute() {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return name;
    },
  };
}

describe("parallel tool execution (D23)", () => {
  it("runs independent tools concurrently and persists results in source order", async () => {
    const provider = createFauxProvider([
      batchResponse([
        ["slow", "c1"],
        ["fast", "c2"],
      ]),
      assistantTextMessage("done"),
    ]);
    const start = Date.now();
    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [timedTool("slow", 40), timedTool("fast", 5)] },
      undefined,
      streamOf(provider),
    );
    const collector = new EventCollector();
    for await (const event of stream) {
      void collector.sink(event);
    }
    const result = await stream.result();
    const elapsed = Date.now() - start;

    // 并发执行总耗时接近最慢的单个工具，而不是两者之和
    expect(elapsed).toBeLessThan(45);

    // 完成事件按完成顺序（fast 先结束）
    const endOrder = collector.events
      .filter((event) => event.type === "tool_execution_end")
      .map((event) => (event.type === "tool_execution_end" ? event.toolCallId : ""));
    expect(endOrder).toEqual(["c2", "c1"]);

    // 回填消息严格按 assistant 给出的源顺序
    const toolResults = result.filter((message) => message.role === "toolResult");
    expect(toolResults.map((message) => message.toolCallId)).toEqual(["c1", "c2"]);
  });

  it("runs sequentially when the global mode is sequential", async () => {
    const provider = createFauxProvider([
      batchResponse([
        ["a", "c1"],
        ["b", "c2"],
      ]),
      assistantTextMessage("done"),
    ]);
    const start = Date.now();
    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      {
        tools: [timedTool("a", 20), timedTool("b", 20)],
        toolExecution: "sequential",
      },
      undefined,
      streamOf(provider),
    );
    await stream.result();
    expect(Date.now() - start).toBeGreaterThanOrEqual(35);
  });

  it("downgrades the whole batch when one tool declares sequential mode", async () => {
    const provider = createFauxProvider([
      batchResponse([
        ["parallel-only", "c1"],
        ["strict", "c2"],
      ]),
      assistantTextMessage("done"),
    ]);
    const start = Date.now();
    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      {
        tools: [
          timedTool("parallel-only", 20),
          timedTool("strict", 20, "sequential"),
        ],
      },
      undefined,
      streamOf(provider),
    );
    await stream.result();
    expect(Date.now() - start).toBeGreaterThanOrEqual(35);
  });

  it("aborts a parallel batch before dispatching further calls", async () => {
    const controller = new AbortController();
    const tool: AgentTool = {
      name: "abort-me",
      description: "",
      async execute() {
        controller.abort();
        return "ok";
      },
    };
    const calls: ToolCall[] = [
      toolCallBlock("abort-me", {}, "c1"),
      toolCallBlock("abort-me", {}, "c2"),
    ];
    const message = assistantTextMessage("", "toolUse");
    message.content.push(...calls);
    const provider = createFauxProvider([message, assistantTextMessage("no")]);

    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [tool] },
      controller.signal,
      streamOf(provider),
    );
    await expect(stream.result()).rejects.toMatchObject({ name: "AbortError" });
  });
});
