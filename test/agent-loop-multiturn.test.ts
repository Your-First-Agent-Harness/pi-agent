import { describe, expect, it } from "vitest";
import { agentLoop, agentLoopContinue } from "../src/agent/agent-loop.ts";
import { EventCollector } from "../src/agent/events.ts";
import type { AgentContext, AgentTool } from "../src/agent/types.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

const context: AgentContext = { systemPrompt: "test", messages: [] };
const streamOf = (provider: ReturnType<typeof createFauxProvider>) =>
  (messages: Parameters<typeof provider.complete>[0], signal?: AbortSignal) =>
    provider.complete(messages, { signal });

function toolCallResponse(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, args, id));
  return message;
}

const echoTool: AgentTool = {
  name: "echo",
  description: "echoes input",
  async execute(args) {
    const text = typeof args.text === "string" ? args.text : "";
    return `echo:${text}`;
  },
};

describe("agentLoop multi-turn tool calls (D16)", () => {
  it("runs a second turn after feeding the tool result back", async () => {
    const provider = createFauxProvider([
      toolCallResponse("echo", { text: "hi" }, "c1"),
      assistantTextMessage("done"),
    ]);
    const collector = new EventCollector();

    const stream = agentLoop(
      [userTextMessage("please echo")],
      context,
      { tools: [echoTool] },
      undefined,
      streamOf(provider),
    );
    for await (const event of stream) {
      void collector.sink(event);
    }
    const result = await stream.result();

    expect(provider.calls).toHaveLength(2);
    // 第二轮模型入参必须包含 toolResult
    expect(provider.calls[1]?.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
    ]);
    expect(collector.types().filter((type) => type === "turn_start")).toHaveLength(2);
    expect(collector.types().filter((type) => type === "tool_execution_start")).toHaveLength(1);
    // user + assistant(tool) + toolResult + assistant(text)
    expect(result).toHaveLength(4);
    expect(result[3]?.role).toBe("assistant");
  });

  it("reports unknown tools as error tool results and continues the loop", async () => {
    const provider = createFauxProvider([
      toolCallResponse("missing", {}, "c2"),
      assistantTextMessage("recovered"),
    ]);

    const stream = agentLoop(
      [userTextMessage("call it")],
      context,
      { tools: [] },
      undefined,
      streamOf(provider),
    );
    const result = await stream.result();
    const toolResult = result.find((message) => message.role === "toolResult");
    expect(toolResult).toMatchObject({ isError: true, toolName: "missing" });
  });

  it("converts thrown tool errors into isError results for model self-repair", async () => {
    const broken: AgentTool = {
      name: "boom",
      description: "always fails",
      async execute() {
        throw new Error("kaboom");
      },
    };
    const provider = createFauxProvider([
      toolCallResponse("boom", {}, "c3"),
      assistantTextMessage("noted"),
    ]);

    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [broken] },
      undefined,
      streamOf(provider),
    );
    const result = await stream.result();
    const toolResult = result.find((message) => message.role === "toolResult");
    expect(toolResult).toMatchObject({ isError: true });
    if (toolResult?.role === "toolResult") {
      const first = toolResult.content[0];
      expect(first?.type === "text" && first.text).toContain("kaboom");
    }
  });

  it("enforces the max turns guard against endless tool calls", async () => {
    const provider = createFauxProvider([
      toolCallResponse("echo", {}, "x1"),
      toolCallResponse("echo", {}, "x2"),
      toolCallResponse("echo", {}, "x3"),
    ]);

    const stream = agentLoop(
      [userTextMessage("loop")],
      context,
      { tools: [echoTool], maxTurns: 2 },
      undefined,
      streamOf(provider),
    );
    await expect(stream.result()).rejects.toThrow(/max turns \(2\)/);
  });
});

describe("agentLoopContinue (D16)", () => {
  it("rejects empty context and continuation from an assistant tail", () => {
    expect(() =>
      agentLoopContinue({ systemPrompt: "s", messages: [] }, {}, undefined, async () => {
        throw new Error("should not be called");
      }),
    ).toThrow(/no messages/);

    expect(() =>
      agentLoopContinue(
        { systemPrompt: "s", messages: [assistantTextMessage("tail")] },
        {},
        undefined,
        async () => {
          throw new Error("should not be called");
        },
      ),
    ).toThrow(/role: assistant/);
  });

  it("continues from a toolResult tail without adding a prompt", async () => {
    const provider = createFauxProvider([assistantTextMessage("continued")]);
    const seeded: AgentContext = {
      systemPrompt: "s",
      messages: [
        userTextMessage("q"),
        toolCallResponse("echo", {}, "c9"),
        {
          role: "toolResult",
          toolCallId: "c9",
          toolName: "echo",
          content: [{ type: "text", text: "echo:" }],
          isError: false,
          timestamp: 2,
        },
      ],
    };

    const stream = agentLoopContinue(
      seeded,
      { tools: [echoTool] },
      undefined,
      streamOf(provider),
    );
    const result = await stream.result();
    // 没有新 prompt：只产生 assistant 一条新消息
    expect(result).toHaveLength(1);
    expect(result[0]?.role).toBe("assistant");
  });
});
