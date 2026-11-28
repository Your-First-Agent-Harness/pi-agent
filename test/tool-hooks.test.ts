import { describe, expect, it, vi } from "vitest";
import { agentLoop } from "../src/agent/agent-loop.ts";
import {
  applyAfterPatch,
  shouldTerminateToolBatch,
  type AfterToolCallHook,
  type BeforeToolCallHook,
  type FinalizedToolCall,
} from "../src/agent/tool-hooks.ts";
import type { AgentTool } from "../src/agent/types.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  toolResultMessage,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

function toolResponse(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, args, id));
  return message;
}

interface HookConfig {
  beforeToolCall?: BeforeToolCallHook;
  afterToolCall?: AfterToolCallHook;
}

async function drain(
  provider: ReturnType<typeof createFauxProvider>,
  tools: AgentTool[],
  config: HookConfig,
): Promise<{ events: string[]; calls: number }> {
  const stream = agentLoop(
    [userTextMessage("go")],
    { systemPrompt: "s", messages: [] },
    { tools, ...config },
    undefined,
    (messages, signal) => provider.complete(messages, { signal }),
  );
  const events: string[] = [];
  for await (const event of stream) {
    if (event.type === "tool_execution_start") {
      events.push(`start:${event.toolName}:${JSON.stringify(event.args)}`);
    } else if (event.type === "tool_execution_end") {
      events.push(`end:${event.result.isError ? "error" : "ok"}:${event.result.content[0]?.type === "text" ? event.result.content[0].text : ""}`);
    }
  }
  await stream.result();
  return { events, calls: provider.calls.length };
}

describe("before/afterToolCall hooks (D44)", () => {
  it("before hook blocks execution: tool never runs and error result is fed back", async () => {
    const execute = vi.fn(async () => "should not happen");
    const provider = createFauxProvider([
      toolResponse("dangerous", {}, "c1"),
      assistantTextMessage("blocked, stopping"),
    ]);
    const { events, calls } = await drain(provider, [
      { name: "dangerous", description: "", execute },
    ], {
      beforeToolCall: async () => ({ block: true, reason: "denied by policy" }),
    });

    expect(execute).not.toHaveBeenCalled();
    expect(events).toContain("end:error:denied by policy");
    expect(calls).toBe(2); // 模型看到 block 结果后仍可完成总结轮
  });

  it("before hook rewrites args and the tool receives the patched value", async () => {
    const execute = vi.fn(async (args: Record<string, unknown>) => `got ${String(args.path)}`);
    const provider = createFauxProvider([
      toolResponse("read", { path: "raw.txt" }, "c1"),
      assistantTextMessage("done"),
    ]);
    const { events } = await drain(provider, [
      { name: "read", description: "", execute },
    ], {
      beforeToolCall: async (input) => ({
        args: { ...input.args, path: "sanitized.txt" },
      }),
    });

    expect(execute).toHaveBeenCalledWith({ path: "sanitized.txt" });
    expect(events[0]).toBe("start:read:{\"path\":\"sanitized.txt\"}");
  });

  it("a throwing before hook is normalized to an isError tool result", async () => {
    const provider = createFauxProvider([
      toolResponse("read", {}, "c1"),
      assistantTextMessage("recovered"),
    ]);
    const { events } = await drain(provider, [
      { name: "read", description: "", async execute() { return "ok"; } },
    ], {
      beforeToolCall: async () => {
        throw new Error("hook boom");
      },
    });
    expect(events[0]).toContain("start:read");
    expect(events[1]).toBe("end:error:beforeToolCall hook failed: hook boom");
  });

  it("after hook patches content and flips isError", async () => {
    const provider = createFauxProvider([
      toolResponse("read", {}, "c1"),
      assistantTextMessage("done"),
    ]);
    const { events } = await drain(provider, [
      { name: "read", description: "", async execute() { return "secret"; } },
    ], {
      afterToolCall: async () => ({
        content: "redacted",
        isError: true,
      }),
    });
    expect(events[1]).toBe("end:error:redacted");
  });

  it("a throwing after hook is normalized to an isError result", async () => {
    const provider = createFauxProvider([
      toolResponse("read", {}, "c1"),
      assistantTextMessage("done"),
    ]);
    const { events } = await drain(provider, [
      { name: "read", description: "", async execute() { return "ok"; } },
    ], {
      afterToolCall: async () => {
        throw new Error("after boom");
      },
    });
    expect(events[1]).toBe("end:error:afterToolCall hook failed: after boom");
  });

  it("terminate ends the loop only when every tool call in the batch terminates", async () => {
    // 同一轮 assistant 消息里的两个工具构成一个批次；只有一个 terminate —— 循环必须继续
    const batchMessage = assistantTextMessage("", "toolUse");
    batchMessage.content.push(toolCallBlock("a", {}, "c1"), toolCallBlock("b", {}, "c2"));
    const mixed = createFauxProvider([
      batchMessage,
      assistantTextMessage("next turn"),
    ]);
    const tools: AgentTool[] = [
      { name: "a", description: "", async execute() { return "a"; } },
      { name: "b", description: "", async execute() { return "b"; } },
    ];
    const mixedRun = await drain(mixed, tools, {
      afterToolCall: async (input) =>
        input.toolName === "a" ? { terminate: true } : undefined,
    });
    expect(mixedRun.calls).toBe(2); // 第二轮模型请求发生

    // 同一批次两个工具都 terminate —— 不再请求模型，循环在批后收尾
    const allBatch = assistantTextMessage("", "toolUse");
    allBatch.content.push(toolCallBlock("a", {}, "c3"), toolCallBlock("b", {}, "c4"));
    const all = createFauxProvider([
      allBatch,
      assistantTextMessage("should not be requested"),
    ]);
    const allRun = await drain(all, tools, {
      afterToolCall: async () => ({ terminate: true }),
    });
    expect(allRun.calls).toBe(1);
  });

  it("pure helpers: batch rule and after-patch merging", () => {
    const result = toolResultMessage("c1", "t", "original", false);
    expect(applyAfterPatch(result, {}).content).toEqual(result.content);
    const patched = applyAfterPatch(result, { content: "new", isError: true });
    expect(patched.isError).toBe(true);
    expect(patched.content[0]).toMatchObject({ type: "text", text: "new" });

    const batch: FinalizedToolCall[] = [
      { result: toolResultMessage("1", "t", "x", false), terminate: true },
      { result: toolResultMessage("2", "t", "y", false), terminate: false },
    ];
    expect(shouldTerminateToolBatch(batch)).toBe(false);
    expect(shouldTerminateToolBatch([])).toBe(false);
    expect(shouldTerminateToolBatch(batch.map((entry) => ({ ...entry, terminate: true })))).toBe(true);
  });
});
