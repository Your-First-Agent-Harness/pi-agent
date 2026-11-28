import { describe, expect, it } from "vitest";
import { agentLoop, agentLoopContinue } from "../src/agent/agent-loop.ts";
import type { AgentContext, AgentTool } from "../src/agent/types.ts";
import type { ToolSchema } from "../src/agent/tool-schema.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

const context: AgentContext = { systemPrompt: "s", messages: [] };
const streamOf = (provider: ReturnType<typeof createFauxProvider>) =>
  (messages: Parameters<typeof provider.complete>[0], signal?: AbortSignal) =>
    provider.complete(messages, { signal });

function toolResponse(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, args, id));
  return message;
}

const strictSchema: ToolSchema = {
  type: "object",
  properties: { path: { type: "string" } },
  required: ["path"],
};

/**
 * G1 失败路径矩阵：一行一个故障注入点，全部通过同一个 agentLoop 入口验证。
 * 详细单测分布在各模块测试文件，本套件作为关卡级回归清单。
 */
describe("G1 failure path matrix (D24)", () => {
  it("unknown tool name -> isError tool result, loop continues", async () => {
    const provider = createFauxProvider([
      toolResponse("ghost", {}, "c1"),
      assistantTextMessage("recovered"),
    ]);
    const result = await agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [] },
      undefined,
      streamOf(provider),
    ).result();

    const toolResult = result.find((message) => message.role === "toolResult");
    expect(toolResult).toMatchObject({ isError: true, toolName: "ghost" });
  });

  it("schema rejection -> execute never called", async () => {
    let executed = false;
    const tool: AgentTool = {
      name: "read",
      description: "",
      parameters: strictSchema,
      async execute() {
        executed = true;
        return "ok";
      },
    };
    const provider = createFauxProvider([
      toolResponse("read", { wrong: 1 }, "c1"),
      assistantTextMessage("recovered"),
    ]);
    await agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [tool] },
      undefined,
      streamOf(provider),
    ).result();

    expect(executed).toBe(false);
  });

  it("tool throws -> error text fed back for self-repair", async () => {
    const tool: AgentTool = {
      name: "boom",
      description: "",
      async execute() {
        throw new Error("kaboom");
      },
    };
    const provider = createFauxProvider([
      toolResponse("boom", {}, "c1"),
      assistantTextMessage("apologized"),
    ]);
    const result = await agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [tool] },
      undefined,
      streamOf(provider),
    ).result();

    const toolResult = result.find((message) => message.role === "toolResult");
    expect(toolResult).toMatchObject({ isError: true });
  });

  it("max turns guard fires on endless tool calls", async () => {
    const provider = createFauxProvider([
      toolResponse("echo", {}, "c1"),
      toolResponse("echo", {}, "c2"),
      toolResponse("echo", {}, "c3"),
    ]);
    const tool: AgentTool = {
      name: "echo",
      description: "",
      async execute() {
        return "ok";
      },
    };
    await expect(
      agentLoop(
        [userTextMessage("loop")],
        context,
        { tools: [tool], maxTurns: 2 },
        undefined,
        streamOf(provider),
      ).result(),
    ).rejects.toThrow(/max turns/);
  });

  it("consecutive tool error limit terminates the run", async () => {
    const provider = createFauxProvider([
      toolResponse("ghost", {}, "c1"),
      toolResponse("ghost", {}, "c2"),
    ]);
    await expect(
      agentLoop(
        [userTextMessage("go")],
        context,
        { tools: [], maxToolErrors: 2, maxTurns: 5 },
        undefined,
        streamOf(provider),
      ).result(),
    ).rejects.toThrow(/tool error limit/);
  });

  it("external abort stops the run without a model call when pre-aborted", async () => {
    const provider = createFauxProvider([assistantTextMessage("x")]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      agentLoop(
        [userTextMessage("x")],
        context,
        {},
        controller.signal,
        streamOf(provider),
      ).result(),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(provider.calls).toHaveLength(0);
  });

  it("agentLoopContinue rejects invalid tails", () => {
    expect(() =>
      agentLoopContinue(
        { systemPrompt: "s", messages: [] },
        {},
        undefined,
        async () => assistantTextMessage("x"),
      ),
    ).toThrow(/no messages/);
    expect(() =>
      agentLoopContinue(
        { systemPrompt: "s", messages: [assistantTextMessage("tail")] },
        {},
        undefined,
        async () => assistantTextMessage("x"),
      ),
    ).toThrow(/role: assistant/);
  });

  it("model call failure fails the whole stream through one channel", async () => {
    const stream = agentLoop(
      [userTextMessage("x")],
      context,
      {},
      undefined,
      async () => {
        throw new Error("upstream 500");
      },
    );
    await expect(stream.result()).rejects.toThrow("upstream 500");
  });
});
